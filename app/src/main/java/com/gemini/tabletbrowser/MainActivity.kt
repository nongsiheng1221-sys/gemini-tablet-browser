package com.gemini.tabletbrowser

import android.annotation.SuppressLint
import android.content.res.Configuration
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.View
import android.view.inputmethod.EditorInfo
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ProgressBar
import androidx.appcompat.app.AppCompatActivity
import org.json.JSONObject
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoRuntime
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.GeckoSessionSettings
import org.mozilla.geckoview.GeckoView
import org.mozilla.geckoview.WebExtension

class MainActivity : AppCompatActivity() {

    companion object {
        private var sharedRuntime: GeckoRuntime? = null
        private var bridgeExtensionInstalled = false
    }

    private lateinit var mainWebView: WebView
    private lateinit var geminiGeckoView: GeckoView
    private lateinit var geminiSidebar: LinearLayout
    private lateinit var etUrl: EditText
    private lateinit var progressBar: ProgressBar

    private lateinit var geckoSession: GeckoSession
    private var nativePort: WebExtension.Port? = null
    private var isGeminiLoaded = false

    private var currentPageTitle = "哔哩哔哩 (゜-゜)つロ 干杯~-bilibili"
    private var currentPageUrl = "https://www.bilibili.com"
    private var lastPushedKey = ""

    private val geminiUrl = "https://gemini.google.com/app"
    private val homeUrl = "https://www.bilibili.com"
    private val desktopUa =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

    private val syncHandler = Handler(Looper.getMainLooper())
    private val tabSyncRunnable = object : Runnable {
        override fun run() {
            pollLeftTabMeta()
            syncHandler.postDelayed(this, 1000L)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        mainWebView = findViewById(R.id.mainWebView)
        geminiGeckoView = findViewById(R.id.geminiGeckoView)
        geminiSidebar = findViewById(R.id.geminiSidebar)
        etUrl = findViewById(R.id.etUrl)
        progressBar = findViewById(R.id.progressBar)

        adjustSidebarWidth()
        setupLeftWebView()
        setupRightGeckoView()

        findViewById<Button>(R.id.btnBack).setOnClickListener {
            if (mainWebView.canGoBack()) mainWebView.goBack()
        }
        findViewById<Button>(R.id.btnForward).setOnClickListener {
            if (mainWebView.canGoForward()) mainWebView.goForward()
        }
        findViewById<Button>(R.id.btnReload).setOnClickListener {
            mainWebView.reload()
        }

        etUrl.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_GO || actionId == EditorInfo.IME_ACTION_DONE) {
                loadInputUrl(etUrl.text.toString())
                true
            } else {
                false
            }
        }

        findViewById<Button>(R.id.btnToggleGemini).setOnClickListener {
            toggleGeminiSidebar()
        }
        findViewById<Button>(R.id.btnCloseGemini).setOnClickListener {
            geminiSidebar.visibility = View.GONE
        }
        findViewById<Button>(R.id.btnReloadGemini).setOnClickListener {
            geckoSession.reload()
        }

