// 模块 3 核心内容脚本（v13 — run_at: document_start）：
// 根因修复：gemini.google.com 启用了严格的 'strict-dynamic' nonce CSP 与 Trusted Types，会拦截一切 DOM <script> 注入；
// 本脚本改用 GeckoView 原生特权 window.wrappedJSObject + exportFunction 直接在底层 Hook XMLHttpRequest 与 fetch：
// 1. 完全绕过页面 CSP 与 Trusted Types，零文件附件、零拦截软键盘/触摸事件；
// 2. 用户点击发送或软键盘回车时，Angular 原生渲染纯文本气泡，底层 StreamGenerate 请求自动异步拉取并静默注入当前页面/视频/字幕上下文；
// 3. 自动净化历史对话回显，将 AI 回复中的 [MM:SS] 解析为可点击胶囊跳转左侧视频，并自适应 Gemini 深色/浅色主题。
(function () {
  "use strict";

  const CTX_START_MARKER = "[GLIC_CTX_START]";
  const CTX_END_MARKER = "[GLIC_CTX_END]";
  const CTX_SENTINEL = "\u2063";

  let contextState = {
    shareEnabled: true,
    title: "当前页面",
    url: "",
    isVideo: false,
    extraRefs: []
  };

  let bgPort = null;
  let inlineCapsuleMounted = false;
  let syncFlashActive = false;
  let syncFlashTimer = null;
  let lastActiveUserDraft = "";
  let pendingBeforeSend = new Map();
  let reqSeq = 1;

  function normText(s) {
    return String(s || "").replace(/\s+/g, " ").trim();
  }

  // ===== 1. 注入窄屏适配 + 深浅色自适应胶囊样式（<style> 不受 script-src / TrustedTypes 限制） =====
  function injectStyles() {
    if (document.getElementById("glic-narrow-css")) return;
    const style = document.createElement("style");
    style.id = "glic-narrow-css";
    style.textContent = `
      @media (max-width: 720px) {
        bard-sidenav,
        mat-sidenav,
        .sidenav-container > mat-sidenav {
          display: none !important;
          width: 0 !important;
        }
        .conversation-container,
        .chat-history,
        .input-area-container,
        input-container {
          max-width: 100% !important;
          padding-left: 8px !important;
          padding-right: 8px !important;
        }
      }

      /* AI 回复内 [MM:SS] 双向跳转时间轴胶囊 */
      .glic-ts-btn {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        margin: 0 2px;
        padding: 1px 7px;
        border: 1px solid #C2D7FA;
        border-radius: 11px;
        background: #E8F0FE;
        color: #1967D2;
        font-family: "Roboto Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 12px;
        font-weight: 600;
        line-height: 1.45;
        vertical-align: baseline;
        cursor: pointer;
        transition: background-color 0.15s ease, transform 0.1s ease;
      }
      .glic-ts-btn:hover {
        background: #D2E3FC;
      }
      .glic-ts-btn.glic-ts-active {
        background: #1A73E8 !important;
        color: #FFFFFF !important;
        border-color: #1A73E8 !important;
        transform: scale(0.95);
      }

      body.dark-theme .glic-ts-btn,
      [data-theme="dark"] .glic-ts-btn {
        background: rgba(138, 180, 248, 0.16);
        border-color: rgba(138, 180, 248, 0.36);
        color: #8AB4F8;
      }

      /* 输入框上方原生极简「共享标签页 + 添加参考页」胶囊栏 */
      #glic-input-context-bar {
        display: flex;
        align-items: center;
        gap: 6px;
        width: 100%;
        box-sizing: border-box;
        padding: 4px 6px 6px 6px;
        overflow-x: auto;
        scrollbar-width: none;
        -webkit-overflow-scrolling: touch;
        font-family: "Google Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      }
      #glic-input-context-bar::-webkit-scrollbar {
        display: none;
      }
      .glic-ctx-chip {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        max-width: 215px;
        flex-shrink: 0;
        height: 28px;
        padding: 0 10px;
        border-radius: 14px;
        border: 1px solid #D3E3FD;
        background: #F0F4F9;
        color: #1F1F1F;
        font-size: 12px;
        line-height: 1;
        white-space: nowrap;
        box-sizing: border-box;
        transition: background-color 0.2s ease, border-color 0.2s ease;
      }
      .glic-ctx-chip.synced {
        border-color: #81C995 !important;
        background: rgba(129, 201, 149, 0.2) !important;
      }
      .glic-ctx-chip.paused {
        border-color: #DADCE0;
        background: #F8F9FA;
        color: #5F6368;
      }
      .glic-ctx-chip.ref-chip {
        border-color: #DADCE0;
        background: #FFFFFF;
        color: #3C4043;
        max-width: 150px;
      }
      .glic-ctx-label {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .glic-ctx-close {
        border: none;
        background: transparent;
        color: inherit;
        opacity: 0.72;
        font-size: 12px;
        line-height: 1;
        padding: 2px 3px;
        cursor: pointer;
        border-radius: 50%;
        flex-shrink: 0;
      }
      .glic-ctx-close:hover {
        opacity: 1;
        background: rgba(128, 128, 128, 0.16);
      }
      .glic-add-ref-btn {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        flex-shrink: 0;
        height: 28px;
        padding: 0 10px;
        border-radius: 14px;
        border: 1px dashed #A8C7FA;
        background: #FFFFFF;
        color: #0B57D0;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        white-space: nowrap;
        box-sizing: border-box;
      }

      /* 深色模式自适应（匹配 Gemini Hydrogen 深色背景） */
      body.dark-theme .glic-ctx-chip,
      [data-theme="dark"] .glic-ctx-chip {
        background: rgba(168, 199, 250, 0.14);
        border-color: rgba(168, 199, 250, 0.30);
        color: #E3E3E3;
      }
      body.dark-theme .glic-ctx-chip.paused,
      [data-theme="dark"] .glic-ctx-chip.paused {
        background: rgba(255, 255, 255, 0.06);
        border-color: rgba(255, 255, 255, 0.16);
        color: #9AA0A6;
      }
      body.dark-theme .glic-ctx-chip.ref-chip,
      [data-theme="dark"] .glic-ctx-chip.ref-chip {
        background: rgba(255, 255, 255, 0.08);
        border-color: rgba(255, 255, 255, 0.18);
        color: #C4C7C5;
      }
      body.dark-theme .glic-add-ref-btn,
      [data-theme="dark"] .glic-add-ref-btn {
        background: rgba(168, 199, 250, 0.08);
        border-color: rgba(168, 199, 250, 0.36);
        color: #A8C7FA;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  // ===== 2. 非侵入式记录用户最后输入的草稿（绝不 preventDefault，不干扰软键盘与按钮点击） =====
  function findEditor() {
    return (
      document.querySelector('rich-textarea .ql-editor[contenteditable="true"]') ||
      document.querySelector('rich-textarea [contenteditable="true"]') ||
      document.querySelector('div[contenteditable="true"][role="textbox"]') ||
      document.querySelector("textarea")
    );
  }

  function snapshotEditorDraft() {
    const ed = findEditor();
    if (!ed) return;
    const t = (
      ed.tagName === "TEXTAREA" ? ed.value || "" : ed.innerText || ed.textContent || ""
    ).trim();
    if (t && !t.includes(CTX_START_MARKER)) {
      lastActiveUserDraft = t;
    }
  }

  document.addEventListener("input", snapshotEditorDraft, true);
  document.addEventListener("keydown", snapshotEditorDraft, true);
  document.addEventListener("pointerdown", snapshotEditorDraft, true);
  document.addEventListener("touchstart", snapshotEditorDraft, { capture: true, passive: true });

  // ===== 3. 向 Android 原生端实时拉取当前页/视频/字幕快照 =====
  function requestBeforeSendPackage(userText) {
    return new Promise((resolve) => {
      if (!bgPort) {
        connectBackground();
      }
      if (!bgPort) {
        resolve({ action: "PASS_THROUGH" });
        return;
      }
      const id = `bs_${Date.now()}_${reqSeq++}`;
      const timer = setTimeout(() => {
        pendingBeforeSend.delete(id);
        resolve({ action: "PASS_THROUGH" });
      }, 4800);
      pendingBeforeSend.set(id, (data) => {
        clearTimeout(timer);
        resolve(data || { action: "PASS_THROUGH" });
      });
      try {
        bgPort.postMessage({ type: "BEFORE_SEND", requestId: id, userText: userText || "" });
      } catch (_) {
        clearTimeout(timer);
        pendingBeforeSend.delete(id);
        resolve({ action: "PASS_THROUGH" });
      }
    });
  }

  function triggerSyncFlash() {
    syncFlashActive = true;
    renderInlineContextBar();
    if (syncFlashTimer) clearTimeout(syncFlashTimer);
    syncFlashTimer = setTimeout(() => {
      syncFlashActive = false;
      renderInlineContextBar();
    }, 2000);
  }

  function notifyContextDispatched(pkg) {
    triggerSyncFlash();
    if (bgPort && pkg) {
      try {
        bgPort.postMessage({
          type: "CONTEXT_SENT_ACK",
          fingerprint: pkg.fingerprint || "",
          currentTimeSec: typeof pkg.currentTimeSec === "number" ? pkg.currentTimeSec : -1
        });
      } catch (_) {}
    }
  }

  // ===== 4. StreamGenerate 表单载荷解析与隐藏上下文拼接 =====
  function isCandidateGenerateUrl(url) {
    if (!url) return false;
    const s = String(url);
    if (s.includes("batchexecute") || s.includes("/log") || s.includes("cspreport")) {
      return false;
    }
    return (
      s.includes("StreamGenerate") ||
      s.includes("BardFrontendService") ||
      s.includes("assistant.lamda") ||
      s.includes("BardChatUi")
    );
  }

  function composeInjectedPrompt(origPrompt, hiddenContext) {
    if (!hiddenContext) return origPrompt;
    return `${origPrompt}\n\n${CTX_SENTINEL}${CTX_START_MARKER}\n${hiddenContext}\n${CTX_END_MARKER}${CTX_SENTINEL}`;
  }

  function findPromptSlotInInner(inner, draftHint) {
    if (!Array.isArray(inner)) return null;
    const hintNorm = normText(draftHint);

    // 1. 标准 Gemini StreamGenerate 槽位：inner[0][0]
    if (
      Array.isArray(inner[0]) &&
      typeof inner[0][0] === "string" &&
      inner[0][0].trim().length > 0 &&
      !inner[0][0].includes(CTX_START_MARKER)
    ) {
      return { holder: inner[0], index: 0, text: inner[0][0] };
    }

    // 2. 嵌套槽位兜底：inner[0][0][0]
    if (
      Array.isArray(inner[0]) &&
      Array.isArray(inner[0][0]) &&
      typeof inner[0][0][0] === "string" &&
      inner[0][0][0].trim().length > 0 &&
      !inner[0][0][0].includes(CTX_START_MARKER)
    ) {
      return { holder: inner[0][0], index: 0, text: inner[0][0][0] };
    }

    // 3. 基于刚刚在输入框捕获的真实草稿递归匹配（即使 Google 调整数组结构也能精准命中）
    if (hintNorm) {
      let found = null;
      function walk(arr, depth) {
        if (depth > 4 || !Array.isArray(arr) || found) return;
        for (let i = 0; i < arr.length; i++) {
          const v = arr[i];
          if (typeof v === "string" && !v.includes(CTX_START_MARKER)) {
            const vn = normText(v);
            if (vn === hintNorm || (hintNorm.length >= 2 && vn.includes(hintNorm))) {
              found = { holder: arr, index: i, text: v };
              return;
            }
          } else if (Array.isArray(v)) {
            walk(v, depth + 1);
          }
        }
      }
      walk(inner, 0);
      if (found) return found;
    }

    return null;
  }

  function extractFormBodyString(body) {
    if (!body) return "";
    try {
      if (typeof body === "string") return body;
      const tag = Object.prototype.toString.call(body);
      if (tag.includes("URLSearchParams") || (typeof body.get === "function" && typeof body.toString === "function" && !tag.includes("FormData"))) {
        const s = body.toString();
        if (typeof s === "string" && s.includes("f.req=")) return s;
      }
      if (ArrayBuffer.isView(body) || tag.includes("ArrayBuffer") || typeof body.byteLength === "number") {
        return new TextDecoder("utf-8").decode(body);
      }
    } catch (_) {}
    return "";
  }

  // 同步预检：仅当确认为包含用户提问文本的 StreamGenerate 请求时才返回非 null，其余请求 0 延迟原样放行
  function inspectStreamGenerateForm(rawStr) {
    if (!rawStr || !rawStr.includes("f.req=")) return null;
    try {
      const params = new URLSearchParams(rawStr);
      const fReq = params.get("f.req");
      if (!fReq) return null;
      const outer = JSON.parse(fReq);
      if (!Array.isArray(outer)) return null;

      for (let outerIdx = 0; outerIdx < Math.min(outer.length, 3); outerIdx++) {
        if (typeof outer[outerIdx] !== "string") continue;
        let inner;
        try {
          inner = JSON.parse(outer[outerIdx]);
        } catch (_) {
          continue;
        }
        const slot = findPromptSlotInInner(inner, lastActiveUserDraft);
        if (slot && slot.text) {
          return {
            outerIdx,
            userPrompt: slot.text
          };
        }
      }
    } catch (_) {}
    return null;
  }

  function patchFormStringWithContext(rawStr, hiddenContext) {
    if (!rawStr || !hiddenContext || !rawStr.includes("f.req=")) return null;
    try {
      const trailingAmp = rawStr.endsWith("&");
      const params = new URLSearchParams(rawStr);
      const fReq = params.get("f.req");
      if (!fReq) return null;
      const outer = JSON.parse(fReq);
      if (!Array.isArray(outer)) return null;

      for (let outerIdx = 0; outerIdx < Math.min(outer.length, 3); outerIdx++) {
        if (typeof outer[outerIdx] !== "string") continue;
        let inner;
        try {
          inner = JSON.parse(outer[outerIdx]);
        } catch (_) {
          continue;
        }
        const slot = findPromptSlotInInner(inner, lastActiveUserDraft);
        if (slot && slot.text) {
          slot.holder[slot.index] = composeInjectedPrompt(slot.text, hiddenContext);
          outer[outerIdx] = JSON.stringify(inner);
          params.set("f.req", JSON.stringify(outer));
          const serialized = params.toString();
          return trailingAmp && !serialized.endsWith("&") ? serialized + "&" : serialized;
        }
      }
    } catch (_) {}
    return null;
  }

  // ===== 5. 使用 Gecko 特权 wrappedJSObject + exportFunction 直接 Hook 主世界 XHR 与 fetch =====
  function installMainWorldRpcHooks() {
    const pageWin = window.wrappedJSObject;
    if (!pageWin || typeof exportFunction !== "function") return;
    if (pageWin.__glicRpcHookedV13) return;
    try {
      pageWin.__glicRpcHookedV13 = true;
    } catch (_) {}

    // 5A. Hook XMLHttpRequest.prototype (goog.net.XhrIo 主力通道)
    try {
      const xrayXhrOpen = window.XMLHttpRequest.prototype.open;
      const xrayXhrSend = window.XMLHttpRequest.prototype.send;
      const xrayXhrAbort = window.XMLHttpRequest.prototype.abort;
      const pageXhrProto = pageWin.XMLHttpRequest && pageWin.XMLHttpRequest.prototype;
      const xhrMetaMap = new WeakMap();

      if (pageXhrProto) {
        pageXhrProto.open = exportFunction(function (method, url) {
          try {
            const key = this.wrappedJSObject || this;
            const urlStr =
              typeof url === "string"
                ? url
                : url && url.href
                ? String(url.href)
                : String(url || "");
            const isAsync = arguments.length < 3 ? true : Boolean(arguments[2]);
            xhrMetaMap.set(key, {
              method: String(method || "GET").toUpperCase(),
              url: urlStr,
              async: isAsync,
              aborted: false
            });
          } catch (_) {}
          return xrayXhrOpen.apply(this, arguments);
        }, pageWin);

        pageXhrProto.abort = exportFunction(function () {
          try {
            const key = this.wrappedJSObject || this;
            const meta = xhrMetaMap.get(key);
            if (meta) meta.aborted = true;
          } catch (_) {}
          return xrayXhrAbort.apply(this, arguments);
        }, pageWin);

        pageXhrProto.send = exportFunction(function (body) {
          try {
            if (contextState.shareEnabled) {
              const self = this;
              const key = self.wrappedJSObject || self;
              const meta = xhrMetaMap.get(key);
              if (meta && meta.method === "POST" && meta.async !== false && isCandidateGenerateUrl(meta.url)) {
                const rawBodyStr = extractFormBodyString(body);
                const info = rawBodyStr ? inspectStreamGenerateForm(rawBodyStr) : null;
                if (info && info.userPrompt) {
                  requestBeforeSendPackage(info.userPrompt)
                    .then((pkg) => {
                      if (meta.aborted) return;
                      let finalBody = rawBodyStr;
                      if (pkg && pkg.action === "INJECT_AND_SEND" && pkg.hiddenContext) {
                        const patched = patchFormStringWithContext(rawBodyStr, pkg.hiddenContext);
                        if (patched) {
                          finalBody = patched;
                          notifyContextDispatched(pkg);
                        }
                      }
                      try {
                        xrayXhrSend.call(self, finalBody);
                      } catch (_) {}
                    })
                    .catch(() => {
                      if (!meta.aborted) {
                        try {
                          xrayXhrSend.call(self, rawBodyStr);
                        } catch (_) {}
                      }
                    });
                  return;
                }
              }
            }
          } catch (_) {}
          return xrayXhrSend.apply(this, arguments);
        }, pageWin);
      }
    } catch (e) {
      console.error("[Glic] XHR hook setup failed", e);
    }

    // 5B. Hook window.fetch（备用通道，所有跨区参数均解包为 pageWin 原生对象或基本类型，严格返回 pageWin.Promise）
    try {
      const origPageFetch = pageWin.fetch;
      if (typeof origPageFetch === "function") {
        const callOrigFetch = function (argCount, in0, in1) {
          const r0 = in0 && in0.wrappedJSObject ? in0.wrappedJSObject : in0;
          const r1 = in1 && in1.wrappedJSObject ? in1.wrappedJSObject : in1;
          return argCount <= 1
            ? origPageFetch.call(pageWin, r0)
            : origPageFetch.call(pageWin, r0, r1);
        };

        const bridgePagePromise = function (pagePromise, resolve, reject) {
          const onOk = exportFunction(function (res) {
            resolve(res);
          }, pageWin);
          const onErr = exportFunction(function (err) {
            reject(err);
          }, pageWin);
          pagePromise.then(onOk, onErr);
        };

        pageWin.fetch = exportFunction(function (input, init) {
          const argCount = arguments.length;
          try {
            if (contextState.shareEnabled) {
              const rawInput = input && input.wrappedJSObject ? input.wrappedJSObject : input;
              const rawInit = init && init.wrappedJSObject ? init.wrappedJSObject : init;
              const reqUrl =
                typeof input === "string"
                  ? input
                  : input && input.url
                  ? String(input.url)
                  : "";
              const method = String(
                (init && init.method) ||
                  (input && typeof input !== "string" && input.method) ||
                  "GET"
              ).toUpperCase();

              if (method === "POST" && isCandidateGenerateUrl(reqUrl)) {
                const rawBodyCandidate = rawInit && rawInit.body ? rawInit.body : init && init.body;
                if (rawBodyCandidate) {
                  const rawBodyStr = extractFormBodyString(rawBodyCandidate);
                  const info = rawBodyStr ? inspectStreamGenerateForm(rawBodyStr) : null;
                  if (info && info.userPrompt) {
                    return new pageWin.Promise(
                      exportFunction(function (resolve, reject) {
                        requestBeforeSendPackage(info.userPrompt)
                          .then((pkg) => {
                            let finalBody = rawBodyStr;
                            if (pkg && pkg.action === "INJECT_AND_SEND" && pkg.hiddenContext) {
                              const patched = patchFormStringWithContext(rawBodyStr, pkg.hiddenContext);
                              if (patched) {
                                finalBody = patched;
                                notifyContextDispatched(pkg);
                              }
                            }
                            const nextInit = new pageWin.Object();
                            if (rawInit) {
                              pageWin.Object.assign(nextInit, rawInit);
                            }
                            nextInit.body = finalBody;
                            bridgePagePromise(origPageFetch.call(pageWin, rawInput, nextInit), resolve, reject);
                          })
                          .catch(() => {
                            bridgePagePromise(callOrigFetch(argCount, input, init), resolve, reject);
                          });
                      }, pageWin)
                    );
                  }
                } else if (input && typeof input === "object" && typeof input.clone === "function") {
                  return new pageWin.Promise(
                    exportFunction(function (resolve, reject) {
                      input
                        .clone()
                        .text()
                        .then((rawBodyStr) => {
                          const info = rawBodyStr ? inspectStreamGenerateForm(rawBodyStr) : null;
                          if (!info || !info.userPrompt) {
                            bridgePagePromise(callOrigFetch(argCount, input, init), resolve, reject);
                            return;
                          }
                          requestBeforeSendPackage(info.userPrompt)
                            .then((pkg) => {
                              let finalBody = rawBodyStr;
                              if (pkg && pkg.action === "INJECT_AND_SEND" && pkg.hiddenContext) {
                                const patched = patchFormStringWithContext(rawBodyStr, pkg.hiddenContext);
                                if (patched) {
                                  finalBody = patched;
                                  notifyContextDispatched(pkg);
                                }
                              }
                              const reqOpts = cloneInto({ body: finalBody }, pageWin);
                              const nextReq = new pageWin.Request(rawInput, reqOpts);
                              bridgePagePromise(origPageFetch.call(pageWin, nextReq), resolve, reject);
                            })
                            .catch(() => {
                              bridgePagePromise(callOrigFetch(argCount, input, init), resolve, reject);
                            });
                        })
                        .catch(() => {
                          bridgePagePromise(callOrigFetch(argCount, input, init), resolve, reject);
                        });
                    }, pageWin)
                  );
                }
              }
            }
          } catch (_) {}
          return callOrigFetch(argCount, input, init);
        }, pageWin);
      }
    } catch (e) {
      console.error("[Glic] fetch hook setup failed", e);
    }
  }

  // ===== 6. 历史会话气泡净化器（刷新或打开历史记录时隐藏回显的隐藏上下文） =====
  const HIDDEN_BLOCK_INLINE_RE = /\s*\u2063?\[GLIC_CTX_START\][\s\S]*?\[GLIC_CTX_END\]\u2063?/g;

  function sanitizeSingleQueryContainer(container) {
    if (!container || container.dataset.glicSanitized === "1") return;
    const raw = container.textContent || "";
    if (!raw.includes(CTX_START_MARKER)) return;

    const lines = container.querySelectorAll("p, .query-text-line, div");
    if (lines.length > 0) {
      let hiding = false;
      let firstHiddenEl = null;
      for (let i = 0; i < lines.length; i++) {
        const el = lines[i];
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

  // ===== 7. AI 回复 [MM:SS] / [HH:MM:SS] 及区间 [MM:SS - MM:SS] 时间轴胶囊与双向跳转 =====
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
        const endParsed =
          match[4] !== undefined ? parseTimestampMatch(match[4], match[5], match[6]) : null;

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

      if (bgPort) {
        try {
          bgPort.postMessage({ type: "SEEK_VIDEO", seconds: sec });
        } catch (_) {}
      }
    },
    true
  );

  // ===== 8. 输入框上方「正在分享 + 添加参考页」胶囊栏 =====
  function notifyInlineMountStatus(mounted) {
    if (inlineCapsuleMounted === mounted) return;
    inlineCapsuleMounted = mounted;
    if (bgPort) {
      try {
        bgPort.postMessage({ type: "INLINE_CAPSULE_MOUNTED", mounted });
      } catch (_) {}
    }
  }

  function findInputBarMountTarget() {
    const inputContainer = document.querySelector("input-container");
    if (inputContainer) {
      const innerArea = inputContainer.querySelector(".input-area-container, .input-area, fieldset");
      return {
        parent: innerArea ? innerArea.parentNode : inputContainer,
        before: innerArea || inputContainer.firstChild
      };
    }
    const area = document.querySelector(".input-area-container");
    if (area) {
      return { parent: area, before: area.firstChild };
    }
    const editor = findEditor();
    if (editor) {
      const host = editor.closest(".text-input-field, .input-area, form") || editor.parentElement;
      if (host && host.parentNode) {
        return { parent: host.parentNode, before: host };
      }
    }
    return null;
  }

  function renderInlineContextBar() {
    if (!document.body) return;
    let bar = document.getElementById("glic-input-context-bar");
    const target = findInputBarMountTarget();

    if (!target || !target.parent) {
      notifyInlineMountStatus(false);
      return;
    }

    if (!bar) {
      bar = document.createElement("div");
      bar.id = "glic-input-context-bar";
    }
    if (bar.parentNode !== target.parent) {
      target.parent.insertBefore(bar, target.before || null);
    }

    bar.textContent = "";

    const mainChip = document.createElement("div");
    mainChip.className =
      "glic-ctx-chip" +
      (contextState.shareEnabled ? "" : " paused") +
      (syncFlashActive ? " synced" : "");

    const iconSpan = document.createElement("span");
    iconSpan.textContent = syncFlashActive
      ? "✅"
      : contextState.shareEnabled
      ? contextState.isVideo
        ? "📺"
        : "🌐"
      : "⏸";
    mainChip.appendChild(iconSpan);

    const labelSpan = document.createElement("span");
    labelSpan.className = "glic-ctx-label";
    labelSpan.textContent = syncFlashActive
      ? `已同步“${contextState.title || "当前页面"}”`
      : contextState.shareEnabled
      ? `正在分享“${contextState.title || "当前页面"}”`
      : "已暂停分享当前页";
    mainChip.appendChild(labelSpan);

    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "glic-ctx-close";
    toggleBtn.title = contextState.shareEnabled ? "暂停分享当前页" : "恢复分享当前页";
    toggleBtn.textContent = contextState.shareEnabled ? "✕" : "↺";
    toggleBtn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (bgPort) {
        try {
          bgPort.postMessage({ type: "TOGGLE_SHARE" });
        } catch (_) {}
      }
    });
    mainChip.appendChild(toggleBtn);
    bar.appendChild(mainChip);

    const refs = Array.isArray(contextState.extraRefs) ? contextState.extraRefs : [];
    for (let i = 0; i < refs.length; i++) {
      const ref = refs[i];
      if (!ref || !ref.url) continue;
      const refChip = document.createElement("div");
      refChip.className = "glic-ctx-chip ref-chip";

      const rIcon = document.createElement("span");
      rIcon.textContent = "📑";
      refChip.appendChild(rIcon);

      const rLabel = document.createElement("span");
      rLabel.className = "glic-ctx-label";
      rLabel.textContent = ref.title || "参考页";
      refChip.appendChild(rLabel);

      const rClose = document.createElement("button");
      rClose.type = "button";
      rClose.className = "glic-ctx-close";
      rClose.title = "移除此参考页";
      rClose.textContent = "✕";
      rClose.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (bgPort) {
          try {
            bgPort.postMessage({ type: "REMOVE_REF_TAB", url: ref.url });
          } catch (_) {}
        }
      });
      refChip.appendChild(rClose);
      bar.appendChild(refChip);
    }

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "glic-add-ref-btn";
    addBtn.textContent = "＋ 添加参考页";
    addBtn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (bgPort) {
        try {
          bgPort.postMessage({ type: "ADD_REF_TAB" });
        } catch (_) {}
      }
    });
    bar.appendChild(addBtn);

    notifyInlineMountStatus(true);
  }

  let domPassTimer = null;
  function scheduleDomPass(delayMs) {
    if (domPassTimer) clearTimeout(domPassTimer);
    domPassTimer = setTimeout(() => {
      domPassTimer = null;
      try {
        if (!document.getElementById("glic-input-context-bar")) {
          renderInlineContextBar();
        }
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
    injectStyles();
    renderInlineContextBar();
    const obs = new MutationObserver(() => {
      scheduleDomPass(420);
    });
    obs.observe(document.body, { childList: true, subtree: true, characterData: true });
    scheduleDomPass(600);
  }

  function connectBackground() {
    try {
      bgPort = browser.runtime.connect({ name: "gemini-content" });
      bgPort.onMessage.addListener((msg) => {
        if (!msg) return;
        if (msg.type === "SYNC_CONTEXT_STATE") {
          contextState = {
            shareEnabled: Boolean(msg.shareEnabled),
            title: msg.title || "当前页面",
            url: msg.url || "",
            isVideo: Boolean(msg.isVideo),
            extraRefs: Array.isArray(msg.extraRefs) ? msg.extraRefs : []
          };
          renderInlineContextBar();
        } else if (msg.type === "BEFORE_SEND_RESULT" && msg.requestId) {
          const resolver = pendingBeforeSend.get(msg.requestId);
          if (resolver) {
            pendingBeforeSend.delete(msg.requestId);
            resolver(msg);
          }
        }
      });
      bgPort.onDisconnect.addListener(() => {
        bgPort = null;
        setTimeout(connectBackground, 1200);
      });
      if (inlineCapsuleMounted) {
        bgPort.postMessage({ type: "INLINE_CAPSULE_MOUNTED", mounted: true });
      }
    } catch (_) {
      setTimeout(connectBackground, 1200);
    }
  }

  installMainWorldRpcHooks();
  injectStyles();
  connectBackground();
  startDomObservers();
})();
