// 双向桥接 Android 原生端与 gemini.google.com 内容脚本
let latestSync = { shareEnabled: true };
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
      if (msg.type === "SYNC_SHARE") {
        latestSync = { shareEnabled: Boolean(msg.shareEnabled) };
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

browser.runtime.onConnect.addListener((port) => {
  if (port.name !== "gemini-content") return;
  contentPorts.add(port);
  port.postMessage({ type: "SYNC_SHARE", ...latestSync });

  port.onMessage.addListener((msg) => {
    if (!msg) return;
    if (msg.type === "BEFORE_SEND" || msg.type === "ATTACH_SENT_ACK") {
      if (nativePort) {
        try {
          nativePort.postMessage(msg);
        } catch (_) {
          if (msg.type === "BEFORE_SEND") {
            port.postMessage({ type: "BEFORE_SEND_RESULT", requestId: msg.requestId, action: "PASS_THROUGH" });
          }
        }
      } else if (msg.type === "BEFORE_SEND") {
        port.postMessage({ type: "BEFORE_SEND_RESULT", requestId: msg.requestId, action: "PASS_THROUGH" });
      }
    }
  });

  port.onDisconnect.addListener(() => {
    contentPorts.delete(port);
  });
});
