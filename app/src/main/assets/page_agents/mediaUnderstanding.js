// 模块 2：媒体播放理解与双向控制引擎（Media Understanding + Seek Controller）
// 1. 彻底移除文件打包/音频录制，仅保留纯文本字幕、章节与播放进度追踪；
// 2. 字幕超长时自动以当前播放进度为中心优先采样，避免长课程截断遗漏当前片段；
// 3. 提供 seekTo(seconds) 双向控制接口，支持 Shadow DOM / 同源 iframe / B站播放器精准跳转并播放。
(function () {
  "use strict";
  if (window.__GlicMediaUnderstanding && window.__GlicMediaUnderstanding.__v12) return;

  let state = createEmptyState();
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
      subtitlesMap: new Map() // key -> { timeSec, text }
    };
  }

  function clean(s) {
    return (s || "").replace(/\s+/g, " ").trim();
  }

  function fmtTime(sec) {
    if (!isFinite(sec) || sec < 0) return "00:00";
    const total = Math.floor(sec);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) {
      return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    }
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

  function resetForNewRoute(newUrl) {
    const newKey = computeVideoKey(newUrl);
    if (newKey === state.videoKey) return;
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

  function parseBiliSubtitleJson(jsonObj) {
    if (!jsonObj || !Array.isArray(jsonObj.body)) return;
    for (let i = 0; i < jsonObj.body.length; i++) {
      const item = jsonObj.body[i];
      if (item && item.content) {
        addSubtitleEntry(item.from || 0, item.content);
      }
    }
  }

  async function handleBiliPlayerPayload(payload) {
    try {
      const data = payload && payload.data ? payload.data : null;
      if (!data) return;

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

  function installNetworkHooks() {
    if (window.__glicMediaNetHooked) return;
    window.__glicMediaNetHooked = true;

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

  // 递归查找页面（含开放 Shadow DOM 与同源 iframe）中的所有 video / audio 元素
  function collectAllMediaElements() {
    const found = [];
    const visited = new Set();

    function walkRoot(root) {
      if (!root || visited.has(root)) return;
      visited.add(root);
      try {
        const media = root.querySelectorAll ? root.querySelectorAll("video, audio") : [];
        for (let i = 0; i < media.length; i++) {
          found.push(media[i]);
        }
        const allEls = root.querySelectorAll ? root.querySelectorAll("*") : [];
        for (let i = 0; i < allEls.length; i++) {
          const el = allEls[i];
          if (el.shadowRoot) {
            walkRoot(el.shadowRoot);
          }
          if (el.tagName === "IFRAME") {
            try {
              if (el.contentDocument) walkRoot(el.contentDocument);
            } catch (_) {}
          }
        }
      } catch (_) {}
    }

    walkRoot(document);
    return found;
  }

  // 挑选当前最可能的主播放器（优先有有效时长、面积最大的可见 video）
  function pickPrimaryMediaElement() {
    const list = collectAllMediaElements();
    if (list.length === 0) return null;
    let best = list[0];
    let bestScore = -1;

    for (let i = 0; i < list.length; i++) {
      const el = list[i];
      let score = 0;
      if (el.tagName === "VIDEO") score += 100;
      if (isFinite(el.duration) && el.duration > 0) score += 200;
      if (!el.paused && !el.ended) score += 150;
      try {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          score += Math.min(500, Math.floor((r.width * r.height) / 1000));
        }
      } catch (_) {}
      if (score > bestScore) {
        bestScore = score;
        best = el;
      }
    }
    return best;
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
            for (let k = 0; k < track.cues.length && k < 800; k++) {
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

      const bucket = Math.floor(state.currentTime / 15);
      if (state.isPlaying && bucket !== lastVersionTimeBucket) {
        lastVersionTimeBucket = bucket;
        state.mediaVersion += 1;
      }

      if (state.isPlaying) {
        syncTracks();
        lazyFetchBiliPlayerInfo();
      }
    };

    el.addEventListener("loadedmetadata", () => {
      syncTracks();
      syncProgress();
    });
    el.addEventListener("play", syncProgress);
    el.addEventListener("pause", () => {
      state.isPlaying = false;
    });
    el.addEventListener("timeupdate", syncProgress);
    syncTracks();
  }

  function scanMediaElements() {
    resetForNewRoute(location.href);
    const list = collectAllMediaElements();
    for (let i = 0; i < list.length; i++) {
      bindMediaElement(list[i]);
    }
  }

  function hookSpaRouting() {
    if (window.__glicSpaHooked) return;
    window.__glicSpaHooked = true;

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

  // 双向控制核心：跳转到指定秒数并自动播放
  function seekTo(seconds) {
    const rawSec = Number(seconds);
    if (!isFinite(rawSec) || rawSec < 0) {
      return { ok: false, reason: "invalid_time" };
    }
    const el = pickPrimaryMediaElement();
    if (!el) {
      return { ok: false, reason: "no_media" };
    }

    let target = rawSec;
    if (isFinite(el.duration) && el.duration > 0) {
      target = Math.max(0, Math.min(target, Math.max(0, el.duration - 0.5)));
    }

    try {
      // 优先同步 B 站播放器实例（如存在）
      if (window.player && typeof window.player.seek === "function") {
        try {
          window.player.seek(target);
        } catch (_) {}
      }
      el.currentTime = target;
      const playPromise = el.play();
      if (playPromise && typeof playPromise.catch === "function") {
        playPromise.catch(() => {});
      }
      state.currentTime = target;
      state.hasMedia = true;
      return { ok: true, seconds: target, formatted: fmtTime(target) };
    } catch (e) {
      return { ok: false, reason: String(e) };
    }
  }

  // 智能字幕裁剪：总长不超预算则全量输出；超长时优先保留当前播放点前后窗口 + 其余均匀抽样
  function formatSubtitlesWithinBudget(maxChars) {
    const sorted = Array.from(state.subtitlesMap.values()).sort((a, b) => a.timeSec - b.timeSec);
    if (sorted.length === 0) return [];

    const allLines = sorted.map((item) => `[${fmtTime(item.timeSec)}] ${item.text}`);
    const totalLen = allLines.reduce((acc, l) => acc + l.length + 1, 0);
    if (totalLen <= maxChars) return allLines;

    const cur = state.currentTime || 0;
    const windowStart = Math.max(0, cur - 600); // 当前时间前 10 分钟
    const windowEnd = cur + 420; // 当前时间后 7 分钟
    const picked = [];
    let used = 0;

    // 1. 先保证当前播放时间窗口内的完整字幕
    const inWindowIdx = new Set();
    for (let i = 0; i < sorted.length; i++) {
      if (sorted[i].timeSec >= windowStart && sorted[i].timeSec <= windowEnd) {
        inWindowIdx.add(i);
      }
    }

    const windowBudget = Math.floor(maxChars * 0.72);
    const selectedIndices = new Set();
    for (const idx of inWindowIdx) {
      const l = allLines[idx];
      if (used + l.length + 1 > windowBudget) break;
      selectedIndices.add(idx);
      used += l.length + 1;
    }

    // 2. 剩余预算均匀抽样窗口外的字幕作为全局大纲
    const outsideIndices = [];
    for (let i = 0; i < sorted.length; i++) {
      if (!selectedIndices.has(i)) outsideIndices.push(i);
    }
    if (outsideIndices.length > 0 && used < maxChars - 200) {
      const step = Math.max(1, Math.ceil(outsideIndices.length / 80));
      for (let k = 0; k < outsideIndices.length; k += step) {
        const idx = outsideIndices[k];
        const l = allLines[idx];
        if (used + l.length + 1 > maxChars) break;
        selectedIndices.add(idx);
        used += l.length + 1;
      }
    }

    const finalIndices = Array.from(selectedIndices).sort((a, b) => a - b);
    for (let i = 0; i < finalIndices.length; i++) {
      picked.push(allLines[finalIndices[i]]);
    }
    return picked;
  }

  function getLightStatus() {
    resetForNewRoute(location.href);
    const v = pickPrimaryMediaElement();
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
      currentTimeSec: Math.floor(state.currentTime || 0),
      durationSec: Math.floor(state.duration || 0),
      currentTimeFmt: fmtTime(state.currentTime || 0),
      durationFmt: fmtTime(state.duration || 0),
      subtitleCount: state.subtitlesMap.size,
      chapterCount: state.chapters.length,
      mediaVersion: state.mediaVersion
    };
  }

  async function buildCombinedPackageAsync(callbackId) {
    resetForNewRoute(location.href);
    scanMediaElements();
    await lazyFetchBiliPlayerInfo();

    const v = pickPrimaryMediaElement();
    if (v) {
      state.hasMedia = true;
      state.currentTime = isFinite(v.currentTime) ? v.currentTime : state.currentTime;
      state.duration = isFinite(v.duration) ? v.duration : state.duration;
    }

    // 1. 实时调用模块 1 Page Content Agent 抓取结构化页面语义快照
    const pageSnap =
      window.__GlicPageContentAgent && typeof window.__GlicPageContentAgent.captureSnapshot === "function"
        ? window.__GlicPageContentAgent.captureSnapshot()
        : {
            title: clean(document.title),
            url: location.href,
            markdown: `# ${clean(document.title)}\nURL: ${location.href}`
          };

    const hasSubtitles = state.subtitlesMap.size > 0;
    const pageBudget = hasSubtitles ? 8000 : 16000;
    const trimmedPageMd = (pageSnap.markdown || "").slice(0, pageBudget);

    // 2. 合并模块 2 媒体状态、章节与时间轴字幕
    const mediaLines = [];
    if (state.hasMedia || state.chapters.length > 0 || hasSubtitles) {
      mediaLines.push("\n## 当前媒体与视频播放状态");
      if (state.duration > 0) {
        mediaLines.push(`- 当前播放进度：[${fmtTime(state.currentTime)}] / [${fmtTime(state.duration)}]`);
      } else if (state.hasMedia) {
        mediaLines.push(`- 当前播放进度：[${fmtTime(state.currentTime)}]`);
      }
      if (state.chapters.length > 0) {
        mediaLines.push("\n### 视频章节目录");
        for (const ch of state.chapters) {
          mediaLines.push(`- [${fmtTime(ch.timeSec)}] ${ch.label}`);
        }
      }
      if (hasSubtitles) {
        mediaLines.push("\n### 视频时间轴字幕");
        const subLines = formatSubtitlesWithinBudget(14000);
        for (const l of subLines) {
          mediaLines.push(l);
        }
      }
    }

    const result = {
      videoKey: state.videoKey,
      url: pageSnap.url || location.href,
      title: pageSnap.title || clean(document.title),
      hasMedia: state.hasMedia,
      currentTimeSec: Math.floor(state.currentTime || 0),
      durationSec: Math.floor(state.duration || 0),
      currentTimeFmt: fmtTime(state.currentTime || 0),
      durationFmt: fmtTime(state.duration || 0),
      subtitleCount: state.subtitlesMap.size,
      chapterCount: state.chapters.length,
      mediaVersion: state.mediaVersion,
      markdown: trimmedPageMd + (mediaLines.length > 0 ? "\n" + mediaLines.join("\n") : "")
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
    __v12: true,
    getLightStatus: getLightStatus,
    buildCombinedPackageAsync: buildCombinedPackageAsync,
    seekTo: seekTo
  };
})();
