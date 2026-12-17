// 双向桥接 Android 原生端与 gemini.google.com 内容脚本（零附件版）
let latestState = {
  type: "SYNC_CONTEXT_STATE",
  shareEnabled: true,
  title: "哔哩哔哩",
  url: "",
  isVideo: false,
  extraRefs: []
};
const contentPorts = new Set();
let nativePort = null;

function broadcastToContent(msg) {
  for (const p of contentPorts) {
    try {
      p.postMessage(msg);
    } catch (_) {
      contentPorts.delete(p);
    }
  }
}

function connectNativeHost() {
  try {
    nativePort = browser.runtime.connectNative("gemini_bridge");
    nativePort.onMessage.addListener((msg) => {
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "SYNC_CONTEXT_STATE") {
        latestState = msg;
      }
      broadcastToContent(msg);
    });
    nativePort.onDisconnect.addListener(() => {
      nativePort = null;
      setTimeout(connectNativeHost, 1200);
    });
    nativePort.postMessage({ type: "READY" });
  } catch (_) {
    setTimeout(connectNativeHost, 1200);
  }
}

connectNativeHost();

const FORWARD_TO_NATIVE_TYPES = new Set([
  "BEFORE_SEND",
  "CONTEXT_SENT_ACK",
  "SEEK_VIDEO",
  "TOGGLE_SHARE",
  "ADD_REF_TAB",
  "REMOVE_REF_TAB",
  "INLINE_CAPSULE_MOUNTED"
]);

browser.runtime.onConnect.addListener((port) => {
  if (port.name !== "gemini-content") return;
  contentPorts.add(port);
  try {
    port.postMessage(latestState);
  } catch (_) {}

  port.onMessage.addListener((msg) => {
    if (!msg || !FORWARD_TO_NATIVE_TYPES.has(msg.type)) return;
    if (nativePort) {
      try {
        nativePort.postMessage(msg);
        return;
      } catch (_) {}
    }
    if (msg.type === "BEFORE_SEND") {
      try {
        port.postMessage({
          type: "BEFORE_SEND_RESULT",
          requestId: msg.requestId,
          action: "PASS_THROUGH"
        });
      } catch (_) {}
    }
  });

  port.onDisconnect.addListener(() => {
    contentPorts.delete(port);
  });
});
