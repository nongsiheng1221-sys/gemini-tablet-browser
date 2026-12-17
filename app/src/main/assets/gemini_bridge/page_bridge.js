// 运行在 gemini.google.com 主世界（Main World）：将 page_context.md 与可选音频/截图静默挂载为输入附件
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

  function countAttachmentPreviews() {
    return document.querySelectorAll(
      'img[src^="blob:"], uploader-file-preview, .file-preview, [data-test-id*="file-preview"], button[aria-label*="移除"], button[aria-label*="Remove file"]'
    ).length;
  }

  async function mountFiles(files) {
    if (!files || files.length === 0) return false;
    const before = countAttachmentPreviews();
    const editor = findEditor();
    const dropHost =
      (editor && (editor.closest("input-container") || editor.closest(".input-area-container") || editor.parentElement)) ||
      document.body;

    // 1. 模拟 ClipboardEvent('paste') 静默挂载
    try {
      const dt = new DataTransfer();
      for (const f of files) dt.items.add(f);
      if (editor) editor.focus();
      (editor || dropHost).dispatchEvent(
        new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt })
      );
    } catch (_) {}

    await new Promise((r) => setTimeout(r, 260));
    if (countAttachmentPreviews() > before) return true;

    // 2. 模拟 DragEvent('drop') 静默挂载
    try {
      const dt2 = new DataTransfer();
      for (const f of files) dt2.items.add(f);
      dropHost.dispatchEvent(
        new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt2 })
      );
    } catch (_) {}

    await new Promise((r) => setTimeout(r, 260));
    if (countAttachmentPreviews() > before) return true;

    // 3. 兜底填入隐藏 <input type="file">
    try {
      const inputs = Array.from(document.querySelectorAll('input[type="file"]'));
      for (const input of inputs) {
        const dt3 = new DataTransfer();
        for (const f of files) dt3.items.add(f);
        input.files = dt3.files;
        input.dispatchEvent(new Event("change", { bubbles: true }));
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    } catch (_) {}

    await new Promise((r) => setTimeout(r, 280));
    return countAttachmentPreviews() > before;
  }

  window.addEventListener("message", async (event) => {
    if (event.source !== window || !event.data || event.data.type !== "GLIC_MOUNT_FILES") return;
    const { requestId, markdownText, audioBase64, audioMime, imageBase64 } = event.data;
    const files = [];

    if (markdownText) {
      files.push(new File([markdownText], "page_context.md", { type: "text/markdown" }));
    }
    if (audioBase64) {
      files.push(base64ToFile(audioBase64, "played_audio.webm", audioMime || "audio/webm"));
    } else if (imageBase64) {
      files.push(base64ToFile(imageBase64, "current_viewport.jpg", "image/jpeg"));
    }

    const ok = await mountFiles(files);
    window.postMessage({ type: "GLIC_MOUNT_FILES_RESULT", requestId, ok }, "*");
  });
})();
