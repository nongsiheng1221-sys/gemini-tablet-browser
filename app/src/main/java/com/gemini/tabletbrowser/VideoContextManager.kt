package com.gemini.tabletbrowser

import android.net.Uri
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicLong

enum class VideoBindingStatus {
    LOADING,
    VALID_VIDEO,
    NO_VIDEO,
    UNREADABLE
}

enum class ExtractionTier {
    YOUTUBE_PUBLIC,
    DOM_SUBTITLE_AND_FRAME,
    BLOCKED
}

data class VideoContextState(
    val contextId: Long,
    val status: VideoBindingStatus,
    val tier: ExtractionTier,
    val title: String,
    val domain: String,
    val rawUrl: String,
    val normalizedUrl: String,
    val videoIdentity: String,
    val reason: String,
    val hasVideoElement: Boolean = false,
    val videoReadyState: Int = 0,
    val videoDurationSec: Double = 0.0,
    val videoCurrentTimeSec: Double = 0.0,
    val hasSubtitles: Boolean = false,
    val subtitleText: String = "",
    val metadataText: String = "",
    val httpErrorCode: Int = 0
)

sealed class SendValidationResult {
    data class Allowed(val state: VideoContextState) : SendValidationResult()
    data class Blocked(val code: String, val userMessage: String) : SendValidationResult()
}

/**
 * 负责活动标签页视频上下文的生命周期管理、递增 contextId 防串台、
 * 失效/无权限/报错视频前置校验、多级提取（YouTube 直链 / B站官方字幕+元数据 / 阻断）以及防幻觉提示词构建。
 */
class VideoContextManager {

    private val idGenerator = AtomicLong(0L)
    private val networkSubtitleCache = HashMap<String, String>()

    @Volatile
    var currentState: VideoContextState = createEmptyState(idGenerator.incrementAndGet(), "", VideoBindingStatus.NO_VIDEO, "等待打开网页")
        private set

    fun cacheNetworkSubtitle(rawUrl: String, subtitleText: String) {
        val norm = normalizeUrl(rawUrl)
        if (norm.isBlank() || subtitleText.isBlank()) return
        networkSubtitleCache[norm] = subtitleText.trim()
        if (currentState.normalizedUrl == norm && currentState.subtitleText.isBlank()) {
            currentState = currentState.copy(
                hasSubtitles = true,
                subtitleText = subtitleText.trim(),
                reason = "已抓到字幕"
            )
        }
    }

    fun getCachedNetworkSubtitle(rawUrl: String): String {
        return networkSubtitleCache[normalizeUrl(rawUrl)].orEmpty()
    }

    /**
     * 构造隐式注入到 Gemini API systemInstruction 的上下文（含当前网页/视频、播放进度、字幕与参考页）
     */
    fun buildSystemInstruction(
        state: VideoContextState,
        shareEnabled: Boolean,
        extraReferences: List<VideoContextState>
    ): String {
        val sb = StringBuilder()
        sb.appendLine("你是一个集成在浏览器侧边栏中的智能助手（类似 Chrome 问问 Gemini）。")
        if (!shareEnabled && extraReferences.isEmpty()) {
            sb.appendLine("当前用户已关闭页面共享，请直接正常回答用户问题。")
            return sb.toString()
        }

        sb.appendLine("请严格依据以下当前浏览器上下文回答用户问题；若涉及视频具体片段，请统一使用 [MM:SS] 格式输出时间戳以便用户点击跳转。")
        sb.appendLine("若已提取的内容不足以确认某个细节，请如实说明“当前页面/视频中未提及”，禁止编造。")
        sb.appendLine()
        if (shareEnabled) {
            sb.appendLine("【当前活动页面】")
            sb.appendLine("标题：${state.title}")
            sb.appendLine("网址：${state.normalizedUrl.ifBlank { state.rawUrl }}")
            if (state.videoDurationSec > 0) {
                sb.appendLine("当前播放进度：${formatTime(state.videoCurrentTimeSec)} / ${formatTime(state.videoDurationSec)}")
            }
            if (state.metadataText.isNotBlank()) {
                sb.appendLine("正文/简介：\n${state.metadataText}")
            }
            if (state.subtitleText.isNotBlank()) {
                sb.appendLine("已捕获字幕：\n${state.subtitleText}")
            }
        }
        if (extraReferences.isNotEmpty()) {
            sb.appendLine()
            sb.appendLine("【用户额外添加的参考标签页】")
            extraReferences.forEachIndexed { idx, ref ->
                sb.appendLine("${idx + 1}. ${ref.title} (${ref.normalizedUrl.ifBlank { ref.rawUrl }})")
                if (ref.subtitleText.isNotBlank()) {
                    sb.appendLine("字幕摘录：${ref.subtitleText.take(1500)}")
                } else if (ref.metadataText.isNotBlank()) {
                    sb.appendLine("正文摘录：${ref.metadataText.take(1200)}")
                }
            }
        }
        return sb.toString()
    }

