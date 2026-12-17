(function () {
  "use strict";

  let currentTab = {
    title: "哔哩哔哩 (゜-゜)つロ 干杯~-bilibili",
    url: "https://www.bilibili.com"
  };
  let dismissedUrl = "";
  let bgPort = null;
  let isProcessingSend = false;
  let bypassNextSend = false;
  let pendingSnapshots = new Map();
  let pendingImageAttaches = new Map();
  let reqSeq = 1;

  const BILI_SVG = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" xmlns="http://www.w3.org/2000/svg" style="flex-shrink:0"><path d="M7.5 3.5L10 6H14L16.5 3.5" stroke="#00A1D6" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><rect x="3" y="6" width="18" height="13" rx="3.5" stroke="#00A1D6" stroke-width="1.9"/><circle cx="9" cy="12.5" r="1.3" fill="#00A1D6"/><circle cx="15" cy="12.5" r="1.3" fill="#00A1D6"/></svg>`;
  const WEB_SVG = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" xmlns="http://www.w3.org/2000/svg" style="flex-shrink:0"><circle cx="12" cy="12" r="9" stroke="#4285F4" stroke-width="1.9"/><path d="M3.6 9H20.4M3.6 15H20.4M12 3C9.5 6 9.5 18 12 21C14.5 18 14.5 6 12 3Z" stroke="#4285F4" stroke-width="1.5"/></svg>`;

  // 注入主世界辅助脚本（用于无感上传实时网页截图）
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
    if (event.data.type === "GTB_ATTACH_IMAGE_RESULT") {
      const resolver = pendingImageAttaches.get(event.data.requestId);
      if (resolver) {
        pendingImageAttaches.delete(event.data.requestId);
        resolver(Boolean(event.data.ok));
      }
    }
  });

  function isDarkTheme() {
    try {
      const bg = getComputedStyle(document.body).backgroundColor || "";
      const m = bg.match(/\d+/g);
      if (m && m.length >= 3) {
        const lum = 0.299 * Number(m[0]) + 0.587 * Number(m[1]) + 0.114 * Number(m[2]);
        return lum < 128;
      }
    } catch (_) {}
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  }

  function injectStyles() {
    if (document.getElementById("gtb-share-style")) return;
    const style = document.createElement("style");
    style.id = "gtb-share-style";
    style.textContent = `
      #gtb-share-bar {
        position: fixed;
        left: 12px;
        right: 12px;
        bottom: 76px;
        height: 32px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding: 0 8px 0 12px;
        border-radius: 16px;
        font-family: "Google Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        box-sizing: border-box;
        z-index: 2147483640;
        pointer-events: auto;
        transition: background-color 0.15s, border-color 0.15s, bottom 0.12s;
      }
      #gtb-share-bar.gtb-light {
        background: rgba(255, 255, 255, 0.96);
        color: #1f1f1f;
        border: 1px solid #dadce0;
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.08);
      }
      #gtb-share-bar.gtb-dark {
        background: rgba(40, 42, 44, 0.96);
        color: #e3e3e3;
        border: 1px solid rgba(255, 255, 255, 0.14);
        box-shadow: 0 2px 10px rgba(0, 0, 0, 0.38);
      }
      .gtb-left {
        display: flex;
        align-items: center;
        gap: 7px;
        min-width: 0;
        flex: 1;
      }
      .gtb-title {
        font-size: 12.5px;
        font-weight: 500;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        line-height: 1;
      }
      .gtb-close {
        background: transparent;
        border: none;
        width: 24px;
        height: 24px;
        border-radius: 50%;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        color: inherit;
        opacity: 0.72;
        font-size: 14px;
        flex-shrink: 0;
        padding: 0;
      }
      .gtb-close:hover {
        opacity: 1;
        background: rgba(128, 128, 128, 0.18);
      }
    `;
    document.head.appendChild(style);
  }

  function findEditor() {
    return (
      document.querySelector('rich-textarea .ql-editor[contenteditable="true"]') ||
      document.querySelector('rich-textarea [contenteditable="true"]') ||
      document.querySelector('div[contenteditable="true"][role="textbox"]') ||
      document.querySelector("textarea")
    );
  }

  function findInputContainer() {
    const editor = findEditor();
    if (!editor) return null;
    return (
      editor.closest("input-container") ||
      editor.closest(".input-area-container") ||
      editor.closest(".text-input-field") ||
      editor.closest("fieldset") ||
      editor.parentElement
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

  function isSharingActive() {
    return Boolean(currentTab.url) && currentTab.url !== dismissedUrl;
  }

  function positionShareBar(bar) {
    const inputBox = findInputContainer();
    if (!inputBox) {
      bar.style.bottom = "76px";
      return;
    }
    const rect = inputBox.getBoundingClientRect();
    if (rect.height > 0 && rect.top > 40) {
      // 精准贴在底部输入卡片正上方 6px，绝不顶起或挤压输入框
      const bottomOffset = Math.max(12, Math.round(window.innerHeight - rect.top + 6));
      bar.style.bottom = `${bottomOffset}px`;
    }
  }

  function renderShareBar(statusOverride) {
    injectStyles();
    injectPageBridge();
    let bar = document.getElementById("gtb-share-bar");

    if (!isSharingActive()) {
      if (bar) bar.style.display = "none";
      return;
    }

    if (!bar) {
      bar = document.createElement("div");
      bar.id = "gtb-share-bar";
      bar.innerHTML = `
        <div class="gtb-left">
          <span class="gtb-icon"></span>
          <div class="gtb-title"></div>
        </div>
        <button class="gtb-close" type="button" title="停止分享此标签页">✕</button>
      `;
      bar.querySelector(".gtb-close").addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        dismissedUrl = currentTab.url;
        bar.style.display = "none";
      });
      document.body.appendChild(bar);
    }

    const dark = isDarkTheme();
    bar.classList.toggle("gtb-dark", dark);
    bar.classList.toggle("gtb-light", !dark);

    const isBili = currentTab.url.includes("bilibili.com");
    bar.querySelector(".gtb-icon").innerHTML = isBili ? BILI_SVG : WEB_SVG;

    if (statusOverride) {
      bar.querySelector(".gtb-title").textContent = statusOverride;
    } else {
      const cleanTitle = currentTab.title.replace(/_哔哩哔哩_bilibili$/i, "").trim();
      const shortTitle = cleanTitle.length > 22 ? cleanTitle.slice(0, 22) + "..." : cleanTitle;
      bar.querySelector(".gtb-title").textContent = `正在分享“${shortTitle}”标签页`;
    }

    positionShareBar(bar);
    bar.style.display = "flex";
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

  function requestNativeSnapshot() {
    return new Promise((resolve) => {
      if (!bgPort) {
        resolve(null);
        return;
      }
      const id = `req_${Date.now()}_${reqSeq++}`;
      const timer = setTimeout(() => {
        pendingSnapshots.delete(id);
        resolve(null);
      }, 2800);
      pendingSnapshots.set(id, (data) => {
        clearTimeout(timer);
        resolve(data);
      });
      try {
        bgPort.postMessage({ type: "CAPTURE_PAGE", requestId: id });
      } catch (_) {
        clearTimeout(timer);
        pendingSnapshots.delete(id);
        resolve(null);
      }
    });
  }

  function requestAttachImage(imageBase64) {
    return new Promise((resolve) => {
      if (!imageBase64) {
        resolve(false);
        return;
      }
      const id = `img_${Date.now()}_${reqSeq++}`;
      const timer = setTimeout(() => {
        pendingImageAttaches.delete(id);
        resolve(false);
      }, 1500);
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

  // 核心：1:1 复刻桌面端——发问瞬间同步抓左侧视频实时画面截图 + 页面结构化信息，再自动发给 Gemini 4
  async function handleInterceptedSend() {
    if (isProcessingSend) return;
    const editor = findEditor();
    const userQuestion = getEditorText(editor);
    if (!userQuestion) return;

    isProcessingSend = true;
    renderShareBar("⏳ 正在读取当前视频画面与信息...");

    try {
      const snapshot = await requestNativeSnapshot();
      let imageAttached = false;

      if (snapshot && snapshot.imageBase64) {
        imageAttached = await requestAttachImage(snapshot.imageBase64);
      }

      // 构造精简但高信息密度的网页上下文（配合实时视频画面截图，让 Gemini 4 和桌面端一样全面解读）
      const contextBlock =
        snapshot && snapshot.contextText
          ? snapshot.contextText
          : `网页标题：${currentTab.title}\n网页链接：${currentTab.url}`;

      const finalPrompt = imageAttached
        ? `【我当前正在浏览的左侧网页实时画面已作为图片附上，以下是网页结构化信息】\n${contextBlock}\n\n【我的问题】：${userQuestion}`
        : `【我当前正在浏览的左侧网页信息】\n${contextBlock}\n\n【我的问题】：${userQuestion}`;

      setEditorText(editor, finalPrompt);

      // 如果附带了图片，稍等 Gemini 完成缩略图挂载与上传就绪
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
      renderShareBar();
    }
  }

  // 拦截点击发送按钮
  document.addEventListener(
    "click",
    (e) => {
      if (bypassNextSend || !isSharingActive()) return;
      const target = e.target;
      if (!target || typeof target.closest !== "function") return;
      const btn = target.closest(
        'button.send-button, button[aria-label*="发送"], button[aria-label*="Send"], button[mattooltip*="发送"], button[mattooltip*="Send"]'
      );
      if (!btn || btn.disabled) return;
      const editor = findEditor();
      const text = getEditorText(editor);
      if (!text || text.includes("【我的问题】：")) return;

      e.preventDefault();
      e.stopImmediatePropagation();
      handleInterceptedSend();
    },
    true
  );

  // 拦截回车发送
  document.addEventListener(
    "keydown",
    (e) => {
      if (bypassNextSend || !isSharingActive()) return;
      if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
      const editor = findEditor();
      if (!editor || (!editor.contains(e.target) && editor !== e.target)) return;
      const text = getEditorText(editor);
      if (!text || text.includes("【我的问题】：")) return;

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
        if (msg.type === "TAB_UPDATE" && msg.payload && msg.payload.url) {
          const prevUrl = currentTab.url;
          currentTab = {
            title: msg.payload.title || msg.payload.url,
            url: msg.payload.url
          };
          if (currentTab.url !== prevUrl && currentTab.url !== dismissedUrl) {
            dismissedUrl = "";
          }
          renderShareBar();
        } else if (msg.type === "NEW_VIDEO_CHAT") {
          if (msg.url) {
            currentTab = { title: msg.title || msg.url, url: msg.url };
            dismissedUrl = "";
            renderShareBar();
          }
          // 若当前正处于某个旧视频的历史对话页（/app/xxxx），自动切回全新对话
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
        } else if (msg.type === "PAGE_SNAPSHOT" && msg.requestId) {
          const resolver = pendingSnapshots.get(msg.requestId);
          if (resolver) {
            pendingSnapshots.delete(msg.requestId);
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

  connectBackground();

  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", () => renderShareBar());
    window.visualViewport.addEventListener("scroll", () => renderShareBar());
  }
  window.addEventListener("resize", () => renderShareBar());
  setInterval(() => {
    if (!isProcessingSend) renderShareBar();
  }, 900);
})();
