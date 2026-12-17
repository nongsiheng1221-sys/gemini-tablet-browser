// 模块 3 内容脚本：
// 1. 注入窄屏 CSS 隐藏 Gemini 多余左侧栏与宽边距；
// 2. 拦截用户发送，仅在上下文有增量更新时静默挂载 page_context.md（及音频/截图）并自动触发真正发送；同页连续追问秒发不重传。
(function () {
  "use strict";

  let shareEnabled = true;
  let bgPort = null;
  let isIntercepting = false;
  let bypassNextSend = false;
  let pendingBeforeSend = new Map();
  let pendingMounts = new Map();
  let reqSeq = 1;

  function injectNarrowSidebarCss() {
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

  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data) return;
    if (event.data.type === "GLIC_MOUNT_FILES_RESULT") {
      const resolver = pendingMounts.get(event.data.requestId);
      if (resolver) {
        pendingMounts.delete(event.data.requestId);
        resolver(Boolean(event.data.ok));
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
    return (
      document.querySelector("button.send-button") ||
      document.querySelector('button[aria-label*="发送"]') ||
      document.querySelector('button[aria-label*="Send"]') ||
      document.querySelector('button[mattooltip*="发送"]') ||
      document.querySelector('button[mattooltip*="Send"]')
    );
  }

  function hasUserInput(editor) {
    if (!editor) return false;
    const text =
      editor.tagName === "TEXTAREA"
        ? (editor.value || "").trim()
        : (editor.innerText || editor.textContent || "").trim();
    return text.length > 0;
  }

  function requestBeforeSendPackage() {
    return new Promise((resolve) => {
      if (!bgPort) {
        resolve({ action: "PASS_THROUGH" });
        return;
      }
      const id = `bs_${Date.now()}_${reqSeq++}`;
      const timer = setTimeout(() => {
        pendingBeforeSend.delete(id);
        resolve({ action: "PASS_THROUGH" });
      }, 4500);
      pendingBeforeSend.set(id, (data) => {
        clearTimeout(timer);
        resolve(data || { action: "PASS_THROUGH" });
      });
      try {
        bgPort.postMessage({ type: "BEFORE_SEND", requestId: id });
      } catch (_) {
        clearTimeout(timer);
        pendingBeforeSend.delete(id);
        resolve({ action: "PASS_THROUGH" });
      }
    });
  }

  function mountFilesInMainWorld(pkg) {
    return new Promise((resolve) => {
      injectPageBridge();
      const id = `mnt_${Date.now()}_${reqSeq++}`;
      const timer = setTimeout(() => {
        pendingMounts.delete(id);
        resolve(false);
      }, 2500);
      pendingMounts.set(id, (ok) => {
        clearTimeout(timer);
        resolve(ok);
      });
      window.postMessage(
        {
          type: "GLIC_MOUNT_FILES",
          requestId: id,
          markdownText: pkg.markdownText || "",
          audioBase64: pkg.audioBase64 || "",
          audioMime: pkg.audioMime || "audio/webm",
          imageBase64: pkg.imageBase64 || ""
        },
        "*"
      );
    });
  }

  async function waitAttachmentAndSendReady(maxWaitMs) {
    const start = Date.now();
    while (Date.now() - start < maxWaitMs) {
      const uploading = document.querySelector('mat-progress-spinner, [aria-label*="上传中"], [aria-label*="Uploading"]');
      const btn = findSendButton();
      if (!uploading && btn && !btn.disabled && btn.getAttribute("aria-disabled") !== "true") {
        return btn;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    return findSendButton();
  }

  function triggerRealSend(btn) {
    const targetBtn = btn || findSendButton();
    if (!targetBtn) return;
    bypassNextSend = true;
    targetBtn.click();
    setTimeout(() => {
      bypassNextSend = false;
    }, 300);
  }

  async function handleSendInterception() {
    if (isIntercepting) return;
    const editor = findEditor();
    if (!hasUserInput(editor)) return;

    isIntercepting = true;
    try {
      const pkg = await requestBeforeSendPackage();
      if (!pkg || pkg.action !== "ATTACH_AND_SEND") {
        // 同页无增量变化或未共享：直接秒发，不重复上传
        triggerRealSend();
        return;
      }

      const mounted = await mountFilesInMainWorld(pkg);
      if (mounted) {
        // 等附件卡片上传完成且发送按钮恢复可点
        await new Promise((r) => setTimeout(r, 650));
        const sendBtn = await waitAttachmentAndSendReady(3500);
        if (bgPort && pkg.fingerprint) {
          try {
            bgPort.postMessage({ type: "ATTACH_SENT_ACK", fingerprint: pkg.fingerprint });
          } catch (_) {}
        }
        triggerRealSend(sendBtn);
      } else {
        // 附件挂载失败时优雅放行原消息，绝不卡死
        triggerRealSend();
      }
    } finally {
      isIntercepting = false;
    }
  }

  // 拦截点击发送按钮
  document.addEventListener(
    "click",
    (e) => {
      if (bypassNextSend || !shareEnabled) return;
      const target = e.target;
      if (!target || typeof target.closest !== "function") return;
      const btn = target.closest(
        'button.send-button, button[aria-label*="发送"], button[aria-label*="Send"], button[mattooltip*="发送"], button[mattooltip*="Send"]'
      );
      if (!btn || btn.disabled) return;
      if (!hasUserInput(findEditor())) return;

      e.preventDefault();
      e.stopImmediatePropagation();
      handleSendInterception();
    },
    true
  );

  // 拦截回车发送
  document.addEventListener(
    "keydown",
    (e) => {
      if (bypassNextSend || !shareEnabled) return;
      if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
      const editor = findEditor();
      if (!editor || (!editor.contains(e.target) && editor !== e.target)) return;
      if (!hasUserInput(editor)) return;

      e.preventDefault();
      e.stopImmediatePropagation();
      handleSendInterception();
    },
    true
  );

  function connectBackground() {
    try {
      bgPort = browser.runtime.connect({ name: "gemini-content" });
      bgPort.onMessage.addListener((msg) => {
        if (!msg) return;
        if (msg.type === "SYNC_SHARE") {
          shareEnabled = Boolean(msg.shareEnabled);
        } else if (msg.type === "BEFORE_SEND_RESULT" && msg.requestId) {
          const resolver = pendingBeforeSend.get(msg.requestId);
          if (resolver) {
            pendingBeforeSend.delete(msg.requestId);
            resolver(msg);
          }
        } else if (msg.type === "NEW_VIDEO_CHAT") {
          if (/\/app\/[A-Za-z0-9_-]+/.test(location.pathname)) {
            const newChatBtn =
              document.querySelector('a[href="/app"]') ||
              document.querySelector('button[aria-label*="发起新对话"], button[aria-label*="New chat"]');
            if (newChatBtn) {
              newChatBtn.click();
            } else {
              location.href = "https://gemini.google.com/app";
            }
          }
        }
      });
      bgPort.onDisconnect.addListener(() => {
        bgPort = null;
        setTimeout(connectBackground, 1200);
      });
    } catch (_) {
      setTimeout(connectBackground, 1200);
    }
  }

  injectNarrowSidebarCss();
  injectPageBridge();
  connectBackground();
})();