    /**
     * 网络层字幕拦截脚本：Hook fetch 与 XMLHttpRequest，自动捕获 .vtt/.srt/.ass 与 B 站字幕 JSON
     */
    fun buildNetworkSubtitleHookJs(): String {
        return """
            (function() {
                if (window.__gtbSubHooked) return;
                window.__gtbSubHooked = true;
                function isSubUrl(u) {
                    if (!u) return false;
                    var s = String(u).toLowerCase();
                    return /\.(vtt|srt|ass)(\?|$)/.test(s) ||
                           s.indexOf('aisubtitle.hdslb.com') !== -1 ||
                           s.indexOf('/bfs/subtitle/') !== -1 ||
                           s.indexOf('timedtext') !== -1;
                }
                function parseAndSend(rawText) {
                    if (!rawText || rawText.length < 10) return;
                    var out = rawText;
                    try {
                        if (rawText.trim().startsWith('{')) {
                            var j = JSON.parse(rawText);
                            if (j && Array.isArray(j.body)) {
                                out = j.body.slice(0, 260).map(function(x) {
                                    var m = Math.floor((x.from || 0) / 60);
                                    var sec = Math.floor((x.from || 0) % 60);
                                    return '[' + String(m).padStart(2,'0') + ':' + String(sec).padStart(2,'0') + '] ' + (x.content || '');
                                }).join('\n');
                            }
                        }
                    } catch (_) {}
                    if (window.AndroidVideoBridge && typeof window.AndroidVideoBridge.onNetworkSubtitle === 'function') {
                        window.AndroidVideoBridge.onNetworkSubtitle(location.href, out.slice(0, 6000));
                    }
                }
                var origFetch = window.fetch;
                if (origFetch) {
                    window.fetch = function(input, init) {
                        var url = (typeof input === 'string') ? input : (input && input.url ? input.url : '');
                        return origFetch.apply(this, arguments).then(function(resp) {
                            if (isSubUrl(url) && resp && resp.clone) {
                                resp.clone().text().then(parseAndSend).catch(function(){});
                            }
                            return resp;
                        });
                    };
                }
                var origOpen = XMLHttpRequest.prototype.open;
                XMLHttpRequest.prototype.open = function(method, url) {
                    this.__gtbUrl = url;
                    return origOpen.apply(this, arguments);
                };
                var origSend = XMLHttpRequest.prototype.send;
                XMLHttpRequest.prototype.send = function() {
                    this.addEventListener('load', function() {
                        if (isSubUrl(this.__gtbUrl) && typeof this.responseText === 'string') {
                            parseAndSend(this.responseText);
                        }
                    });
                    return origSend.apply(this, arguments);
                };
            })();
        """.trimIndent()
    }

    /**
     * 每次页面跳转、前进后退或 SPA 切视频时调用：
     * 立即递增 contextId 并清空旧视频缓存，防止慢请求或旧视频数据串台。
     */
    fun beginNewContext(rawUrl: String, title: String?): VideoContextState {
        val nextId = idGenerator.incrementAndGet()
        val domain = extractDomain(rawUrl)

        val preBlockReason = checkInvalidUrlOrLoginPage(rawUrl)
        val state = if (preBlockReason != null) {
            VideoContextState(
                contextId = nextId,
                status = VideoBindingStatus.UNREADABLE,
                tier = ExtractionTier.BLOCKED,
                title = title?.takeIf { it.isNotBlank() } ?: domain.ifBlank { "无效页面" },
                domain = domain,
                rawUrl = rawUrl,
                normalizedUrl = "",
                videoIdentity = "",
                reason = preBlockReason
            )
        } else {
            val normalized = normalizeUrl(rawUrl)
            VideoContextState(
                contextId = nextId,
                status = VideoBindingStatus.LOADING,
                tier = ExtractionTier.BLOCKED,
                title = title?.takeIf { it.isNotBlank() } ?: "正在识别当前页面...",
                domain = domain,
                rawUrl = rawUrl,
                normalizedUrl = normalized,
                videoIdentity = extractVideoIdentity(normalized),
                reason = "正在校验视频状态与提取字幕..."
            )
        }
        currentState = state
        return state
    }

