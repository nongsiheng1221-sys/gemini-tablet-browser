(function () {
  "use strict";

  let currentTab = {
    title: "哔哩哔哩 (゜-゜)つロ 干杯~-bilibili",
    url: "https://www.bilibili.com"
  };
  let dismissedUrl = "";
  let isInjectingSend = false;

  const BILI_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" xmlns="http://www.w3.org/2000/svg" style="flex-shrink:0"><path d="M7.5 3.5L10 6H14L16.5 3.5" stroke="#00A1D6" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><rect x="3" y="6" width="18" height="13" rx="3.5" stroke="#00A1D6" stroke-width="1.8"/><circle cx="9" cy="12.5" r="1.3" fill="#00A1D6"/><circle cx="15" cy="12.5" r="1.3" fill="#00A1D6"/></svg>`;
  const WEB_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" xmlns="http://www.w3.org/2000/svg" style="flex-shrink:0"><circle cx="12" cy="12" r="9" stroke="#1A73E8" stroke-width="1.8"/><path d="M3.6 9H20.4M3.6 15H20.4M12 3C9.5 6 9.5 18 12 21C14.5 18 14.5 6 12 3Z" stroke="#1A73E8" stroke-width="1.5"/></svg>`;

  function injectStyles() {
    if (document.getElementById("gtb-share-style")) return;
    const style = document.createElement("style");
    style.id = "gtb-share-style";
    style.textContent = `
      #gtb-share-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 8px 12px 6px 14px;
        margin: 0 0 2px 0;
        background: transparent;
        border-bottom: 1px solid rgba(0, 0, 0, 0.06);
        font-family: "Google Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        color: #1f1f1f;
        box-sizing: border-box;
        width: 100%;
        z-index: 9999;
      }
      #gtb-share-bar.gtb-floating {
        position: fixed;
        bottom: 92px;
        left: 12px;
        right: 12px;
        width: auto;
        background: #ffffff;
        border: 1px solid #e0e3e7;
        border-radius: 16px;
        box-shadow: 0 2px 10px rgba(0, 0, 0, 0.08);
        padding: 9px 12px 9px 14px;
      }
      .gtb-left {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
        flex: 1;
      }
      .gtb-text-wrap {
        display: flex;
        flex-direction: column;
        min-width: 0;
        flex: 1;
      }
      .gtb-title {
        font-size: 13px;
        font-weight: 500;
        color: #1f1f1f;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        line-height: 1.35;
      }
      .gtb-url {
        font-size: 11px;
        color: #5f6368;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        line-height: 1.25;
      }
      .gtb-close {
        background: transparent;
        border: none;
        width: 26px;
        height: 26px;
        border-radius: 50%;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        color: #444746;
        font-size: 15px;
        flex-shrink: 0;
        padding: 0;
      }
      .gtb-close:hover {
        background: rgba(0, 0, 0, 0.07);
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

  function findSendButton() {
    return (
      document.querySelector("button.send-button") ||
      document.querySelector('button[aria-label*="发送"]') ||
      document.querySelector('button[aria-label*="Send"]') ||
      document.querySelector('button[mattooltip*="发送"]') ||
      document.querySelector('button[mattooltip*="Send"]')
    );
  }

  function findInputCardHost() {
    const editor = findEditor();
    if (!editor) return null;
    // 优先寻找桌面端/移动端 Gemini 底部白色圆角输入卡片容器
    return (
      editor.closest(".input-area-container") ||
      editor.closest("fieldset") ||
      editor.closest(".text-input-field") ||
      editor.closest("input-container") ||
      editor.closest("rich-textarea")?.parentElement ||
      null
    );
  }

  function isSharingActive() {
    return Boolean(currentTab.url) && currentTab.url !== dismissedUrl;
  }

  function formatShortUrl(url) {
    return url.replace(/^https?:\/\/(www\.)?/i, "");
  }

  function renderShareBar() {
    injectStyles();
    let bar = document.getElementById("gtb-share-bar");

    if (!isSharingActive()) {
      if (bar) bar.style.display = "none";
      return;
    }

    const host = findInputCardHost();
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "gtb-share-bar";
      bar.innerHTML = `
        <div class="gtb-left">
          <span class="gtb-icon"></span>
          <div class="gtb-text-wrap">
            <div class="gtb-title"></div>
            <div class="gtb-url"></div>
          </div>
        </div>
        <button class="gtb-close" type="button" title="停止分享此标签页">✕</button>
      `;
      bar.querySelector(".gtb-close").addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        dismissedUrl = currentTab.url;
        bar.style.display = "none";
      });
    }

    if (host) {
      bar.classList.remove("gtb-floating");
      if (bar.parentElement !== host) {
        host.insertBefore(bar, host.firstChild);
      }
    } else if (document.body) {
      bar.classList.add("gtb-floating");
      if (bar.parentElement !== document.body) {
        document.body.appendChild(bar);
      }
    }

    const isBili = currentTab.url.includes("bilibili.com");
    bar.querySelector(".gtb-icon").innerHTML = isBili ? BILI_SVG : WEB_SVG;
    const shortTitle =
      currentTab.title.length > 26
        ? currentTab.title.slice(0, 26) + "..."
        : currentTab.title;
    bar.querySelector(".gtb-title").textContent = `正在分享“${shortTitle}”标签页`;
    bar.querySelector(".gtb-url").textContent = formatShortUrl(currentTab.url);
    bar.style.display = "flex";
  }

  // 在消息发出前，自动把当前识别到的完整网址无缝附带进输入框
  function attachSharedUrlIfNeeded() {
    if (!isSharingActive()) return false;
    const editor = findEditor();
    if (!editor) return false;

    const currentText =
      editor.tagName === "TEXTAREA"
        ? (editor.value || "").trim()
        : (editor.innerText || editor.textContent || "").trim();

    if (!currentText) return false;
    if (currentText.includes(currentTab.url)) return false;

    const prefix = `[当前分享的标签页：${currentTab.url}]`;
    if (editor.tagName === "TEXTAREA") {
      editor.value = `${prefix}\n${currentText}`;
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    } else {
      const p = document.createElement("p");
      p.textContent = prefix;
      editor.insertBefore(p, editor.firstChild);
      editor.dispatchEvent(
        new InputEvent("input", { bubbles: true, cancelable: true, inputType: "insertText" })
      );
    }
    return true;
  }

  // 捕获发送按钮按下瞬间（在 click 之前注入网址，确保 Quill/Angular 同步到最新内容）
  function handleSendPointer(e) {
    if (!isSharingActive() || isInjectingSend) return;
    const target = e.target;
    if (!target || typeof target.closest !== "function") return;
    const btn = target.closest(
      'button.send-button, button[aria-label*="发送"], button[aria-label*="Send"], button[mattooltip*="发送"], button[mattooltip*="Send"]'
    );
    if (btn && !btn.disabled) {
      attachSharedUrlIfNeeded();
    }
  }

  document.addEventListener("pointerdown", handleSendPointer, true);
  document.addEventListener("touchstart", handleSendPointer, true);

  // 捕获键盘回车发送
  document.addEventListener(
    "keydown",
    (e) => {
      if (isInjectingSend || !isSharingActive()) return;
      if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
      const editor = findEditor();
      if (!editor || (!editor.contains(e.target) && editor !== e.target)) return;

      const attached = attachSharedUrlIfNeeded();
      if (attached) {
        e.preventDefault();
        e.stopImmediatePropagation();
        isInjectingSend = true;
        setTimeout(() => {
          const sendBtn = findSendButton();
          if (sendBtn && !sendBtn.disabled) {
            sendBtn.click();
          }
          setTimeout(() => {
            isInjectingSend = false;
          }, 120);
        }, 40);
      }
    },
    true
  );

  // 连接 background.js 接收来自左侧 B 站浏览器的实时网址与标题推送
  function connectBackground() {
    try {
      const port = browser.runtime.connect({ name: "gemini-content" });
      port.onMessage.addListener((msg) => {
        if (msg && msg.type === "TAB_UPDATE" && msg.payload && msg.payload.url) {
          const prevUrl = currentTab.url;
          currentTab = {
            title: msg.payload.title || msg.payload.url,
            url: msg.payload.url
          };
          // 切换到新视频/新网页时，自动重新开启分享状态
          if (currentTab.url !== prevUrl && currentTab.url !== dismissedUrl) {
            dismissedUrl = "";
          }
          renderShareBar();
        }
      });
      port.onDisconnect.addListener(() => {
        setTimeout(connectBackground, 1500);
      });
    } catch (e) {
      setTimeout(connectBackground, 1500);
    }
  }

  connectBackground();

  // 监听 Gemini 单页应用 DOM 变化，确保状态条始终紧贴输入框正上方
  const observer = new MutationObserver(() => {
    const bar = document.getElementById("gtb-share-bar");
    if (isSharingActive() && (!bar || !document.contains(bar))) {
      renderShareBar();
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  setInterval(renderShareBar, 1200);
})();
