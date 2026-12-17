// 模块 2：媒体播放理解与双向控制引擎（v13 增强版）
// 1. 支持 B 站完整 WBI 签名（w_rid + wts）主动拉取 AI/CC 字幕与章节 view_points（无需先点播放也能提取）；
// 2. 提取 window.__INITIAL_STATE__.videoData 完整展开简介、分P/合集信息与标签；
// 3. 无软字幕视频（如内嵌硬字幕番剧/课程）自动回退拉取带精确秒数的弹幕时间轴线索 [MM:SS]；
// 4. 提供 seekTo(seconds) 双向跳转控制（兼容 Shadow DOM / 同源 iframe / B 站播放器）。
(function () {
  "use strict";
  if (window.__GlicMediaUnderstanding && window.__GlicMediaUnderstanding.__v13) return;

  let state = createEmptyState();
  let lastVersionTimeBucket = -1;
  let biliFallbackFetchedForId = "";
  let cachedWbiMixinKey = "";

  const WBI_MIXIN_KEY_ENC_TAB = [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
    27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
    37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
    22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52
  ];

  // 轻量纯 JS MD5（仅用于 B 站标准 WBI 参数签名）
  function md5(str) {
    function rotl(x, n) {
      return (x << n) | (x >>> (32 - n));
    }
    function add(x, y) {
      const lsw = (x & 0xffff) + (y & 0xffff);
      const msw = (x >> 16) + (y >> 16) + (lsw >> 16);
      return (msw << 16) | (lsw & 0xffff);
    }
    function cmn(q, a, b, x, s, t) {
      return add(rotl(add(add(a, q), add(x, t)), s), b);
    }
    function ff(a, b, c, d, x, s, t) {
      return cmn((b & c) | (~b & d), a, b, x, s, t);
    }
    function gg(a, b, c, d, x, s, t) {
      return cmn((b & d) | (c & ~d), a, b, x, s, t);
    }
    function hh(a, b, c, d, x, s, t) {
      return cmn(b ^ c ^ d, a, b, x, s, t);
    }
    function ii(a, b, c, d, x, s, t) {
      return cmn(c ^ (b | ~d), a, b, x, s, t);
    }
    const utf8 = unescape(encodeURIComponent(str));
    const n = utf8.length;
    const words = [];
    for (let i = 0; i < n; i++) {
      words[i >> 2] |= (utf8.charCodeAt(i) & 0xff) << ((i % 4) * 8);
    }
    words[n >> 2] |= 0x80 << ((n % 4) * 8);
    words[(((n + 8) >>> 6) << 4) + 14] = n * 8;

    let a = 1732584193;
    let b = -271733879;
    let c = -1732584194;
    let d = 271733878;

    for (let i = 0; i < words.length; i += 16) {
      const oa = a, ob = b, oc = c, od = d;
      const w = (k) => words[i + k] | 0;
      a = ff(a, b, c, d, w(0), 7, -680876936);
      d = ff(d, a, b, c, w(1), 12, -389564586);
      c = ff(c, d, a, b, w(2), 17, 606105819);
      b = ff(b, c, d, a, w(3), 22, -1044525330);
      a = ff(a, b, c, d, w(4), 7, -176418897);
      d = ff(d, a, b, c, w(5), 12, 1200080426);
      c = ff(c, d, a, b, w(6), 17, -1473231341);
      b = ff(b, c, d, a, w(7), 22, -45705983);
      a = ff(a, b, c, d, w(8), 7, 1770035416);
      d = ff(d, a, b, c, w(9), 12, -1958414417);
      c = ff(c, d, a, b, w(10), 17, -42063);
      b = ff(b, c, d, a, w(11), 22, -1990404162);
      a = ff(a, b, c, d, w(12), 7, 1804603682);
      d = ff(d, a, b, c, w(13), 12, -40341101);
      c = ff(c, d, a, b, w(14), 17, -1502002290);
      b = ff(b, c, d, a, w(15), 22, 1236535329);

      a = gg(a, b, c, d, w(1), 5, -165796510);
      d = gg(d, a, b, c, w(6), 9, -1069501632);
      c = gg(c, d, a, b, w(11), 14, 643717713);
      b = gg(b, c, d, a, w(0), 20, -373897302);
      a = gg(a, b, c, d, w(5), 5, -701558691);
      d = gg(d, a, b, c, w(10), 9, 38016083);
      c = gg(c, d, a, b, w(15), 14, -660478335);
      b = gg(b, c, d, a, w(4), 20, -405537848);
      a = gg(a, b, c, d, w(9), 5, 568446438);
      d = gg(d, a, b, c, w(14), 9, -1019803690);
      c = gg(c, d, a, b, w(3), 14, -187363961);
      b = gg(b, c, d, a, w(8), 20, 1163531501);
      a = gg(a, b, c, d, w(13), 5, -1444681467);
      d = gg(d, a, b, c, w(2), 9, -51403784);
      c = gg(c, d, a, b, w(7), 14, 1735328473);
      b = gg(b, c, d, a, w(12), 20, -1926607734);

      a = hh(a, b, c, d, w(5), 4, -378558);
      d = hh(d, a, b, c, w(8), 11, -2022574463);
      c = hh(c, d, a, b, w(11), 16, 1839030562);
      b = hh(b, c, d, a, w(14), 23, -35309556);
      a = hh(a, b, c, d, w(1), 4, -1530992060);
      d = hh(d, a, b, c, w(4), 11, 1272893353);
      c = hh(c, d, a, b, w(7), 16, -155497632);
      b = hh(b, c, d, a, w(10), 23, -1094730640);
      a = hh(a, b, c, d, w(13), 4, 681279174);
      d = hh(d, a, b, c, w(0), 11, -358537222);
      c = hh(c, d, a, b, w(3), 16, -722521979);
      b = hh(b, c, d, a, w(6), 23, 76029189);
      a = hh(a, b, c, d, w(9), 4, -640364487);
      d = hh(d, a, b, c, w(12), 11, -421815835);
      c = hh(c, d, a, b, w(15), 16, 530742520);
      b = hh(b, c, d, a, w(2), 23, -995338651);

      a = ii(a, b, c, d, w(0), 6, -198630844);
      d = ii(d, a, b, c, w(7), 10, 1126891415);
      c = ii(c, d, a, b, w(14), 15, -1416354905);
      b = ii(b, c, d, a, w(5), 21, -57434055);
      a = ii(a, b, c, d, w(12), 6, 1700485571);
      d = ii(d, a, b, c, w(3), 10, -1894986606);
      c = ii(c, d, a, b, w(10), 15, -1051523);
      b = ii(b, c, d, a, w(1), 21, -2054922799);
      a = ii(a, b, c, d, w(8), 6, 1873313359);
      d = ii(d, a, b, c, w(15), 10, -30611744);
      c = ii(c, d, a, b, w(6), 15, -1560198380);
      b = ii(b, c, d, a, w(13), 21, 1309151649);
      a = ii(a, b, c, d, w(4), 6, -145523070);
      d = ii(d, a, b, c, w(11), 10, -1120210379);
      c = ii(c, d, a, b, w(2), 15, 718787259);
      b = ii(b, c, d, a, w(9), 21, -343485551);

      a = add(a, oa);
      b = add(b, ob);
      c = add(c, oc);
      d = add(d, od);
    }

    const hex = "0123456789abcdef";
    let out = "";
    for (const v of [a, b, c, d]) {
      for (let j = 0; j < 4; j++) {
        const byte = (v >>> (j * 8)) & 0xff;
        out += hex[(byte >>> 4) & 0x0f] + hex[byte & 0x0f];
      }
    }
    return out;
  }

  function extractKeyFromUrl(u) {
    if (!u) return "";
    const sub = u.slice(u.lastIndexOf("/") + 1);
    const dot = sub.indexOf(".");
    return dot >= 0 ? sub.slice(0, dot) : sub;
  }

  function computeMixinKey(raw) {
    if (!raw || raw.length < 32) return "";
    let s = "";
    for (let i = 0; i < WBI_MIXIN_KEY_ENC_TAB.length; i++) {
      s += raw[WBI_MIXIN_KEY_ENC_TAB[i]] || "";
    }
    return s.slice(0, 32);
  }

  async function getBiliWbiMixinKey() {
    if (cachedWbiMixinKey) return cachedWbiMixinKey;
    try {
      const stored = localStorage.getItem("wbi_img_urls") || "";
      if (stored && stored.includes("-")) {
        const parts = stored.split("-");
        const k = computeMixinKey(extractKeyFromUrl(parts[0]) + extractKeyFromUrl(parts[1]));
        if (k) {
          cachedWbiMixinKey = k;
          return k;
        }
      }
      const imgUrl = localStorage.getItem("wbi_img_url") || "";
      const subUrl = localStorage.getItem("wbi_sub_url") || "";
      if (imgUrl && subUrl) {
        const k = computeMixinKey(extractKeyFromUrl(imgUrl) + extractKeyFromUrl(subUrl));
        if (k) {
          cachedWbiMixinKey = k;
          return k;
        }
      }
    } catch (_) {}

    try {
      const resp = await fetch("https://api.bilibili.com/x/web-interface/nav", { credentials: "include" });
      const json = await resp.json();
      const wbi = json && json.data && json.data.wbi_img;
      if (wbi && wbi.img_url && wbi.sub_url) {
        const k = computeMixinKey(extractKeyFromUrl(wbi.img_url) + extractKeyFromUrl(wbi.sub_url));
        if (k) {
          cachedWbiMixinKey = k;
          return k;
        }
      }
    } catch (_) {}
    return "";
  }

  function signWbiParams(paramsObj, mixinKey) {
    const wts = Math.floor(Date.now() / 1000);
    const all = Object.assign({}, paramsObj, { wts });
    const query = Object.keys(all)
      .sort()
      .map((k) => {
        const val = String(all[k]).replace(/[!'()*]/g, "");
        return `${encodeURIComponent(k)}=${encodeURIComponent(val)}`;
      })
      .join("&");
    if (!mixinKey) return query;
    const wRid = md5(query + mixinKey);
    return `${query}&w_rid=${wRid}`;
  }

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
      danmakuCues: [] // [{ timeSec, text }] 无字幕时的弹幕时间轴兜底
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

  function resolveBiliIds() {
    let bvid = "";
    let cid = "";
    try {
      const m = location.pathname.match(/\/video\/(BV[0-9A-Za-z]+)/);
      if (m) bvid = m[1];
      const st = window.__INITIAL_STATE__;
      if (st && st.videoData) {
        bvid = st.videoData.bvid || bvid;
        cid = st.videoData.cid || "";
        const curP = Number(new URL(location.href).searchParams.get("p") || st.p || 1);
        if (Array.isArray(st.videoData.pages) && st.videoData.pages.length > 0) {
          const idx = Math.max(0, curP - 1);
          if (st.videoData.pages[idx] && st.videoData.pages[idx].cid) {
            cid = st.videoData.pages[idx].cid;
          }
        }
      }
    } catch (_) {}
    return { bvid, cid };
  }

  // 提取 B 站 __INITIAL_STATE__ 结构化元数据（即使折叠未展开也能拿到完整简介、分P和合集信息）
  function extractBiliInitialMetadata() {
    if (!location.hostname.toLowerCase().includes("bilibili.com")) return "";
    try {
      const st = window.__INITIAL_STATE__;
      if (!st || !st.videoData) return "";
      const vd = st.videoData;
      const lines = ["\n## B站视频结构化元数据"];
      if (vd.title) lines.push(`- 视频标题：${clean(vd.title)}`);
      if (vd.owner && vd.owner.name) lines.push(`- UP主：${clean(vd.owner.name)}`);
      if (vd.duration) lines.push(`- 视频总时长：[${fmtTime(Number(vd.duration))}]`);
      if (vd.desc && clean(vd.desc)) {
        lines.push(`- 视频简介：${clean(vd.desc).slice(0, 1500)}`);
      }
      if (Array.isArray(st.tags) && st.tags.length > 0) {
        const tagNames = st.tags
          .map((t) => clean(t && t.tag_name))
          .filter(Boolean)
          .slice(0, 15);
        if (tagNames.length > 0) {
          lines.push(`- 视频标签：${tagNames.join("、")}`);
        }
      }
      if (Array.isArray(vd.pages) && vd.pages.length > 1) {
        const curP = Number(new URL(location.href).searchParams.get("p") || st.p || 1);
        const curPart = vd.pages[Math.max(0, curP - 1)];
        if (curPart && curPart.part) {
          lines.push(`- 当前分P：P${curP}/${vd.pages.length}《${clean(curPart.part)}》`);
        }
      }
      if (vd.ugc_season && vd.ugc_season.title) {
        lines.push(`- 所属合集：${clean(vd.ugc_season.title)}`);
      }
      return lines.join("\n");
    } catch (_) {
      return "";
    }
  }

  // 当视频无独立软字幕时，拉取带秒数的弹幕 XML 作为剧情/知识点时间轴线索
  async function fetchBiliDanmakuFallback(cid) {
    if (!cid || state.subtitlesMap.size > 0 || state.danmakuCues.length > 0) return;
    try {
      const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 1800) : null;
      const resp = await fetch(`https://api.bilibili.com/x/v1/dm/list.so?oid=${encodeURIComponent(cid)}`, {
        credentials: "include",
        signal: ctrl ? ctrl.signal : undefined
      });
      if (timer) clearTimeout(timer);
      const xml = await resp.text();
      if (!xml || !xml.includes("<d ")) return;

      const re = /<d p="([0-9.]+)[^"]*">([^<]+)<\/d>/g;
      const rawItems = [];
      let m;
      while ((m = re.exec(xml)) !== null) {
        const sec = parseFloat(m[1]);
        const txt = clean(
          m[2]
            .replace(/&quot;/g, '"')
            .replace(/&amp;/g, "&")
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
        );
        if (!isFinite(sec) || txt.length < 2 || txt.length > 60) continue;
        // 过滤纯语气重复刷屏噪声
        if (/^[哈呵嘿啊哦嗯呜草6?？!！.。~～123]+$/.test(txt)) continue;
        rawItems.push({ timeSec: sec, text: txt });
      }
      if (rawItems.length === 0) return;

      rawItems.sort((a, b) => a.timeSec - b.timeSec);
      const deduped = [];
      const seen = new Set();
      for (let i = 0; i < rawItems.length; i++) {
        const key = `${Math.floor(rawItems[i].timeSec / 4)}_${rawItems[i].text.slice(0, 10)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        deduped.push(rawItems[i]);
      }

      const maxCues = 120;
      if (deduped.length <= maxCues) {
        state.danmakuCues = deduped;
      } else {
        const sampled = [];
        const step = deduped.length / maxCues;
        for (let k = 0; k < maxCues; k++) {
          sampled.push(deduped[Math.min(deduped.length - 1, Math.floor(k * step))]);
        }
        state.danmakuCues = sampled;
      }
    } catch (_) {}
  }

  async function lazyFetchBiliPlayerInfo() {
    if (!location.hostname.toLowerCase().includes("bilibili.com")) return;
    if (state.subtitlesMap.size > 0 && state.chapters.length > 0) return;
    if (biliFallbackFetchedForId === state.videoKey) return;
    biliFallbackFetchedForId = state.videoKey;

    try {
      let { bvid, cid } = resolveBiliIds();
      if (!bvid) return;

      // 若页面尚未挂出 __INITIAL_STATE__ 的 cid，先调 view 接口换取 cid
      if (!cid) {
        const vResp = await fetch(
          `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`,
          { credentials: "include" }
        );
        const vJson = await vResp.json();
        if (vJson && vJson.data && vJson.data.cid) {
          cid = vJson.data.cid;
        }
      }
      if (!cid) return;

      const mixinKey = await getBiliWbiMixinKey();
      const signedQuery = signWbiParams({ bvid, cid }, mixinKey);
      const resp = await fetch(`https://api.bilibili.com/x/player/wbi/v2?${signedQuery}`, {
        credentials: "include"
      });
      const json = await resp.json();
      await handleBiliPlayerPayload(json);

      // 若官方/AI 软字幕为空，自动补拉弹幕时间轴兜底
      if (state.subtitlesMap.size === 0) {
        await fetchBiliDanmakuFallback(cid);
      }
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

  function formatSubtitlesWithinBudget(maxChars) {
    const sorted = Array.from(state.subtitlesMap.values()).sort((a, b) => a.timeSec - b.timeSec);
    if (sorted.length === 0) return [];

    const allLines = sorted.map((item) => `[${fmtTime(item.timeSec)}] ${item.text}`);
    const totalLen = allLines.reduce((acc, l) => acc + l.length + 1, 0);
    if (totalLen <= maxChars) return allLines;

    const cur = state.currentTime || 0;
    const windowStart = Math.max(0, cur - 600);
    const windowEnd = cur + 420;
    const picked = [];
    let used = 0;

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
      hasMedia: state.hasMedia || location.hostname.toLowerCase().includes("bilibili.com"),
      currentTimeSec: Math.floor(state.currentTime || 0),
      durationSec: Math.floor(state.duration || 0),
      currentTimeFmt: fmtTime(state.currentTime || 0),
      durationFmt: fmtTime(state.duration || 0),
      subtitleCount: state.subtitlesMap.size || state.danmakuCues.length,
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

    const pageSnap =
      window.__GlicPageContentAgent && typeof window.__GlicPageContentAgent.captureSnapshot === "function"
        ? window.__GlicPageContentAgent.captureSnapshot()
        : {
            title: clean(document.title),
            url: location.href,
            markdown: `# ${clean(document.title)}\nURL: ${location.href}`
          };

    const hasSubtitles = state.subtitlesMap.size > 0;
    const hasDanmaku = state.danmakuCues.length > 0;
    const pageBudget = hasSubtitles || hasDanmaku ? 7500 : 16000;
    const trimmedPageMd = (pageSnap.markdown || "").slice(0, pageBudget);
    const biliMetaMd = extractBiliInitialMetadata();

    const mediaLines = [];
    if (biliMetaMd) {
      mediaLines.push(biliMetaMd);
    }
    if (state.hasMedia || state.chapters.length > 0 || hasSubtitles || hasDanmaku) {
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
      } else if (hasDanmaku) {
        mediaLines.push(
          "\n### 视频时间轴弹幕线索（当前视频无独立软字幕轨，以下为按播放秒数排列的观众实时弹幕，可结合视频标题与简介辅助解析各时间段内容并以 [MM:SS] 标注关键节点）"
        );
        for (const dm of state.danmakuCues) {
          mediaLines.push(`[${fmtTime(dm.timeSec)}] ${dm.text}`);
        }
      }
    }

    const result = {
      videoKey: state.videoKey,
      url: pageSnap.url || location.href,
      title: pageSnap.title || clean(document.title),
      hasMedia: state.hasMedia || Boolean(biliMetaMd),
      currentTimeSec: Math.floor(state.currentTime || 0),
      durationSec: Math.floor(state.duration || 0),
      currentTimeFmt: fmtTime(state.currentTime || 0),
      durationFmt: fmtTime(state.duration || 0),
      subtitleCount: state.subtitlesMap.size || state.danmakuCues.length,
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
    __v13: true,
    getLightStatus: getLightStatus,
    buildCombinedPackageAsync: buildCombinedPackageAsync,
    seekTo: seekTo
  };
})();