    /**
     * 记录 HTTP >= 400 或无网络错误，直接标记为失效并清空缓存。
     */
    fun markHttpOrNetworkError(rawUrl: String, statusCode: Int, errorDesc: String): VideoContextState {
        val nextId = idGenerator.incrementAndGet()
        val reason = if (statusCode >= 400) {
            "页面返回 HTTP $statusCode 错误，无法读取视频"
        } else {
            "网络异常或页面无响应（$errorDesc），无法读取视频"
        }
        val state = VideoContextState(
            contextId = nextId,
            status = VideoBindingStatus.UNREADABLE,
            tier = ExtractionTier.BLOCKED,
            title = "页面加载失败",
            domain = extractDomain(rawUrl),
            rawUrl = rawUrl,
            normalizedUrl = "",
            videoIdentity = "",
            reason = reason,
            httpErrorCode = statusCode
        )
        currentState = state
        return state
    }

    /**
     * 接收来自 WebView 注入脚本回传的异步检测与字幕提取结果。
     * 严格校验 contextId 与当前最新 contextId 一致，过期响应直接丢弃！
     */
    fun applyProbeResult(incomingContextId: Long, probeJson: String): VideoContextState? {
        val current = currentState
        if (incomingContextId != current.contextId) {
            // 用户中途已切到新视频/新页面，直接丢弃过期响应
            return null
        }

        return try {
            val obj = JSONObject(probeJson)
            val pageUrl = obj.optString("url", current.rawUrl)
            val preBlock = checkInvalidUrlOrLoginPage(pageUrl)
            if (preBlock != null) {
                return updateIfSameId(
                    incomingContextId,
                    current.copy(
                        status = VideoBindingStatus.UNREADABLE,
                        tier = ExtractionTier.BLOCKED,
                        reason = preBlock
                    )
                )
            }

            val normalizedUrl = normalizeUrl(pageUrl)
            val domain = extractDomain(pageUrl)
            val title = obj.optString("title").ifBlank { current.title }
            val hasVideo = obj.optBoolean("hasVideo", false)
            val readyState = obj.optInt("readyState", 0)
            val duration = obj.optDouble("duration", 0.0)
            val currentTime = obj.optDouble("currentTime", 0.0)
            val videoErrorCode = obj.optInt("videoErrorCode", 0)
            val blockedMessage = obj.optString("blockedMessage", "")
            val subtitleText = obj.optString("subtitleText", "").trim()
            val metadataText = obj.optString("metadataText", "").trim()
            val isYouTube = isPublicYouTubeUrl(normalizedUrl)
            val videoIdentity = extractVideoIdentity(normalizedUrl)

            // 核心校验 1：视频播放器报错或页面提示视频不可用/私享/删除/会员受限
            if (videoErrorCode > 0 || blockedMessage.isNotEmpty()) {
                val msg = if (blockedMessage.isNotEmpty()) {
                    "视频无法读取：$blockedMessage"
                } else {
                    "播放器报错（errorCode=$videoErrorCode），该视频已失效或无法播放"
                }
                return updateIfSameId(
                    incomingContextId,
                    current.copy(
                        status = VideoBindingStatus.UNREADABLE,
                        tier = ExtractionTier.BLOCKED,
                        title = title,
                        domain = domain,
                        rawUrl = pageUrl,
                        normalizedUrl = normalizedUrl,
                        videoIdentity = videoIdentity,
                        reason = msg,
                        hasVideoElement = hasVideo,
                        videoReadyState = readyState,
                        videoDurationSec = duration,
                        videoCurrentTimeSec = currentTime
                    )
                )
            }

            // 核心校验 2：是否检测到有效视频页
            val isVideoUrl = videoIdentity.isNotEmpty()
            val hasValidPlayback = hasVideo && (readyState >= 1 || duration > 0.0)

            if (!hasValidPlayback && !isVideoUrl) {
                return updateIfSameId(
                    incomingContextId,
                    current.copy(
                        status = VideoBindingStatus.NO_VIDEO,
                        tier = ExtractionTier.BLOCKED,
                        title = title,
                        domain = domain,
                        rawUrl = pageUrl,
                        normalizedUrl = normalizedUrl,
                        videoIdentity = "",
                        reason = "未检测到有效视频（当前为普通网页或列表页）",
                        hasVideoElement = false,
                        metadataText = metadataText
                    )
                )
            }

            // 优先级 1：公开 YouTube 视频
            if (isYouTube && hasValidPlayback) {
                return updateIfSameId(
                    incomingContextId,
                    current.copy(
                        status = VideoBindingStatus.VALID_VIDEO,
                        tier = ExtractionTier.YOUTUBE_PUBLIC,
                        title = title,
                        domain = domain,
                        rawUrl = pageUrl,
                        normalizedUrl = normalizedUrl,
                        videoIdentity = videoIdentity,
                        reason = if (subtitleText.isNotEmpty()) "已识别公开 YouTube 视频（含字幕）" else "已识别公开 YouTube 视频",
                        hasVideoElement = true,
                        videoReadyState = readyState,
                        videoDurationSec = duration,
                        videoCurrentTimeSec = currentTime,
                        hasSubtitles = subtitleText.isNotEmpty(),
                        subtitleText = subtitleText,
                        metadataText = metadataText
                    )
                )
            }

            // 优先级 2：B 站及其他视频网站（依靠 DOM 元数据 + 官方字幕 + 实时画面截图）
            val hasUsefulContent = subtitleText.isNotEmpty() || metadataText.length >= 30 || hasValidPlayback
            if (hasUsefulContent) {
                val badgeReason = when {
                    subtitleText.isNotEmpty() -> "已识别有效视频（已提取官方字幕 + 实时画面）"
                    hasValidPlayback -> "已识别有效视频（元数据 + 实时视频画面）"
                    else -> "已识别视频页（页面元数据 + 画面）"
                }
                return updateIfSameId(
                    incomingContextId,
                    current.copy(
                        status = VideoBindingStatus.VALID_VIDEO,
                        tier = ExtractionTier.DOM_SUBTITLE_AND_FRAME,
                        title = title,
                        domain = domain,
                        rawUrl = pageUrl,
                        normalizedUrl = normalizedUrl,
                        videoIdentity = videoIdentity,
                        reason = badgeReason,
                        hasVideoElement = hasVideo,
                        videoReadyState = readyState,
                        videoDurationSec = duration,
                        videoCurrentTimeSec = currentTime,
                        hasSubtitles = subtitleText.isNotEmpty(),
                        subtitleText = subtitleText,
                        metadataText = metadataText
                    )
                )
            }

            // 优先级 3：阻断（无有效字幕、无有效播放流、非公开 YouTube）
            updateIfSameId(
                incomingContextId,
                current.copy(
                    status = VideoBindingStatus.UNREADABLE,
                    tier = ExtractionTier.BLOCKED,
                    title = title,
                    domain = domain,
                    rawUrl = pageUrl,
                    normalizedUrl = normalizedUrl,
                    videoIdentity = videoIdentity,
                    reason = "当前视频受权限保护或无可用字幕/流数据，无法准确读取"
                )
            )
        } catch (e: Exception) {
            updateIfSameId(
                incomingContextId,
                current.copy(
                    status = VideoBindingStatus.UNREADABLE,
                    tier = ExtractionTier.BLOCKED,
                    reason = "页面视频信息解析异常：${e.message}"
                )
            )
        }
    }

