package com.gemini.tabletbrowser

import android.os.Handler
import android.os.Looper
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.IOException
import java.io.InputStreamReader
import java.util.concurrent.TimeUnit

data class ChatTurn(
    val role: String, // "user" or "model"
    val text: String
)

/**
 * 原生层 Gemini API 代理：
 * 1. API Key 仅保存在本地 SharedPreferences，绝不暴露给网页；
 * 2. 使用 streamGenerateContent?alt=sse 实现流式打字机输出；
 * 3. 在底层通过 systemInstruction 隐式注入当前页面/视频上下文，保持前端聊天气泡绝对干净。
 */
class GeminiApiClient {

    private val client = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(90, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .build()

    private val mainHandler = Handler(Looper.getMainLooper())
    private var activeCall: Call? = null

    fun cancelActive() {
        activeCall?.cancel()
        activeCall = null
    }

    fun streamChat(
        apiKey: String,
        modelId: String,
        systemInstruction: String,
        history: List<ChatTurn>,
        userDisplayMessage: String,
        imageBase64: String?,
        onChunk: (String) -> Unit,
        onComplete: () -> Unit,
        onError: (String) -> Unit
    ) {
        cancelActive()

        val payload = JSONObject().apply {
            if (systemInstruction.isNotBlank()) {
                put("systemInstruction", JSONObject().apply {
                    put("parts", JSONArray().put(JSONObject().put("text", systemInstruction)))
                })
            }

            val contentsArr = JSONArray()
            for (turn in history) {
                contentsArr.put(JSONObject().apply {
                    put("role", turn.role)
                    put("parts", JSONArray().put(JSONObject().put("text", turn.text)))
                })
            }

            // 当前这一轮用户消息（仅包含用户简短提问 + 可选当前视频帧图片）
            val currentParts = JSONArray().apply {
                put(JSONObject().put("text", userDisplayMessage))
                if (!imageBase64.isNullOrBlank()) {
                    put(JSONObject().put("inlineData", JSONObject().apply {
                        put("mimeType", "image/jpeg")
                        put("data", imageBase64)
                    }))
                }
            }
            contentsArr.put(JSONObject().apply {
                put("role", "user")
                put("parts", currentParts)
            })
            put("contents", contentsArr)
        }

        val url = "https://generativelanguage.googleapis.com/v1beta/models/$modelId:streamGenerateContent?alt=sse&key=${java.net.URLEncoder.encode(apiKey, "UTF-8")}"
        val body = payload.toString().toRequestBody("application/json; charset=utf-8".toMediaType())
        val request = Request.Builder().url(url).post(body).build()

        val call = client.newCall(request)
        activeCall = call

        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                if (call.isCanceled()) return
                mainHandler.post { onError("网络请求失败：${e.message}") }
            }

            override fun onResponse(call: Call, response: Response) {
                response.use { resp ->
                    if (!resp.isSuccessful) {
                        val errBody = resp.body?.string().orEmpty()
                        val msg = try {
                            JSONObject(errBody).optJSONObject("error")?.optString("message")
                                ?: "HTTP ${resp.code}"
                        } catch (_: Exception) {
                            "HTTP ${resp.code}: $errBody"
                        }
                        mainHandler.post { onError("API 错误：$msg") }
                        return
                    }

                    val source = resp.body?.byteStream() ?: run {
                        mainHandler.post { onError("响应体为空") }
                        return
                    }

                    try {
                        BufferedReader(InputStreamReader(source, Charsets.UTF_8)).use { reader ->
                            var line: String?
                            while (reader.readLine().also { line = it } != null) {
                                if (call.isCanceled()) return
                                val trimmed = line?.trim().orEmpty()
                                if (!trimmed.startsWith("data:")) continue
                                val jsonStr = trimmed.removePrefix("data:").trim()
                                if (jsonStr.isEmpty() || jsonStr == "[DONE]") continue

                                try {
                                    val chunkObj = JSONObject(jsonStr)
                                    val parts = chunkObj.optJSONArray("candidates")
                                        ?.optJSONObject(0)
                                        ?.optJSONObject("content")
                                        ?.optJSONArray("parts")
                                    if (parts != null) {
                                        for (i in 0 until parts.length()) {
                                            val textPiece = parts.optJSONObject(i)?.optString("text").orEmpty()
                                            if (textPiece.isNotEmpty()) {
                                                mainHandler.post { onChunk(textPiece) }
                                            }
                                        }
                                    }
                                } catch (_: Exception) {
                                }
                            }
                        }
                        mainHandler.post { onComplete() }
                    } catch (e: Exception) {
                        if (!call.isCanceled()) {
                            mainHandler.post { onError("读取流式响应失败：${e.message}") }
                        }
                    }
                    Unit
                }
            }
        })
    }
}
