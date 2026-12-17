// 桥接 Android 原生侧与 gemini.google.com 内容脚本
let latestTab = {
  title: "哔哩哔哩 (゜-゜)つロ 干杯~-bilibili",
  url: "https://www.bilibili.com"
};

const contentPorts = new Set();

function broadcastToContent(payload) {
  for (const p of contentPorts) {
    try {
      p.postMessage({ type: "TAB_UPDATE", payload });
    } catch (e) {
      contentPorts.delete(p);
    }
  }
}

// 连接 Android 原生层
let nativePort = null;
function connectNativeHost() {
  try {
    nativePort = browser.runtime.connectNative("gemini_bridge");
    nativePort.onMessage.addListener((msg) => {
      if (msg && typeof msg === "object" && msg.url) {
        latestTab = {
          title: msg.title || msg.url,
          url: msg.url
        };
        broadcastToContent(latestTab);
      }
    });
    nativePort.onDisconnect.addListener(() => {
      nativePort = null;
      setTimeout(connectNativeHost, 1500);
    });
    // 通知原生端扩展已就绪，请下发当前左侧网页信息
    nativePort.postMessage({ type: "READY" });
  } catch (e) {
    setTimeout(connectNativeHost, 1500);
  }
}

connectNativeHost();

// 接收来自 gemini.google.com 页面 content.js 的长连接
browser.runtime.onConnect.addListener((port) => {
  if (port.name !== "gemini-content") return;
  contentPorts.add(port);
  // 刚连上立刻同步一次当前左侧网页信息
  port.postMessage({ type: "TAB_UPDATE", payload: latestTab });
  port.onDisconnect.addListener(() => {
    contentPorts.delete(port);
  });
});
