package com.gemini.tabletbrowser

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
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
import android.widget.ProgressBar
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.browser.customtabs.CustomTabColorSchemeParams
import androidx.browser.customtabs.CustomTabsClient
import androidx.browser.customtabs.CustomTabsIntent
import androidx.browser.customtabs.CustomTabsServiceConnection
import androidx.browser.customtabs.CustomTabsSession

class MainActivity : AppCompatActivity() {

    private lateinit var mainWebView: WebView
    private lateinit var etUrl: EditText
    private lateinit var progressBar: ProgressBar

    private var currentPageTitle = "哔哩哔哩"
    private var currentPageUrl = "https://www.bilibili.com"

    private var customTabsClient: CustomTabsClient? = null
    private var customTabsSession: CustomTabsSession? = null
    private var chromePackageName: String? = null
    private var isServiceBound = false

    private val geminiUrl = "https://gemini.google.com/app"
    private val homeUrl = "https://www.bilibili.com"
    private val desktopUa =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

    // 关键：必须通过 ActivityResultLauncher 启动，Chrome 才会启用右侧 Side Sheet 而不是退化为全屏
    private val sideSheetLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) {
        // 侧边栏关闭后的回调，保持左侧 B 站页面状态不变
    }

    private val serviceConnection = object : CustomTabsServiceConnection() {
        override fun onCustomTabsServiceConnected(name: ComponentName, client: CustomTabsClient) {
            customTabsClient = client
            client.warmup(0L)
            customTabsSession = client.newSession(null)
            // 预加载 Gemini 页面，点击右上角按钮时秒开侧边栏
            customTabsSession?.mayLaunchUrl(Uri.parse(geminiUrl), null, null)
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            customTabsClient = null
            customTabsSession = null
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        mainWebView = findViewById(R.id.mainWebView)
        etUrl = findViewById(R.id.etUrl)
        progressBar = findViewById(R.id.progressBar)

        bindChromeCustomTabsService()
        setupWebView(mainWebView)

        mainWebView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val url = request?.url?.toString() ?: return false
                // 拦截 B 站唤起外部 App 的协议，留在当前浏览器内流畅看课
                if (!url.startsWith("http://") && !url.startsWith("https://")) {
                    return true
                }
                return false
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                updateCurrentUrl(url)
            }

            // 关键：B 站切换视频/切换分 P 时是 SPA 路由变化，通过此回调实时捕捉最新网址
            override fun doUpdateVisitedHistory(view: WebView?, url: String?, isReload: Boolean) {
                super.doUpdateVisitedHistory(view, url, isReload)
                updateCurrentUrl(url)
            }
        }

        mainWebView.webChromeClient = object : WebChromeClient() {
            override fun onReceivedTitle(view: WebView?, title: String?) {
                super.onReceivedTitle(view, title)
                if (!title.isNullOrEmpty()) {
                    currentPageTitle = title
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

        // 复制当前最新 B 站视频链接（当右侧边栏开着且你在左侧切换新视频时可一键重新复制）
        findViewById<Button>(R.id.btnCopyLink).setOnClickListener {
            copyCurrentCourseLink(showFullTip = false)
        }

        // 右上角“✦ 问问 Gemini”：自动复制当前干净网址 + 从右侧滑出正版 Chrome Side Sheet
        findViewById<Button>(R.id.btnToggleGemini).setOnClickListener {
            copyCurrentCourseLink(showFullTip = true)
            openGeminiSideSheet()
        }

        mainWebView.loadUrl(homeUrl)
    }

    private fun bindChromeCustomTabsService() {
        val preferredPackages = listOf(
            "com.android.chrome",
            "com.chrome.beta",
            "com.chrome.canary",
            "com.chrome.dev"
        )
        chromePackageName = CustomTabsClient.getPackageName(this, preferredPackages, true)
            ?: CustomTabsClient.getPackageName(this, null)

        val pkg = chromePackageName
        if (pkg != null) {
            isServiceBound = CustomTabsClient.bindCustomTabsService(this, pkg, serviceConnection)
        }
    }

    private fun updateCurrentUrl(url: String?) {
        if (!url.isNullOrEmpty() && (url.startsWith("http://") || url.startsWith("https://"))) {
            currentPageUrl = url
            if (!etUrl.hasFocus()) {
                etUrl.setText(url)
            }
        }
    }

    /**
     * 清理 B 站链接里的无用追踪参数，只保留核心视频地址和分 P 参数 (?p=2)，提高 Gemini 识别准确度
     */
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
        } catch (e: Exception) {
            rawUrl
        }
    }

    private fun copyCurrentCourseLink(showFullTip: Boolean) {
        if (currentPageUrl.isEmpty()) return
        val cleanUrl = getCleanShareUrl(currentPageUrl)
        val shareText = "$cleanUrl\n请帮我分析这节视频/网页的核心内容："
        val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        clipboard.setPrimaryClip(ClipData.newPlainText("GeminiCourseUrl", shareText))
        val msg = if (showFullTip) {
            "✅ 已复制当前网址，在右侧 Gemini 粘贴即可"
        } else {
            "✅ 已更新复制：$cleanUrl"
        }
        Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()
    }

    private fun openGeminiSideSheet() {
        val dm = resources.displayMetrics
        val screenWidthPx = dm.widthPixels
        val screenHeightPx = dm.heightPixels
        val density = dm.density

        // Chrome Side Sheet 要求宽度在屏幕宽度的 33% ~ 66% 之间，取 38% 完美复刻桌面端右侧比例
        val minWidthPx = (300 * density).toInt()
        val maxWidthPx = (screenWidthPx * 0.60f).toInt().coerceAtLeast(minWidthPx)
        val sideSheetWidthPx = (screenWidthPx * 0.38f).toInt().coerceIn(minWidthPx, maxWidthPx)
        val bottomSheetHeightPx = (screenHeightPx * 0.72f).toInt()

        val lightToolbarParams = CustomTabColorSchemeParams.Builder()
            .setToolbarColor(Color.parseColor("#F8F9FA"))
            .setNavigationBarColor(Color.parseColor("#FFFFFF"))
            .build()

        val builder = CustomTabsIntent.Builder(customTabsSession)
            .setDefaultColorSchemeParams(lightToolbarParams)
            .setColorScheme(CustomTabsIntent.COLOR_SCHEME_LIGHT)
            // 核心 Side Sheet 配置：确保平板横屏必定从右侧滑出，不跳全屏
            .setInitialActivityWidthPx(sideSheetWidthPx)
            .setInitialActivityHeightPx(bottomSheetHeightPx, CustomTabsIntent.ACTIVITY_HEIGHT_ADJUSTABLE)
            .setActivitySideSheetBreakpointDp(500)
            .setActivitySideSheetPosition(CustomTabsIntent.ACTIVITY_SIDE_SHEET_POSITION_END)
            .setActivitySideSheetDecorationType(CustomTabsIntent.ACTIVITY_SIDE_SHEET_DECORATION_TYPE_SHADOW)
            .setActivitySideSheetRoundedCornersPosition(CustomTabsIntent.ACTIVITY_SIDE_SHEET_ROUNDED_CORNERS_POSITION_TOP)
            .setActivitySideSheetMaximizationEnabled(true)
            // 允许右侧开着 Gemini 的同时，继续自由滑动/点击左侧 B 站视频（复刻桌面端双栏体验）
            .setBackgroundInteractionEnabled(true)
            .setCloseButtonPosition(CustomTabsIntent.CLOSE_BUTTON_POSITION_END)
            .setShowTitle(false)
            .setUrlBarHidingEnabled(true)
            .setShareState(CustomTabsIntent.SHARE_STATE_OFF)

        val customTabsIntent = builder.build()
        val intent = customTabsIntent.intent
        intent.data = Uri.parse(geminiUrl)
        // 确保去掉 NEW_TASK 标志，否则系统会当成独立全屏窗口打开而不是右侧侧边栏
        intent.flags = intent.flags and Intent.FLAG_ACTIVITY_NEW_TASK.inv()

        val pkg = chromePackageName
        if (pkg != null) {
            intent.setPackage(pkg)
        }

        try {
            sideSheetLauncher.launch(intent)
        } catch (e: Exception) {
            // 兜底：如果指定包名失败，去掉包名限制重试
            intent.setPackage(null)
            try {
                sideSheetLauncher.launch(intent)
            } catch (ex: Exception) {
                Toast.makeText(this, "请确保平板已安装最新版 Google Chrome", Toast.LENGTH_LONG).show()
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWebView(webView: WebView) {
        val settings = webView.settings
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
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)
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

    override fun onDestroy() {
        super.onDestroy()
        if (isServiceBound) {
            try {
                unbindService(serviceConnection)
            } catch (_: Exception) {
            }
            isServiceBound = false
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (mainWebView.canGoBack()) {
            mainWebView.goBack()
        } else {
            super.onBackPressed()
        }
    }
}
