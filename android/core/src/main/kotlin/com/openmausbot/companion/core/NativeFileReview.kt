// Modified for StartupBot.
package com.openmausbot.companion.core

import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.security.MessageDigest
import java.util.Base64
import java.util.UUID
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

@Serializable
data class FilePointedRef(val appId: String, val label: String)

data class NativeFileReviewScope(val target: NativeFileReviewTarget, val connectionId: String, val clientEpoch: Long, val streamEpoch: Long)

data class NativeFileReviewTarget private constructor(val botId: String, val threadId: String, val messageId: String, val path: String) {
    companion object {
        fun create(botId: String, threadId: String, messageId: String, raw: String): NativeFileReviewTarget? {
            val path = (LocalMessageLink.resolve(raw) as? LocalMessageLink.DesktopFile)?.path ?: return null
            if (listOf(botId, threadId, messageId).any { !it.matches(Regex("[A-Za-z0-9_-]{1,200}")) } ||
                path.length !in 1..1024 || !plainReviewText(path) || !reviewExtension(path)) return null
            return NativeFileReviewTarget(botId, threadId, messageId, path)
        }
    }
}

private fun reviewExtension(path: String) = path.substringAfterLast('.').lowercase() in setOf("txt", "md")
private fun plainReviewText(text: String) = !text.any {
    it.code <= 8 || it.code == 11 || it.code == 12 || it.code in 14..31 || it.code in 127..159 || it.code == 0xfeff
} && text.toByteArray(Charsets.UTF_8).toString(Charsets.UTF_8) == text
private fun sha256(data: ByteArray) = MessageDigest.getInstance("SHA-256").digest(data)
private fun hex(data: ByteArray) = data.joinToString("") { "%02x".format(it.toInt() and 255) }
private fun String.boundary(at: Int) = !(at > 0 && at < length && this[at - 1].isHighSurrogate() && this[at].isLowSurrogate())

data class NativeFileReviewSnapshot private constructor(val target: NativeFileReviewTarget, val source: String, val sha256: String) {
    companion object {
        const val MAXIMUM_BYTES = 512 * 1024
        fun create(target: NativeFileReviewTarget, data: ByteArray, filename: String, contentType: String): NativeFileReviewSnapshot? {
            if (!reviewExtension(filename) || contentType.substringBefore(';').lowercase() !in setOf("text/plain", "text/markdown") ||
                data.isEmpty() || data.size > MAXIMUM_BYTES) return null
            val source = runCatching { Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(data)).toString() }.getOrNull() ?: return null
            if (!plainReviewText(source) || !source.toByteArray(Charsets.UTF_8).contentEquals(data)) return null
            return NativeFileReviewSnapshot(target, source, hex(sha256(data)))
        }
    }

    fun stage(start: Int, end: Int, note: String, nonce: String = UUID.randomUUID().toString().replace("-", "").take(16)): NativeFileReviewSend? {
        if (start < 0 || start >= end || end > source.length || end - start > 1000 || !source.boundary(start) || !source.boundary(end) ||
            note.isBlank() || note.length > 1000 || !plainReviewText(note) || !nonce.matches(Regex("[0-9a-f]{16}"))) return null
        val quote = source.substring(start, end)
        if (quote.isBlank()) return null
        var left = (start - 32).coerceAtLeast(0)
        var right = (end + 32).coerceAtMost(source.length)
        if (!source.boundary(left)) left++
        if (!source.boundary(right)) right--
        val before = source.substring(left, start)
        val after = source.substring(end, right)
        fun line(at: Int) = 1 + source.take(at).count { it == '\n' }
        val startLine = line(start)
        val endLine = line(end - 1)
        val fields = listOf(target.botId, target.threadId, target.messageId, sha256, target.path, quote, before, after,
            startLine.toString(), endLine.toString(), start.toString(), end.toString(), note)
        val hash = MessageDigest.getInstance("SHA-256")
        for (field in fields) {
            val bytes = field.toByteArray(Charsets.UTF_8)
            hash.update("${bytes.size}:".toByteArray(Charsets.UTF_8)); hash.update(bytes)
        }
        val digest = Base64.getUrlEncoder().withoutPadding().encodeToString(hash.digest())
        return NativeFileReviewSend(target, sha256, quote, before, after, startLine, endLine, start, end, note, "nfc1_${nonce}_$digest")
    }
}

data class NativeFileReviewSend internal constructor(
    val target: NativeFileReviewTarget, val sha256: String, val quote: String, val before: String, val after: String,
    val startLine: Int, val endLine: Int, val start: Int, val end: Int, val note: String, val sendId: String,
) {
    val payloadDigest: String get() = sendId.takeLast(43)
    internal fun reusingSendId(id: String): NativeFileReviewSend? =
        id.takeIf { it.matches(Regex("nfc1_[0-9a-f]{16}_[A-Za-z0-9_-]{43}")) && it.endsWith("_$payloadDigest") }?.let { copy(sendId = it) }
    internal fun body(): JsonObject = buildJsonObject {
        put("text", ""); put("threadId", target.threadId); put("sendId", sendId)
        put("nativeFileComment", buildJsonObject { put("sourceMessageId", target.messageId); put("sha256", sha256) })
        put("pointed", buildJsonArray {
            add(buildJsonObject {
                put("kind", "file"); put("threadId", target.threadId); put("path", target.path)
                put("quote", quote); put("before", before); put("after", after); put("note", note)
                put("anchor", buildJsonObject {
                    put("kind", "lines"); put("startLine", startLine); put("endLine", endLine); put("start", start); put("end", end)
                })
            })
        })
    }
}

@Serializable
internal data class NativeFileReviewAck(
    val ok: Boolean, val threadId: String, val queued: Boolean? = null, val queueId: String? = null,
    val transferred: Boolean? = null, val handled: Boolean? = null, val steered: Boolean? = null, val message: Message? = null,
) {
    fun receipt(send: NativeFileReviewSend): SendReceipt? {
        if (!ok || threadId != send.target.threadId || transferred == true || handled == true) return null
        if (queued == true) return queueId?.takeIf { message == null && it.matches(Regex("[A-Za-z0-9_-]+")) }
            ?.let { SendReceipt.Queued(it, threadId) }
        val item = message ?: return null
        if (item.role != Message.Role.USER || item.kind != Message.Kind.TEXT || item.sendId != send.sendId || item.text != "" ||
            item.pointed?.singleOrNull()?.let { it.appId == "" && it.label.isNotEmpty() } != true) return null
        return SendReceipt.Sent(threadId, steered == true)
    }
}
