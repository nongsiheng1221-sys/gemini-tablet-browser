package com.gemini.tabletbrowser

import android.annotation.SuppressLint
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Rect
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.util.Log
import android.view.PixelCopy
import android.view.View
import android.view.inputmethod.EditorInfo
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONObject
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoRuntime
import org.mozilla.geckoview.GeckoRuntimeSettings
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.GeckoSessionSettings
import org.mozilla.geckoview.GeckoView
import org.mozilla.geckoview.WebExtension
import java.io.ByteArrayOutputStream
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong

class MainActivity : AppCompatActivity() {

    companion object {
        private var sharedRuntime: GeckoRuntime? = null
    }

    private lateinit var rootContainer: LinearLayout
    private lateinit var mainWebView: WebView
    private lateinit var geminiGeckoView: GeckoView
    private lateinit var geminiSidebar: LinearLayout
    private lateinit var sidebarDivider: View
    private lateinit var etUrl: EditText
    private lateinit var progressBar: ProgressBar
    private lateinit var geminiProgressBar: ProgressBar
    private lateinit var tvGeminiLoadHint: TextView
    private lateinit var tvShareIcon: TextView
    private lateinit var tvShareCapsuleText: TextView
    private lateinit var btnAddTabRef: Button
    private lateinit var btnToggleShare: Button

    private var geckoSession: GeckoSession? = null
    private var nativePort: WebExtension.Port? = null
    private var isGeckoInitialized = false

    private var shareEnabled = true
    private var currentTitle = "哔哩哔哩"
    private var currentUrl = "https://www.bilibili.com"
    private var lastObservedUrl = ""
    private var lastVideoKey = ""
    private var lastUploadedFingerprint = ""

    // 预留多标签页上下文合并集合：url -> (title, markdown)
    private val extraTabContexts = LinkedHashMap<String, Pair<String, String>>()
    private var extraRefsVersion = 0

    private lateinit var pageContentAgentJs: String
    private lateinit var mediaUnderstandingJs: String

    private val callbackSeq = AtomicLong(1L)
    private val pendingCaptures = ConcurrentHashMap<String, (JSONObject?) -> Unit>()

    private val geminiUrl = "https://gemini.google.com/app"
    private val homeUrl = "https://www.bilibili.com"
    private val desktopUa =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

    private val mainHandler = Handler(Looper.getMainLooper())
    private val spaTitleSyncRunnable = object : Runnable {
        override fun run() {
            val u = mainWebView.url
            val t = mainWebView.title
            if (!u.isNullOrEmpty() && (u != lastObservedUrl || (!t.isNullOrBlank() && t != currentTitle))) {
                onLeftTabMetaUpdated(u, t)
            }
            mainHandler.postDelayed(this, 1000L)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        pageContentAgentJs = readAssetText("page_agents/pageContentAgent.js")
        mediaUnderstandingJs = readAssetText("page_agents/mediaUnderstanding.js")

        rootContainer = findViewById(R.id.rootContainer)
        mainWebView = findViewById(R.id.mainWebView)
        geminiGeckoView = findViewById(R.id.geminiGeckoView)
        geminiSidebar = findViewById(R.id.geminiSidebar)
        sidebarDivider = findViewById(R.id.sidebarDivider)
        etUrl = findViewById(R.id.etUrl)
        progressBar = findViewById(R.id.progressBar)
        geminiProgressBar = findViewById(R.id.geminiProgressBar)
        tvGeminiLoadHint = findViewById(R.id.tvGeminiLoadHint)
        tvShareIcon = findViewById(R.id.tvShareIcon)
        tvShareCapsuleText = findViewById(R.id.tvShareCapsuleText)
        btnAddTabRef = findViewById(R.id.btnAddTabRef)
        btnToggleShare = findViewById(R.id.btnToggleShare)

        applySafeStatusBarInsets()
        adjustSidebarWidth()
        setupLeftWebView()
        ensureGeckoRuntimeAndExtension()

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
            } else false
        }

