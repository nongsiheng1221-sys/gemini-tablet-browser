package com.gemini.tabletbrowser

import android.content.Context
import android.graphics.Color
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextPaint
import android.text.method.LinkMovementMethod
import android.text.style.ClickableSpan
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import androidx.recyclerview.widget.RecyclerView
import io.noties.markwon.Markwon
import java.util.regex.Pattern

data class UiChatMessage(
    val isUser: Boolean,
    var text: String
)

/**
 * 原生聊天列表适配器：
 * - 用户气泡只显示用户简短提问；
 * - AI 气泡使用 Markwon 渲染流式 Markdown，并将 [MM:SS] 自动转为可点击时间胶囊，点击直接跳转左侧视频进度！
 */
class ChatAdapter(
    context: Context,
    private val onTimestampClick: (Int) -> Unit
) : RecyclerView.Adapter<ChatAdapter.ViewHolder>() {

    private val items = mutableListOf<UiChatMessage>()
    private val markwon: Markwon = Markwon.create(context)
    private val timestampPattern = Pattern.compile("\\[(\\d{1,3}):(\\d{2})\\]")

    fun clear() {
        items.clear()
        notifyDataSetChanged()
    }

    fun addMessage(msg: UiChatMessage): Int {
        items.add(msg)
        val idx = items.size - 1
        notifyItemInserted(idx)
        return idx
    }

    fun appendToMessage(index: Int, chunk: String) {
        if (index !in items.indices) return
        items[index].text += chunk
        notifyItemChanged(index, "CHUNK")
    }

    fun replaceMessage(index: Int, newText: String) {
        if (index !in items.indices) return
        items[index].text = newText
        notifyItemChanged(index)
    }

    fun toApiHistoryExcludingLast(): List<ChatTurn> {
        if (items.size <= 1) return emptyList()
        return items.dropLast(1)
            .filter { it.text.isNotBlank() && !it.text.startsWith("❌") }
            .map { ChatTurn(role = if (it.isUser) "user" else "model", text = it.text) }
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): ViewHolder {
        val view = LayoutInflater.from(parent.context)
            .inflate(R.layout.item_chat_message, parent, false)
        return ViewHolder(view)
    }

    override fun getItemCount(): Int = items.size

    override fun onBindViewHolder(holder: ViewHolder, position: Int) {
        bind(holder, items[position])
    }

    override fun onBindViewHolder(holder: ViewHolder, position: Int, payloads: MutableList<Any>) {
        bind(holder, items[position])
    }

    private fun bind(holder: ViewHolder, item: UiChatMessage) {
        if (item.isUser) {
            holder.userContainer.visibility = View.VISIBLE
            holder.aiContainer.visibility = View.GONE
            holder.tvUserMessage.text = item.text
        } else {
            holder.userContainer.visibility = View.GONE
            holder.aiContainer.visibility = View.VISIBLE

            val spanned = markwon.toMarkdown(item.text.ifBlank { "正在思考..." })
            val ssb = SpannableStringBuilder(spanned)
            val matcher = timestampPattern.matcher(ssb)
            while (matcher.find()) {
                val min = matcher.group(1)?.toIntOrNull() ?: 0
                val sec = matcher.group(2)?.toIntOrNull() ?: 0
                val totalSeconds = min * 60 + sec
                val start = matcher.start()
                val end = matcher.end()
                ssb.setSpan(object : ClickableSpan() {
                    override fun onClick(widget: View) {
                        onTimestampClick(totalSeconds)
                    }

                    override fun updateDrawState(ds: TextPaint) {
                        super.updateDrawState(ds)
                        ds.color = Color.parseColor("#0B57D0")
                        ds.isUnderlineText = true
                        ds.isFakeBoldText = true
                    }
                }, start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            }
            holder.tvAiMessage.text = ssb
            holder.tvAiMessage.movementMethod = LinkMovementMethod.getInstance()
        }
    }

    class ViewHolder(view: View) : RecyclerView.ViewHolder(view) {
        val userContainer: LinearLayout = view.findViewById(R.id.userBubbleContainer)
        val aiContainer: LinearLayout = view.findViewById(R.id.aiBubbleContainer)
        val tvUserMessage: TextView = view.findViewById(R.id.tvUserMessage)
        val tvAiMessage: TextView = view.findViewById(R.id.tvAiMessage)
    }
}
