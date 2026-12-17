(function () {
  "use strict";

  // 状态已由侧边栏顶部原生 Android 状态徽章栏统一显示，此处不再往 Gemini 底部注入悬浮条，彻底杜绝“顶起输入框”问题
  let shareEnabled = true;
  let currentContextId = 0;
  let bgPort = null;
  let isProcessingSend = false;
  let bypassNextSend = false;
  let pendingRequests = new Map();
  let pendingImageAttaches = new Map();
  let reqSeq = 1;

  function injectPageBridge() {
    if (document.getElementById("gtb-page-bridge-script")) return;
    try {
      const s = document.createElement("script");
      s.id = "gtb-page-bridge-script";
      s.src = browser.runtime.getURL("page_bridge.js");
      (document.head || document.documentElement).appendChild(s);
    } catch (_) {}
  }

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
        "padding:9px 14px",
        "border-radius:12px",
        "font-size:12.5px",
        "line-height:1.45",
        "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif",
        "box-shadow:0 4px 14px rgba(0,0,0,0.18)",
        "pointer-events:none",
        "transition:opacity 0.2s"
      ].join(";");
      document.body.appendChild(el);
    }
    el.style.background = isError ? "#fce8e6" : "#e8f0fe";
    el.style.color = isError ? "#c5221f" : "#1967d2";
    el.style.border = isError ? "1px solid #f6aea9" : "1px solid #d2e3fc";
    el.textContent = text;
    el.style.opacity = "1";
    clearTimeout(el._timer);
    el._timer = setTimeout(() => {
      el.style.opacity = "0";
    }, isError ? 3600 : 1800);
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data) return;
    if (event.data.type === "GTB_ATTACH_IMAGE_RESULT") {
      const resolver = pendingImageAttaches.get(event.data.requestId);
      if (resolver) {
        pendingImageAttaches.delete(event.data.requestId);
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

  function getEditorText(editor) {
    if (!editor) return "";
    return editor.tagName === "TEXTAREA"
      ? (editor.value || "").trim()
      : (editor.innerText || editor.textContent || "").trim();
  }

  function setEditorText(editor, fullText) {
    if (!editor) return;
    if (editor.tagName === "TEXTAREA") {
      editor.value = fullText;
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    } else {
      editor.innerHTML = "";
      const lines = fullText.split("\n");
      for (const line of lines) {
        const p = document.createElement("p");
        p.textContent = line || "\u200B";
        editor.appendChild(p);
      }
      editor.dispatchEvent(
        new InputEvent("input", { bubbles: true, cancelable: true, inputType: "insertText" })
      );
    }
  }

  function requestValidationAndSnapshot(userQuestion) {
    return new Promise((resolve) => {
      if (!bgPort) {
        resolve({ status: "BLOCKED", reason: "正在连接宿主浏览器，请稍后再试。" });
        return;
      }
      const id = `req_${Date.now()}_${reqSeq++}`;
      const sentContextId = currentContextId;
      const timer = setTimeout(() => {
        pendingRequests.delete(id);
        resolve({ status: "BLOCKED", reason: "读取当前视频超时，请重试。" });
      }, 3800);
      pendingRequests.set(id, (data) => {
        clearTimeout(timer);
        resolve(data);
      });
      try {
        bgPort.postMessage({
          type: "CAPTURE_AND_VALIDATE",
          requestId: id,
          expectedContextId: sentContextId,
          userQuestion: userQuestion
        });
      } catch (_) {
        clearTimeout(timer);
        pendingRequests.delete(id);
        resolve({ status: "BLOCKED", reason: "发送校验请求失败，请刷新侧边栏。" });
      }
    });
  }

  function requestAttachImage(imageBase64) {
    return new Promise((resolve) => {
      if (!imageBase64) {
        resolve(false);
        return;
      }
      injectPageBridge();
      const id = `img_${Date.now()}_${reqSeq++}`;
      const timer = setTimeout(() => {
        pendingImageAttaches.delete(id);
        resolve(false);
      }, 1600);
      pendingImageAttaches.set(id, (ok) => {
        clearTimeout(timer);
        resolve(ok);
      });
      window.postMessage({ type: "GTB_ATTACH_IMAGE", requestId: id, imageBase64 }, "*");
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

  async function handleInterceptedSend() {
    if (isProcessingSend) return;
    const editor = findEditor();
    const userQuestion = getEditorText(editor);
    if (!userQuestion) return;

    const startContextId = currentContextId;
    isProcessingSend = true;
    showToast("⏳ 正在校验当前视频并提取画面/字幕...", false);

    try {
      const res = await requestValidationAndSnapshot(userQuestion);

      // 再次校验 contextId：若等待期间用户切到了新视频，直接丢弃过期请求！
      if (currentContextId !== startContextId) {
        showToast("已切换到新视频，旧视频提问已自动取消。", true);
        return;
      }

      if (!res || res.status !== "OK") {
        showToast("⚠️ " + ((res && res.reason) || "当前视频无法读取，已拦截发送。"), true);
        return;
      }

      let imageAttached = false;
      if (res.imageBase64) {
        imageAttached = await requestAttachImage(res.imageBase64);
      }

      // 传图期间如果用户又切了新视频，立刻丢弃不发送
      if (currentContextId !== startContextId) {
        showToast("已切换到新视频，旧视频提问已自动取消。", true);
        return;
      }

      const finalPrompt = imageAttached
        ? res.promptWithImage || res.promptText
        : res.promptWithoutImage || res.promptText;

      setEditorText(editor, finalPrompt);

      if (imageAttached) {
        await new Promise((r) => setTimeout(r, 650));
      } else {
        await new Promise((r) => setTimeout(r, 100));
      }

      const sendBtn = await waitSendButtonReady(2000);
      bypassNextSend = true;
      if (sendBtn) {
        sendBtn.click();
      }
      setTimeout(() => {
        bypassNextSend = false;
      }, 300);
    } finally {
      isProcessingSend = false;
    }
  }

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
      const editor = findEditor();
      const text = getEditorText(editor);
      if (!text || text.includes("【严格问答约束")) return;

      e.preventDefault();
      e.stopImmediatePropagation();
      handleInterceptedSend();
    },
    true
  );

  document.addEventListener(
    "keydown",
    (e) => {
      if (bypassNextSend || !shareEnabled) return;
      if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
      const editor = findEditor();
      if (!editor || (!editor.contains(e.target) && editor !== e.target)) return;
      const text = getEditorText(editor);
      if (!text || text.includes("【严格问答约束")) return;

      e.preventDefault();
      e.stopImmediatePropagation();
      handleInterceptedSend();
    },
    true
  );

  function connectBackground() {
    try {
      bgPort = browser.runtime.connect({ name: "gemini-content" });
      bgPort.onMessage.addListener((msg) => {
        if (!msg) return;
        if (msg.type === "SYNC_STATE") {
          shareEnabled = Boolean(msg.shareEnabled);
          currentContextId = Number(msg.contextId || 0);
        } else if (msg.type === "NEW_VIDEO_CHAT") {
          currentContextId = Number(msg.contextId || currentContextId);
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
        } else if (msg.type === "VALIDATION_SNAPSHOT" && msg.requestId) {
          const resolver = pendingRequests.get(msg.requestId);
          if (resolver) {
            pendingRequests.delete(msg.requestId);
            resolver(msg);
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

  injectPageBridge();
  connectBackground();
})();
