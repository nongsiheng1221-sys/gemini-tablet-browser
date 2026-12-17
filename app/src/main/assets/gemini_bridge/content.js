// 模块 3 核心内容脚本（v14 — 虚拟文件静默挂载 + CSS 隐藏附件卡片 + 防呆阻断校验）：
// 1. 彻底移除不可靠的网页状态机/RPC Hook，恢复 100% 稳定的官方文件上传通道（内存虚拟文件 page_context.md）；
// 2. 采用 GeckoView 原生 wrappedJSObject 构造主世界 File/DataTransfer，通过 4 级递进通道（Paste -> DragDrop -> FileInput -> 静默唤醒延迟上传器）确保 100% 挂载成功；
// 3. CSS + DOM 双重精准隐藏聊天记录与输入框内的 page_context.md 附件卡片（display: none !important），界面只保留纯文本提问与回答；
// 4. 防呆校验：若抓取到的页面内容为空或虚拟文件挂载/上传失败，明确打印 [Glic Guard] 错误日志并弹窗/胶囊告警，绝不静默发出空上下文消息；
// 5. 保留深浅色自适应「正在分享 + 添加参考页」胶囊栏与 AI 回复 [MM:SS] 点击跳转视频。
(function () {
  "use strict";

  const CONTEXT_FILENAME = "page_context.md";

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
  let pillBannerState = null; // null | { kind: "loading" | "ok" | "error", text: string }
  let pillBannerTimer = null;
  let pendingBeforeSend = new Map();
  let reqSeq = 1;

  // ===== 1. 注入窄屏 CSS + 隐藏 page_context.md 附件卡片 CSS + 深浅色胶囊样式 =====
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

      /* 核心要求 2：彻底隐藏聊天记录气泡中的 page_context.md 附件预览卡片 */
      user-query [data-glic-hidden-file="1"],
      .user-query-container [data-glic-hidden-file="1"],
      .chat-history [data-glic-hidden-file="1"],
      conversation-turn [data-glic-hidden-file="1"],
      [data-test-id*="user-query"] [data-glic-hidden-file="1"],
      user-query [aria-label*="page_context.md"],
      user-query [title*="page_context.md"],
      .user-query-container [aria-label*="page_context.md"],
      .user-query-container [title*="page_context.md"],
      user-query uploader-file-preview:has([aria-label*="page_context"]),
      user-query xap-file-preview:has([aria-label*="page_context"]) {
        display: none !important;
      }

      /* 输入框上传瞬间的 page_context.md 预览卡片设为 1px 全透明脱离文档流：
         既不打断 Angular 上传组件生命周期，又让视觉零闪烁、输入框零跳动 */
      input-container [data-glic-hidden-file="1"],
      .input-area-container [data-glic-hidden-file="1"] {
        position: absolute !important;
        width: 1px !important;
        height: 1px !important;
        opacity: 0 !important;
        overflow: hidden !important;
        pointer-events: none !important;
        margin: 0 !important;
        padding: 0 !important;
        border: 0 !important;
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
        max-width: 225px;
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
      .glic-ctx-chip.status-loading {
        border-color: #A8C7FA !important;
        background: rgba(168, 199, 250, 0.24) !important;
      }
      .glic-ctx-chip.status-ok {
        border-color: #81C995 !important;
        background: rgba(129, 201, 149, 0.22) !important;
      }
      .glic-ctx-chip.status-error {
        border-color: #F28B82 !important;
        background: rgba(242, 139, 130, 0.22) !important;
        color: #B3261E !important;
        max-width: 280px;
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

      /* 深色模式自适应 */
      body.dark-theme .glic-ctx-chip,
      [data-theme="dark"] .glic-ctx-chip {
        background: rgba(168, 199, 250, 0.14);
        border-color: rgba(168, 199, 250, 0.30);
        color: #E3E3E3;
      }
      body.dark-theme .glic-ctx-chip.status-error,
      [data-theme="dark"] .glic-ctx-chip.status-error {
        color: #F28B82 !important;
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

  function setPillBanner(kind, text, autoClearMs) {
    pillBannerState = kind ? { kind, text } : null;
    renderInlineContextBar();
    if (pillBannerTimer) {
      clearTimeout(pillBannerTimer);
      pillBannerTimer = null;
    }
    if (kind && autoClearMs > 0) {
      pillBannerTimer = setTimeout(() => {
        pillBannerState = null;
        renderInlineContextBar();
      }, autoClearMs);
    }
  }

  function emitGuardError(code, message) {
    console.error(`[Glic Guard] (${code}) ${message}`);
    setPillBanner("error", `⚠️ ${message}`, 5500);
    if (bgPort) {
      try {
        bgPort.postMessage({
          type: "GUARD_ALERT",
          code,
          message
        });
      } catch (_) {}
    }
  }

  // ===== 2. 精准识别并标记 page_context.md 附件预览卡片（绝不误伤用户文字气泡） =====
  function isPureContextFileCardElement(el) {
    if (!el || el.nodeType !== 1) return false;
    if (
      el.id === "glic-input-context-bar" ||
      el.querySelector(
        '#glic-input-context-bar, rich-textarea, [contenteditable="true"], textarea, .query-text, [data-test-id="user-query-text"]'
      )
    ) {
      return false;
    }
    const raw = (el.textContent || "").replace(/\s+/g, " ").trim();
    if (!raw.toLowerCase().includes("page_context")) return false;
    if (raw.length > 140) return false;

    // 剥离已知文件卡片固定词（文件名、后缀、图标字面量、文件大小），若还剩任何用户提问文字则立即停止上溯！
    const stripped = raw
      .replace(/page_context\.(md|txt)/gi, "")
      .replace(/\b(markdown|plain\s*text|text|md|txt|document|file|description|draft|article|insert_drive_file|close|cancel|clear|remove|uploading)\b/gi, "")
      .replace(/(文档|文本|文件|正在上传|上传中|移除|删除|取消)/g, "")
      .replace(/\b\d+(\.\d+)?\s*(b|kb|mb)\b/gi, "")
      .replace(/[\s·•\-_.,()/\\|✕×]+/g, "")
      .trim();

    return stripped.length === 0;
  }

  function tagContextFileCards() {
    if (!document.body) return;

    // 2A. 先标记带有 aria-label / title 属性的附件节点
    const attrMatches = document.querySelectorAll(
      '[aria-label*="page_context."], [title*="page_context."], [data-test-id*="file"]'
    );
    for (let i = 0; i < attrMatches.length; i++) {
      const node = attrMatches[i];
      if (!isPureContextFileCardElement(node)) continue;
      let card = node;
      while (
        card.parentElement &&
        card.parentElement !== document.body &&
        !card.parentElement.matches(
          "user-query, .user-query-container, conversation-turn, .chat-history, input-container, .input-area-container"
        ) &&
        isPureContextFileCardElement(card.parentElement)
      ) {
        card = card.parentElement;
      }
      if (card.getAttribute("data-glic-hidden-file") !== "1") {
        card.setAttribute("data-glic-hidden-file", "1");
      }
    }

    // 2B. 遍历文本节点捕获纯 <span>page_context.md</span> 渲染的卡片
    const scopes = document.querySelectorAll(
      "user-query, .user-query-container, conversation-turn, input-container, .input-area-container"
    );
    for (let s = 0; s < scopes.length; s++) {
      const scope = scopes[s];
      if (!(scope.textContent || "").includes("page_context.")) continue;
      const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
      let tNode;
      while ((tNode = walker.nextNode())) {
        const val = tNode.nodeValue || "";
        if (!val.includes("page_context.md") && !val.includes("page_context.txt")) continue;
        let el = tNode.parentElement;
        if (!el || !isPureContextFileCardElement(el)) continue;

        let card = el;
        while (
          card.parentElement &&
          card.parentElement !== scope &&
          card.parentElement !== document.body &&
          !card.parentElement.matches(
            "user-query, .user-query-container, conversation-turn, .chat-history, input-container, .input-area-container"
          ) &&
          isPureContextFileCardElement(card.parentElement)
        ) {
          card = card.parentElement;
        }
        if (card.getAttribute("data-glic-hidden-file") !== "1") {
          card.setAttribute("data-glic-hidden-file", "1");
        }
      }
    }
  }

  // ===== 3. 输入框与发送按钮查找 =====
  function findEditor() {
    return (
      document.querySelector('rich-textarea .ql-editor[contenteditable="true"]') ||
      document.querySelector('rich-textarea [contenteditable="true"]') ||
      document.querySelector('div[contenteditable="true"][role="textbox"]') ||
      document.querySelector("textarea")
    );
  }

  function getComposerRoot() {
    const ed = findEditor();
    return (
      document.querySelector("input-container") ||
      document.querySelector(".input-area-container") ||
      (ed && ed.closest("form, .input-area")) ||
      document.body
    );
  }

  function findSendButton() {
    const direct =
      document.querySelector("button.send-button") ||
      document.querySelector(".send-button-container button") ||
      document.querySelector("button.submit") ||
      document.querySelector('button[aria-label*="发送"]') ||
      document.querySelector('button[aria-label*="Send"]') ||
      document.querySelector('button[aria-label*="提交"]') ||
      document.querySelector('button[aria-label*="Submit"]') ||
      document.querySelector('button[mattooltip*="发送"]') ||
      document.querySelector('button[mattooltip*="Send"]');
    if (direct) return direct;

    const root = getComposerRoot();
    const icons = root.querySelectorAll("mat-icon");
    for (let i = 0; i < icons.length; i++) {
      const ic = icons[i];
      const name = (
        ic.getAttribute("fonticon") ||
        ic.getAttribute("data-mat-icon-name") ||
        ic.textContent ||
        ""
      )
        .trim()
        .toLowerCase();
      if (name === "send" || name === "arrow_upward") {
        const btn = ic.closest("button");
        if (btn) return btn;
      }
    }
    return null;
  }

  function isSendButtonTarget(el) {
    if (!el || typeof el.closest !== "function") return null;
    const btn = el.closest("button");
    if (!btn || btn.closest("#glic-input-context-bar")) return null;
    if (
      btn.matches(
        'button.send-button, .send-button-container button, button.submit, button[aria-label*="发送"], button[aria-label*="Send"], button[aria-label*="提交"], button[aria-label*="Submit"], button[mattooltip*="发送"], button[mattooltip*="Send"]'
      )
    ) {
      return btn;
    }
    const icons = btn.querySelectorAll("mat-icon");
    for (let i = 0; i < icons.length; i++) {
      const name = (
        icons[i].getAttribute("fonticon") ||
        icons[i].getAttribute("data-mat-icon-name") ||
        icons[i].textContent ||
        ""
      )
        .trim()
        .toLowerCase();
      if (name === "send" || name === "arrow_upward") return btn;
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

  function isButtonEnabled(btn) {
    if (!btn) return false;
    return (
      !btn.disabled &&
      btn.getAttribute("aria-disabled") !== "true" &&
      !btn.classList.contains("mat-mdc-button-disabled") &&
      !btn.classList.contains("disabled")
    );
  }

  // ===== 4. 虚拟文件 page_context.md 挂载检测与 4 级递进静默挂载流水线 =====
  function countComposerAttachments() {
    const root = getComposerRoot();
    if (!root) return 0;
    const textHits = ((root.textContent || "").match(/page_context\.(md|txt)/gi) || []).length;
    const nodes = root.querySelectorAll(
      'uploader-file-preview, xap-file-preview, .file-preview, .attachment-preview, [data-test-id*="file-preview"], [data-test-id*="attachment"], [aria-label*="page_context."], [title*="page_context."]'
    );
    return textHits + nodes.length;
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  async function mountVirtualContextFile(markdownText) {
    const diag = [];
    const beforeCount = countComposerAttachments();
    const editor = findEditor();
    const composerRoot = getComposerRoot();
    const pageWin = window.wrappedJSObject;

    // 构造双份 DataTransfer：
    // 1) pageDt 属于主世界 (pageWin)，供 ClipboardEvent / DragEvent 给 Angular 直接读取；
    // 2) csDt 属于内容脚本 Xray WebIDL，供 HTMLInputElement.files 直接赋值。
    let pageDt = null;
    if (pageWin && typeof cloneInto === "function") {
      try {
        const parts = cloneInto([markdownText], pageWin);
        const opts = cloneInto({ type: "text/plain", lastModified: Date.now() }, pageWin);
        const pageFile = new pageWin.File(parts, CONTEXT_FILENAME, opts);
        pageDt = new pageWin.DataTransfer();
        pageDt.items.add(pageFile);
      } catch (e) {
        diag.push(`pageDt_err:${e && e.message ? e.message : e}`);
      }
    }

    let csDt = null;
    try {
      const csFile = new File([markdownText], CONTEXT_FILENAME, {
        type: "text/plain",
        lastModified: Date.now()
      });
      csDt = new DataTransfer();
      csDt.items.add(csFile);
    } catch (e) {
      diag.push(`csDt_err:${e && e.message ? e.message : e}`);
    }

    const checkMounted = () => {
      tagContextFileCards();
      return countComposerAttachments() > beforeCount;
    };

    // --- 通道 A：模拟主世界 ClipboardEvent('paste') ---
    if (pageDt && pageWin) {
      try {
        const pasteTarget = editor || composerRoot;
        if (editor) editor.focus();
        const pasteInit = cloneInto({ bubbles: true, cancelable: true }, pageWin);
        pasteInit.clipboardData = pageDt;
        const pasteEv = new pageWin.ClipboardEvent("paste", pasteInit);
        (pasteTarget.wrappedJSObject || pasteTarget).dispatchEvent(pasteEv);
        diag.push("paste_dispatched");
      } catch (e) {
        diag.push(`paste_err:${e && e.message ? e.message : e}`);
      }
      await sleep(280);
      if (checkMounted()) return { ok: true, channel: "paste", diag: diag.join("|") };
    }

    // --- 通道 B：模拟主世界 DragEvent('dragenter' -> 'dragover' -> 'drop') ---
    if (pageDt && pageWin) {
      try {
        const dropTargets = [
          document.querySelector("xap-deferred-uploader"),
          document.querySelector("uploader"),
          composerRoot,
          editor
        ].filter(Boolean);

        for (const target of dropTargets) {
          const rawTarget = target.wrappedJSObject || target;
          for (const evtName of ["dragenter", "dragover", "drop"]) {
            const dragInit = cloneInto({ bubbles: true, cancelable: true }, pageWin);
            dragInit.dataTransfer = pageDt;
            const dragEv = new pageWin.DragEvent(evtName, dragInit);
            rawTarget.dispatchEvent(dragEv);
          }
        }
        diag.push("drop_dispatched");
      } catch (e) {
        diag.push(`drop_err:${e && e.message ? e.message : e}`);
      }
      await sleep(300);
      if (checkMounted()) return { ok: true, channel: "drop", diag: diag.join("|") };
    }

    // 辅助函数：向指定 <input type="file"> 注入文件并触发 change/input
    const injectIntoFileInput = (inputEl) => {
      let assigned = false;
      if (csDt) {
        try {
          inputEl.files = csDt.files;
          assigned = inputEl.files && inputEl.files.length > 0;
        } catch (_) {}
      }
      if (!assigned && pageDt && inputEl.wrappedJSObject) {
        try {
          inputEl.wrappedJSObject.files = pageDt.files;
          assigned = true;
        } catch (_) {}
      }
      if (pageWin && inputEl.wrappedJSObject) {
        const evInit = cloneInto({ bubbles: true }, pageWin);
        inputEl.wrappedJSObject.dispatchEvent(new pageWin.Event("change", evInit));
        inputEl.wrappedJSObject.dispatchEvent(new pageWin.Event("input", evInit));
      } else {
        inputEl.dispatchEvent(new Event("change", { bubbles: true }));
        inputEl.dispatchEvent(new Event("input", { bubbles: true }));
      }
      return assigned;
    };

    // --- 通道 C：页面已有隐藏 <input type="file"> 直接赋值 ---
    const existingInputs = Array.from(document.querySelectorAll('input[type="file"]'));
    if (existingInputs.length > 0) {
      for (const inp of existingInputs) {
        try {
          injectIntoFileInput(inp);
        } catch (e) {
          diag.push(`inputC_err:${e && e.message ? e.message : e}`);
        }
      }
      diag.push(`existing_inputs:${existingInputs.length}`);
      await sleep(320);
      if (checkMounted()) return { ok: true, channel: "file_input", diag: diag.join("|") };
    }

    // --- 通道 D：静默拦截延迟上传器（点击 ＋ 唤醒 <input type="file"> 但阻止弹出系统文件选择器） ---
    if (pageWin && typeof exportFunction === "function") {
      const origInputClick = pageWin.HTMLInputElement.prototype.click;
      let intercepted = false;
      try {
        pageWin.HTMLInputElement.prototype.click = exportFunction(function () {
          try {
            const typeStr = String(this.type || "").toLowerCase();
            if (typeStr === "file") {
              intercepted = true;
              injectIntoFileInput(this);
              return;
            }
          } catch (_) {}
          return origInputClick.call(this.wrappedJSObject || this);
        }, pageWin);

        const plusBtn =
          composerRoot.querySelector(
            'xap-deferred-uploader button, uploader button, button.upload-card-button, button[aria-label*="上传"], button[aria-label*="添加"], button[aria-label*="Upload"], button[aria-label*="Add"]'
          ) ||
          Array.from(composerRoot.querySelectorAll("button")).find((b) => {
            if (b.closest("#glic-input-context-bar") || isSendButtonTarget(b)) return false;
            const txt = (b.textContent || "").trim().toLowerCase();
            return txt === "add" || txt === "add_2" || txt === "+" || txt === "attach_file";
          });

        if (plusBtn) {
          plusBtn.click();
          diag.push("plus_clicked");
          await sleep(180);

          if (!intercepted && !checkMounted()) {
            // 检查刚创建出来的 <input type="file"> 或弹出的「上传文件 / Upload files」菜单项
            const lazyInputs = Array.from(document.querySelectorAll('input[type="file"]'));
            if (lazyInputs.length > 0) {
              for (const li of lazyInputs) injectIntoFileInput(li);
              diag.push(`lazy_inputs:${lazyInputs.length}`);
            } else {
              const menuItems = Array.from(
                document.querySelectorAll(
                  '.cdk-overlay-container button, .cdk-overlay-container [role="menuitem"], mat-menu button, [data-test-id*="local"], [data-test-id*="upload"]'
                )
              );
              const uploadItem = menuItems.find((el) => {
                const t = ((el.textContent || "") + " " + (el.getAttribute("aria-label") || "")).toLowerCase();
                return (
                  t.includes("上传文件") ||
                  t.includes("本地") ||
                  t.includes("设备") ||
                  t.includes("upload file") ||
                  t.includes("files")
                );
              });
              if (uploadItem) {
                uploadItem.click();
                diag.push("upload_menuitem_clicked");
              }
            }
          }

          await sleep(320);
          // 若弹出了遮罩菜单则礼貌关闭
          const backdrop = document.querySelector(".cdk-overlay-backdrop");
          if (backdrop) backdrop.click();
        } else {
          diag.push("no_plus_btn");
        }
      } catch (e) {
        diag.push(`deferred_err:${e && e.message ? e.message : e}`);
      } finally {
        try {
          pageWin.HTMLInputElement.prototype.click = origInputClick;
        } catch (_) {}
      }

      if (checkMounted()) return { ok: true, channel: "deferred_uploader", diag: diag.join("|") };
    }

    return { ok: false, channel: "none", diag: diag.join("|") || "no_attachment_detected" };
  }

  async function waitUploadCompleteAndSendReady(maxWaitMs) {
    // 先等 260ms 让 Angular 进入上传中状态，防止在第 0 帧误点尚未刷新的按钮
    await sleep(260);
    const start = Date.now();
    const root = getComposerRoot();

    while (Date.now() - start < maxWaitMs) {
      tagContextFileCards();

      const spinner =
        root &&
        root.querySelector(
          'mat-progress-spinner, mat-spinner, [role="progressbar"], [aria-label*="上传中"], [aria-label*="Uploading"]'
        );
      const btn = findSendButton();
      if (!spinner && isButtonEnabled(btn)) {
        await sleep(120);
        const confirmBtn = findSendButton();
        if (isButtonEnabled(confirmBtn)) {
          return { ok: true, btn: confirmBtn };
        }
      }
      await sleep(130);
    }

    const fallbackBtn = findSendButton();
    return {
      ok: isButtonEnabled(fallbackBtn),
      btn: fallbackBtn
    };
  }

  // ===== 5. 发送拦截主流程（含空上下文防呆阻断与同视频追问免重传） =====
  function requestBeforeSendPackage(forceUpload) {
    return new Promise((resolve) => {
      if (!bgPort) connectBackground();
      if (!bgPort) {
        resolve({ action: "GUARD_BLOCK", reason: "侧边栏扩展通信未就绪，请重试" });
        return;
      }
      const id = `bs_${Date.now()}_${reqSeq++}`;
      const timer = setTimeout(() => {
        pendingBeforeSend.delete(id);
        resolve({ action: "GUARD_BLOCK", reason: "提取当前页面内容超时，已拦截空发送" });
      }, 4800);
      pendingBeforeSend.set(id, (data) => {
        clearTimeout(timer);
        resolve(data || { action: "GUARD_BLOCK", reason: "未收到页面内容响应" });
      });
      try {
        bgPort.postMessage({
          type: "BEFORE_SEND",
          requestId: id,
          forceUpload: Boolean(forceUpload)
        });
      } catch (_) {
        clearTimeout(timer);
        pendingBeforeSend.delete(id);
        resolve({ action: "GUARD_BLOCK", reason: "扩展通道发送失败" });
      }
    });
  }

  function triggerRealSend(btn) {
    const targetBtn = btn || findSendButton();
    const editor = findEditor();
    bypassNextSend = true;
    if (isButtonEnabled(targetBtn)) {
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

    // 发送后连续扫描几次 DOM，确保新生成的用户消息气泡里的附件卡片第一时间被隐藏
    for (const delay of [80, 250, 600, 1200, 2200]) {
      setTimeout(tagContextFileCards, delay);
    }
  }

  async function handleSendInterception(clickedBtn) {
    if (isIntercepting) return;
    const editor = findEditor();
    const userText = getEditorText(editor);
    if (!userText) return;

    isIntercepting = true;
    try {
      // 若当前聊天窗口没有任何历史对话（新对话首问），强制上传 page_context.md，防止旧指纹误放行
      const hasExistingTurns =
        document.querySelectorAll("user-query, model-response, .user-query-container").length > 0;
      const pkg = await requestBeforeSendPackage(!hasExistingTurns);

      if (!pkg) {
        emitGuardError("NULL_PKG", "无法读取当前页面上下文，已拦截发送");
        return;
      }

      // 1. 同视频后续追问（且本轮会话已成功上传过 page_context.md）：直接秒发不重传
      if (pkg.action === "PASS_THROUGH") {
        console.info("[Glic] 同一页面/视频后续追问，复用已上传上下文直接发送");
        triggerRealSend(clickedBtn);
        return;
      }

      // 2. 防呆校验 A：页面抓取内容为空或被原生端阻断
      if (pkg.action === "GUARD_BLOCK" || !pkg.markdownText || pkg.markdownText.trim().length < 24) {
        emitGuardError(
          "EMPTY_CONTEXT",
          pkg.reason || "当前页抓取内容为空，已阻断空上下文发送（可等页面加载完再试，或点 ✕ 关闭分享直接发）"
        );
        return;
      }

      // 3. 挂载内存虚拟文件 page_context.md
      setPillBanner("loading", "⏳ 正在同步当前页内容...", 0);
      const mountRes = await mountVirtualContextFile(pkg.markdownText);
      if (!mountRes.ok) {
        // 防呆校验 B：附件挂载失败时绝不静默发裸文本出去
        emitGuardError(
          "MOUNT_FAILED",
          `虚拟上下文挂载失败(${mountRes.diag})，已拦截发送以免空上下文提交`
        );
        return;
      }

      console.info(`[Glic] page_context.md 挂载成功 (通道: ${mountRes.channel}, 长度: ${pkg.markdownText.length})`);
      const readyRes = await waitUploadCompleteAndSendReady(8000);
      if (!readyRes.ok || !readyRes.btn) {
        emitGuardError("UPLOAD_NOT_READY", "上下文文件仍在上传或发送按钮未就绪，请再点一次发送");
        return;
      }

      // 4. 确认挂载并上传就绪：通知原生端记录指纹，触发真正发送
      if (bgPort && pkg.fingerprint) {
        try {
          bgPort.postMessage({
            type: "ATTACH_SENT_ACK",
            fingerprint: pkg.fingerprint
          });
        } catch (_) {}
      }
      setPillBanner("ok", `✅ 已附带“${contextState.title || "当前页"}”`, 2400);
      triggerRealSend(readyRes.btn);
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
      if (!btn || !isButtonEnabled(btn)) return;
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

  // ===== 6. AI 回复 [MM:SS] / [HH:MM:SS] 及区间 [MM:SS - MM:SS] 时间轴胶囊与双向跳转 =====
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
      scheduleDomPass(850);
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

  // ===== 7. 输入框上方「正在分享 + 添加参考页」轻量胶囊栏 =====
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
    let chipClass = "glic-ctx-chip" + (contextState.shareEnabled ? "" : " paused");
    if (pillBannerState) {
      chipClass += ` status-${pillBannerState.kind}`;
    }
    mainChip.className = chipClass;

    if (pillBannerState) {
      const bannerSpan = document.createElement("span");
      bannerSpan.className = "glic-ctx-label";
      bannerSpan.textContent = pillBannerState.text;
      mainChip.appendChild(bannerSpan);
    } else {
      const iconSpan = document.createElement("span");
      iconSpan.textContent = contextState.shareEnabled
        ? contextState.isVideo
          ? "📺"
          : "🌐"
        : "⏸";
      mainChip.appendChild(iconSpan);

      const labelSpan = document.createElement("span");
      labelSpan.className = "glic-ctx-label";
      labelSpan.textContent = contextState.shareEnabled
        ? `正在分享“${contextState.title || "当前页面"}”`
        : "已暂停分享当前页";
      mainChip.appendChild(labelSpan);
    }

    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "glic-ctx-close";
    toggleBtn.title = contextState.shareEnabled ? "暂停分享当前页" : "恢复分享当前页";
    toggleBtn.textContent = contextState.shareEnabled ? "✕" : "↺";
    toggleBtn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      pillBannerState = null;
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
        tagContextFileCards();
        if (!document.getElementById("glic-input-context-bar")) {
          renderInlineContextBar();
        }
        linkifyResponseTimestamps();
      } catch (_) {}
    }, delayMs || 220);
  }

  function startDomObservers() {
    if (!document.body) {
      document.addEventListener("DOMContentLoaded", startDomObservers, { once: true });
      return;
    }
    injectStyles();
    renderInlineContextBar();
    tagContextFileCards();
    const obs = new MutationObserver(() => {
      // 实时标记新出现的 page_context.md 卡片防止闪现，其余工作防抖执行
      tagContextFileCards();
      scheduleDomPass(320);
    });
    obs.observe(document.body, { childList: true, subtree: true });
    scheduleDomPass(450);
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

  injectStyles();
  connectBackground();
  startDomObservers();
})();