    private fun updateIfSameId(expectedId: Long, newState: VideoContextState): VideoContextState? {
        if (currentState.contextId != expectedId) return null
        currentState = newState
        return newState
    }

    /**
     * 发送问答前的最终严防校验（校验 contextId、实时 URL 一致性、非失效/非受限、非空内容）
     */
    fun validateBeforeSend(
        expectedContextId: Long,
        liveWebViewUrl: String?,
        hasCapturedFrame: Boolean
    ): SendValidationResult {
        val state = currentState
        if (expectedContextId != state.contextId) {
            return SendValidationResult.Blocked("STALE_CONTEXT", "页面已切换，旧视频请求已自动取消，请针对当前视频重新提问。")
        }

        val liveNorm = normalizeUrl(liveWebViewUrl ?: "")
        if (liveNorm.isNotEmpty() && state.normalizedUrl.isNotEmpty() && liveNorm != state.normalizedUrl) {
            return SendValidationResult.Blocked("URL_MISMATCH", "检测到标签页刚刚切换，正在同步新视频，请稍后再试。")
        }

        if (state.httpErrorCode >= 400) {
            return SendValidationResult.Blocked("HTTP_ERROR", state.reason)
        }

        when (state.status) {
            VideoBindingStatus.LOADING -> {
                return SendValidationResult.Blocked("LOADING", "正在识别当前视频状态与字幕，请等待 1 秒后再发送。")
            }
            VideoBindingStatus.UNREADABLE -> {
                return SendValidationResult.Blocked("UNREADABLE", state.reason.ifBlank { "当前视频受权限保护、已失效或无法读取，已拦截发送。" })
            }
            VideoBindingStatus.NO_VIDEO -> {
                return SendValidationResult.Blocked("NO_VIDEO", "当前页面未检测到有效视频，请先点开一个 B 站或 YouTube 视频后再提问（或点击顶部“分享已开 ✕”关闭视频绑定自由聊天）。")
            }
            VideoBindingStatus.VALID_VIDEO -> {
                // 优先级 3 兜底阻断：非公开 YouTube 且既没有有效画面、又没有字幕/文本，绝不猜测
                if (state.tier != ExtractionTier.YOUTUBE_PUBLIC &&
                    !hasCapturedFrame &&
                    state.subtitleText.isBlank() &&
                    state.metadataText.length < 30
                ) {
                    return SendValidationResult.Blocked(
                        "NO_EXTRACTABLE_DATA",
                        "当前视频受权限保护或无可用字幕/流数据，无法准确读取（已禁止模型猜测）。"
                    )
                }
                return SendValidationResult.Allowed(state)
            }
        }
    }

