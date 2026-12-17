// 双向桥接 Android 原生端与 gemini.google.com 内容脚本
let latestSync = {
  shareEnabled: true,
  contextId: 0
};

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
      if (msg.type === "SYNC_STATE") {
        latestSync = {
          shareEnabled: Boolean(msg.shareEnabled),
          contextId: Number(msg.contextId || 0)
        };
        broadcastToContent(msg);
      } else if (msg.type === "VALIDATION_SNAPSHOT" || msg.type === "NEW_VIDEO_CHAT") {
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
  port.postMessage({ type: "SYNC_STATE", ...latestSync });

  port.onMessage.addListener((msg) => {
    if (msg && msg.type === "CAPTURE_AND_VALIDATE") {
      if (nativePort) {
        try {
          nativePort.postMessage(msg);
        } catch (e) {
          port.postMessage({
            type: "VALIDATION_SNAPSHOT",
            requestId: msg.requestId,
            status: "BLOCKED",
            reason: "与宿主浏览器通信暂时中断，请点右上角刷新侧边栏后重试。"
          });
        }
      } else {
        port.postMessage({
          type: "VALIDATION_SNAPSHOT",
          requestId: msg.requestId,
          status: "BLOCKED",
          reason: "正在连接宿主浏览器，请稍等 1 秒后重试。"
        });
      }
    }
  });

  port.onDisconnect.addListener(() => {
    contentPorts.delete(port);
  });
});
