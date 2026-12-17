// 运行在 gemini.google.com 主世界（Main World），负责将内存中的 video_context.md 与 current_frame.png 静默挂载为输入附件
(function () {
  "use strict";

  function base64ToFile(base64, filename, mimeType) {
    const byteString = atob(base64);
    const ab = new ArrayBuffer(byteString.length);
    const ia = new Uint8Array(ab);
    for (let i = 0; i < byteString.length; i++) {
      ia[i] = byteString.charCodeAt(i);
    }
    return new File([ab], filename, { type: mimeType });
  }

  function findEditor() {
    return (
      document.querySelector('rich-textarea .ql-editor[contenteditable="true"]') ||
      document.querySelector('rich-textarea [contenteditable="true"]') ||
      document.querySelector('div[contenteditable="true"][role="textbox"]') ||
      document.querySelector("textarea")
    );
  }

  function countPreviews() {
    return document.querySelectorAll(
      'img[src^="blob:"], uploader-file-preview, .file-preview, [data-test-id*="file-preview"], button[aria-label*="移除"], button[aria-label*="Remove file"]'
    ).length;
  }

  async function dispatchFilesToGemini(files) {
    if (!files || files.length === 0) return false;
    const beforeCount = countPreviews();
    const editor = findEditor();
    const dropHost =
      (editor && (editor.closest("input-container") || editor.closest(".input-area-container") || editor.parentElement)) ||
      document.body;

    // 方式 1：构造 ClipboardEvent('paste') 静默粘贴文件
    try {
      const dt = new DataTransfer();
      for (const f of files) dt.items.add(f);
      if (editor) editor.focus();
      const pasteEvt = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: dt
      });
      (editor || dropHost).dispatchEvent(pasteEvt);
    } catch (_) {}

    await new Promise((r) => setTimeout(r, 260));
    if (countPreviews() > beforeCount) return true;

    // 方式 2：构造 DragEvent('drop') 模拟拖拽挂载
    try {
      const dt2 = new DataTransfer();
      for (const f of files) dt2.items.add(f);
      const dropEvt = new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        dataTransfer: dt2
      });
      dropHost.dispatchEvent(dropEvt);
    } catch (_) {}

    await new Promise((r) => setTimeout(r, 260));
    if (countPreviews() > beforeCount) return true;

    // 方式 3：直接填入隐藏 <input type="file">
    try {
      const fileInputs = Array.from(document.querySelectorAll('input[type="file"]'));
      for (const input of fileInputs) {
        const dt3 = new DataTransfer();
        for (const f of files) dt3.items.add(f);
        input.files = dt3.files;
        input.dispatchEvent(new Event("change", { bubbles: true }));
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    } catch (_) {}

    await new Promise((r) => setTimeout(r, 280));
    return countPreviews() > beforeCount;
  }

  window.addEventListener("message", async (event) => {
    if (event.source !== window || !event.data || event.data.type !== "GTB_ATTACH_FILES") return;
    const { requestId, markdownText, imageBase64 } = event.data;
    const files = [];
    if (markdownText) {
      files.push(new File([markdownText], "video_context.md", { type: "text/markdown" }));
    }
    if (imageBase64) {
      files.push(base64ToFile(imageBase64, "current_frame.png", "image/jpeg"));
    }
    const ok = await dispatchFilesToGemini(files);
    window.postMessage({ type: "GTB_ATTACH_FILES_RESULT", requestId, ok }, "*");
  });
})();