        findViewById<Button>(R.id.btnToggleGemini).setOnClickListener {
            setSidebarVisible(geminiSidebar.visibility != View.VISIBLE)
        }
        findViewById<Button>(R.id.btnCloseGemini).setOnClickListener {
            setSidebarVisible(false)
        }
        findViewById<Button>(R.id.btnReloadGemini).setOnClickListener {
            tvGeminiLoadHint.visibility = View.GONE
            geckoSession?.reload() ?: openGeckoSessionWhenReady()
        }
        findViewById<Button>(R.id.btnNewChatGemini).setOnClickListener {
            lastUploadedFingerprint = ""
            tvGeminiLoadHint.visibility = View.GONE
            geckoSession?.loadUri(geminiUrl) ?: openGeckoSessionWhenReady()
        }

        // 底部唯一共享胶囊：点 ✕ 开关共享，点 ＋ 收录当前页面到多标签参考上下文（长按清空）
        btnToggleShare.setOnClickListener {
            shareEnabled = !shareEnabled
            updateShareCapsuleUI()
            syncShareFlagToExtension()
        }
        btnAddTabRef.setOnClickListener {
            captureCurrentPageIntoExtraRefs()
        }
        btnAddTabRef.setOnLongClickListener {
            if (extraTabContexts.isNotEmpty()) {
                extraTabContexts.clear()
                extraRefsVersion += 1
                updateShareCapsuleUI()
                Toast.makeText(this, "已清空额外参考标签页", Toast.LENGTH_SHORT).show()
            }
            true
        }

