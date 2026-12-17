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
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import org.json.JSONObject

class MainActivity : AppCompatActivity() {

    private lateinit var mainWebView: WebView
    private lateinit var geminiWebView: WebView
    private lateinit var geminiSidebar: LinearLayout
    private lateinit var etUrl: EditText
    private lateinit var progressBar: ProgressBar

    private var isGeminiLoaded = false
    private val geminiUrl = "https://gemini.google.com/app"
    private val homeUrl = "https://www.google.com"

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        mainWebView = findViewById(R.id.mainWebView)
        geminiWebView = findViewById(R.id.geminiWebView)
        geminiSidebar = findViewById(R.id.geminiSidebar)
        etUrl = findViewById(R.id.etUrl)
        progressBar = findViewById(R.id.progressBar)

        setupWebView(mainWebView, isDesktopMode = true)
        setupWebView(geminiWebView, isDesktopMode = false)

        mainWebView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                return false
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                if (!url.isNullOrEmpty()) {
                    etUrl.setText(url)
                }
            }
        }

        mainWebView.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                if (newProgress < 100) {
                    progressBar.visibility = View.VISIBLE
                    progressBar.progress = newProgress
                } else {
                    progressBar.visibility = View.GONE
                }
            }
        }

        geminiWebView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                return false
            }
        }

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

        // 一键抓取左侧课程内容并发送到右侧 Gemini 4
        findViewById<Button>(R.id.btnAnalyzeCourse).setOnClickListener {
            extractAndSendToGemini()
        }

        mainWebView.loadUrl(homeUrl)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWebView(webView: WebView, isDesktopMode: Boolean) {
        val settings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.databaseEnabled = true
        settings.useWideViewPort = true
        settings.loadWithOverviewMode = true
        settings.setSupportZoom(true)
        settings.builtInZoomControls = true
        settings.displayZoomControls = false
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE

        // 移除 "; wv" 标记，确保 Google 账号登录与 Gemini 网页版正常使用
        val defaultUa = settings.userAgentString
        settings.userAgentString = if (isDesktopMode) {
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        } else {
            defaultUa.replace("; wv", "")
        }

        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)
    }

    private fun loadInputUrl(raw: String) {
        val text = raw.trim()
        if (text.isEmpty()) return
        val url = when {
            text.startsWith("http://") || text.startsWith("https://") -> text
            text.contains(".") && !text.contains(" ") -> "https://$text"
            else -> "https://www.google.com/search?q=${android.net.Uri.encode(text)}"
        }
        mainWebView.loadUrl(url)
    }

    private fun toggleGeminiSidebar() {
        if (geminiSidebar.visibility == View.VISIBLE) {
            geminiSidebar.visibility = View.GONE
        } else {
            geminiSidebar.visibility = View.VISIBLE
            if (!isGeminiLoaded) {
                geminiWebView.loadUrl(geminiUrl)
                isGeminiLoaded = true
            }
        }
    }

    private fun extractAndSendToGemini() {
        val extractJs = """
            (function() {
                var title = document.title || '无标题课程';
                var url = location.href || '';
                var text = (document.body && document.body.innerText ? document.body.innerText : '')
                    .replace(/\s+/g, ' ')
                    .trim()
                    .slice(0, 15000);
                return JSON.stringify({ title: title, url: url, text: text });
            })();
        """.trimIndent()

        mainWebView.evaluateJavascript(extractJs) { result ->
            try {
                // evaluateJavascript 返回的是带引号的 JSON 字符串，先解一层
                val unescaped = JSONObject("{\"v\":$result}").getString("v")
                val obj = JSONObject(unescaped)
                val title = obj.optString("title")
                val url = obj.optString("url")
                val content = obj.optString("text")

                val prompt = "请作为我的专业学习导师，帮我深入分析以下课程内容，梳理出核心知识点、重难点和一句话总结：\n\n" +
                        "【课程标题】：$title\n【课程链接】：$url\n【课程正文】：\n$content"

                // 1. 同步复制到剪贴板作为兜底
                val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                clipboard.setPrimaryClip(ClipData.newPlainText("CoursePrompt", prompt))

                // 2. 尝试自动填入右侧 Gemini 输入框
                val escapedPrompt = JSONObject.quote(prompt)
                val injectJs = """
                    (function() {
                        var promptText = $escapedPrompt;
                        var el = document.querySelector('rich-textarea [contenteditable="true"]')
                            || document.querySelector('div[contenteditable="true"][role="textbox"]')
                            || document.querySelector('textarea');
                        if (el) {
                            el.focus();
                            if (el.tagName === 'TEXTAREA') {
                                el.value = promptText;
                            } else {
                                el.innerText = promptText;
                            }
                            el.dispatchEvent(new Event('input', { bubbles: true }));
                            return 'OK';
                        }
                        return 'NO_INPUT';
                    })();
                """.trimIndent()

                geminiWebView.evaluateJavascript(injectJs) { injectRes ->
                    if (injectRes != null && injectRes.contains("OK")) {
                        Toast.makeText(this, "✅ 课程内容已自动填入 Gemini，点击发送即可！", Toast.LENGTH_SHORT).show()
                    } else {
                        Toast.makeText(this, "✅ 课程内容已复制，请在右侧 Gemini 输入框长按粘贴", Toast.LENGTH_LONG).show()
                    }
                }
            } catch (e: Exception) {
                Toast.makeText(this, "抓取失败：${e.message}", Toast.LENGTH_SHORT).show()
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
