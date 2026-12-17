// 运行在 gemini.google.com 主世界（Main World），绕开 Firefox Xray 限制，将实时页面截图作为图片附件无感投递给 Gemini 编辑器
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

  function hasImagePreview() {
    return Boolean(
      document.querySelector('img[src^="blob:"]') ||
        document.querySelector("uploader-file-preview") ||
        document.querySelector(".file-preview") ||
        document.querySelector('[data-test-id*="file-preview"]') ||
        document.querySelector('button[aria-label*="移除"], button[aria-label*="Remove file"]')
    );
  }

  async function attachScreenshot(base64) {
    if (!base64) return false;
    const file = base64ToFile(base64, "bilibili_screen.jpg", "image/jpeg");
    const editor = findEditor();
    const dropHost =
      (editor && (editor.closest("input-container") || editor.closest(".input-area-container") || editor.parentElement)) ||
      document.body;

    // 方式 1：构造 ClipboardEvent('paste') 派发到编辑器（Gemini 原生支持粘贴截图）
    try {
      const dt = new DataTransfer();
      dt.items.add(file);
      if (editor) editor.focus();
      const pasteEvt = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: dt
      });
      (editor || dropHost).dispatchEvent(pasteEvt);
    } catch (_) {}

    await new Promise((r) => setTimeout(r, 220));
    if (hasImagePreview()) return true;

    // 方式 2：构造 DragEvent('drop') 拖放投递到输入区
    try {
      const dt2 = new DataTransfer();
      dt2.items.add(file);
      const dropEvt = new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        dataTransfer: dt2
      });
      dropHost.dispatchEvent(dropEvt);
    } catch (_) {}

    await new Promise((r) => setTimeout(r, 220));
    if (hasImagePreview()) return true;

    // 方式 3：查找页面隐藏的 <input type="file"> 直接填入文件
    try {
      const fileInputs = Array.from(document.querySelectorAll('input[type="file"]'));
      for (const input of fileInputs) {
        const dt3 = new DataTransfer();
        dt3.items.add(file);
        input.files = dt3.files;
        input.dispatchEvent(new Event("change", { bubbles: true }));
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    } catch (_) {}

    await new Promise((r) => setTimeout(r, 250));
    return hasImagePreview();
  }

  window.addEventListener("message", async (event) => {
    if (event.source !== window || !event.data || event.data.type !== "GTB_ATTACH_IMAGE") return;
    const { requestId, imageBase64 } = event.data;
    const ok = await attachScreenshot(imageBase64);
    window.postMessage({ type: "GTB_ATTACH_IMAGE_RESULT", requestId, ok }, "*");
  });
})();
