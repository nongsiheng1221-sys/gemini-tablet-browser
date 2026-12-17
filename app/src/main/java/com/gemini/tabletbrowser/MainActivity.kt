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
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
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
    private lateinit var tvBadgeStatus: TextView
    private lateinit var tvBadgeTitle: TextView
    private lateinit var tvBadgeToggleShare: TextView
    private lateinit var btnQuickSummarize: Button
    private lateinit var btnQuickExplainFrame: Button
    private lateinit var btnAttachContext: Button

    private val videoContextManager = VideoContextManager()

    private var geckoSession: GeckoSession? = null
    private var nativePort: WebExtension.Port? = null
    private var isGeckoInitialized = false
    private var shareEnabled = true

    private var lastObservedUrl = ""
    private var lastVideoIdentity = ""

    private val geminiUrl = "https://gemini.google.com/app"
    private val homeUrl = "https://www.bilibili.com"
    private val desktopUa =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

    private val mainHandler = Handler(Looper.getMainLooper())
    private var debounceProbeRunnable: Runnable? = null

    private val spaWatcherRunnable = object : Runnable {
        override fun run() {
            pollSpaUrlChange()
            mainHandler.postDelayed(this, 850L)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        rootContainer = findViewById(R.id.rootContainer)
        mainWebView = findViewById(R.id.mainWebView)
        geminiGeckoView = findViewById(R.id.geminiGeckoView)
        geminiSidebar = findViewById(R.id.geminiSidebar)
        sidebarDivider = findViewById(R.id.sidebarDivider)
        etUrl = findViewById(R.id.etUrl)
        progressBar = findViewById(R.id.progressBar)
        geminiProgressBar = findViewById(R.id.geminiProgressBar)
        tvGeminiLoadHint = findViewById(R.id.tvGeminiLoadHint)
        tvBadgeStatus = findViewById(R.id.tvBadgeStatus)
        tvBadgeTitle = findViewById(R.id.tvBadgeTitle)
        tvBadgeToggleShare = findViewById(R.id.tvBadgeToggleShare)
        btnQuickSummarize = findViewById(R.id.btnQuickSummarize)
        btnQuickExplainFrame = findViewById(R.id.btnQuickExplainFrame)
        btnAttachContext = findViewById(R.id.btnAttachContext)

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
            } else {
                false
            }
        }

        findViewById<Button>(R.id.btnToggleGemini).setOnClickListener {
            toggleGeminiSidebar()
        }
        findViewById<Button>(R.id.btnCloseGemini).setOnClickListener {
            setSidebarVisible(false)
        }
        findViewById<Button>(R.id.btnReloadGemini).setOnClickListener {
            tvGeminiLoadHint.visibility = View.GONE
            geckoSession?.reload() ?: openGeckoSessionWhenReady()
        }
        findViewById<Button>(R.id.btnNewChatGemini).setOnClickListener {
            tvGeminiLoadHint.visibility = View.GONE
            geckoSession?.loadUri(geminiUrl) ?: openGeckoSessionWhenReady()
        }
        tvBadgeToggleShare.setOnClickListener {
            shareEnabled = !shareEnabled
            updateStatusBadgeUI(videoContextManager.currentState)
        }
        btnQuickSummarize.setOnClickListener {
            triggerSilentInject(
                includeFrame = !videoContextManager.currentState.hasSubtitles,
                autoSend = true,
                shortPrompt = "请帮我总结这节视频的核心内容和重点。"
            )
        }
        btnQuickExplainFrame.setOnClickListener {
            triggerSilentInject(
                includeFrame = true,
                autoSend = true,
                shortPrompt = "请结合当前视频画面，解释这里正在讲什么内容。"
            )
        }
        btnAttachContext.setOnClickListener {
            triggerSilentInject(
                includeFrame = !videoContextManager.currentState.hasSubtitles,
                autoSend = false,
                shortPrompt = ""
            )
        }

        updateStatusBadgeUI(videoContextManager.currentState)
        mainWebView.loadUrl(homeUrl)
        mainHandler.postDelayed(spaWatcherRunnable, 1200L)
    }

    /**
     * 彻底修复顶部工具栏与平板系统状态栏（电量/Wi-Fi/VPN/时间）重叠点不到的问题
     */
    private fun applySafeStatusBarInsets() {
        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            // 额外留出 4dp 呼吸空间，让顶部地址栏和按钮彻底低于状态栏、极易点击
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

        // 注入原生回调桥，接收异步视频探测与网络层字幕捕获结果（严格携带 contextId）
        mainWebView.addJavascriptInterface(object {
            @JavascriptInterface
            fun onProbeResult(contextId: Long, probeJson: String) {
                mainHandler.post {
                    val updated = videoContextManager.applyProbeResult(contextId, probeJson)
                    if (updated != null) {
                        val cachedNetSub = videoContextManager.getCachedNetworkSubtitle(updated.rawUrl)
                        if (cachedNetSub.isNotEmpty() && !updated.hasSubtitles) {
                            videoContextManager.cacheNetworkSubtitle(updated.rawUrl, cachedNetSub)
                        }
                        updateStatusBadgeUI(videoContextManager.currentState)
                    }
                }
            }

            @JavascriptInterface
            fun onNetworkSubtitle(pageUrl: String, subtitleText: String) {
                mainHandler.post {
                    videoContextManager.cacheNetworkSubtitle(pageUrl, subtitleText)
                    updateStatusBadgeUI(videoContextManager.currentState)
                }
            }
        }, "AndroidVideoBridge")

        mainWebView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val url = request?.url?.toString() ?: return false
                if (!url.startsWith("http://") && !url.startsWith("https://")) {
                    return true
                }
                return false
            }

            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                super.onPageStarted(view, url, favicon)
                if (!url.isNullOrEmpty()) {
                    handleNavigationEvent(url, view?.title, forceNewContext = true)
                }
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                mainWebView.evaluateJavascript(videoContextManager.buildNetworkSubtitleHookJs(), null)
                if (!url.isNullOrEmpty()) {
                    handleNavigationEvent(url, view?.title, forceNewContext = false)
                }
            }

            // 捕获 SPA（B站/YouTube）无刷新切换视频/分P时的 URL 变化
            override fun doUpdateVisitedHistory(view: WebView?, url: String?, isReload: Boolean) {
                super.doUpdateVisitedHistory(view, url, isReload)
                if (!url.isNullOrEmpty()) {
                    handleNavigationEvent(url, view?.title, forceNewContext = false)
                }
            }

            override fun onReceivedHttpError(
                view: WebView?,
                request: WebResourceRequest?,
                errorResponse: WebResourceResponse?
            ) {
                super.onReceivedHttpError(view, request, errorResponse)
                if (request?.isForMainFrame == true) {
                    val code = errorResponse?.statusCode ?: 500
                    if (code >= 400) {
                        val st = videoContextManager.markHttpOrNetworkError(
                            request.url?.toString().orEmpty(),
                            code,
                            errorResponse?.reasonPhrase ?: "HTTP Error"
                        )
                        updateStatusBadgeUI(st)
                        syncStateToExtension()
                    }
                }
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?
            ) {
                super.onReceivedError(view, request, error)
                if (request?.isForMainFrame == true) {
                    val desc = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        error?.description?.toString() ?: "网络错误"
                    } else {
                        "网络错误"
                    }
                    val st = videoContextManager.markHttpOrNetworkError(
                        request.url?.toString().orEmpty(),
                        0,
                        desc
                    )
                    updateStatusBadgeUI(st)
                    syncStateToExtension()
                }
            }
        }

        mainWebView.webChromeClient = object : WebChromeClient() {
            override fun onReceivedTitle(view: WebView?, title: String?) {
                super.onReceivedTitle(view, title)
                val url = view?.url
                if (!url.isNullOrEmpty() && !title.isNullOrBlank()) {
                    scheduleDebouncedProbe(videoContextManager.currentState.contextId)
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

    private fun ensureGeckoRuntimeAndExtension(): GeckoRuntime {
        val runtime = sharedRuntime ?: run {
            val runtimeSettings = GeckoRuntimeSettings.Builder()
                .preferredColorScheme(GeckoRuntimeSettings.COLOR_SCHEME_LIGHT)
                .javaScriptEnabled(true)
                .build()
            GeckoRuntime.create(applicationContext, runtimeSettings).also {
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
                            syncStateToExtension()
                        }
                    }, "gemini_bridge")
                },
                { error ->
                    Log.e("GeminiBridge", "Failed to load built-in extension", error)
                }
            )
        return runtime
    }

    private fun toggleGeminiSidebar() {
        setSidebarVisible(geminiSidebar.visibility != View.VISIBLE)
    }

    /**
     * 彻底修复 GeckoView 黑屏：
     * 必须等侧边栏变为 VISIBLE 并完成 layout 拿到真实宽高之后，再 open + setSession + setActive(true) + loadUri！
     */
    private fun setSidebarVisible(visible: Boolean) {
        if (visible) {
            sidebarDivider.visibility = View.VISIBLE
            geminiSidebar.visibility = View.VISIBLE
            if (!isGeckoInitialized) {
                tvGeminiLoadHint.text = "正在加载 Gemini，请稍候..."
                tvGeminiLoadHint.visibility = View.VISIBLE
                geminiGeckoView.post {
                    openGeckoSessionWhenReady()
                }
            } else {
                geckoSession?.setActive(true)
                geminiGeckoView.requestLayout()
            }
            syncStateToExtension()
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
                        tvGeminiLoadHint.text = "⚠️ 无法加载 Gemini，请检查平板网络/代理后点击右上角 ↻ 重试"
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

    private fun pollSpaUrlChange() {
        val liveUrl = mainWebView.url
        if (!liveUrl.isNullOrEmpty() && liveUrl != lastObservedUrl) {
            handleNavigationEvent(liveUrl, mainWebView.title, forceNewContext = false)
        }
    }

    /**
     * 核心导航处理：
     * 1. URL 变更时立即递增 contextId 清空旧视频缓存；
     * 2. 若切换到全新视频，通知右侧 Gemini 自动开启新对话；
     * 3. 400ms 防抖后执行视频状态校验与字幕/元数据多级提取。
     */
    private fun handleNavigationEvent(url: String, title: String?, forceNewContext: Boolean) {
        val urlChanged = url != lastObservedUrl
        if (!urlChanged && !forceNewContext) {
            scheduleDebouncedProbe(videoContextManager.currentState.contextId)
            return
        }

        lastObservedUrl = url
        if (!etUrl.hasFocus() && etUrl.text.toString() != url) {
            etUrl.setText(url)
        }

        val newState = videoContextManager.beginNewContext(url, title)
        updateStatusBadgeUI(newState)
        syncStateToExtension()

        // 切换新视频时自动切回全新 Gemini 对话
        val newVideoId = newState.videoIdentity
        if (newVideoId.isNotEmpty() && newVideoId != lastVideoIdentity) {
            val hadPrevious = lastVideoIdentity.isNotEmpty()
            lastVideoIdentity = newVideoId
            if (hadPrevious && isGeckoInitialized) {
                notifyGeminiNewVideoChat(newState.contextId)
            }
        }

        if (newState.status != VideoBindingStatus.UNREADABLE) {
            scheduleDebouncedProbe(newState.contextId)
        }
    }

    private fun scheduleDebouncedProbe(contextId: Long) {
        debounceProbeRunnable?.let { mainHandler.removeCallbacks(it) }
        val task = Runnable {
            if (videoContextManager.currentState.contextId != contextId) return@Runnable
            val js = videoContextManager.buildProbeAndExtractJs(contextId)
            mainWebView.evaluateJavascript(js, null)
        }
        debounceProbeRunnable = task
        // 400ms 防抖，防止切页瞬间重复探测
        mainHandler.postDelayed(task, 400L)
    }

    private fun updateStatusBadgeUI(state: VideoContextState) {
        if (!shareEnabled) {
            tvBadgeStatus.text = "○ 共享已关闭"
            tvBadgeStatus.setTextColor(Color.parseColor("#5F6368"))
            tvBadgeTitle.text = state.title
            tvBadgeToggleShare.text = "共享本页: 关"
            return
        }

        tvBadgeToggleShare.text = "共享本页: 开"
        tvBadgeTitle.text = state.title

        when (state.status) {
            VideoBindingStatus.VALID_VIDEO -> {
                if (state.hasSubtitles) {
                    tvBadgeStatus.text = "● 已抓到字幕"
                    tvBadgeStatus.setTextColor(Color.parseColor("#137333"))
                } else {
                    tvBadgeStatus.text = "◐ 仅画面模式"
                    tvBadgeStatus.setTextColor(Color.parseColor("#1967D2"))
                }
            }
            VideoBindingStatus.LOADING -> {
                tvBadgeStatus.text = "◌ 识别中..."
                tvBadgeStatus.setTextColor(Color.parseColor("#1967D2"))
            }
            VideoBindingStatus.NO_VIDEO -> {
                tvBadgeStatus.text = "○ 未检测到视频"
                tvBadgeStatus.setTextColor(Color.parseColor("#5F6368"))
            }
            VideoBindingStatus.UNREADABLE -> {
                tvBadgeStatus.text = "✕ 视频无法读取"
                tvBadgeStatus.setTextColor(Color.parseColor("#C5221F"))
                tvBadgeTitle.text = state.reason
            }
        }
    }

    private fun triggerSilentInject(includeFrame: Boolean, autoSend: Boolean, shortPrompt: String) {
        if (!shareEnabled) {
            android.widget.Toast.makeText(this, "请先打开右上角【共享本页】开关", android.widget.Toast.LENGTH_SHORT).show()
            return
        }
        val port = nativePort
        if (port == null) {
            android.widget.Toast.makeText(this, "Gemini 侧边栏正在连接中，请稍候...", android.widget.Toast.LENGTH_SHORT).show()
            return
        }
        val state = videoContextManager.currentState
        val mdText = videoContextManager.buildVideoContextMarkdown(state)

        if (includeFrame) {
            captureLeftWebViewBase64 { b64 ->
                postInjectContext(port, mdText, b64, autoSend, shortPrompt)
            }
        } else {
            postInjectContext(port, mdText, "", autoSend, shortPrompt)
        }
    }

    private fun postInjectContext(
        port: WebExtension.Port,
        markdownText: String,
        imageBase64: String,
        autoSend: Boolean,
        shortPrompt: String
    ) {
        try {
            port.postMessage(JSONObject().apply {
                put("type", "INJECT_CONTEXT")
                put("markdownText", markdownText)
                put("imageBase64", imageBase64)
                put("autoSend", autoSend)
                put("shortPrompt", shortPrompt)
            })
        } catch (e: Exception) {
            Log.e("GeminiBridge", "postInjectContext failed", e)
        }
    }

    private fun syncStateToExtension() {
        val port = nativePort ?: return
        try {
            port.postMessage(JSONObject().apply {
                put("type", "SYNC_STATE")
                put("shareEnabled", shareEnabled)
                put("contextId", videoContextManager.currentState.contextId)
            })
        } catch (e: Exception) {
            Log.e("GeminiBridge", "syncStateToExtension failed", e)
        }
    }

    private fun notifyGeminiNewVideoChat(contextId: Long) {
        val port = nativePort ?: return
        try {
            port.postMessage(JSONObject().apply {
                put("type", "NEW_VIDEO_CHAT")
                put("contextId", contextId)
            })
        } catch (e: Exception) {
            Log.e("GeminiBridge", "notifyGeminiNewVideoChat failed", e)
        }
    }

    private fun handleExtensionMessage(message: Any, port: WebExtension.Port) {
        try {
            val json = when (message) {
                is JSONObject -> message
                is String -> JSONObject(message)
                else -> JSONObject(message.toString())
            }
            when (json.optString("type")) {
                "READY" -> syncStateToExtension()
                "CAPTURE_AND_VALIDATE" -> {
                    val reqId = json.optString("requestId")
                    val expectedId = json.optLong("expectedContextId", -1L)
                    val userQuestion = json.optString("userQuestion", "")
                    mainHandler.post {
                        performValidatedCaptureAndReply(reqId, expectedId, userQuestion, port)
                    }
                }
            }
        } catch (e: Exception) {
            Log.e("GeminiBridge", "handleExtensionMessage error", e)
        }
    }

    /**
     * 发送问答前的最终严防校验 + 实时画面截屏 + 严格防幻觉提示词构建
     */
    private fun performValidatedCaptureAndReply(
        requestId: String,
        expectedContextId: Long,
        userQuestion: String,
        port: WebExtension.Port
    ) {
        val liveUrl = mainWebView.url
        val targetId = if (expectedContextId > 0) expectedContextId else videoContextManager.currentState.contextId

        // 1. 先做快速前置阻断（若页面本身已失效/无视频/URL不匹配，无需浪费时间截屏，直接阻断！）
        val preCheck = videoContextManager.validateBeforeSend(targetId, liveUrl, hasCapturedFrame = true)
        if (preCheck is SendValidationResult.Blocked) {
            postBlocked(port, requestId, preCheck.userMessage)
            return
        }

        // 2. 截取左侧实时视频画面（PixelCopy 硬件加速帧捕获）
        captureLeftWebViewBase64 { b64 ->
            // 3. 截屏完成后二次核验 contextId 与实际数据有效性，防切页滞后与无数据猜测
            val finalCheck = videoContextManager.validateBeforeSend(
                targetId,
                mainWebView.url,
                hasCapturedFrame = b64.isNotEmpty()
            )
            when (finalCheck) {
                is SendValidationResult.Blocked -> {
                    postBlocked(port, requestId, finalCheck.userMessage)
                }
                is SendValidationResult.Allowed -> {
                    val state = finalCheck.state
                    val promptWithImage = videoContextManager.buildConstrainedPrompt(
                        state,
                        userQuestion,
                        imageAttached = true
                    )
                    val promptWithoutImage = videoContextManager.buildConstrainedPrompt(
                        state,
                        userQuestion,
                        imageAttached = false
                    )
                    try {
                        port.postMessage(JSONObject().apply {
                            put("type", "VALIDATION_SNAPSHOT")
                            put("requestId", requestId)
                            put("status", "OK")
                            put("contextId", state.contextId)
                            put("imageBase64", b64)
                            put("promptWithImage", promptWithImage)
                            put("promptWithoutImage", promptWithoutImage)
                            put("promptText", promptWithoutImage)
                        })
                    } catch (e: Exception) {
                        Log.e("GeminiBridge", "Failed to post snapshot", e)
                    }
                }
            }
        }
    }

    private fun postBlocked(port: WebExtension.Port, requestId: String, reason: String) {
        try {
            port.postMessage(JSONObject().apply {
                put("type", "VALIDATION_SNAPSHOT")
                put("requestId", requestId)
                put("status", "BLOCKED")
                put("reason", reason)
            })
        } catch (e: Exception) {
            Log.e("GeminiBridge", "postBlocked failed", e)
        }
    }

    private fun captureLeftWebViewBase64(callback: (String) -> Unit) {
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

        fun encodeAndFinish(bmp: Bitmap, ok: Boolean) {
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
                        val targetH = (bmp.height * ratio).toInt().coerceAtLeast(1)
                        Bitmap.createScaledBitmap(bmp, maxWidth, targetH, true).also {
                            bmp.recycle()
                        }
                    } else {
                        bmp
                    }
                    val baos = ByteArrayOutputStream()
                    scaled.compress(Bitmap.CompressFormat.JPEG, 78, baos)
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
            val left = loc[0].coerceIn(0, (decor.width - 1).coerceAtLeast(0))
            val top = loc[1].coerceIn(0, (decor.height - 1).coerceAtLeast(0))
            val right = (loc[0] + w).coerceIn(left + 1, decor.width.coerceAtLeast(left + 1))
            val bottom = (loc[1] + h).coerceIn(top + 1, decor.height.coerceAtLeast(top + 1))
            val rect = Rect(left, top, right, bottom)
            try {
                PixelCopy.request(
                    window,
                    rect,
                    rawBitmap,
                    { copyResult ->
                        if (copyResult == PixelCopy.SUCCESS) {
                            encodeAndFinish(rawBitmap, true)
                        } else {
                            try {
                                mainWebView.draw(Canvas(rawBitmap))
                                encodeAndFinish(rawBitmap, true)
                            } catch (_: Throwable) {
                                encodeAndFinish(rawBitmap, false)
                            }
                        }
                    },
                    mainHandler
                )
            } catch (_: Throwable) {
                try {
                    mainWebView.draw(Canvas(rawBitmap))
                    encodeAndFinish(rawBitmap, true)
                } catch (_: Throwable) {
                    encodeAndFinish(rawBitmap, false)
                }
            }
        } else {
            try {
                mainWebView.draw(Canvas(rawBitmap))
                encodeAndFinish(rawBitmap, true)
            } catch (_: Throwable) {
                encodeAndFinish(rawBitmap, false)
            }
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        adjustSidebarWidth()
        ViewCompat.requestApplyInsets(rootContainer)
    }

    override fun onDestroy() {
        super.onDestroy()
        mainHandler.removeCallbacks(spaWatcherRunnable)
        debounceProbeRunnable?.let { mainHandler.removeCallbacks(it) }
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
