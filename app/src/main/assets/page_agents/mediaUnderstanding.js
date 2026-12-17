// 模块 2：复刻 Chrome Media Understanding（媒体播放理解引擎）
// 零完整视频下载：优先捕获字幕轨/B站官方字幕与章节，兜底仅记录已播音频环形缓存，路由切换立即清缓存防串台
(function () {
  "use strict";
  if (window.__GlicMediaUnderstanding) return;

  const MAX_AUDIO_CHUNKS = 48; // 15s * 48 = 最多保留最近 12 分钟已播音频，防爆内存
  const AUDIO_SLICE_MS = 15000;

  let state = createEmptyState();
  let mediaRecorder = null;
  let recordedEl = null;
  let lastVersionTimeBucket = -1;
  let biliFallbackFetchedForId = "";

  function createEmptyState() {
    return {
      videoKey: computeVideoKey(location.href),
      url: location.href,
      title: (document.title || "").trim(),
      hasMedia: false,
      currentTime: 0,
      duration: 0,
      isPlaying: false,
      mediaVersion: 0,
      chapters: [], // [{ timeSec, label }]
      subtitlesMap: new Map(), // key -> { timeSec, text }
      audioChunks: [], // Blob[]
      audioMime: "audio/webm",
      audioStatus: "idle" // idle | recording | unsupported_or_drm
    };
  }

  function clean(s) {
    return (s || "").replace(/\s+/g, " ").trim();
  }

  function fmtTime(sec) {
    if (!isFinite(sec) || sec < 0) return "00:00";
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function computeVideoKey(rawUrl) {
    try {
      const u = new URL(rawUrl);
      const host = u.hostname.toLowerCase();
      if (host.includes("bilibili.com") && u.pathname.startsWith("/video/")) {
        const p = u.searchParams.get("p") || "1";
        return `bili:${u.pathname.replace(/\/$/, "")}?p=${p}`;
      }
      if (host.includes("youtube.com") || host === "youtu.be") {
        const v = host === "youtu.be" ? u.pathname.slice(1) : (u.searchParams.get("v") || u.pathname);
        return `yt:${v}`;
      }
      return `${u.origin}${u.pathname}`;
    } catch (_) {
      return rawUrl || "";
    }
  }

  function stopAudioRecorder() {
    if (mediaRecorder) {
      try {
        if (mediaRecorder.state !== "inactive") mediaRecorder.stop();
      } catch (_) {}
      mediaRecorder = null;
    }
    recordedEl = null;
  }

  function resetForNewRoute(newUrl) {
    const newKey = computeVideoKey(newUrl);
    if (newKey === state.videoKey) return;
    stopAudioRecorder();
    state = createEmptyState();
    state.videoKey = newKey;
    state.url = newUrl;
    lastVersionTimeBucket = -1;
    biliFallbackFetchedForId = "";
  }

  function addSubtitleEntry(timeSec, text) {
    const t = clean(text);
    if (!t) return;
    const key = `${Math.floor(timeSec || 0)}_${t.slice(0, 24)}`;
    if (!state.subtitlesMap.has(key)) {
      state.subtitlesMap.set(key, { timeSec: Number(timeSec) || 0, text: t });
      state.mediaVersion += 1;
    }
  }

  // 解析 VTT / SRT 文本为带时间轴字幕
  function parseVttOrSrt(rawText) {
    if (!rawText) return;
    const lines = rawText.replace(/\r/g, "").split("\n");
    let curSec = 0;
    const timeRe = /(\d{1,2}:)?(\d{2}):(\d{2})[.,]\d{3}\s*-->/;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      const m = line.match(timeRe);
      if (m) {
        const h = m[1] ? Number(m[1].replace(":", "")) : 0;
        const min = Number(m[2]);
        const sec = Number(m[3]);
        curSec = h * 3600 + min * 60 + sec;
      } else if (line && !/^\d+$/.test(line) && !line.startsWith("WEBVTT") && !line.startsWith("NOTE")) {
        addSubtitleEntry(curSec, line.replace(/<[^>]+>/g, ""));
      }
    }
  }

  // 解析 B 站字幕 JSON
  function parseBiliSubtitleJson(jsonObj) {
    if (!jsonObj || !Array.isArray(jsonObj.body)) return;
    for (let i = 0; i < jsonObj.body.length; i++) {
      const item = jsonObj.body[i];
      if (item && item.content) {
        addSubtitleEntry(item.from || 0, item.content);
      }
    }
  }

  // 解析 B 站 x/player/wbi/v2 响应：提取章节 view_points 与官方字幕列表
  async function handleBiliPlayerPayload(payload) {
    try {
      const data = payload && payload.data ? payload.data : null;
      if (!data) return;

      // 1. 提取章节 view_points
      if (Array.isArray(data.view_points) && data.view_points.length > 0) {
        const list = [];
        for (let i = 0; i < data.view_points.length; i++) {
          const vp = data.view_points[i];
          if (vp && vp.content) {
            list.push({ timeSec: Number(vp.from) || 0, label: clean(vp.content) });
          }
        }
        if (list.length > 0) {
          state.chapters = list;
          state.mediaVersion += 1;
        }
      }

      // 2. 提取官方字幕列表并拉取中文/首条字幕 JSON
      const subs = data.subtitle && Array.isArray(data.subtitle.subtitles) ? data.subtitle.subtitles : [];
      if (subs.length > 0 && state.subtitlesMap.size === 0) {
        const picked = subs.find((x) => x.lan && String(x.lan).includes("zh")) || subs[0];
        if (picked && picked.subtitle_url) {
          const sUrl = picked.subtitle_url.startsWith("//")
            ? `https:${picked.subtitle_url}`
            : picked.subtitle_url;
          const resp = await fetch(sUrl);
          const sJson = await resp.json();
          parseBiliSubtitleJson(sJson);
        }
      }
    } catch (_) {}
  }

  // 若进入 B 站视频页时已错过了播放器初次请求，在播放时惰性补拉一次 x/player/wbi/v2
  async function lazyFetchBiliPlayerInfo() {
    if (!location.hostname.toLowerCase().includes("bilibili.com")) return;
    if (state.subtitlesMap.size > 0 && state.chapters.length > 0) return;
    if (biliFallbackFetchedForId === state.videoKey) return;
    biliFallbackFetchedForId = state.videoKey;

    try {
      const st = window.__INITIAL_STATE__;
      if (!st || !st.videoData) return;
      const bvid = st.videoData.bvid;
      let cid = st.videoData.cid;
      if (Array.isArray(st.videoData.pages) && st.videoData.pages.length > 0) {
        const idx = Math.max(0, (st.p || 1) - 1);
        if (st.videoData.pages[idx] && st.videoData.pages[idx].cid) {
          cid = st.videoData.pages[idx].cid;
        }
      }
      if (!bvid || !cid) return;
      const resp = await fetch(
        `https://api.bilibili.com/x/player/wbi/v2?bvid=${encodeURIComponent(bvid)}&cid=${encodeURIComponent(cid)}`,
        { credentials: "include" }
      );
      const json = await resp.json();
      await handleBiliPlayerPayload(json);
    } catch (_) {}
  }

  // 轻量拦截 fetch / XHR 捕获 B 站 x/player/wbi/v2 与通用字幕请求
  function installNetworkHooks() {
    const handleResponseText = (url, text) => {
      if (!url || !text) return;
      const low = String(url).toLowerCase();
      try {
        if (low.includes("x/player/wbi/v2") || low.includes("x/player/v2")) {
          handleBiliPlayerPayload(JSON.parse(text));
        } else if (low.includes("aisubtitle.hdslb.com") || low.includes("/bfs/subtitle/")) {
          parseBiliSubtitleJson(JSON.parse(text));
        } else if (/\.(vtt|srt)(\?|$)/.test(low)) {
          parseVttOrSrt(text);
        }
      } catch (_) {}
    };

    const origFetch = window.fetch;
    if (typeof origFetch === "function") {
      window.fetch = function (input) {
        const reqUrl = typeof input === "string" ? input : (input && input.url) || "";
        return origFetch.apply(this, arguments).then((resp) => {
          const low = String(reqUrl).toLowerCase();
          if (
            resp &&
            resp.clone &&
            (low.includes("x/player/wbi/v2") ||
              low.includes("x/player/v2") ||
              low.includes("aisubtitle.hdslb.com") ||
              low.includes("/bfs/subtitle/") ||
              /\.(vtt|srt)(\?|$)/.test(low))
          ) {
            resp.clone().text().then((txt) => handleResponseText(reqUrl, txt)).catch(() => {});
          }
          return resp;
        });
      };
    }

    const origOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url) {
      this.__glicReqUrl = url;
      return origOpen.apply(this, arguments);
    };
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function () {
      this.addEventListener("load", function () {
        if (typeof this.responseText === "string" && this.__glicReqUrl) {
          handleResponseText(this.__glicReqUrl, this.responseText);
        }
      });
      return origSend.apply(this, arguments);
    };
  }

  // 兜底源：无字幕且正在播放时，尝试低码率环形录制已播音频片段（DRM/跨域受限时优雅降级）
  function tryStartPlayedAudioRingCapture(mediaEl) {
    if (!mediaEl || state.subtitlesMap.size > 0) return;
    if (recordedEl === mediaEl && mediaRecorder && mediaRecorder.state === "recording") return;
    if (state.audioStatus === "unsupported_or_drm") return;

    try {
      // 检测 DRM 加密媒体，直接优雅降级不卡死
      if (mediaEl.mediaKeys) {
        state.audioStatus = "unsupported_or_drm";
        return;
      }
      if (typeof MediaRecorder === "undefined") {
        state.audioStatus = "unsupported_or_drm";
        return;
      }
      const captureFn = mediaEl.captureStream || mediaEl.mozCaptureStream;
      if (typeof captureFn !== "function") {
        state.audioStatus = "unsupported_or_drm";
        return;
      }
      const stream = captureFn.call(mediaEl);
      const audioTracks = stream && stream.getAudioTracks ? stream.getAudioTracks() : [];
      if (!audioTracks || audioTracks.length === 0) {
        state.audioStatus = "unsupported_or_drm";
        return;
      }
      const audioOnlyStream = new MediaStream(audioTracks);
      const preferredMime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : (MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "");
      if (!preferredMime) {
        state.audioStatus = "unsupported_or_drm";
        return;
      }

      stopAudioRecorder();
      state.audioMime = preferredMime;
      mediaRecorder = new MediaRecorder(audioOnlyStream, {
        mimeType: preferredMime,
        audioBitsPerSecond: 24000
      });
      recordedEl = mediaEl;
      state.audioStatus = "recording";

      mediaRecorder.ondataavailable = (ev) => {
        if (ev && ev.data && ev.data.size > 0) {
          state.audioChunks.push(ev.data);
          if (state.audioChunks.length > MAX_AUDIO_CHUNKS) {
            state.audioChunks.shift();
          }
          state.mediaVersion += 1;
        }
      };
      mediaRecorder.onerror = () => {
        stopAudioRecorder();
        state.audioStatus = "unsupported_or_drm";
      };
      mediaRecorder.start(AUDIO_SLICE_MS);
    } catch (_) {
      stopAudioRecorder();
      state.audioStatus = "unsupported_or_drm";
    }
  }

  function bindMediaElement(el) {
    if (!el || el.__glicBound) return;
    el.__glicBound = true;

    const syncTracks = () => {
      try {
        if (!el.textTracks) return;
        for (let i = 0; i < el.textTracks.length; i++) {
          const track = el.textTracks[i];
          if (!track.__glicBound) {
            track.__glicBound = true;
            track.addEventListener("cuechange", () => {
              const active = track.activeCues;
              if (active) {
                for (let j = 0; j < active.length; j++) {
                  if (active[j] && active[j].text) {
                    addSubtitleEntry(active[j].startTime || el.currentTime, active[j].text);
                  }
                }
              }
            });
          }
          if (track.cues && track.cues.length > 0) {
            for (let k = 0; k < track.cues.length && k < 500; k++) {
              if (track.cues[k] && track.cues[k].text) {
                addSubtitleEntry(track.cues[k].startTime || 0, track.cues[k].text);
              }
            }
          }
        }
      } catch (_) {}
    };

    const syncProgress = () => {
      resetForNewRoute(location.href);
      state.hasMedia = true;
      state.title = clean(document.title);
      state.currentTime = isFinite(el.currentTime) ? el.currentTime : 0;
      state.duration = isFinite(el.duration) ? el.duration : 0;
      state.isPlaying = !el.paused && !el.ended;

      // 每新播放 15 秒递增一次版本号，便于连续追问时增量同步新内容
      const bucket = Math.floor(state.currentTime / 15);
      if (state.isPlaying && bucket !== lastVersionTimeBucket) {
        lastVersionTimeBucket = bucket;
        state.mediaVersion += 1;
      }

      if (state.isPlaying) {
        syncTracks();
        lazyFetchBiliPlayerInfo();
        if (state.subtitlesMap.size === 0) {
          tryStartPlayedAudioRingCapture(el);
        } else {
          // 一旦成功拿到字幕，立即停掉兜底音频录制节省资源
          stopAudioRecorder();
        }
      }
    };

    el.addEventListener("loadedmetadata", () => {
      syncTracks();
      syncProgress();
    });
    el.addEventListener("play", syncProgress);
    el.addEventListener("pause", () => {
      state.isPlaying = false;
      stopAudioRecorder();
    });
    el.addEventListener("timeupdate", syncProgress);
    syncTracks();
  }

  function scanMediaElements() {
    resetForNewRoute(location.href);
    const list = document.querySelectorAll("video, audio");
    for (let i = 0; i < list.length; i++) {
      bindMediaElement(list[i]);
    }
  }

  // SPA 路由监听防串台
  function hookSpaRouting() {
    const origPush = history.pushState;
    history.pushState = function () {
      const r = origPush.apply(this, arguments);
      setTimeout(() => {
        resetForNewRoute(location.href);
        scanMediaElements();
      }, 150);
      return r;
    };
    const origReplace = history.replaceState;
    history.replaceState = function () {
      const r = origReplace.apply(this, arguments);
      setTimeout(() => {
        resetForNewRoute(location.href);
        scanMediaElements();
      }, 150);
      return r;
    };
    window.addEventListener("popstate", () => {
      setTimeout(() => {
        resetForNewRoute(location.href);
        scanMediaElements();
      }, 150);
    });
  }

  function blobToBase64(blob) {
    return new Promise((resolve) => {
      try {
        const reader = new FileReader();
        reader.onloadend = () => {
          const res = typeof reader.result === "string" ? reader.result : "";
          const idx = res.indexOf(",");
          resolve(idx >= 0 ? res.slice(idx + 1) : "");
        };
        reader.onerror = () => resolve("");
        reader.readAsDataURL(blob);
      } catch (_) {
        resolve("");
      }
    });
  }

  function getLightStatus() {
    resetForNewRoute(location.href);
    const v = document.querySelector("video, audio");
    if (v) {
      bindMediaElement(v);
      state.hasMedia = true;
      state.currentTime = isFinite(v.currentTime) ? v.currentTime : state.currentTime;
      state.duration = isFinite(v.duration) ? v.duration : state.duration;
    }
    return {
      videoKey: state.videoKey,
      url: location.href,
      title: clean(document.title),
      hasMedia: state.hasMedia,
      mediaVersion: state.mediaVersion,
      hasSubtitles: state.subtitlesMap.size > 0,
      hasAudioBuffer: state.audioChunks.length > 0
    };
  }

  async function buildCombinedPackageAsync(callbackId) {
    resetForNewRoute(location.href);
    scanMediaElements();
    await lazyFetchBiliPlayerInfo();

    // 1. 实时调用模块 1 Page Content Agent 抓取结构化页面语义快照
    const pageSnap =
      window.__GlicPageContentAgent && typeof window.__GlicPageContentAgent.captureSnapshot === "function"
        ? window.__GlicPageContentAgent.captureSnapshot()
        : { title: clean(document.title), url: location.href, markdown: `# ${clean(document.title)}\nURL: ${location.href}` };

    // 2. 合并模块 2 媒体状态、章节与时间轴字幕
    const mediaLines = [];
    if (state.hasMedia || state.chapters.length > 0 || state.subtitlesMap.size > 0) {
      mediaLines.push("\n## 媒体播放理解上下文（Media Understanding）");
      if (state.duration > 0) {
        mediaLines.push(`- **当前播放进度**：[${fmtTime(state.currentTime)}] / [${fmtTime(state.duration)}]`);
      }
      if (state.chapters.length > 0) {
        mediaLines.push("\n### 视频章节目录");
        for (const ch of state.chapters) {
          mediaLines.push(`- [${fmtTime(ch.timeSec)}] ${ch.label}`);
        }
      }
      if (state.subtitlesMap.size > 0) {
        mediaLines.push("\n### 已捕获时间轴字幕");
        const sorted = Array.from(state.subtitlesMap.values()).sort((a, b) => a.timeSec - b.timeSec);
        let len = 0;
        for (const item of sorted) {
          const line = `[${fmtTime(item.timeSec)}] ${item.text}`;
          if (len + line.length > 16000) break;
          mediaLines.push(line);
          len += line.length + 1;
        }
      }
    }

    // 3. 若无字幕但有已播音频环形缓存，导出音频 Base64（限制在 3MB 内防止传图/传音频卡顿）
    let audioBase64 = "";
    if (state.subtitlesMap.size === 0 && state.audioChunks.length > 0) {
      try {
        const merged = new Blob(state.audioChunks, { type: state.audioMime });
        if (merged.size > 2048 && merged.size <= 3 * 1024 * 1024) {
          audioBase64 = await blobToBase64(merged);
        }
      } catch (_) {}
    }

    const result = {
      videoKey: state.videoKey,
      url: pageSnap.url || location.href,
      title: pageSnap.title || clean(document.title),
      mediaVersion: state.mediaVersion,
      hasMedia: state.hasMedia,
      hasSubtitles: state.subtitlesMap.size > 0,
      markdown: pageSnap.markdown + (mediaLines.length > 0 ? "\n" + mediaLines.join("\n") : ""),
      audioBase64: audioBase64,
      audioMime: state.audioMime
    };

    if (window.AndroidGlicBridge && typeof window.AndroidGlicBridge.onCaptureReady === "function") {
      window.AndroidGlicBridge.onCaptureReady(callbackId, JSON.stringify(result));
    }
  }

  installNetworkHooks();
  hookSpaRouting();
  scanMediaElements();
  setInterval(scanMediaElements, 2500);

  window.__GlicMediaUnderstanding = {
    getLightStatus: getLightStatus,
    buildCombinedPackageAsync: buildCombinedPackageAsync
  };
})();
