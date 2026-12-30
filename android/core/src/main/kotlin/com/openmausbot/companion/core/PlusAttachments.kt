package com.openmausbot.companion.core

import java.util.Base64
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject

/** In-memory only. A file is included in one turn, never in a warm-up or history replay. */
object PlusAttachments {
    const val MAX_ITEMS = 10
    const val MAX_IMAGE_BYTES = 637_482
    const val MAX_PIXELS = 1_600
    const val MAX_DOCUMENT_BYTES = 10_000
    // Reserve space for the system message, provider routing options and framing.
    private const val MAX_CONTENT_UNITS = 15_000 - 1_536

    enum class Status { READY, TOO_LARGE, INVALID }

    // Match the gateway's JPEG size bands using the normalized photo, without decoding pixels.
    private fun photoUnits(image: PendingMessageAttachment): Int {
        val data = image.data
        fun byte(i: Int) = data[i].toInt() and 0xff
        fun word(i: Int) = (byte(i) shl 8) or byte(i + 1)
        require(image.mime == "image/jpeg" && data.size in 20..MAX_IMAGE_BYTES)
        require(word(0) == 0xffd8 && word(data.size - 2) == 0xffd9)
        var offset = 2
        var edge = 0
        while (offset + 4 <= data.size) {
            require(byte(offset) == 0xff)
            val length = word(offset + 2)
            require(length >= 2 && offset + 2 + length <= data.size)
            when (byte(offset + 1)) {
                0xda -> {
                    require(edge > 0)
                    return if (edge <= 512) 1_200 else 4_096
                }
                in 0xc0..0xc2 -> {
                    require(edge == 0 && length >= 11)
                    val height = word(offset + 5)
                    val width = word(offset + 7)
                    require(height in 1..MAX_PIXELS && width in 1..MAX_PIXELS)
                    edge = maxOf(width, height)
                }
                0xc4, 0xdb, 0xdd, 0xfe, in 0xe0..0xef -> Unit
                else -> error("Invalid photo header")
            }
            offset += 2 + length
        }
        error("Missing photo dimensions")
    }

    private fun documents(files: List<PendingMessageAttachment>): JsonArray {
        val result = JsonArray(files.filter { it.kind == PendingMessageAttachment.Kind.FILE }.map { file ->
            require(file.name.isNotBlank() && file.name.none { it.isISOControl() || it == '/' || it == '\\' })
            require(file.mime in setOf("text/plain", "text/markdown", "text/csv"))
            require(file.data.size in 1..MAX_DOCUMENT_BYTES)
            val text = file.data.decodeToString(throwOnInvalidSequence = true)
            require(text.isNotBlank() && '\u0000' !in text)
            JsonPrimitive(file.name + "\n" + text)
        })
        require(result.size <= MAX_ITEMS)
        return result
    }

    fun status(plan: MobilePlus, files: List<PendingMessageAttachment>, request: String = ""): Status {
        if (files.isEmpty()) return Status.READY
        if (files.size > 2 * MAX_ITEMS) return Status.INVALID
        val photos = files.filter { it.kind == PendingMessageAttachment.Kind.IMAGE }
        if (!plan.images && photos.isNotEmpty() || photos.size > MAX_ITEMS) return Status.INVALID
        if (!plan.attachments && files.size != photos.size) return Status.INVALID
        if (files.any { it.kind == PendingMessageAttachment.Kind.FILE && it.data.size > MAX_DOCUMENT_BYTES }) return Status.TOO_LARGE
        return runCatching {
            val docs = documents(files)
            if (docs.toString().toByteArray().size > MAX_DOCUMENT_BYTES) return Status.TOO_LARGE
            val content = if (docs.isEmpty()) request else buildJsonObject {
                put("request", JsonPrimitive(request))
                put("files", docs)
            }.toString()
            val serialized = JsonPrimitive(content).toString().toByteArray().size
            if (serialized + photos.sumOf(::photoUnits) > MAX_CONTENT_UNITS) Status.TOO_LARGE else Status.READY
        }.getOrDefault(Status.INVALID)
    }

    fun accepts(plan: MobilePlus, files: List<PendingMessageAttachment>) = status(plan, files) == Status.READY

    internal fun encode(plan: MobilePlus, files: List<PendingMessageAttachment>, request: String) = buildJsonObject {
        require(status(plan, files, request) == Status.READY)
        put("documents", documents(files))
        put("images", JsonArray(files.filter { it.kind == PendingMessageAttachment.Kind.IMAGE }.map {
            JsonPrimitive("data:image/jpeg;base64," + Base64.getEncoder().encodeToString(it.data))
        }))
    }
}