    /**
     * 构造严格基于当前视频的防幻觉问答提示词（附带 System Constraint）
     */
    fun buildConstrainedPrompt(
        state: VideoContextState,
        userQuestion: String,
        imageAttached: Boolean
    ): String {
        val sb = StringBuilder()
        sb.appendLine("【严格问答约束（必须遵守）】")
        sb.appendLine("1. 仅依据本次提供的当前视频链接、实时画面截图、字幕与元数据回答问题；")
        sb.appendLine("2. 严禁使用外部知识补充、编造或猜测未出现的细节；")
        sb.appendLine("3. 若已提取的视频画面、字幕或元数据不足以回答某个细节，请直接明确说明“当前视频中未提及或已提取内容不足以确认”。")
        sb.appendLine()
        sb.appendLine("【当前绑定视频上下文 (contextId=${state.contextId})】")
        sb.appendLine("站点：${state.domain}")
        sb.appendLine("标题：${state.title}")
        sb.appendLine("规范化链接：${state.normalizedUrl}")
        if (state.videoDurationSec > 0) {
            sb.appendLine("播放进度：${formatTime(state.videoCurrentTimeSec)} / ${formatTime(state.videoDurationSec)}")
        }
        if (imageAttached) {
            sb.appendLine("实时视频画面：已作为图片附件上传，请结合图片中的视频内容/PPT/公式/界面细节一并解析。")
        }
        if (state.metadataText.isNotBlank()) {
            sb.appendLine("元数据与简介：\n${state.metadataText}")
        }
        if (state.subtitleText.isNotBlank()) {
            sb.appendLine("已提取的视频官方字幕/语音文本：\n${state.subtitleText}")
        }
        sb.appendLine()
        sb.append("【用户问题】：$userQuestion")
        return sb.toString()
    }