        mainWebView.loadUrl(homeUrl)
        syncHandler.postDelayed(tabSyncRunnable, 1200L)
    }

    private fun adjustSidebarWidth() {
        val screenWidthPx = resources.displayMetrics.widthPixels
        val density = resources.displayMetrics.density
        val minWidthPx = (320 * density).toInt()
        val targetWidthPx = (screenWidthPx * 0.36f).toInt().coerceAtLeast(minWidthPx)
            .coerceAtMost((screenWidthPx * 0.55f).toInt())
        val params = geminiSidebar.layoutParams
        params.width = targetWidthPx
        geminiSidebar.layoutParams = params
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupLeftWebView() {
        val settings = mainWebView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.databaseEnabled = true
        settings.mediaPlaybackRequiresUserGesture = false
        settings.useWideViewPort = true
        settings.loadWithOverviewMode = true
        settings.setSupportZoom(true)
        settings.builtInZoomControls = true
        settings.displayZoomControls = false
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
        settings.userAgentString = desktopUa

        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(mainWebView, true)

        mainWebView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val url = request?.url?.toString() ?: return false
                // 拦截 B 站唤起外部 App 的协议，留在当前浏览器内看课
                if (!url.startsWith("http://") && !url.startsWith("https://")) {
                    return true
                }
                return false
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                onLeftTabChanged(view?.title, url)
            }

            override fun doUpdateVisitedHistory(view: WebView?, url: String?, isReload: Boolean) {
                super.doUpdateVisitedHistory(view, url, isReload)
                onLeftTabChanged(view?.title, url)
            }
        }

        mainWebView.webChromeClient = object : WebChromeClient() {
            override fun onReceivedTitle(view: WebView?, title: String?) {
                super.onReceivedTitle(view, title)
                onLeftTabChanged(title, view?.url)
            }

            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                if (newProgress < 100) {
                    progressBar.visibility = View.VISIBLE
                    progressBar.progress = newProgress
                } else {
                    progressBar.visibility = View.GONE
                }
            }
        }
    }

    private fun setupRightGeckoView() {
        val runtime = sharedRuntime ?: GeckoRuntime.create(applicationContext).also {
            sharedRuntime = it
        }

        // 安装并连接内置扩展：把左侧 B 站标题和网址实时推送给右侧 Gemini 页面
        runtime.webExtensionController
            .ensureBuiltIn("resource://android/assets/gemini_bridge/", "gemini-bridge@tablet.local")
            .accept(
                { extension ->
                    bridgeExtensionInstalled = true
                    extension?.setMessageDelegate(object : WebExtension.MessageDelegate {
                        override fun onConnect(port: WebExtension.Port) {
                            nativePort = port
                            port.setDelegate(object : WebExtension.PortDelegate {
                                override fun onPortMessage(message: Any, port: WebExtension.Port) {
                                    pushCurrentTabToGemini(force = true)
                                }

                                override fun onDisconnect(port: WebExtension.Port) {
                                    if (nativePort == port) {
                                        nativePort = null
                                    }
                                }
                            })
                            pushCurrentTabToGemini(force = true)
                        }
                    }, "gemini_bridge")
                },
                { error ->
                    Log.e("GeminiBridge", "Failed to load built-in extension", error)
                }
            )

        val sessionSettings = GeckoSessionSettings.Builder()
            .usePrivateMode(false)
            .userAgentMode(GeckoSessionSettings.USER_AGENT_MODE_MOBILE)
            .build()

        geckoSession = GeckoSession(sessionSettings)
        geckoSession.navigationDelegate = object : GeckoSession.NavigationDelegate {
            override fun onNewSession(session: GeckoSession, uri: String): GeckoResult<GeckoSession>? {
                // Google 登录或外链弹窗直接在当前侧边栏会话内打开，避免丢登录态
                session.loadUri(uri)
                return null
            }
        }

        geckoSession.open(runtime)
        geminiGeckoView.setSession(geckoSession)
    }

    private fun toggleGeminiSidebar() {
        if (geminiSidebar.visibility == View.VISIBLE) {
            geminiSidebar.visibility = View.GONE
        } else {
            geminiSidebar.visibility = View.VISIBLE
            if (!isGeminiLoaded) {
                geckoSession.loadUri(geminiUrl)
                isGeminiLoaded = true
            }
            pushCurrentTabToGemini(force = true)
        }
    }

    private fun loadInputUrl(raw: String) {
        val text = raw.trim()
        if (text.isEmpty()) return
        val url = when {
            text.startsWith("http://") || text.startsWith("https://") -> text
            text.contains(".") && !text.contains(" ") -> "https://$text"
            else -> "https://search.bilibili.com/all?keyword=${Uri.encode(text)}"
        }
        mainWebView.loadUrl(url)
    }

    /**
     * 定时读取左侧页面实时标题与 URL（兼容 B 站单页切换视频/分 P 时标题异步更新的场景）
     */
    private fun pollLeftTabMeta() {
        mainWebView.evaluateJavascript(
            "(function(){return JSON.stringify({t:document.title||'',u:location.href||''});})();"
        ) { raw ->
            if (raw.isNullOrEmpty() || raw == "null") return@evaluateJavascript
            try {
                val jsonStr = JSONObject("{\"v\":$raw}").getString("v")
                val obj = JSONObject(jsonStr)
                val t = obj.optString("t")
                val u = obj.optString("u")
                if (u.startsWith("http://") || u.startsWith("https://")) {
                    onLeftTabChanged(t, u)
                }
            } catch (_: Exception) {
            }
        }
    }

    private fun onLeftTabChanged(title: String?, rawUrl: String?) {
        val validUrl = rawUrl?.takeIf { it.startsWith("http://") || it.startsWith("https://") }
        if (validUrl != null) {
            val cleanUrl = getCleanShareUrl(validUrl)
            currentPageUrl = cleanUrl
            if (!etUrl.hasFocus() && etUrl.text.toString() != validUrl) {
                etUrl.setText(validUrl)
            }
        }
        if (!title.isNullOrBlank() && !title.startsWith("http")) {
            currentPageTitle = title.trim()
        }
        pushCurrentTabToGemini(force = false)
    }

    private fun getCleanShareUrl(rawUrl: String): String {
        return try {
            val uri = Uri.parse(rawUrl)
            if (uri.host?.contains("bilibili.com") == true && uri.path?.startsWith("/video/") == true) {
                val pParam = uri.getQueryParameter("p")
                val base = "https://www.bilibili.com${uri.path}"
                if (!pParam.isNullOrEmpty()) "$base?p=$pParam" else base
            } else {
                rawUrl
            }
        } catch (_: Exception) {
            rawUrl
        }
    }

    private fun pushCurrentTabToGemini(force: Boolean) {
        val port = nativePort ?: return
        val key = "$currentPageTitle||$currentPageUrl"
        if (!force && key == lastPushedKey) return
        lastPushedKey = key

        try {
            val payload = JSONObject().apply {
                put("title", currentPageTitle)
                put("url", currentPageUrl)
            }
            port.postMessage(payload)
        } catch (e: Exception) {
            Log.e("GeminiBridge", "postMessage failed", e)
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        adjustSidebarWidth()
    }

    override fun onDestroy() {
        super.onDestroy()
        syncHandler.removeCallbacks(tabSyncRunnable)
        geminiGeckoView.releaseSession()
        geckoSession.close()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (geminiSidebar.visibility == View.VISIBLE) {
            geminiSidebar.visibility = View.GONE
        } else if (mainWebView.canGoBack()) {
            mainWebView.goBack()
        } else {
            super.onBackPressed()
        }
    }
}