        updateShareCapsuleUI()
        mainWebView.loadUrl(homeUrl)
        mainHandler.postDelayed(spaTitleSyncRunnable, 1200L)
    }

    private fun readAssetText(path: String): String {
        return try {
            assets.open(path).bufferedReader(Charsets.UTF_8).use { it.readText() }
        } catch (e: Exception) {
            Log.e("GlicBrowser", "Failed to read asset $path", e)
            ""
        }
    }

    private fun applySafeStatusBarInsets() {
        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val extraTop = (4 * resources.displayMetrics.density).toInt()
            view.setPadding(bars.left, bars.top + extraTop, bars.right, bars.bottom)
            insets
        }
        ViewCompat.requestApplyInsets(rootContainer)
    }

    private fun adjustSidebarWidth() {
        val screenWidthPx = resources.displayMetrics.widthPixels
        val density = resources.displayMetrics.density
        val minWidthPx = (330 * density).toInt()
        val targetWidthPx = (screenWidthPx * 0.38f).toInt()
            .coerceAtLeast(minWidthPx)
            .coerceAtMost((screenWidthPx * 0.54f).toInt())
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

        mainWebView.addJavascriptInterface(object {
            @JavascriptInterface
            fun onCaptureReady(callbackId: String, jsonStr: String) {
                mainHandler.post {
                    val cb = pendingCaptures.remove(callbackId)
                    if (cb != null) {
                        val obj = try {
                            JSONObject(jsonStr)
                        } catch (_: Exception) {
                            null
                        }
                        cb(obj)
                    }
                }
            }
        }, "AndroidGlicBridge")

        mainWebView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val url = request?.url?.toString() ?: return false
                return !url.startsWith("http://") && !url.startsWith("https://")
            }

            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                super.onPageStarted(view, url, favicon)
                if (!url.isNullOrEmpty()) {
                    onLeftTabMetaUpdated(url, view?.title)
                }
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                injectPageAgents()
                if (!url.isNullOrEmpty()) {
                    onLeftTabMetaUpdated(url, view?.title)
                }
            }

            override fun doUpdateVisitedHistory(view: WebView?, url: String?, isReload: Boolean) {
                super.doUpdateVisitedHistory(view, url, isReload)
                injectPageAgents()
                if (!url.isNullOrEmpty()) {
                    onLeftTabMetaUpdated(url, view?.title)
                }
            }
        }

        mainWebView.webChromeClient = object : WebChromeClient() {
            override fun onReceivedTitle(view: WebView?, title: String?) {
                super.onReceivedTitle(view, title)
                val u = view?.url
                if (!u.isNullOrEmpty()) {
                    onLeftTabMetaUpdated(u, title)
                }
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

    /**
     * 仅注入模块 1（懒执行快照函数）和模块 2（轻量媒体监听），平时绝不提前抓取页面内容
     */
    private fun injectPageAgents() {
        if (pageContentAgentJs.isNotEmpty()) {
            mainWebView.evaluateJavascript(pageContentAgentJs, null)
        }
        if (mediaUnderstandingJs.isNotEmpty()) {
            mainWebView.evaluateJavascript(mediaUnderstandingJs, null)
        }
    }

    private fun onLeftTabMetaUpdated(url: String, title: String?) {
        val urlChanged = url != lastObservedUrl
        if (urlChanged) {
            lastObservedUrl = url
            currentUrl = url
            if (!etUrl.hasFocus() && etUrl.text.toString() != url) {
                etUrl.setText(url)
            }
            // 切换到新页面时自动恢复分享开关
            shareEnabled = true
            syncShareFlagToExtension()

            val newVideoKey = computeVideoKey(url)
            if (newVideoKey.isNotEmpty() && newVideoKey != lastVideoKey) {
                val hadPrev = lastVideoKey.isNotEmpty()
                lastVideoKey = newVideoKey
                lastUploadedFingerprint = ""
                if (hadPrev && isGeckoInitialized) {
                    notifyGeminiNewVideoChat()
                }
            }
        }
        if (!title.isNullOrBlank() && !title.startsWith("http")) {
            currentTitle = title.replace(Regex("_哔哩哔哩_bilibili$", RegexOption.IGNORE_CASE), "").trim()
        }
        updateShareCapsuleUI()
    }

    private fun computeVideoKey(rawUrl: String): String {
        return try {
            val uri = Uri.parse(rawUrl)
            val host = (uri.host ?: "").lowercase()
            when {
                host.contains("bilibili.com") && uri.path?.startsWith("/video/") == true -> {
                    "bili:${uri.path?.trimEnd('/')}?p=${uri.getQueryParameter("p") ?: "1"}"
                }
                host.contains("youtube.com") || host == "youtu.be" -> {
                    val v = if (host == "youtu.be") uri.path?.trimStart('/') else uri.getQueryParameter("v")
                    if (!v.isNullOrEmpty()) "yt:$v" else ""
                }
                else -> ""
            }
        } catch (_: Exception) {
            ""
        }
    }

    private fun updateShareCapsuleUI() {
        val isBili = currentUrl.contains("bilibili.com", ignoreCase = true)
        tvShareIcon.text = if (isBili) "📺" else "🌐"

        val refSuffix = if (extraTabContexts.isNotEmpty()) "（+${extraTabContexts.size}页）" else ""
        if (shareEnabled) {
            tvShareCapsuleText.text = "正在分享“$currentTitle”标签页$refSuffix"
            tvShareCapsuleText.setTextColor(Color.parseColor("#1F1F1F"))
            btnToggleShare.text = "✕"
        } else {
            tvShareCapsuleText.text = "已暂停分享当前标签页（点击右侧恢复）"
            tvShareCapsuleText.setTextColor(Color.parseColor("#5F6368"))
            btnToggleShare.text = "↺"
        }
    }

    private fun ensureGeckoRuntimeAndExtension(): GeckoRuntime {
        val runtime = sharedRuntime ?: run {
            val settings = GeckoRuntimeSettings.Builder()
                .preferredColorScheme(GeckoRuntimeSettings.COLOR_SCHEME_LIGHT)
                .javaScriptEnabled(true)
                .build()
            GeckoRuntime.create(applicationContext, settings).also {
                sharedRuntime = it
            }
        }

        runtime.webExtensionController
            .ensureBuiltIn("resource://android/assets/gemini_bridge/", "gemini-bridge@tablet.local")
            .accept(
                { extension ->
                    extension?.setMessageDelegate(object : WebExtension.MessageDelegate {
                        override fun onConnect(port: WebExtension.Port) {
                            nativePort = port
                            port.setDelegate(object : WebExtension.PortDelegate {
                                override fun onPortMessage(message: Any, port: WebExtension.Port) {
                                    handleExtensionMessage(message, port)
                                }

                                override fun onDisconnect(port: WebExtension.Port) {
                                    if (nativePort == port) nativePort = null
                                }
                            })
                            syncShareFlagToExtension()
                        }
                    }, "gemini_bridge")
                },
                { err ->
                    Log.e("GlicBrowser", "Built-in extension load error", err)
                }
            )
        return runtime
    }

    private fun setSidebarVisible(visible: Boolean) {
        if (visible) {
            sidebarDivider.visibility = View.VISIBLE
            geminiSidebar.visibility = View.VISIBLE
            if (!isGeckoInitialized) {
                tvGeminiLoadHint.text = "正在连接 Gemini，请稍候..."
                tvGeminiLoadHint.visibility = View.VISIBLE
                geminiGeckoView.post {
                    openGeckoSessionWhenReady()
                }
            } else {
                geckoSession?.setActive(true)
                geminiGeckoView.requestLayout()
            }
            syncShareFlagToExtension()
        } else {
            geckoSession?.setActive(false)
            geminiSidebar.visibility = View.GONE
            sidebarDivider.visibility = View.GONE
        }
    }

    private fun openGeckoSessionWhenReady() {
        if (isGeckoInitialized) return
        val runtime = ensureGeckoRuntimeAndExtension()

        val sessionSettings = GeckoSessionSettings.Builder()
            .usePrivateMode(false)
            .userAgentMode(GeckoSessionSettings.USER_AGENT_MODE_MOBILE)
            .build()

        val session = GeckoSession(sessionSettings)
        session.navigationDelegate = object : GeckoSession.NavigationDelegate {
            override fun onNewSession(session: GeckoSession, uri: String): GeckoResult<GeckoSession>? {
                session.loadUri(uri)
                return null
            }
        }
        session.progressDelegate = object : GeckoSession.ProgressDelegate {
            override fun onPageStart(session: GeckoSession, url: String) {
                mainHandler.post {
                    geminiProgressBar.visibility = View.VISIBLE
                    geminiProgressBar.progress = 15
                    tvGeminiLoadHint.visibility = View.GONE
                }
            }

            override fun onProgressChange(session: GeckoSession, progress: Int) {
                mainHandler.post {
                    if (progress < 100) {
                        geminiProgressBar.visibility = View.VISIBLE
                        geminiProgressBar.progress = progress
                    } else {
                        geminiProgressBar.visibility = View.GONE
                    }
                }
            }

            override fun onPageStop(session: GeckoSession, success: Boolean) {
                mainHandler.post {
                    geminiProgressBar.visibility = View.GONE
                    if (!success) {
                        tvGeminiLoadHint.text = "⚠️ 无法加载 Gemini，请检查代理后点右上角 ↻ 重试"
                        tvGeminiLoadHint.visibility = View.VISIBLE
                    } else {
                        tvGeminiLoadHint.visibility = View.GONE
                    }
                }
            }
        }

        geckoSession = session
        isGeckoInitialized = true

        geminiGeckoView.coverUntilFirstPaint(Color.WHITE)
        session.open(runtime)
        geminiGeckoView.setSession(session)
        session.setActive(true)
        session.loadUri(geminiUrl)
    }

    private fun syncShareFlagToExtension() {
        val port = nativePort ?: return
        try {
            port.postMessage(JSONObject().apply {
                put("type", "SYNC_SHARE")
                put("shareEnabled", shareEnabled)
            })
        } catch (_: Exception) {}
    }

    private fun notifyGeminiNewVideoChat() {
        val port = nativePort ?: return
        try {
            port.postMessage(JSONObject().apply {
                put("type", "NEW_VIDEO_CHAT")
            })
        } catch (_: Exception) {}
    }

    private fun handleExtensionMessage(message: Any, port: WebExtension.Port) {
        try {
            val json = when (message) {
                is JSONObject -> message
                is String -> JSONObject(message)
                else -> JSONObject(message.toString())
            }
            when (json.optString("type")) {
                "READY" -> syncShareFlagToExtension()
                "ATTACH_SENT_ACK" -> {
                    val fp = json.optString("fingerprint")
                    if (fp.isNotEmpty()) lastUploadedFingerprint = fp
                }
                "BEFORE_SEND" -> {
                    val reqId = json.optString("requestId")
                    mainHandler.post {
                        handleBeforeSend(reqId, port)
                    }
                }
            }
        } catch (e: Exception) {
            Log.e("GlicBrowser", "handleExtensionMessage failed", e)
        }
    }

    /**
     * 核心：发送瞬间增量判定 + 实时运行模块 1（Page Content Agent）& 模块 2（Media Understanding）
     * - 同页无新播放/无新参考页：直接 PASS_THROUGH 秒发，不重复上传；
     * - 有增量更新：实时打包 page_context.md（无字幕时优先附带已播音频，否则附带可视区截图）静默挂载发送。
     */
    private fun handleBeforeSend(requestId: String, port: WebExtension.Port) {
        if (!shareEnabled) {
            replyPassThrough(port, requestId)
            return
        }

        // 先确保脚本已就位，查询轻量状态指纹
        injectPageAgents()
        val statusJs = "(function(){return window.__GlicMediaUnderstanding ? JSON.stringify(window.__GlicMediaUnderstanding.getLightStatus()) : '';})();"
        mainWebView.evaluateJavascript(statusJs) { raw ->
            var videoKey = currentUrl
            var mediaVer = 0
            try {
                if (!raw.isNullOrEmpty() && raw != "null") {
                    val unescaped = JSONObject("{\"v\":$raw}").getString("v")
                    if (unescaped.isNotEmpty()) {
                        val st = JSONObject(unescaped)
                        videoKey = st.optString("videoKey", currentUrl)
                        mediaVer = st.optInt("mediaVersion", 0)
                    }
                }
            } catch (_: Exception) {}

            val fingerprint = "$videoKey|$mediaVer|$extraRefsVersion"
            if (fingerprint == lastUploadedFingerprint) {
                // 同页连续追问且无新播放内容：直接秒发！
                replyPassThrough(port, requestId)
                return@evaluateJavascript
            }

            // 触发模块 1 + 模块 2 实时合并快照
            requestCombinedPageSnapshot { snap ->
                if (snap == null) {
                    replyPassThrough(port, requestId)
                    return@requestCombinedPageSnapshot
                }

                val hasSubtitles = snap.optBoolean("hasSubtitles", false)
                val audioBase64 = snap.optString("audioBase64", "")
                val audioMime = snap.optString("audioMime", "audio/webm")
                val finalMd = buildFullMarkdownWithRefs(snap.optString("markdown", ""))
                val updatedFingerprint = "${snap.optString("videoKey", videoKey)}|${snap.optInt("mediaVersion", mediaVer)}|$extraRefsVersion"

                // 若有字幕或已录到音频，无需额外截屏；否则用 PixelCopy 截取可视区压缩截图作为补充
                if (hasSubtitles || audioBase64.isNotEmpty()) {
                    replyAttachAndSend(port, requestId, finalMd, audioBase64, audioMime, "", updatedFingerprint)
                } else {
                    captureLeftViewportBase64 { imgB64 ->
                        replyAttachAndSend(port, requestId, finalMd, "", "", imgB64, updatedFingerprint)
                    }
                }
            }
        }
    }

    private fun requestCombinedPageSnapshot(callback: (JSONObject?) -> Unit) {
        val cbId = "cap_${callbackSeq.incrementAndGet()}"
        val timeoutRunnable = Runnable {
            val pending = pendingCaptures.remove(cbId)
            pending?.invoke(null)
        }
        pendingCaptures[cbId] = { result ->
            mainHandler.removeCallbacks(timeoutRunnable)
            callback(result)
        }
        mainHandler.postDelayed(timeoutRunnable, 3500L)

        injectPageAgents()
        val callJs = "window.__GlicMediaUnderstanding && window.__GlicMediaUnderstanding.buildCombinedPackageAsync('$cbId');"
        mainWebView.evaluateJavascript(callJs, null)
    }

    private fun captureCurrentPageIntoExtraRefs() {
        requestCombinedPageSnapshot { snap ->
            if (snap == null) {
                Toast.makeText(this, "暂时无法读取当前页内容", Toast.LENGTH_SHORT).show()
                return@requestCombinedPageSnapshot
            }
            val url = snap.optString("url", currentUrl)
            val title = snap.optString("title", currentTitle)
            val md = snap.optString("markdown", "").take(6000)
            extraTabContexts[url] = Pair(title, md)
            extraRefsVersion += 1
            updateShareCapsuleUI()
            Toast.makeText(this, "已收录《$title》作为多标签参考上下文（长按 ＋ 清空）", Toast.LENGTH_SHORT).show()
        }
    }

    private fun buildFullMarkdownWithRefs(primaryMd: String): String {
        if (extraTabContexts.isEmpty()) return primaryMd
        val sb = StringBuilder(primaryMd)
        sb.appendLine()
        sb.appendLine("\n---")
        sb.appendLine("# 额外参考标签页上下文")
        for ((url, pair) in extraTabContexts) {
            if (url == currentUrl) continue
            sb.appendLine("\n## 参考页：${pair.first}")
            sb.appendLine(pair.second)
        }
        return sb.toString()
    }

    private fun replyPassThrough(port: WebExtension.Port, requestId: String) {
        try {
            port.postMessage(JSONObject().apply {
                put("type", "BEFORE_SEND_RESULT")
                put("requestId", requestId)
                put("action", "PASS_THROUGH")
            })
        } catch (_: Exception) {}
    }

    private fun replyAttachAndSend(
        port: WebExtension.Port,
        requestId: String,
        markdownText: String,
        audioBase64: String,
        audioMime: String,
        imageBase64: String,
        fingerprint: String
    ) {
        try {
            port.postMessage(JSONObject().apply {
                put("type", "BEFORE_SEND_RESULT")
                put("requestId", requestId)
                put("action", "ATTACH_AND_SEND")
                put("markdownText", markdownText)
                put("audioBase64", audioBase64)
                put("audioMime", audioMime)
                put("imageBase64", imageBase64)
                put("fingerprint", fingerprint)
            })
        } catch (_: Exception) {}
    }

    private fun captureLeftViewportBase64(callback: (String) -> Unit) {
        val w = mainWebView.width
        val h = mainWebView.height
        if (w <= 0 || h <= 0) {
            callback("")
            return
        }
        val rawBitmap = try {
            Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        } catch (_: Throwable) {
            callback("")
            return
        }

        fun encode(bmp: Bitmap, ok: Boolean) {
            if (!ok) {
                bmp.recycle()
                callback("")
                return
            }
            Thread {
                try {
                    val maxWidth = 1080
                    val scaled = if (bmp.width > maxWidth) {
                        val ratio = maxWidth.toFloat() / bmp.width.toFloat()
                        Bitmap.createScaledBitmap(bmp, maxWidth, (bmp.height * ratio).toInt().coerceAtLeast(1), true)
                            .also { bmp.recycle() }
                    } else bmp
                    val baos = ByteArrayOutputStream()
                    scaled.compress(Bitmap.CompressFormat.JPEG, 76, baos)
                    scaled.recycle()
                    val b64 = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP)
                    mainHandler.post { callback(b64) }
                } catch (_: Throwable) {
                    mainHandler.post { callback("") }
                }
            }.start()
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val loc = IntArray(2)
            mainWebView.getLocationInWindow(loc)
            val decor = window.decorView
            val rect = Rect(
                loc[0].coerceIn(0, (decor.width - 1).coerceAtLeast(0)),
                loc[1].coerceIn(0, (decor.height - 1).coerceAtLeast(0)),
                (loc[0] + w).coerceAtMost(decor.width.coerceAtLeast(1)),
                (loc[1] + h).coerceAtMost(decor.height.coerceAtLeast(1))
            )
            try {
                PixelCopy.request(window, rect, rawBitmap, { res ->
                    if (res == PixelCopy.SUCCESS) encode(rawBitmap, true) else encode(rawBitmap, false)
                }, mainHandler)
            } catch (_: Throwable) {
                encode(rawBitmap, false)
            }
        } else {
            try {
                mainWebView.draw(Canvas(rawBitmap))
                encode(rawBitmap, true)
            } catch (_: Throwable) {
                encode(rawBitmap, false)
            }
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

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        adjustSidebarWidth()
        ViewCompat.requestApplyInsets(rootContainer)
    }

    override fun onDestroy() {
        super.onDestroy()
        mainHandler.removeCallbacks(spaTitleSyncRunnable)
        if (isGeckoInitialized) {
            geminiGeckoView.releaseSession()
            geckoSession?.close()
            geckoSession = null
            isGeckoInitialized = false
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (geminiSidebar.visibility == View.VISIBLE) {
            setSidebarVisible(false)
        } else if (mainWebView.canGoBack()) {
            mainWebView.goBack()
        } else {
            super.onBackPressed()
        }
    }
}