    /**
     * 生成在左侧活动 WebView 中运行的异步探测 + B站官方字幕/HTML5字幕轨提取脚本
     */
    fun buildProbeAndExtractJs(contextId: Long): String {
        return """
            (async function() {
                var cid = $contextId;
                function clean(s) { return (s || '').replace(/\s+/g, ' ').trim(); }
                function fmt(sec) {
                    if (!isFinite(sec) || sec < 0) return '00:00';
                    var m = Math.floor(sec / 60), s = Math.floor(sec % 60);
                    return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
                }
                var result = {
                    url: location.href || '',
                    title: clean(document.title),
                    hasVideo: false,
                    readyState: 0,
                    duration: 0,
                    currentTime: 0,
                    videoErrorCode: 0,
                    blockedMessage: '',
                    subtitleText: '',
                    metadataText: ''
                };
                try {
                    var bodyText = clean(document.body ? document.body.innerText : '');
                    // 检测失效/私享/无权限/地区限制/删除文案
                    var blockedPatterns = [
                        { re: /啊叻\？视频不见了|稿件不存在|视频已失效|该视频已删除/, msg: '视频已删除或不见了' },
                        { re: /私享视频|Private video/i, msg: '私享视频无权限访问' },
                        { re: /Video unavailable|This video isn't available anymore|视频不可用/i, msg: '视频不可用或已被移除' },
                        { re: /由于版权或地区限制|在您所在的地区无法播放|not available in your country/i, msg: '受地区或版权限制无法播放' },
                        { re: /开通大会员观看完整版|付费课程，请购买后观看/, msg: '该视频受会员/付费权限保护' }
                    ];
                    var video = document.querySelector('video');
                    if (video) {
                        result.hasVideo = true;
                        result.readyState = video.readyState || 0;
                        result.duration = isFinite(video.duration) ? video.duration : 0;
                        result.currentTime = isFinite(video.currentTime) ? video.currentTime : 0;
                        result.videoErrorCode = video.error ? (video.error.code || 1) : 0;
                    }
                    // 仅当视频未正常就绪或出现错误页文案时判定为失效拦截（避免误伤正常视频底部的评论或推荐文字）
                    var headerAreaText = clean((document.querySelector('.error-container, .error-body, .bpx-player-error-panel, ytd-player-error-message-renderer, #player-error-message-container') || {}).innerText || '');
                    var checkPool = headerAreaText || (!result.hasVideo || result.readyState === 0 ? bodyText.slice(0, 600) : '');
                    for (var i = 0; i < blockedPatterns.length; i++) {
                        if (blockedPatterns[i].re.test(checkPool)) {
                            result.blockedMessage = blockedPatterns[i].msg;
                            break;
                        }
                    }

                    var metaLines = [];
                    var host = (location.hostname || '').toLowerCase();

                    // === 针对 B 站深度提取（__INITIAL_STATE__ + 同源官方 AI 字幕接口）===
                    if (host.indexOf('bilibili.com') !== -1) {
                        var h1 = document.querySelector('h1.video-title, .video-title');
                        if (h1 && clean(h1.innerText)) result.title = clean(h1.innerText);

                        var st = window.__INITIAL_STATE__;
                        var bvid = '';
                        var vcid = '';
                        if (st && st.videoData) {
                            var vd = st.videoData;
                            bvid = vd.bvid || '';
                            vcid = vd.cid || '';
                            if (vd.title) result.title = clean(vd.title);
                            if (vd.owner && vd.owner.name) metaLines.push('UP主：' + vd.owner.name);
                            if (vd.desc) metaLines.push('简介：' + clean(vd.desc).slice(0, 400));
                            if (vd.pages && vd.pages.length > 1) {
                                var pIdx = (st.p || 1) - 1;
                                var curP = vd.pages[pIdx];
                                metaLines.push('合集分P：共 ' + vd.pages.length + ' 集，当前第 ' + (pIdx + 1) + ' 集：' + (curP ? curP.part : ''));
                                if (curP && curP.cid) vcid = curP.cid;
                            }
                            if (vd.ugc_season && vd.ugc_season.title) {
                                metaLines.push('所属合集：' + vd.ugc_season.title);
                            }
                        }

                        var upEl = document.querySelector('.up-info-container, .up-detail');
                        if (upEl && metaLines.length < 2) metaLines.push('UP主信息：' + clean(upEl.innerText).slice(0, 120));
                        var statEl = document.querySelector('.video-info-detail, .video-data');
                        if (statEl) metaLines.push('视频数据：' + clean(statEl.innerText).slice(0, 120));
                        var podEl = document.querySelector('.video-pod, .multi-page, #multi_page');
                        if (podEl) metaLines.push('选集目录：' + clean(podEl.innerText).slice(0, 420));

                        // 同源拉取 B 站官方 AI/CC 字幕
                        if (bvid && vcid && !result.blockedMessage) {
                            try {
                                var pRes = await fetch('https://api.bilibili.com/x/player/wbi/v2?bvid=' + encodeURIComponent(bvid) + '&cid=' + encodeURIComponent(vcid), { credentials: 'include' });
                                var pJson = await pRes.json();
                                var subs = pJson && pJson.data && pJson.data.subtitle && pJson.data.subtitle.subtitles;
                                if ((!subs || subs.length === 0)) {
                                    var pRes2 = await fetch('https://api.bilibili.com/x/player/v2?bvid=' + encodeURIComponent(bvid) + '&cid=' + encodeURIComponent(vcid), { credentials: 'include' });
                                    var pJson2 = await pRes2.json();
                                    subs = pJson2 && pJson2.data && pJson2.data.subtitle && pJson2.data.subtitle.subtitles;
                                }
                                if (subs && subs.length > 0) {
                                    var picked = subs.find(function(x){ return x.lan && x.lan.indexOf('zh') !== -1; }) || subs[0];
                                    if (picked && picked.subtitle_url) {
                                        var sUrl = picked.subtitle_url.startsWith('//') ? ('https:' + picked.subtitle_url) : picked.subtitle_url;
                                        var sRes = await fetch(sUrl);
                                        var sJson = await sRes.json();
                                        if (sJson && Array.isArray(sJson.body)) {
                                            var subLines = [];
                                            var totalLen = 0;
                                            for (var k = 0; k < sJson.body.length; k++) {
                                                var item = sJson.body[k];
                                                var seg = '[' + fmt(item.from) + '] ' + clean(item.content);
                                                if (totalLen + seg.length > 4200) break;
                                                subLines.push(seg);
                                                totalLen += seg.length + 1;
                                            }
                                            result.subtitleText = subLines.join('\n');
                                        }
                                    }
                                }
                            } catch (_) {}
                        }
                    } else {
                        // === YouTube 或其他通用视频站点提取 ===
                        var ytTitle = document.querySelector('h1.ytd-watch-metadata, h1.title');
                        if (ytTitle && clean(ytTitle.innerText)) result.title = clean(ytTitle.innerText);
                        var metaDesc = document.querySelector('meta[name="description"]');
                        if (metaDesc && metaDesc.content) metaLines.push('描述：' + clean(metaDesc.content).slice(0, 400));
                    }

                    // 通用回退：读取 HTML5 video.textTracks 字幕轨 + DOM 当前字幕
                    if (!result.subtitleText && video && video.textTracks && video.textTracks.length > 0) {
                        var trackBuf = [];
                        for (var t = 0; t < video.textTracks.length; t++) {
                            var cues = video.textTracks[t].cues;
                            if (cues && cues.length > 0) {
                                for (var c = 0; c < cues.length && trackBuf.join(' ').length < 3500; c++) {
                                    if (cues[c].text) trackBuf.push(clean(cues[c].text));
                                }
                                if (trackBuf.length > 0) break;
                            }
                        }
                        if (trackBuf.length > 0) result.subtitleText = trackBuf.join('\n');
                    }

                    var domSub = document.querySelector('.bpx-player-subtitle-panel-text, .ytp-caption-segment, .subtitle-wrap');
                    if (!result.subtitleText && domSub && clean(domSub.innerText)) {
                        result.subtitleText = '当前画面字幕：' + clean(domSub.innerText).slice(0, 300);
                    }

                    if (metaLines.length === 0 && bodyText) {
                        metaLines.push('页面摘录：' + bodyText.slice(0, 600));
                    }
                    result.metadataText = metaLines.join('\n');
                } catch (e) {
                    result.metadataText = '提取异常：' + (e && e.message ? e.message : String(e));
                }

                if (window.AndroidVideoBridge && typeof window.AndroidVideoBridge.onProbeResult === 'function') {
                    window.AndroidVideoBridge.onProbeResult(cid, JSON.stringify(result));
                }
            })();
        """.trimIndent()
    }

