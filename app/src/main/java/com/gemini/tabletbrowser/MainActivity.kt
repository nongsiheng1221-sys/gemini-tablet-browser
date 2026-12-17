package com.gemini.tabletbrowser

import android.annotation.SuppressLint
import android.content.Context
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
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import java.io.ByteArrayOutputStream

class MainActivity : AppCompatActivity() {

    private lateinit var rootContainer: LinearLayout
    private lateinit var mainWebView: WebView
    private lateinit var geminiSidebar: LinearLayout
    private lateinit var sidebarDivider: View
    private lateinit var etUrl: EditText
    private lateinit var progressBar: ProgressBar

    private lateinit var tvModelToggle: TextView
    private lateinit var settingsPanel: LinearLayout
    private lateinit var etApiKey: EditText
    private lateinit var tvBadgeStatus: TextView
    private lateinit var tvBadgeTitle: TextView
    private lateinit var tvBadgeToggleShare: TextView
    private lateinit var btnAddRefPage: Button
    private lateinit var rvChat: RecyclerView
    private lateinit var etChatInput: EditText
    private lateinit var btnSendChat: Button

    private lateinit var chatAdapter: ChatAdapter
    private val videoContextManager = VideoContextManager()
    private val geminiApiClient = GeminiApiClient()
    private val referencePages = mutableListOf<VideoContextState>()

    private var shareEnabled = true
    private var useProModel = false
    private var isStreaming = false
    private var lastObservedUrl = ""

    private val homeUrl = "https://www.bilibili.com"
    private val desktopUa =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

    private val mainHandler = Handler(Looper.getMainLooper())
    private var debounceProbeRunnable: Runnable? = null

    private val spaWatcherRunnable = object : Runnable {
        override fun run() {
            val liveUrl = mainWebView.url
            if (!liveUrl.isNullOrEmpty() && liveUrl != lastObservedUrl) {
                handleNavigationEvent(liveUrl, mainWebView.title, forceNewContext = false)
            }
            mainHandler.postDelayed(this, 900L)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        rootContainer = findViewById(R.id.rootContainer)
        mainWebView = findViewById(R.id.mainWebView)
        geminiSidebar = findViewById(R.id.geminiSidebar)
        sidebarDivider = findViewById(R.id.sidebarDivider)
        etUrl = findViewById(R.id.etUrl)
        progressBar = findViewById(R.id.progressBar)

        tvModelToggle = findViewById(R.id.tvModelToggle)
        settingsPanel = findViewById(R.id.settingsPanel)
        etApiKey = findViewById(R.id.etApiKey)
        tvBadgeStatus = findViewById(R.id.tvBadgeStatus)
        tvBadgeTitle = findViewById(R.id.tvBadgeTitle)
        tvBadgeToggleShare = findViewById(R.id.tvBadgeToggleShare)
        btnAddRefPage = findViewById(R.id.btnAddRefPage)
        rvChat = findViewById(R.id.rvChat)
        etChatInput = findViewById(R.id.etChatInput)
        btnSendChat = findViewById(R.id.btnSendChat)

        applySafeStatusBarInsets()
        adjustSidebarWidth()
        setupLeftWebView()
        setupNativeSidebarChat()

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
            val show = geminiSidebar.visibility != View.VISIBLE
            geminiSidebar.visibility = if (show) View.VISIBLE else View.GONE
            sidebarDivider.visibility = if (show) View.VISIBLE else View.GONE
            if (show && getSavedApiKey().isBlank()) {
                settingsPanel.visibility = View.VISIBLE
            }
        }
        findViewById<Button>(R.id.btnCloseGemini).setOnClickListener {
            geminiSidebar.visibility = View.GONE
            sidebarDivider.visibility = View.GONE
        }

        updateStatusBadgeUI(videoContextManager.currentState)
        mainWebView.loadUrl(homeUrl)
        mainHandler.postDelayed(spaWatcherRunnable, 1200L)
    }

