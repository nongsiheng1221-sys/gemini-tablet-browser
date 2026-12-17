// 运行在 gemini.google.com 主世界（Main World，document_start 注入）：
// 1. 彻底取消文件附件上传，直接 Hook 底层 StreamGenerate RPC (XMLHttpRequest + fetch)，
//    在 Angular 渲染完干净的用户气泡后、提交底层数据载荷的瞬间静默注入页面/视频/字幕上下文；
// 2. 监听历史消息 DOM 渲染，自动隐藏刷新后回显的隐藏上下文标记，确保气泡永远只显示纯文本提问；
// 3. 将 AI 回复中的 [MM:SS] / [HH:MM:SS] 时间轴安全解析为可点击胶囊按钮，点击触发左侧视频精准跳转。
(function () {
  "use strict";
  if (window.__GLIC_PAGE_BRIDGE_V4__) return;
  window.__GLIC_PAGE_BRIDGE_V4__ = true;

  const CTX_START_MARKER = "[GLIC_CTX_START]";
  const CTX_END_MARKER = "[GLIC_CTX_END]";
  const CTX_SENTINEL = "\u2063";
  const ARM_TTL_MS = 12000;

  let armedInjection = null; // { userText, hiddenContext, fingerprint, currentTimeSec, armedAt }

  function normText(s) {
    return String(s || "").replace(/\s+/g, " ").trim();
  }

  function isGeminiGenerateUrl(url) {
    if (!url) return false;
    const s = String(url);
    return (
      s.includes("StreamGenerate") ||
      s.includes("BardFrontendService") ||
      s.includes("assistant.lamda")
    );
  }

  function composeInjectedPrompt(origPrompt, hiddenContext) {
    if (!hiddenContext) return origPrompt;
    return `${origPrompt}\n\n${CTX_SENTINEL}${CTX_START_MARKER}\n${hiddenContext}\n${CTX_END_MARKER}${CTX_SENTINEL}`;
  }

  // 在解析后的 Gemini StreamGenerate inner 数组中定位用户提问字符串并静默追加隐藏上下文
  function injectIntoInnerPayload(inner, expectedUserText, hiddenContext) {
    if (!Array.isArray(inner)) return false;
    const expectedNorm = normText(expectedUserText);

    // 1. 优先命中标准位置 inner[0][0]
    if (Array.isArray(inner[0]) && typeof inner[0][0] === "string") {
      const candidate = inner[0][0];
      if (!candidate.includes(CTX_START_MARKER)) {
        const candNorm = normText(candidate);
        if (
          candNorm.length > 0 &&
          (!expectedNorm ||
            candNorm === expectedNorm ||
            candNorm.includes(expectedNorm) ||
            expectedNorm.includes(candNorm))
        ) {
          inner[0][0] = composeInjectedPrompt(candidate, hiddenContext);
          return true;
        }
      }
    }

    // 2. 防御性递归匹配（应对 Google 小幅调整参数索引）
    if (expectedNorm) {
      function walk(node, depth) {
        if (depth > 4 || !Array.isArray(node)) return false;
        for (let i = 0; i < node.length; i++) {
          const item = node[i];
          if (typeof item === "string" && !item.includes(CTX_START_MARKER)) {
            const itemNorm = normText(item);
            if (itemNorm === expectedNorm || (expectedNorm.length >= 2 && itemNorm.includes(expectedNorm))) {
              node[i] = composeInjectedPrompt(item, hiddenContext);
              return true;
            }
          } else if (Array.isArray(item)) {
            if (walk(item, depth + 1)) return true;
          }
        }
        return false;
      }
      if (walk(inner, 0)) return true;
    }

    // 3. 最终兜底：inner[0][0] 为非空字符串时直接注入
    if (
      Array.isArray(inner[0]) &&
      typeof inner[0][0] === "string" &&
      inner[0][0].trim().length > 0 &&
      !inner[0][0].includes(CTX_START_MARKER)
    ) {
      inner[0][0] = composeInjectedPrompt(inner[0][0], hiddenContext);
      return true;
    }

    return false;
  }

  function patchFormString(rawStr, inj) {
    if (!rawStr || !rawStr.includes("f.req=")) return null;
    try {
      const params = new URLSearchParams(rawStr);
      const fReq = params.get("f.req");
      if (!fReq) return null;
      const outer = JSON.parse(fReq);
      if (!Array.isArray(outer) || typeof outer[1] !== "string") return null;
      const inner = JSON.parse(outer[1]);
      const ok = injectIntoInnerPayload(inner, inj.userText, inj.hiddenContext);
      if (!ok) return null;
      outer[1] = JSON.stringify(inner);
      params.set("f.req", JSON.stringify(outer));
      return params.toString();
    } catch (_) {
      return null;
    }
  }

  function tryPatchRequestBody(body, inj) {
    if (!body || !inj || !inj.hiddenContext) return null;
    try {
      if (typeof body === "string") {
        return patchFormString(body, inj);
      }
      if (body instanceof URLSearchParams) {
        const patched = patchFormString(body.toString(), inj);
        return patched ? new URLSearchParams(patched) : null;
      }
      if (typeof FormData !== "undefined" && body instanceof FormData) {
        const fReq = body.get("f.req");
        if (typeof fReq === "string") {
          const outer = JSON.parse(fReq);
          if (Array.isArray(outer) && typeof outer[1] === "string") {
            const inner = JSON.parse(outer[1]);
            if (injectIntoInnerPayload(inner, inj.userText, inj.hiddenContext)) {
              outer[1] = JSON.stringify(inner);
              body.set("f.req", JSON.stringify(outer));
              return body;
            }
          }
        }
        return null;
      }
      if (body instanceof Uint8Array || body instanceof ArrayBuffer) {
        const decoder = new TextDecoder("utf-8");
        const text = decoder.decode(body instanceof ArrayBuffer ? new Uint8Array(body) : body);
        const patched = patchFormString(text, inj);
        if (patched) {
          const encoded = new TextEncoder().encode(patched);
          return body instanceof ArrayBuffer ? encoded.buffer : encoded;
        }
      }
    } catch (_) {}
    return null;
  }

  function getValidArmedInjection() {
    if (!armedInjection) return null;
    if (Date.now() - armedInjection.armedAt > ARM_TTL_MS) {
      armedInjection = null;
      return null;
    }
    return armedInjection;
  }

  function consumeAndNotify(inj) {
    armedInjection = null;
    try {
      window.postMessage(
        {
          type: "GLIC_INJECTION_DISPATCHED",
          fingerprint: inj.fingerprint || "",
          currentTimeSec: typeof inj.currentTimeSec === "number" ? inj.currentTimeSec : -1
        },
        "*"
      );
    } catch (_) {}
  }

  // ===== 1. Hook XMLHttpRequest（Gemini Web Angular/Wiz 主要使用 XHR 提交 StreamGenerate） =====
  const origXhrOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__glicMethod = String(method || "GET").toUpperCase();
    this.__glicUrl = typeof url === "string" ? url : String(url || "");
    return origXhrOpen.apply(this, arguments);
  };

  const origXhrSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (body) {
    const inj = getValidArmedInjection();
    if (inj && this.__glicMethod === "POST" && isGeminiGenerateUrl(this.__glicUrl)) {
      const patched = tryPatchRequestBody(body, inj);
      if (patched !== null) {
        consumeAndNotify(inj);
        return origXhrSend.call(this, patched);
      }
    }
    return origXhrSend.apply(this, arguments);
  };

  // ===== 2. Hook window.fetch（兼容 Gemini 未来或部分通道走 fetch 的情况） =====
  const origFetch = window.fetch;
  if (typeof origFetch === "function") {
    window.fetch = function (input, init) {
      const reqUrl = typeof input === "string" ? input : (input && input.url) || "";
      const method = (
        (init && init.method) ||
        (input && typeof input !== "string" && input.method) ||
        "GET"
      ).toUpperCase();

      const inj = getValidArmedInjection();
      if (inj && method === "POST" && isGeminiGenerateUrl(reqUrl)) {
        if (init && init.body) {
          const patched = tryPatchRequestBody(init.body, inj);
          if (patched !== null) {
            consumeAndNotify(inj);
            const nextInit = Object.assign({}, init, { body: patched });
            return origFetch.call(this, input, nextInit);
          }
        } else if (typeof Request !== "undefined" && input instanceof Request) {
          return input
            .clone()
            .text()
            .then((rawText) => {
              const patched = patchFormString(rawText, inj);
              if (patched !== null) {
                consumeAndNotify(inj);
                const nextReq = new Request(input, { body: patched });
                return origFetch.call(window, nextReq);
              }
              return origFetch.call(window, input, init);
            })
            .catch(() => origFetch.call(window, input, init));
        }
      }
      return origFetch.apply(this, arguments);
    };
  }

  // ===== 3. 接收来自 content.js 的待注入隐藏上下文 =====
  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data) return;
    if (event.data.type === "GLIC_ARM_INJECTION") {
      armedInjection = {
        userText: event.data.userText || "",
        hiddenContext: event.data.hiddenContext || "",
        fingerprint: event.data.fingerprint || "",
        currentTimeSec: typeof event.data.currentTimeSec === "number" ? event.data.currentTimeSec : -1,
        armedAt: Date.now()
      };
      window.postMessage(
        {
          type: "GLIC_ARM_INJECTION_ACK",
          requestId: event.data.requestId
        },
        "*"
      );
    } else if (event.data.type === "GLIC_DISARM_INJECTION") {
      armedInjection = null;
    }
  });

  // ===== 4. 历史会话气泡净化器（刷新或切回历史对话时隐藏回显的隐藏上下文块） =====
  const HIDDEN_BLOCK_INLINE_RE = /\s*\u2063?\[GLIC_CTX_START\][\s\S]*?\[GLIC_CTX_END\]\u2063?/g;

  function sanitizeSingleQueryContainer(container) {
    if (!container || container.dataset.glicSanitized === "1") return;
    const raw = container.textContent || "";
    if (!raw.includes(CTX_START_MARKER)) return;

    // 情况 A：按段落/多行子元素渲染（Gemini 常见 .query-text-line / p / div）
    const lines = container.querySelectorAll("p, .query-text-line, div");
    if (lines.length > 0) {
      let hiding = false;
      let firstHiddenEl = null;
      for (let i = 0; i < lines.length; i++) {
        const el = lines[i];
        // 只处理叶子块，避免误藏外层容器
        if (el.querySelector("p, .query-text-line")) continue;
        const txt = el.textContent || "";
        if (!hiding && txt.includes(CTX_START_MARKER)) {
          if (txt.includes(CTX_END_MARKER)) {
            const cleaned = txt.replace(HIDDEN_BLOCK_INLINE_RE, "").trim();
            if (!cleaned) {
              el.style.display = "none";
            } else {
              el.textContent = cleaned;
            }
          } else {
            const idx = txt.indexOf(CTX_START_MARKER);
            const before = txt.slice(0, idx).replace(/\u2063+$/, "").trim();
            if (!before) {
              el.style.display = "none";
              if (!firstHiddenEl) firstHiddenEl = el;
            } else {
              el.textContent = before;
            }
            hiding = true;
          }
          continue;
        }
        if (hiding) {
          if (txt.includes(CTX_END_MARKER)) {
            const endIdx = txt.indexOf(CTX_END_MARKER) + CTX_END_MARKER.length;
            const after = txt.slice(endIdx).replace(/^\u2063+/, "").trim();
            if (!after) {
              el.style.display = "none";
            } else {
              el.textContent = after;
            }
            hiding = false;
          } else {
            el.style.display = "none";
          }
        }
      }
      // 若隐藏块前面紧跟一个空白分隔段落，一并收起
      if (firstHiddenEl && firstHiddenEl.previousElementSibling) {
        const prev = firstHiddenEl.previousElementSibling;
        if (!(prev.textContent || "").trim()) {
          prev.style.display = "none";
        }
      }
      if (raw.includes(CTX_END_MARKER)) {
        container.dataset.glicSanitized = "1";
      }
      return;
    }

    // 情况 B：纯文本节点渲染
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.nodeValue && node.nodeValue.includes(CTX_START_MARKER)) {
        const idx = node.nodeValue.indexOf(CTX_START_MARKER);
        node.nodeValue = node.nodeValue
          .replace(HIDDEN_BLOCK_INLINE_RE, "")
          .slice(0, node.nodeValue.includes(CTX_END_MARKER) ? undefined : idx)
          .replace(/\u2063+$/, "")
          .trimEnd();
      }
    }
    if (raw.includes(CTX_END_MARKER)) {
      container.dataset.glicSanitized = "1";
    }
  }

  function sanitizeUserQueries() {
    const queries = document.querySelectorAll(
      'user-query, .query-text, [data-test-id="user-query"], .user-query-container'
    );
    for (let i = 0; i < queries.length; i++) {
      sanitizeSingleQueryContainer(queries[i]);
    }
  }

  // ===== 5. AI 回复 [MM:SS] / [HH:MM:SS] 及区间 [MM:SS - MM:SS] 时间轴解析与点击跳转 =====
  const SKIP_TS_TAGS = new Set([
    "CODE", "PRE", "SCRIPT", "STYLE", "TEXTAREA", "INPUT", "BUTTON", "A", "NOSCRIPT"
  ]);
  const TIMESTAMP_RE =
    /[\[\【](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*[-–—~～至]\s*(\d{1,2}):(\d{2})(?::(\d{2}))?)?[\]\】]/g;

  function isGeminiStreaming() {
    const stopBtn = document.querySelector(
      'button[aria-label*="停止"], button[aria-label*="Stop"], button.stop-button, mat-icon[fonticon="stop"], mat-icon[data-mat-icon-name="stop"], .stop-icon'
    );
    if (stopBtn && stopBtn.offsetParent !== null) return true;
    const busy = document.querySelector('model-response[aria-busy="true"], .response-streaming');
    return Boolean(busy);
  }

  function parseTimestampMatch(g1, g2, g3) {
    if (g1 === undefined || g2 === undefined) return null;
    const n1 = parseInt(g1, 10);
    const n2 = parseInt(g2, 10);
    const n3 = g3 !== undefined ? parseInt(g3, 10) : null;
    if (n3 !== null) {
      if (n2 >= 60 || n3 >= 60) return null;
      const total = n1 * 3600 + n2 * 60 + n3;
      const label = `${String(n1).padStart(2, "0")}:${String(n2).padStart(2, "0")}:${String(n3).padStart(2, "0")}`;
      return { sec: total, label };
    }
    if (n2 >= 60) return null;
    const total = n1 * 60 + n2;
    const label = `${String(n1).padStart(2, "0")}:${String(n2).padStart(2, "0")}`;
    return { sec: total, label };
  }

  function createTsButton(parsed) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "glic-ts-btn";
    btn.dataset.glicSec = String(parsed.sec);
    btn.title = `跳转到视频 ${parsed.label}`;
    btn.textContent = `▶ ${parsed.label}`;
    return btn;
  }

  function linkifyContainerTimestamps(container) {
    if (!container) return;
    const textNodes = [];
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.includes(":")) {
          return NodeFilter.FILTER_REJECT;
        }
        let p = node.parentNode;
        while (p && p !== container) {
          if (p.nodeType === 1) {
            if (SKIP_TS_TAGS.has(p.tagName) || (p.classList && p.classList.contains("glic-ts-btn"))) {
              return NodeFilter.FILTER_REJECT;
            }
          }
          p = p.parentNode;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });

    let cur;
    while ((cur = walker.nextNode())) {
      if (TIMESTAMP_RE.test(cur.nodeValue)) {
        textNodes.push(cur);
      }
      TIMESTAMP_RE.lastIndex = 0;
    }

    for (let i = 0; i < textNodes.length; i++) {
      const tNode = textNodes[i];
      const text = tNode.nodeValue || "";
      TIMESTAMP_RE.lastIndex = 0;
      const frag = document.createDocumentFragment();
      let lastIdx = 0;
      let match;
      let replaced = false;

      while ((match = TIMESTAMP_RE.exec(text)) !== null) {
        const startParsed = parseTimestampMatch(match[1], match[2], match[3]);
        if (!startParsed) continue;
        const endParsed = match[4] !== undefined ? parseTimestampMatch(match[4], match[5], match[6]) : null;

        if (match.index > lastIdx) {
          frag.appendChild(document.createTextNode(text.slice(lastIdx, match.index)));
        }
        frag.appendChild(createTsButton(startParsed));
        if (endParsed) {
          frag.appendChild(document.createTextNode("–"));
          frag.appendChild(createTsButton(endParsed));
        }
        lastIdx = match.index + match[0].length;
        replaced = true;
      }

      if (replaced && tNode.parentNode) {
        if (lastIdx < text.length) {
          frag.appendChild(document.createTextNode(text.slice(lastIdx)));
        }
        tNode.parentNode.replaceChild(frag, tNode);
      }
    }
  }

  function linkifyResponseTimestamps() {
    // 严格避开流式输出中修改节点，防止打断 Angular 流式渲染
    if (isGeminiStreaming()) {
      scheduleDomPass(900);
      return;
    }
    const responses = document.querySelectorAll(
      "model-response, message-content, .model-response-text, .markdown"
    );
    for (let i = 0; i < responses.length; i++) {
      linkifyContainerTimestamps(responses[i]);
    }
  }

  // 事件委托处理所有时间轴胶囊点击
  document.addEventListener(
    "click",
    (e) => {
      const target = e.target;
      if (!target || typeof target.closest !== "function") return;
      const btn = target.closest(".glic-ts-btn");
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      const sec = parseInt(btn.dataset.glicSec || "-1", 10);
      if (isNaN(sec) || sec < 0) return;

      btn.classList.add("glic-ts-active");
      setTimeout(() => btn.classList.remove("glic-ts-active"), 360);

      window.postMessage({ type: "GLIC_SEEK_VIDEO", seconds: sec }, "*");
    },
    true
  );

  // 统一防抖 DOM 观察器
  let domPassTimer = null;
  function scheduleDomPass(delayMs) {
    if (domPassTimer) clearTimeout(domPassTimer);
    domPassTimer = setTimeout(() => {
      domPassTimer = null;
      try {
        sanitizeUserQueries();
        linkifyResponseTimestamps();
      } catch (_) {}
    }, delayMs || 420);
  }

  function startDomObservers() {
    if (!document.body) {
      document.addEventListener("DOMContentLoaded", startDomObservers, { once: true });
      return;
    }
    const observer = new MutationObserver(() => {
      scheduleDomPass(450);
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    scheduleDomPass(600);
  }

  startDomObservers();
})();