    fun checkInvalidUrlOrLoginPage(rawUrl: String?): String? {
        val u = rawUrl?.trim().orEmpty()
        if (u.isEmpty() || u == "about:blank" || u.startsWith("data:") || u.startsWith("chrome-error://")) {
            return "当前为空白页或错误页，无有效视频"
        }
        if (!u.startsWith("http://") && !u.startsWith("https://")) {
            return "当前不是有效网页地址"
        }
        val lower = u.lowercase()
        if (lower.contains("passport.bilibili.com") ||
            lower.contains("accounts.google.com") ||
            lower.contains("/login") ||
            lower.contains("/signin")
        ) {
            return "当前为登录拦截页，无法读取视频"
        }
        return null
    }

    fun normalizeUrl(rawUrl: String): String {
        if (rawUrl.isBlank()) return ""
        return try {
            val uri = Uri.parse(rawUrl)
            val host = (uri.host ?: "").lowercase()
            // YouTube 规范化：提取 v 参数或 shorts/youtu.be ID，剔除无关播放列表与时间戳干扰
            if (host.contains("youtube.com") || host == "youtu.be") {
                val ytId = extractYouTubeVideoId(uri)
                if (ytId != null) return "https://www.youtube.com/watch?v=$ytId"
            }
            // B 站规范化：提取标准视频链接 + 保留分 P 参数
            if (host.contains("bilibili.com") && uri.path?.startsWith("/video/") == true) {
                val cleanPath = uri.path!!.trimEnd('/')
                val p = uri.getQueryParameter("p")
                return if (!p.isNullOrEmpty()) {
                    "https://www.bilibili.com$cleanPath?p=$p"
                } else {
                    "https://www.bilibili.com$cleanPath"
                }
            }
            rawUrl
        } catch (_: Exception) {
            rawUrl
        }
    }