    private fun setupNativeSidebarChat() {
        chatAdapter = ChatAdapter(this) { targetSeconds ->
            // 点击 AI 回复中的 [MM:SS] 时间胶囊，直接控制左侧视频跳转并播放
            val js = """
                (function() {
                    var v = document.querySelector('video');
                    if (v) {
                        v.currentTime = $targetSeconds;
                        v.play();
                        return 'OK';
                    }
                    return 'NO_VIDEO';
                })();
            """.trimIndent()
            mainWebView.evaluateJavascript(js) { res ->
                if (res != null && res.contains("OK")) {
                    Toast.makeText(this, "已跳转至 ${targetSeconds / 60}:${String.format("%02d", targetSeconds % 60)}", Toast.LENGTH_SHORT).show()
                }
            }
        }
        rvChat.layoutManager = LinearLayoutManager(this)
        rvChat.adapter = chatAdapter

        etApiKey.setText(getSavedApiKey())
        if (getSavedApiKey().isBlank()) {
            settingsPanel.visibility = View.VISIBLE
        }

        findViewById<Button>(R.id.btnSettingsGemini).setOnClickListener {
            settingsPanel.visibility = if (settingsPanel.visibility == View.VISIBLE) View.GONE else View.VISIBLE
        }
        findViewById<Button>(R.id.btnSaveApiKey).setOnClickListener {
            val key = etApiKey.text.toString().trim()
            getSharedPreferences("gemini_prefs", Context.MODE_PRIVATE)
                .edit().putString("api_key", key).apply()
            settingsPanel.visibility = View.GONE
            Toast.makeText(this, "✅ API Key 已安全保存", Toast.LENGTH_SHORT).show()
        }

        tvModelToggle.setOnClickListener {
            useProModel = !useProModel
            tvModelToggle.text = if (useProModel) "Pro 深度 ▾" else "Flash 快速 ▾"
        }

        findViewById<Button>(R.id.btnNewChatGemini).setOnClickListener {
            geminiApiClient.cancelActive()
            isStreaming = false
            btnSendChat.isEnabled = true
            chatAdapter.clear()
        }

        tvBadgeToggleShare.setOnClickListener {
            shareEnabled = !shareEnabled
            updateStatusBadgeUI(videoContextManager.currentState)
        }

        btnAddRefPage.setOnClickListener {
            val st = videoContextManager.currentState
            if (referencePages.none { it.normalizedUrl == st.normalizedUrl }) {
                referencePages.add(st)
                btnAddRefPage.text = "＋ 参考页(${referencePages.size})"
                Toast.makeText(this, "已添加《${st.title}》作为参考上下文", Toast.LENGTH_SHORT).show()
            } else {
                Toast.makeText(this, "当前页已在参考列表中", Toast.LENGTH_SHORT).show()
            }
        }

        findViewById<Button>(R.id.btnQuickSummarize).setOnClickListener {
            val st = videoContextManager.currentState
            val shortText = if (st.hasVideoElement) "总结这节视频的核心内容" else "总结当前网页的核心内容"
            sendUserQuestion(shortText, attachFrame = st.hasVideoElement && !st.hasSubtitles)
        }

        findViewById<Button>(R.id.btnQuickExplainFrame).setOnClickListener {
            sendUserQuestion("解释当前视频画面正在讲什么", attachFrame = true)
        }

        btnSendChat.setOnClickListener {
            val q = etChatInput.text.toString().trim()
            if (q.isNotEmpty()) {
                etChatInput.setText("")
                sendUserQuestion(q, attachFrame = false)
            }
        }
    }

    private fun getSavedApiKey(): String {
        return getSharedPreferences("gemini_prefs", Context.MODE_PRIVATE)
            .getString("api_key", "") ?: ""
    }

    private fun sendUserQuestion(displayQuestion: String, attachFrame: Boolean) {
        if (isStreaming) return
        val apiKey = getSavedApiKey()
        if (apiKey.isBlank()) {
            settingsPanel.visibility = View.VISIBLE
            Toast.makeText(this, "请先在上方设置中填入 Gemini API Key", Toast.LENGTH_SHORT).show()
            return
        }

        // 1. 聊天界面只显示用户简短提问，绝不暴露系统提示词与网页/字幕原文
        chatAdapter.addMessage(UiChatMessage(isUser = true, text = displayQuestion))
        val aiIndex = chatAdapter.addMessage(UiChatMessage(isUser = false, text = ""))
        rvChat.scrollToPosition(aiIndex)

        isStreaming = true
        btnSendChat.isEnabled = false

        val state = videoContextManager.currentState
        val sysInstruction = videoContextManager.buildSystemInstruction(state, shareEnabled, referencePages)
        val history = chatAdapter.toApiHistoryExcludingLast().dropLast(1)
        val modelId = if (useProModel) "gemini-2.5-pro" else "gemini-3.5-flash-lite"

        fun doRequest(frameB64: String?) {
            geminiApiClient.streamChat(
                apiKey = apiKey,
                modelId = modelId,
                systemInstruction = sysInstruction,
                history = history,
                userDisplayMessage = displayQuestion,
                imageBase64 = frameB64,
                onChunk = { piece ->
                    chatAdapter.appendToMessage(aiIndex, piece)
                    rvChat.scrollToPosition(aiIndex)
                },
                onComplete = {
                    isStreaming = false
                    btnSendChat.isEnabled = true
                },
                onError = { err ->
                    chatAdapter.replaceMessage(aiIndex, "❌ $err")
                    isStreaming = false
                    btnSendChat.isEnabled = true
                }
            )
        }

        if (attachFrame && shareEnabled) {
            captureLeftWebViewBase64 { b64 -> doRequest(b64.ifBlank { null }) }
        } else {
            doRequest(null)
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
                return !url.startsWith("http://") && !url.startsWith("https://")
            }

            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                super.onPageStarted(view, url, favicon)
                if (!url.isNullOrEmpty()) handleNavigationEvent(url, view?.title, true)
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                mainWebView.evaluateJavascript(videoContextManager.buildNetworkSubtitleHookJs(), null)
                if (!url.isNullOrEmpty()) handleNavigationEvent(url, view?.title, false)
            }

