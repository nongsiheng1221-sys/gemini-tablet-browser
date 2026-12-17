(function () {
  "use strict";

  let pendingAttachResolvers = new Map();
  let reqSeq = 1;

  // 1. 注入自定义 CSS：隐藏窄屏侧边栏多余的左侧边栏与宽边距，视觉 1:1 复刻桌面端侧边栏
  function injectNarrowSidebarCss() {
    if (document.getElementById("gtb-narrow-css")) return;
    const style = document.createElement("style");
    style.id = "gtb-narrow-css";
    style.textContent = `
      /* 窄屏侧边栏下隐藏多余的左侧历史导航栏，释放对话空间 */
      @media (max-width: 680px) {
        bard-sidenav,
        mat-sidenav,
        .sidenav-container > mat-sidenav {
          display: none !important;
          width: 0 !important;
        }
        .conversation-container,
        .chat-history,
        .input-area-container {
          max-width: 100% !important;
          padding-left: 8px !important;
          padding-right: 8px !important;
        }
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function injectPageBridge() {
    if (document.getElementById("gtb-page-bridge-script")) return;
    try {
      const s = document.createElement("script");
      s.id = "gtb-page-bridge-script";
      s.src = browser.runtime.getURL("page_bridge.js");
      (document.head || document.documentElement).appendChild(s);
    } catch (_) {}
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data) return;
    if (event.data.type === "GTB_ATTACH_FILES_RESULT") {
      const resolver = pendingAttachResolvers.get(event.data.requestId);
      if (resolver) {
        pendingAttachResolvers.delete(event.data.requestId);
        resolver(Boolean(event.data.ok));
      }
    }
  });

  function showToast(text, isError) {
    let el = document.getElementById("gtb-ephemeral-toast");
    if (!el) {
      el = document.createElement("div");
      el.id = "gtb-ephemeral-toast";
      el.style.cssText = [
        "position:fixed",
        "top:10px",
        "left:12px",
        "right:12px",
        "z-index:2147483647",
        "padding:8px 12px",
        "border-radius:10px",
        "font-size:12px",
        "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif",
        "box-shadow:0 3px 12px rgba(0,0,0,0.16)",
        "pointer-events:none",
        "transition:opacity 0.2s"
      ].join(";");
      document.body.appendChild(el);
    }
    el.style.background = isError ? "#fce8e6" : "#e8f0fe";
    el.style.color = isError ? "#c5221f" : "#1967d2";
    el.textContent = text;
    el.style.opacity = "1";
    clearTimeout(el._timer);
    el._timer = setTimeout(() => {
      el.style.opacity = "0";
    }, 2200);
  }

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

  function setShortPrompt(text) {
    const editor = findEditor();
    if (!editor || !text) return;
    editor.focus();
    if (editor.tagName === "TEXTAREA") {
      editor.value = text;
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    } else {
      editor.innerHTML = "";
      const p = document.createElement("p");
      p.textContent = text;
      editor.appendChild(p);
      editor.dispatchEvent(
        new InputEvent("input", { bubbles: true, cancelable: true, inputType: "insertText" })
      );
    }
  }

  function attachFilesInMainWorld(markdownText, imageBase64) {
    return new Promise((resolve) => {
      injectPageBridge();
      const id = `att_${Date.now()}_${reqSeq++}`;
      const timer = setTimeout(() => {
        pendingAttachResolvers.delete(id);
        resolve(false);
      }, 2200);
      pendingAttachResolvers.set(id, (ok) => {
        clearTimeout(timer);
        resolve(ok);
      });
      window.postMessage(
        {
          type: "GTB_ATTACH_FILES",
          requestId: id,
          markdownText: markdownText || "",
          imageBase64: imageBase64 || ""
        },
        "*"
      );
    });
  }

  async function waitSendButtonReady(maxWaitMs) {
    const start = Date.now();
    while (Date.now() - start < maxWaitMs) {
      const btn = findSendButton();
      if (btn && !btn.disabled && btn.getAttribute("aria-disabled") !== "true") {
        return btn;
      }
      await new Promise((r) => setTimeout(r, 120));
    }
    return findSendButton();
  }

  // 静默挂载 video_context.md 与 current_frame.png，绝不把长字幕/提示词塞进聊天气泡
  async function handleInjectContext(msg) {
    showToast("📎 正在静默挂载视频上下文...", false);
    const attached = await attachFilesInMainWorld(msg.markdownText, msg.imageBase64);
    if (!attached) {
      showToast("⚠️ 附件挂载未就绪，请先登录 Gemini 或点击输入框后重试", true);
      return;
    }

    if (msg.autoSend && msg.shortPrompt) {
      setShortPrompt(msg.shortPrompt);
      await new Promise((r) => setTimeout(r, 450));
      const sendBtn = await waitSendButtonReady(2500);
      if (sendBtn) {
        sendBtn.click();
      }
    } else {
      showToast("✅ 已挂载视频上下文附件，请直接输入问题发送", false);
    }
  }

  function connectBackground() {
    try {
      const port = browser.runtime.connect({ name: "gemini-content" });
      port.onMessage.addListener((msg) => {
        if (!msg) return;
        if (msg.type === "INJECT_CONTEXT") {
          handleInjectContext(msg);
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
      port.onDisconnect.addListener(() => {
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