    fun isPublicYouTubeUrl(normalizedUrl: String): Boolean {
        return Regex("^https://www\\.youtube\\.com/watch\\?v=[A-Za-z0-9_-]{11}$").matches(normalizedUrl)
    }

    private fun extractYouTubeVideoId(uri: Uri): String? {
        val host = (uri.host ?: "").lowercase()
        val path = uri.path ?: ""
        val candidate = when {
            host == "youtu.be" -> path.trimStart('/').substringBefore('/')
            path.startsWith("/shorts/") -> path.removePrefix("/shorts/").substringBefore('/')
            path.startsWith("/embed/") -> path.removePrefix("/embed/").substringBefore('/')
            path.startsWith("/watch") -> uri.getQueryParameter("v")
            else -> null
        }
        return candidate?.takeIf { Regex("^[A-Za-z0-9_-]{11}$").matches(it) }
    }

    fun extractVideoIdentity(normalizedUrl: String): String {
        if (normalizedUrl.isBlank()) return ""
        return try {
            val uri = Uri.parse(normalizedUrl)
            val host = (uri.host ?: "").lowercase()
            when {
                isPublicYouTubeUrl(normalizedUrl) -> "yt:${uri.getQueryParameter("v")}"
                host.contains("bilibili.com") && uri.path?.startsWith("/video/") == true -> {
                    val p = uri.getQueryParameter("p") ?: "1"
                    "bili:${uri.path}?p=$p"
                }
                else -> ""
            }
        } catch (_: Exception) {
            ""
        }
    }

    fun extractDomain(rawUrl: String?): String {
        if (rawUrl.isNullOrBlank()) return ""
        return try {
            (Uri.parse(rawUrl).host ?: "").removePrefix("www.")
        } catch (_: Exception) {
            ""
        }
    }

    private fun formatTime(sec: Double): String {
        if (!sec.isFinite() || sec < 0) return "00:00"
        val total = sec.toInt()
        val m = total / 60
        val s = total % 60
        return String.format("%02d:%02d", m, s)
    }

    private fun createEmptyState(
        id: Long,
        url: String,
        status: VideoBindingStatus,
        reason: String
    ) = VideoContextState(
        contextId = id,
        status = status,
        tier = ExtractionTier.BLOCKED,
        title = "等待加载",
        domain = extractDomain(url),
        rawUrl = url,
        normalizedUrl = "",
        videoIdentity = "",
        reason = reason
    )
}