            override fun doUpdateVisitedHistory(view: WebView?, url: String?, isReload: Boolean) {
                super.doUpdateVisitedHistory(view, url, isReload)
                if (!url.isNullOrEmpty()) handleNavigationEvent(url, view?.title, false)
            }

            override fun onReceivedHttpError(view: WebView?, request: WebResourceRequest?, errorResponse: WebResourceResponse?) {
                super.onReceivedHttpError(view, request, errorResponse)
                if (request?.isForMainFrame == true && (errorResponse?.statusCode ?: 0) >= 400) {
                    val st = videoContextManager.markHttpOrNetworkError(
                        request.url?.toString().orEmpty(),
                        errorResponse?.statusCode ?: 500,
                        errorResponse?.reasonPhrase ?: "HTTP Error"
                    )
                    updateStatusBadgeUI(st)
                }
            }

            override fun onReceivedError(view: WebView?, request: WebResourceRequest?, error: WebResourceError?) {
                super.onReceivedError(view, request, error)
                if (request?.isForMainFrame == true) {
                    val st = videoContextManager.markHttpOrNetworkError(request.url?.toString().orEmpty(), 0, "网络错误")
                    updateStatusBadgeUI(st)
                }
            }
        }

        mainWebView.webChromeClient = object : WebChromeClient() {
            override fun onReceivedTitle(view: WebView?, title: String?) {
                super.onReceivedTitle(view, title)
                if (!view?.url.isNullOrEmpty() && !title.isNullOrBlank()) {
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

    private fun handleNavigationEvent(url: String, title: String?, forceNewContext: Boolean) {
        if (url != lastObservedUrl || forceNewContext) {
            lastObservedUrl = url
            if (!etUrl.hasFocus() && etUrl.text.toString() != url) {
                etUrl.setText(url)
            }
            val newState = videoContextManager.beginNewContext(url, title)
            updateStatusBadgeUI(newState)
            if (newState.status != VideoBindingStatus.UNREADABLE) {
                scheduleDebouncedProbe(newState.contextId)
            }
        } else {
            scheduleDebouncedProbe(videoContextManager.currentState.contextId)
        }
    }

    private fun scheduleDebouncedProbe(contextId: Long) {
        debounceProbeRunnable?.let { mainHandler.removeCallbacks(it) }
        val task = Runnable {
            if (videoContextManager.currentState.contextId != contextId) return@Runnable
            mainWebView.evaluateJavascript(videoContextManager.buildProbeAndExtractJs(contextId), null)
        }
        debounceProbeRunnable = task
        mainHandler.postDelayed(task, 350L)
    }

    private fun updateStatusBadgeUI(state: VideoContextState) {
        if (!shareEnabled) {
            tvBadgeStatus.text = "○ 共享已关闭"
            tvBadgeStatus.setTextColor(Color.parseColor("#5F6368"))
            tvBadgeTitle.text = state.title
            tvBadgeToggleShare.text = "共享当前页: 关"
            return
        }
        tvBadgeToggleShare.text = "共享当前页: 开"
        tvBadgeTitle.text = state.title

        when (state.status) {
            VideoBindingStatus.VALID_VIDEO -> {
                if (state.hasSubtitles) {
                    tvBadgeStatus.text = "● 视频字幕已就绪"
                    tvBadgeStatus.setTextColor(Color.parseColor("#137333"))
                } else {
                    tvBadgeStatus.text = "◐ 无字幕·已就绪画面模式"
                    tvBadgeStatus.setTextColor(Color.parseColor("#1967D2"))
                }
            }
            VideoBindingStatus.LOADING -> {
                tvBadgeStatus.text = "◌ 静默识别中..."
                tvBadgeStatus.setTextColor(Color.parseColor("#1967D2"))
            }
            VideoBindingStatus.NO_VIDEO -> {
                tvBadgeStatus.text = "● 网页正文已就绪"
                tvBadgeStatus.setTextColor(Color.parseColor("#137333"))
            }
            VideoBindingStatus.UNREADABLE -> {
                tvBadgeStatus.text = "✕ 页面无法读取"
                tvBadgeStatus.setTextColor(Color.parseColor("#C5221F"))
                tvBadgeTitle.text = state.reason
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

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        adjustSidebarWidth()
        ViewCompat.requestApplyInsets(rootContainer)
    }

    override fun onDestroy() {
        super.onDestroy()
        geminiApiClient.cancelActive()
        mainHandler.removeCallbacks(spaWatcherRunnable)
        debounceProbeRunnable?.let { mainHandler.removeCallbacks(it) }
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (geminiSidebar.visibility == View.VISIBLE) {
            geminiSidebar.visibility = View.GONE
            sidebarDivider.visibility = View.GONE
        } else if (mainWebView.canGoBack()) {
            mainWebView.goBack()
        } else {
            super.onBackPressed()
        }
    }
}
