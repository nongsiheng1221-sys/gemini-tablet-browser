// 模块 3 内容脚本（run_at: document_start）：
// 1. 第一时间注入 page_bridge.js（Main World 底层 RPC 状态注入 + 历史气泡净化 + [MM:SS] 时间轴按钮）；
// 2. 注入窄屏 CSS + 时间轴胶囊样式 + 输入框上方「正在分享 + 添加参考页」轻量胶囊栏；
// 3. 发送瞬间无感拉取最新页面/视频上下文，武装 Main World Hook 后直接触发原生发送（零文件卡片、零提示词外露）。
(function () {
  "use strict";

  let contextState = {
    shareEnabled: true,
    title: "当前页面",
    url: "",
    isVideo: false,
    extraRefs: []
  };
  let bgPort = null;
  let isIntercepting = false;
  let bypassNextSend = false;
  let inlineCapsuleMounted = false;
  let pendingBeforeSend = new Map();
  let pendingArmAcks = new Map();
  let reqSeq = 1;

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
        background: #1A73E8;
        color: #FFFFFF;
        border-color: #1A73E8;
        transform: scale(0.95);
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
        max-width: 210px;
        flex-shrink: 0;
        height: 28px;
        padding: 0 9px;
        border-radius: 14px;
        border: 1px solid #D3E3FD;
        background: #F0F4F9;
        color: #1F1F1F;
        font-size: 12px;
        line-height: 1;
        white-space: nowrap;
        box-sizing: border-box;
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
        color: #5F6368;
        font-size: 12px;
        line-height: 1;
        padding: 2px 3px;
        cursor: pointer;
        border-radius: 50%;
        flex-shrink: 0;
      }
      .glic-ctx-close:hover {
        background: rgba(0, 0, 0, 0.08);
        color: #1F1F1F;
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
      .glic-add-ref-btn:active {
        background: #E8F0FE;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function injectPageBridge() {
    if (document.getElementById("glic-page-bridge-script")) return;
    try {
      const s = document.createElement("script");
      s.id = "glic-page-bridge-script";
      s.src = browser.runtime.getURL("page_bridge.js");
      (document.head || document.documentElement).appendChild(s);
    } catch (_) {}
  }

  // 接收 Main World (page_bridge.js) 回传事件
  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data) return;
    const d = event.data;
    if (d.type === "GLIC_ARM_INJECTION_ACK" && d.requestId) {
      const resolver = pendingArmAcks.get(d.requestId);
      if (resolver) {
        pendingArmAcks.delete(d.requestId);
        resolver(true);
      }
    } else if (d.type === "GLIC_INJECTION_DISPATCHED") {
      if (bgPort) {
        try {
          bgPort.postMessage({
            type: "CONTEXT_SENT_ACK",
            fingerprint: d.fingerprint || "",
            currentTimeSec: typeof d.currentTimeSec === "number" ? d.currentTimeSec : -1
          });
        } catch (_) {}
      }
    } else if (d.type === "GLIC_SEEK_VIDEO" && typeof d.seconds === "number") {
      if (bgPort) {
        try {
          bgPort.postMessage({ type: "SEEK_VIDEO", seconds: d.seconds });
        } catch (_) {}
      }
    }
  });

  function findEditor() {
    return (
      document.querySelector('rich-textarea .ql-editor[contenteditable="true"]') ||
      document.querySelector('rich-textarea [contenteditable="true"]') ||
      document.querySelector('div[contenteditable="true"][role="textbox"]') ||
      document.querySelector("textarea")
    );
  }

  function findSendButton() {
    const direct =
      document.querySelector("button.send-button") ||
      document.querySelector("button.submit") ||
      document.querySelector('button[aria-label*="发送"]') ||
      document.querySelector('button[aria-label*="Send"]') ||
      document.querySelector('button[mattooltip*="发送"]') ||
      document.querySelector('button[mattooltip*="Send"]');
    if (direct) return direct;

    const sendIcon = document.querySelector(
      'mat-icon[fonticon="send"], mat-icon[data-mat-icon-name="send"], mat-icon[fonticon="arrow_upward"]'
    );
    if (sendIcon && sendIcon.closest) {
      return sendIcon.closest("button");
    }
    return null;
  }

  function getEditorText(editor) {
    if (!editor) return "";
    return (
      editor.tagName === "TEXTAREA"
        ? editor.value || ""
        : editor.innerText || editor.textContent || ""
    ).trim();
  }

  function isSendButtonTarget(el) {
    if (!el || typeof el.closest !== "function") return null;
    const btn = el.closest(
      'button.send-button, button.submit, button[aria-label*="发送"], button[aria-label*="Send"], button[mattooltip*="发送"], button[mattooltip*="Send"]'
    );
    if (btn) return btn;
    const iconBtn = el.closest("button");
    if (
      iconBtn &&
      iconBtn.querySelector(
        'mat-icon[fonticon="send"], mat-icon[data-mat-icon-name="send"], mat-icon[fonticon="arrow_upward"]'
      )
    ) {
      return iconBtn;
    }
    return null;
  }

  function requestBeforeSendPackage(userText) {
    return new Promise((resolve) => {
      if (!bgPort) {
        resolve({ action: "PASS_THROUGH" });
        return;
      }
      const id = `bs_${Date.now()}_${reqSeq++}`;
      const timer = setTimeout(() => {
        pendingBeforeSend.delete(id);
        resolve({ action: "PASS_THROUGH" });
      }, 3800);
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

  function armMainWorldInjection(userText, pkg) {
    return new Promise((resolve) => {
      injectPageBridge();
      const id = `arm_${Date.now()}_${reqSeq++}`;
      const timer = setTimeout(() => {
        pendingArmAcks.delete(id);
        resolve(false);
      }, 600);
      pendingArmAcks.set(id, () => {
        clearTimeout(timer);
        resolve(true);
      });
      window.postMessage(
        {
          type: "GLIC_ARM_INJECTION",
          requestId: id,
          userText: userText || "",
          hiddenContext: pkg.hiddenContext || "",
          fingerprint: pkg.fingerprint || "",
          currentTimeSec: typeof pkg.currentTimeSec === "number" ? pkg.currentTimeSec : -1
        },
        "*"
      );
    });
  }

  function triggerRealSend(editor, btn) {
    const targetBtn = btn || findSendButton();
    bypassNextSend = true;
    if (targetBtn && !targetBtn.disabled && targetBtn.getAttribute("aria-disabled") !== "true") {
      targetBtn.click();
    } else if (editor) {
      editor.focus();
      editor.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          code: "Enter",
          keyCode: 13,
          which: 13,
          bubbles: true,
          cancelable: true
        })
      );
    }
    setTimeout(() => {
      bypassNextSend = false;
    }, 350);
  }

  async function handleSendInterception(clickedBtn) {
    if (isIntercepting) return;
    const editor = findEditor();
    const userText = getEditorText(editor);
    if (!userText) return;

    isIntercepting = true;
    try {
      const pkg = await requestBeforeSendPackage(userText);
      if (pkg && pkg.action === "INJECT_AND_SEND" && pkg.hiddenContext) {
        // 静默武装 Main World XHR/fetch 底层上下文注入，不往输入框/附件栏塞任何东西
        await armMainWorldInjection(userText, pkg);
      }
      triggerRealSend(editor, clickedBtn);
    } finally {
      isIntercepting = false;
    }
  }

  // 拦截点击发送按钮
  document.addEventListener(
    "click",
    (e) => {
      if (bypassNextSend || !contextState.shareEnabled) return;
      const btn = isSendButtonTarget(e.target);
      if (!btn || btn.disabled || btn.getAttribute("aria-disabled") === "true") return;
      if (!getEditorText(findEditor())) return;

      e.preventDefault();
      e.stopImmediatePropagation();
      handleSendInterception(btn);
    },
    true
  );

  // 拦截回车发送
  document.addEventListener(
    "keydown",
    (e) => {
      if (bypassNextSend || !contextState.shareEnabled) return;
      if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
      const editor = findEditor();
      if (!editor || (!editor.contains(e.target) && editor !== e.target)) return;
      if (!getEditorText(editor)) return;

      e.preventDefault();
      e.stopImmediatePropagation();
      handleSendInterception(null);
    },
    true
  );

  // ===== 输入框上方「正在分享 + 添加参考页」轻量胶囊栏 =====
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
      return { parent: innerArea ? innerArea.parentNode : inputContainer, before: innerArea || inputContainer.firstChild };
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

    // 1. 当前标签页分享状态胶囊
    const mainChip = document.createElement("div");
    mainChip.className = "glic-ctx-chip" + (contextState.shareEnabled ? "" : " paused");

    const iconSpan = document.createElement("span");
    iconSpan.textContent = contextState.shareEnabled ? (contextState.isVideo ? "📺" : "🌐") : "⏸";
    mainChip.appendChild(iconSpan);

    const labelSpan = document.createElement("span");
    labelSpan.className = "glic-ctx-label";
    labelSpan.textContent = contextState.shareEnabled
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

    // 2. 已添加的额外参考页可删除芯片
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

    // 3. 轻量「＋ 添加参考页」按钮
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

  let mountCheckTimer = null;
  function scheduleInlineBarCheck() {
    if (mountCheckTimer) return;
    mountCheckTimer = setTimeout(() => {
      mountCheckTimer = null;
      if (!document.getElementById("glic-input-context-bar")) {
        renderInlineContextBar();
      }
    }, 350);
  }

  function startInlineBarObserver() {
    if (!document.body) {
      document.addEventListener("DOMContentLoaded", startInlineBarObserver, { once: true });
      return;
    }
    renderInlineContextBar();
    const obs = new MutationObserver(() => {
      if (!document.getElementById("glic-input-context-bar")) {
        scheduleInlineBarCheck();
      }
    });
    obs.observe(document.body, { childList: true, subtree: true });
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
        } else if (msg.type === "NEW_VIDEO_CHAT") {
          if (/\/app\/[A-Za-z0-9_-]+/.test(location.pathname)) {
            const newChatBtn =
              document.querySelector('a[href$="/app"]') ||
              document.querySelector('button[aria-label*="发起新对话"], button[aria-label*="New chat"]');
            if (newChatBtn) {
              newChatBtn.click();
            } else {
              const m = location.pathname.match(/^\/u\/\d+/);
              location.href = "https://gemini.google.com" + (m ? m[0] : "") + "/app";
            }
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

  injectStyles();
  injectPageBridge();
  connectBackground();
  startInlineBarObserver();
})();
