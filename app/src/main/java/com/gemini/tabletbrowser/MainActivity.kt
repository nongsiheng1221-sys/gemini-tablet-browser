package com.gemini.tabletbrowser

import android.annotation.SuppressLint
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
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
import java.io.ByteArrayOutputStream

class MainActivity : AppCompatActivity() {

    companion object {
        private var sharedRuntime: GeckoRuntime? = null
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
    private var lastVideoId = ""

    private val geminiUrl = "https://gemini.google.com/app"
    private val homeUrl = "https://www.bilibili.com"
    private val desktopUa =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

    private val mainHandler = Handler(Looper.getMainLooper())
    private val tabSyncRunnable = object : Runnable {
        override fun run() {
            pollLeftTabMeta()
            mainHandler.postDelayed(this, 1000L)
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
        findViewById<Button>(R.id.btnNewChatGemini).setOnClickListener {
            geckoSession.loadUri(geminiUrl)
        }

        mainWebView.loadUrl(homeUrl)
        mainHandler.postDelayed(tabSyncRunnable, 1200L)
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
                session.loadUri(uri)
                return null
            }
        }

        geckoSession.open(runtime)
        geminiGeckoView.setSession(geckoSession)
    }

    private fun handleExtensionMessage(message: Any, port: WebExtension.Port) {
        try {
            val json = when (message) {
                is JSONObject -> message
                is String -> JSONObject(message)
                else -> JSONObject(message.toString())
            }
            when (json.optString("type")) {
                "READY" -> pushCurrentTabToGemini(force = true)
                "CAPTURE_PAGE" -> {
                    val reqId = json.optString("requestId")
                    mainHandler.post {
                        captureAndReplySnapshot(reqId, port)
                    }
                }
            }
        } catch (e: Exception) {
            Log.e("GeminiBridge", "Error handling extension msg", e)
        }
    }

    /**
     * 1:1 复刻桌面端 Chrome 原理：发问瞬间同时抓取左侧 B 站实时视频画面截图 + 结构化课程信息
     */
    private fun captureAndReplySnapshot(requestId: String, port: WebExtension.Port) {
        var imageDone = false
        var textDone = false
        var imageBase64 = ""
        var contextText = ""

        fun trySend() {
            if (!imageDone || !textDone) return
            try {
                val reply = JSONObject().apply {
                    put("type", "PAGE_SNAPSHOT")
                    put("requestId", requestId)
                    put("title", currentPageTitle)
                    put("url", currentPageUrl)
                    put("imageBase64", imageBase64)
                    put("contextText", contextText)
                }
                port.postMessage(reply)
            } catch (e: Exception) {
                Log.e("GeminiBridge", "Failed to post snapshot", e)
            }
        }

        // 1. 截取左侧主视图真实画面（含硬件加速播放中的 B 站视频画面、PPT、弹幕）
        captureLeftWebViewBase64 { b64 ->
            imageBase64 = b64
            imageDone = true
            trySend()
        }

        // 2. 提取左侧网页结构化上下文（标题、UP主、播放进度、简介、选集、可见字幕与正文）
        extractLeftPageStructuredContext { ctx ->
            contextText = ctx
            textDone = true
            trySend()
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
        } catch (e: Throwable) {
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
                } catch (e: Throwable) {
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
                            // 兜底 Canvas 绘制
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

    private fun extractLeftPageStructuredContext(callback: (String) -> Unit) {
        val js = """
            (function() {
                function clean(s) { return (s || '').replace(/\s+/g, ' ').trim(); }
                function fmtTime(sec) {
                    if (!isFinite(sec) || sec < 0) return '';
                    var m = Math.floor(sec / 60);
                    var s = Math.floor(sec % 60);
                    return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
                }
                var lines = [];
                var titleEl = document.querySelector('h1.video-title, .video-title');
                var title = clean(titleEl ? titleEl.innerText : document.title);
                lines.push('标题：' + title);
                lines.push('网址：' + location.href);

                var video = document.querySelector('video');
                if (video && isFinite(video.duration) && video.duration > 0) {
                    lines.push('当前播放进度：' + fmtTime(video.currentTime) + ' / ' + fmtTime(video.duration));
                }

                var upEl = document.querySelector('.up-info-container, .up-detail');
                if (upEl) lines.push('UP主信息：' + clean(upEl.innerText).slice(0, 140));

                var statEl = document.querySelector('.video-info-detail, .video-data');
                if (statEl) lines.push('视频数据：' + clean(statEl.innerText).slice(0, 140));

                var descEl = document.querySelector('.basic-desc-info, #v_desc, .desc-info-text');
                if (descEl) {
                    var desc = clean(descEl.innerText);
                    if (desc) lines.push('视频简介：' + desc.slice(0, 500));
                }

                var podEl = document.querySelector('.video-pod, .multi-page, #multi_page');
                if (podEl) {
                    lines.push('合集/分集列表：' + clean(podEl.innerText).slice(0, 600));
                }

                var subtitleEl = document.querySelector('.bpx-player-subtitle-panel-text, .subtitle-wrap');
                if (subtitleEl) {
                    var sub = clean(subtitleEl.innerText);
                    if (sub) lines.push('当前画面字幕：' + sub.slice(0, 300));
                }

                var bodySnippet = clean(document.body ? document.body.innerText : '').slice(0, 1200);
                if (bodySnippet) lines.push('页面文字摘录：' + bodySnippet);

                return lines.join('\n');
            })();
        """.trimIndent()

        mainWebView.evaluateJavascript(js) { raw ->
            val fallback = "标题：$currentPageTitle\n网址：$currentPageUrl"
            if (raw.isNullOrEmpty() || raw == "null") {
                callback(fallback)
                return@evaluateJavascript
            }
            try {
                val text = JSONObject("{\"v\":$raw}").getString("v")
                callback(text.ifBlank { fallback })
            } catch (_: Exception) {
                callback(fallback)
            }
        }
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

    private fun extractVideoIdentity(url: String): String {
        return try {
            val uri = Uri.parse(url)
            if (uri.host?.contains("bilibili.com") == true && uri.path?.startsWith("/video/") == true) {
                val p = uri.getQueryParameter("p") ?: "1"
                "${uri.path}?p=$p"
            } else {
                ""
            }
        } catch (_: Exception) {
            ""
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

            // 切换到全新的 B 站视频/分 P 时，通知右侧 Gemini 若正处于旧对话中则自动开启新对话
            val videoId = extractVideoIdentity(cleanUrl)
            if (videoId.isNotEmpty() && videoId != lastVideoId) {
                val hadPreviousVideo = lastVideoId.isNotEmpty()
                lastVideoId = videoId
                if (hadPreviousVideo && isGeminiLoaded) {
                    notifyGeminiNewVideoChat()
                }
            }
        }
        if (!title.isNullOrBlank() && !title.startsWith("http")) {
            currentPageTitle = title.trim()
        }
        pushCurrentTabToGemini(force = false)
    }

    private fun notifyGeminiNewVideoChat() {
        val port = nativePort ?: return
        try {
            port.postMessage(JSONObject().apply {
                put("type", "NEW_VIDEO_CHAT")
                put("title", currentPageTitle)
                put("url", currentPageUrl)
            })
        } catch (e: Exception) {
            Log.e("GeminiBridge", "notifyGeminiNewVideoChat failed", e)
        }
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
        mainHandler.removeCallbacks(tabSyncRunnable)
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
