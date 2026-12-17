package com.gemini.tabletbrowser

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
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
import androidx.appcompat.app.AppCompatActivity
import androidx.browser.customtabs.CustomTabsIntent

class MainActivity : AppCompatActivity() {

    private lateinit var mainWebView: WebView
    private lateinit var etUrl: EditText
    private lateinit var progressBar: ProgressBar

    private var currentPageTitle = "哔哩哔哩"
    private var currentPageUrl = "https://www.bilibili.com"

    private val geminiUrl = "https://gemini.google.com/app"
    private val homeUrl = "https://www.bilibili.com"
    private val desktopUa = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        mainWebView = findViewById(R.id.mainWebView)
        etUrl = findViewById(R.id.etUrl)
        progressBar = findViewById(R.id.progressBar)

        setupWebView(mainWebView)

        mainWebView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val url = request?.url?.toString() ?: return false
                // 拦截 B 站唤起外部 App 的自定义协议，保证留在当前浏览器内看课
                if (!url.startsWith("http://") && !url.startsWith("https://")) {
                    return true
                }
                return false
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                if (!url.isNullOrEmpty()) {
                    currentPageUrl = url
                    etUrl.setText(url)
                }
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

        // 右上角“✨ 问问 Gemini”：自动复制当前网页完整链接，并滑出官方 Chrome Custom Tabs 侧边栏（直接用已登录的 Gemini 4 会员）
        findViewById<Button>(R.id.btnToggleGemini).setOnClickListener {
            openGeminiSideSheet()
        }

        mainWebView.loadUrl(homeUrl)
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

    private fun openGeminiSideSheet() {
        // 1. 自动把当前课程网页的完整链接复制到剪贴板
        if (currentPageUrl.isNotEmpty()) {
            val shareText = "$currentPageUrl\n请帮我分析这节 B 站课程的核心内容和重点："
            val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            clipboard.setPrimaryClip(ClipData.newPlainText("GeminiCourseUrl", shareText))
            Toast.makeText(this, "✅ 已复制当前课程链接，在右侧 Gemini 4 粘贴即可", Toast.LENGTH_SHORT).show()
        }

        // 2. 使用 Google 官方 Chrome Custom Tabs 侧边栏模式（Side Sheet）打开 Gemini 4 会员版
        val screenWidthPx = resources.displayMetrics.widthPixels
        val sideSheetWidthPx = (screenWidthPx * 0.42f).toInt().coerceAtLeast(900)

        val customTabsIntent = CustomTabsIntent.Builder()
            .setInitialActivityWidthPx(sideSheetWidthPx)
            .setActivitySideSheetPosition(CustomTabsIntent.ACTIVITY_SIDE_SHEET_POSITION_END)
            .setShowTitle(true)
            .build()

        // 优先使用正版 Chrome 打开，直接复用已登录的 Google 账号，绝对不会提示不安全
        try {
            customTabsIntent.intent.setPackage("com.android.chrome")
            customTabsIntent.launchUrl(this, Uri.parse(geminiUrl))
        } catch (e: Exception) {
            customTabsIntent.intent.setPackage(null)
            customTabsIntent.launchUrl(this, Uri.parse(geminiUrl))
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
