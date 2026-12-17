// 双向桥接 Android 原生端与 gemini.google.com 内容脚本（支持实时标签更新 + 按需截屏与页面内容抓取）
let latestTab = {
  title: "哔哩哔哩 (゜-゜)つロ 干杯~-bilibili",
  url: "https://www.bilibili.com"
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
      if (msg.type === "PAGE_SNAPSHOT") {
        // 转发 Android 传回的实时视频截图 + 页面结构化文本快照给 content.js
        broadcastToContent(msg);
      } else if (msg.type === "NEW_VIDEO_CHAT") {
        if (msg.url) {
          latestTab = { title: msg.title || msg.url, url: msg.url };
        }
        broadcastToContent(msg);
      } else if (msg.url) {
        latestTab = {
          title: msg.title || msg.url,
          url: msg.url
        };
        broadcastToContent({ type: "TAB_UPDATE", payload: latestTab });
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
  port.postMessage({ type: "TAB_UPDATE", payload: latestTab });

  port.onMessage.addListener((msg) => {
    if (msg && msg.type === "CAPTURE_PAGE" && nativePort) {
      try {
        nativePort.postMessage(msg);
      } catch (e) {
        port.postMessage({ type: "PAGE_SNAPSHOT", requestId: msg.requestId, error: "native_disconnected" });
      }
    }
  });

  port.onDisconnect.addListener(() => {
    contentPorts.delete(port);
  });
});
