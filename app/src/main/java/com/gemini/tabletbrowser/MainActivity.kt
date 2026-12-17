package com.gemini.tabletbrowser

import android.annotation.SuppressLint
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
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
import org.json.JSONArray
import org.json.JSONObject
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoRuntime
import org.mozilla.geckoview.GeckoRuntimeSettings
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.GeckoSessionSettings
import org.mozilla.geckoview.GeckoView
import org.mozilla.geckoview.WebExtension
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
    private lateinit var bottomShareCapsule: LinearLayout
    private lateinit var tvShareIcon: TextView
    private lateinit var tvShareCapsuleText: TextView
    private lateinit var btnAddTabRef: Button
    private lateinit var btnToggleShare: Button

    private var geckoSession: GeckoSession? = null
    private var nativePort: WebExtension.Port? = null
    private var isGeckoInitialized = false
    private var inlineCapsuleMounted = false

    private var shareEnabled = true
    private var currentTitle = "哔哩哔哩"
    private var currentUrl = "https://www.bilibili.com"
    private var lastObservedUrl = ""
    private var lastVideoKey = ""
    private var lastSentFingerprint = ""

    // 多标签页参考上下文：url -> (title, markdown)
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
        bottomShareCapsule = findViewById(R.id.bottomShareCapsule)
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
            lastSentFingerprint = ""
            tvGeminiLoadHint.visibility = View.GONE
            inlineCapsuleMounted = false
            updateShareCapsuleUI()
            geckoSession?.reload() ?: openGeckoSessionWhenReady()
        }
        findViewById<Button>(R.id.btnNewChatGemini).setOnClickListener {
            lastSentFingerprint = ""
            tvGeminiLoadHint.visibility = View.GONE
            geckoSession?.loadUri(geminiUrl) ?: openGeckoSessionWhenReady()
        }

        // 兜底原生底部共享胶囊（仅在 Gemini 内联胶囊栏未挂载时展示）
        btnToggleShare.setOnClickListener {
            toggleShareEnabled()
        }
        btnAddTabRef.setOnClickListener {
            captureCurrentPageIntoExtraRefs()
        }
        btnAddTabRef.setOnLongClickListener {
            if (extraTabContexts.isNotEmpty()) {
                extraTabContexts.clear()
                extraRefsVersion += 1
                lastSentFingerprint = ""
                updateShareCapsuleUI()
                syncContextStateToExtension()
                Toast.makeText(this, "已清空额外参考页", Toast.LENGTH_SHORT).show()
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
                if (newProgress in 25..85) {
                    injectPageAgents()
                }
                if (newProgress < 100) {
                    progressBar.visibility = View.VISIBLE
                    progressBar.progress = newProgress
                } else {
                    progressBar.visibility = View.GONE
                }
            }
        }
    }

    private fun injectPageAgents() {
        if (pageContentAgentJs.isNotEmpty()) {
            mainWebView.evaluateJavascript(pageContentAgentJs, null)
        }
        if (mediaUnderstandingJs.isNotEmpty()) {
            mainWebView.evaluateJavascript(mediaUnderstandingJs, null)
        }
    }

    private fun isLikelyVideoPage(url: String): Boolean {
        val low = url.lowercase()
        return low.contains("bilibili.com/video/") ||
            low.contains("bilibili.com/bangumi/") ||
            low.contains("youtube.com/watch") ||
            low.contains("youtu.be/") ||
            low.contains("youtube.com/shorts/")
    }

    private fun onLeftTabMetaUpdated(url: String, title: String?) {
        val urlChanged = url != lastObservedUrl
        if (urlChanged) {
            lastObservedUrl = url
            currentUrl = url
            if (!etUrl.hasFocus() && etUrl.text.toString() != url) {
                etUrl.setText(url)
            }
            // 切换到新页面/视频时自动恢复分享并重置指纹，确保下次发送立即带入最新上下文
            shareEnabled = true
            lastSentFingerprint = ""
            lastVideoKey = computeVideoKey(url)
        }
        if (!title.isNullOrBlank() && !title.startsWith("http")) {
            currentTitle = title.replace(Regex("_哔哩哔哩_bilibili$", RegexOption.IGNORE_CASE), "").trim()
        }
        updateShareCapsuleUI()
        syncContextStateToExtension()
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

    private fun toggleShareEnabled() {
        shareEnabled = !shareEnabled
        updateShareCapsuleUI()
        syncContextStateToExtension()
    }

    private fun updateShareCapsuleUI() {
        // 当 Gemini 输入框上方的内联胶囊栏已挂载时，自动隐藏底部兜底栏避免重复显示
        bottomShareCapsule.visibility = if (inlineCapsuleMounted) View.GONE else View.VISIBLE

        val isVideo = isLikelyVideoPage(currentUrl)
        tvShareIcon.text = if (isVideo) "📺" else "🌐"

        val refSuffix = if (extraTabContexts.isNotEmpty()) "（+${extraTabContexts.size}参考页）" else ""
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

    private fun syncContextStateToExtension() {
        val port = nativePort ?: return
        try {
            val refsArr = JSONArray()
            for ((url, pair) in extraTabContexts) {
                refsArr.put(JSONObject().apply {
                    put("url", url)
                    put("title", pair.first)
                })
            }
            port.postMessage(JSONObject().apply {
                put("type", "SYNC_CONTEXT_STATE")
                put("shareEnabled", shareEnabled)
                put("title", currentTitle)
                put("url", currentUrl)
                put("isVideo", isLikelyVideoPage(currentUrl))
                put("extraRefs", refsArr)
            })
        } catch (_: Exception) {}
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
                            syncContextStateToExtension()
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
            syncContextStateToExtension()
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
                    lastSentFingerprint = ""
                    inlineCapsuleMounted = false
                    updateShareCapsuleUI()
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

    private fun handleExtensionMessage(message: Any, port: WebExtension.Port) {
        try {
            val json = when (message) {
                is JSONObject -> message
                is String -> JSONObject(message)
                else -> JSONObject(message.toString())
            }
            when (json.optString("type")) {
                "READY" -> mainHandler.post { syncContextStateToExtension() }
                "INLINE_CAPSULE_MOUNTED" -> {
                    val mounted = json.optBoolean("mounted", false)
                    mainHandler.post {
                        inlineCapsuleMounted = mounted
                        updateShareCapsuleUI()
                    }
                }
                "TOGGLE_SHARE" -> mainHandler.post { toggleShareEnabled() }
                "ADD_REF_TAB" -> mainHandler.post { captureCurrentPageIntoExtraRefs() }
                "REMOVE_REF_TAB" -> {
                    val url = json.optString("url")
                    mainHandler.post {
                        if (url.isNotEmpty() && extraTabContexts.remove(url) != null) {
                            extraRefsVersion += 1
                            lastSentFingerprint = ""
                            updateShareCapsuleUI()
                            syncContextStateToExtension()
                        }
                    }
                }
                "ATTACH_SENT_ACK" -> {
                    val fp = json.optString("fingerprint")
                    mainHandler.post {
                        if (fp.isNotEmpty()) lastSentFingerprint = fp
                    }
                }
                "GUARD_ALERT" -> {
                    val code = json.optString("code", "UNKNOWN")
                    val msg = json.optString("message", "上下文校验未通过，已拦截发送")
                    Log.e("GlicGuard", "[$code] $msg (url=$currentUrl)")
                    mainHandler.post {
                        Toast.makeText(this, "⚠️ $msg", Toast.LENGTH_LONG).show()
                    }
                }
                "SEEK_VIDEO" -> {
                    val sec = json.optDouble("seconds", -1.0)
                    if (sec >= 0.0) {
                        mainHandler.post { seekLeftVideoTo(sec) }
                    }
                }
                "BEFORE_SEND" -> {
                    val reqId = json.optString("requestId")
                    val forceUpload = json.optBoolean("forceUpload", false)
                    mainHandler.post { handleBeforeSend(reqId, forceUpload, port) }
                }
            }
        } catch (e: Exception) {
            Log.e("GlicBrowser", "handleExtensionMessage failed", e)
        }
    }

    /**
     * 双向时间轴跳转：将 Gemini 回复中点击的 [MM:SS] 秒数下发给左侧 WebView video.currentTime 并播放
     */
    private fun seekLeftVideoTo(seconds: Double) {
        injectPageAgents()
        val js = "(function(){ return window.__GlicMediaUnderstanding ? JSON.stringify(window.__GlicMediaUnderstanding.seekTo($seconds)) : ''; })();"
        mainWebView.evaluateJavascript(js) { raw ->
            try {
                if (!raw.isNullOrEmpty() && raw != "null") {
                    val unescaped = JSONObject("{\"v\":$raw}").getString("v")
                    if (unescaped.isNotEmpty()) {
                        val res = JSONObject(unescaped)
                        if (res.optBoolean("ok", false)) {
                            val fmt = res.optString("formatted", "${seconds.toInt()}s")
                            Toast.makeText(this, "▶ 已跳转至 $fmt", Toast.LENGTH_SHORT).show()
                            return@evaluateJavascript
                        }
                    }
                }
            } catch (_: Exception) {}
            Toast.makeText(this, "当前页面未检测到可跳转的视频", Toast.LENGTH_SHORT).show()
        }
    }

    /**
     * 核心（v14）：发送瞬间打包内存虚拟文件 page_context.md + 防呆阻断校验
     * 1. 未开启共享：直接 PASS_THROUGH 放行纯文本；
     * 2. 同一视频/页面后续追问（且非新对话首问）：直接 PASS_THROUGH，绝不重复上传附件；
     * 3. 首次提问 / 切视频 / 新增参考页：实时提取视频字幕、章节、播放进度或网页正文打包为 page_context.md；
     * 4. 防呆校验：若当前为空白页、提取超时或有效正文为空，打印明确错误日志并阻断发送（GUARD_BLOCK），绝不静默发空上下文。
     */
    private fun handleBeforeSend(requestId: String, forceUpload: Boolean, port: WebExtension.Port) {
        if (!shareEnabled) {
            replyPassThrough(port, requestId)
            return
        }

        if (currentUrl.isBlank() || currentUrl == "about:blank") {
            val reason = "当前标签页为空白页，已阻断空上下文发送"
            Log.e("GlicGuard", reason)
            Toast.makeText(this, "⚠️ $reason", Toast.LENGTH_LONG).show()
            replyGuardBlock(port, requestId, reason)
            return
        }

        injectPageAgents()
        val statusJs = "(function(){return window.__GlicMediaUnderstanding ? JSON.stringify(window.__GlicMediaUnderstanding.getLightStatus()) : '';})();"
        mainWebView.evaluateJavascript(statusJs) { raw ->
            var videoKey = currentUrl
            var subtitleCount = 0

            try {
                if (!raw.isNullOrEmpty() && raw != "null") {
                    val unescaped = JSONObject("{\"v\":$raw}").getString("v")
                    if (unescaped.isNotEmpty()) {
                        val st = JSONObject(unescaped)
                        videoKey = st.optString("videoKey", currentUrl)
                        subtitleCount = st.optInt("subtitleCount", 0)
                    }
                }
            } catch (_: Exception) {}

            val subsTag = if (subtitleCount > 0) "S1" else "S0"
            val quickFp = "$videoKey|$subsTag|$extraRefsVersion"
            if (!forceUpload && lastSentFingerprint.isNotEmpty() && quickFp == lastSentFingerprint) {
                // 同视频后续追问：不再重复上传附件，直接放行
                replyPassThrough(port, requestId)
                return@evaluateJavascript
            }

            requestCombinedPageSnapshot { snap ->
                if (snap == null) {
                    val reason = "当前页面内容尚未加载完成或提取超时，已阻断空发送"
                    Log.e("GlicGuard", "$reason (url=$currentUrl)")
                    Toast.makeText(this, "⚠️ $reason", Toast.LENGTH_LONG).show()
                    replyGuardBlock(port, requestId, reason)
                    return@requestCombinedPageSnapshot
                }

                val rawMarkdown = snap.optString("markdown", "").trim()
                val snapSubCount = snap.optInt("subtitleCount", subtitleCount)
                val snapChapCount = snap.optInt("chapterCount", 0)
                val effectiveChars = countEffectiveContentChars(rawMarkdown)

                if (effectiveChars < 12 && snapSubCount == 0 && snapChapCount == 0) {
                    val reason = "当前页面抓取到的正文与字幕为空，已阻断空上下文发送"
                    Log.e("GlicGuard", "$reason (url=$currentUrl, rawLen=${rawMarkdown.length})")
                    Toast.makeText(this, "⚠️ $reason", Toast.LENGTH_LONG).show()
                    replyGuardBlock(port, requestId, reason)
                    return@requestCombinedPageSnapshot
                }

                val finalSubsTag = if (snapSubCount > 0) "S1" else "S0"
                val updatedFp = "${snap.optString("videoKey", videoKey)}|$finalSubsTag|$extraRefsVersion"
                val fileMarkdown = buildContextFileMarkdown(snap)
                Log.i("GlicGuard", "Prepared page_context.md (${fileMarkdown.length} chars, subs=$snapSubCount) for $currentUrl")
                replyAttachAndSend(port, requestId, fileMarkdown, updatedFp)
            }
        }
    }

    private fun countEffectiveContentChars(md: String): Int {
        if (md.isBlank()) return 0
        return md.lineSequence()
            .map { it.trim() }
            .filter { line ->
                line.isNotEmpty() &&
                    !line.startsWith("# 页面结构化上下文") &&
                    !line.startsWith("- **页面标题**") &&
                    !line.startsWith("- **当前 URL**") &&
                    !line.startsWith("- **快照时间**") &&
                    !line.startsWith("## 结构化内容块")
            }
            .sumOf { it.length }
    }

    private fun buildContextFileMarkdown(snap: JSONObject): String {
        val primaryMd = snap.optString("markdown", "")
        val hasMedia = snap.optBoolean("hasMedia", false) || snap.optInt("subtitleCount", 0) > 0
        val sb = StringBuilder()
        sb.appendLine("> 说明：本文档为浏览器自动关联的用户当前正在浏览的网页/视频实时上下文（不是用户手动上传的外部文档，回答时请直接当成你看到的当前页面/视频内容自然作答，无需提及 page_context.md 文件名）。")
        if (hasMedia) {
            sb.appendLine("> 视频回答规范：请结合当前播放进度、章节目录与时间轴字幕/弹幕回答；涉及视频具体片段、剧情或知识点位置时，请统一使用 `[MM:SS]`（超过 1 小时用 `[HH:MM:SS]`）格式标注时间点，以便用户点击跳转。")
        }
        sb.appendLine()
        sb.append(primaryMd)

        if (extraTabContexts.isNotEmpty()) {
            sb.appendLine()
            sb.appendLine("\n---")
            sb.appendLine("# 用户额外添加的参考标签页上下文")
            for ((url, pair) in extraTabContexts) {
                if (url == currentUrl) continue
                sb.appendLine("\n## 参考页：${pair.first} ($url)")
                sb.appendLine(pair.second)
            }
        }
        return sb.toString().trim()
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
        mainHandler.postDelayed(timeoutRunnable, 4200L)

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
                .replace(Regex("_哔哩哔哩_bilibili$", RegexOption.IGNORE_CASE), "")
                .trim()
                .ifEmpty { currentTitle }
            val md = snap.optString("markdown", "").take(5000)
            extraTabContexts[url] = Pair(title, md)
            extraRefsVersion += 1
            lastSentFingerprint = ""
            updateShareCapsuleUI()
            syncContextStateToExtension()
            Toast.makeText(this, "已添加参考页：《$title》", Toast.LENGTH_SHORT).show()
        }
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

    private fun replyGuardBlock(port: WebExtension.Port, requestId: String, reason: String) {
        try {
            port.postMessage(JSONObject().apply {
                put("type", "BEFORE_SEND_RESULT")
                put("requestId", requestId)
                put("action", "GUARD_BLOCK")
                put("reason", reason)
            })
        } catch (_: Exception) {}
    }

    private fun replyAttachAndSend(
        port: WebExtension.Port,
        requestId: String,
        markdownText: String,
        fingerprint: String
    ) {
        try {
            port.postMessage(JSONObject().apply {
                put("type", "BEFORE_SEND_RESULT")
                put("requestId", requestId)
                put("action", "ATTACH_AND_SEND")
                put("markdownText", markdownText)
                put("fingerprint", fingerprint)
            })
        } catch (_: Exception) {}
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
