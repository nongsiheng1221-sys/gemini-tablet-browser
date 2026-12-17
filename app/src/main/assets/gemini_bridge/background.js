// 转发原生层 INJECT_CONTEXT 与 NEW_VIDEO_CHAT 指令到 gemini.google.com 内容脚本
const contentPorts = new Set();
let nativePort = null;

function broadcastToContent(msg) {
  for (const p of contentPorts) {
    try {
      p.postMessage(msg);
    } catch (e) {
      contentPorts.delete(p);
    }
  }
}

function connectNativeHost() {
  try {
    nativePort = browser.runtime.connectNative("gemini_bridge");
    nativePort.onMessage.addListener((msg) => {
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "INJECT_CONTEXT" || msg.type === "NEW_VIDEO_CHAT") {
        broadcastToContent(msg);
      }
    });
    nativePort.onDisconnect.addListener(() => {
      nativePort = null;
      setTimeout(connectNativeHost, 1200);
    });
    nativePort.postMessage({ type: "READY" });
  } catch (e) {
    setTimeout(connectNativeHost, 1200);
  }
}

connectNativeHost();

browser.runtime.onConnect.addListener((port) => {
  if (port.name !== "gemini-content") return;
  contentPorts.add(port);
  port.onDisconnect.addListener(() => {
    contentPorts.delete(port);
  });
});
