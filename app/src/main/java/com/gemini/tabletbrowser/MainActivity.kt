package com.gemini.tabletbrowser

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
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
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import org.json.JSONObject

class MainActivity : AppCompatActivity() {

    private lateinit var mainWebView: WebView
    private lateinit var geminiWebView: WebView
    private lateinit var geminiSidebar: LinearLayout
    private lateinit var shareTabBar: LinearLayout
    private lateinit var tvSharedTab: TextView
    private lateinit var etUrl: EditText
    private lateinit var progressBar: ProgressBar

    private var isGeminiLoaded = false
    private var currentPageTitle = "新标签页"
    private var currentPageUrl = ""
    private var shareDismissedForUrl = ""

    private val geminiUrl = "https://gemini.google.com/app"
    private val homeUrl = "https://www.google.com"
    private val cleanDesktopUa = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    private val noRequestedWithHeader = mapOf("X-Requested-With" to "")

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        mainWebView = findViewById(R.id.mainWebView)
        geminiWebView = findViewById(R.id.geminiWebView)
        geminiSidebar = findViewById(R.id.geminiSidebar)
        shareTabBar = findViewById(R.id.shareTabBar)
        tvSharedTab = findViewById(R.id.tvSharedTab)
        etUrl = findViewById(R.id.etUrl)
        progressBar = findViewById(R.id.progressBar)

        setupWebView(mainWebView)
        setupWebView(geminiWebView)

        mainWebView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                return false
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                if (!url.isNullOrEmpty()) {
                    currentPageUrl = url
                    etUrl.setText(url)
                    updateSharedTabBar()
                }
            }
        }

        mainWebView.webChromeClient = object : WebChromeClient() {
            override fun onReceivedTitle(view: WebView?, title: String?) {
                super.onReceivedTitle(view, title)
                if (!title.isNullOrEmpty()) {
                    currentPageTitle = title
                    updateSharedTabBar()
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

        // 右侧 Gemini WebView 拦截跳转并持续去掉 X-Requested-With 头，避免 Google 登录提示不安全
        geminiWebView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val targetUrl = request?.url?.toString() ?: return false
                view?.loadUrl(targetUrl, noRequestedWithHeader)
                return true
            }
        }

        geminiWebView.webChromeClient = WebChromeClient()

        // 顶部导航按钮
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

        // 右上角“问问 Gemini”开关
        findViewById<Button>(R.id.btnToggleGemini).setOnClickListener {
            toggleGeminiSidebar()
        }
        findViewById<Button>(R.id.btnCloseGemini).setOnClickListener {
            geminiSidebar.visibility = View.GONE
        }
        findViewById<Button>(R.id.btnReloadGemini).setOnClickListener {
            geminiWebView.reload()
        }

        // 点击底部“正在分享标签页”状态条 -> 自动把完整网址填入右侧 Gemini 输入框
        tvSharedTab.setOnClickListener {
            shareCurrentUrlToGemini()
        }
        findViewById<Button>(R.id.btnDismissShare).setOnClickListener {
            shareDismissedForUrl = currentPageUrl
            shareTabBar.visibility = View.GONE
        }

        mainWebView.loadUrl(homeUrl, noRequestedWithHeader)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWebView(webView: WebView) {
        val settings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.databaseEnabled = true
        settings.javaScriptCanOpenWindowsAutomatically = true
        settings.setSupportMultipleWindows(false)
        settings.useWideViewPort = true
        settings.loadWithOverviewMode = true
        settings.setSupportZoom(true)
        settings.builtInZoomControls = true
        settings.displayZoomControls = false
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
        // 纯净桌面版 Chrome UA，避免 Google 账号登录提示“此浏览器或应用可能不安全”
        settings.userAgentString = cleanDesktopUa

        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)
    }

    private fun updateSharedTabBar() {
        if (currentPageUrl.isNotEmpty() && currentPageUrl != shareDismissedForUrl) {
            shareTabBar.visibility = View.VISIBLE
            tvSharedTab.text = "🌐 正在分享“$currentPageTitle”标签页"
        }
    }

    private fun loadInputUrl(raw: String) {
        val text = raw.trim()
        if (text.isEmpty()) return
        val url = when {
            text.startsWith("http://") || text.startsWith("https://") -> text
            text.contains(".") && !text.contains(" ") -> "https://$text"
            else -> "https://www.google.com/search?q=${android.net.Uri.encode(text)}"
        }
        mainWebView.loadUrl(url, noRequestedWithHeader)
    }

    private fun toggleGeminiSidebar() {
        if (geminiSidebar.visibility == View.VISIBLE) {
            geminiSidebar.visibility = View.GONE
        } else {
            geminiSidebar.visibility = View.VISIBLE
            updateSharedTabBar()
            if (!isGeminiLoaded) {
                geminiWebView.loadUrl(geminiUrl, noRequestedWithHeader)
                isGeminiLoaded = true
            }
        }
    }

    private fun shareCurrentUrlToGemini() {
        if (currentPageUrl.isEmpty()) {
            Toast.makeText(this, "当前没有可分享的网页链接", Toast.LENGTH_SHORT).show()
            return
        }
        val shareText = "$currentPageUrl\n请帮我分析这个网页/视频的内容："

        // 同步写入剪贴板兜底
        val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        clipboard.setPrimaryClip(ClipData.newPlainText("SharedUrl", shareText))

        val escapedText = JSONObject.quote(shareText)
        val injectJs = """
            (function() {
                var txt = $escapedText;
                var el = document.querySelector('rich-textarea [contenteditable="true"]')
                    || document.querySelector('div[contenteditable="true"][role="textbox"]')
                    || document.querySelector('textarea');
                if (el) {
                    el.focus();
                    if (el.tagName === 'TEXTAREA') {
                        el.value = txt;
                    } else {
                        el.innerText = txt;
                    }
                    el.dispatchEvent(new Event('input', { bubbles: true }));
                    return 'OK';
                }
                return 'NO_INPUT';
            })();
        """.trimIndent()

        geminiWebView.evaluateJavascript(injectJs) { res ->
            if (res != null && res.contains("OK")) {
                Toast.makeText(this, "✅ 已将当前网页链接填入 Gemini", Toast.LENGTH_SHORT).show()
            } else {
                Toast.makeText(this, "✅ 网址已复制，请在 Gemini 输入框长按粘贴", Toast.LENGTH_SHORT).show()
            }
        }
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
