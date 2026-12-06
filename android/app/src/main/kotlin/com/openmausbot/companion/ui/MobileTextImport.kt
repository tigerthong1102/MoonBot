package com.openmausbot.companion.ui

import android.content.ContentResolver
import android.net.Uri
import android.os.CancellationSignal
import android.provider.OpenableColumns
import java.io.IOException
import java.io.InputStream
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException

internal object MobileTextImport {
    private const val MAX_PROMPT_BYTES = 8 * 1024
    private val markdownMimeTypes = setOf("text/plain", "text/markdown", "text/x-markdown")

    val mimeTypes = markdownMimeTypes + "text/csv"

    class Destination(private val connectionId: String, private val threadId: String) {
        fun saveRequest() = arrayListOf(connectionId, threadId)

        fun matchesRequest(request: List<String>?): Boolean =
            request == listOf(connectionId, threadId)

        fun isCurrent(current: Destination?, activeConnectionId: String?): Boolean =
            this === current && connectionId == activeConnectionId
    }

    fun retainPickerSlot(
        request: ArrayList<String>?,
        destination: Destination?,
        connectionResolved: Boolean,
    ): ArrayList<String>? = when {
        request.isNullOrEmpty() -> request
        destination?.matchesRequest(request) == true || (destination == null && !connectionResolved) -> request
        else -> arrayListOf()
    }

    enum class Problem { FORMAT, TOO_LARGE, UNREADABLE }
    class Rejected(val problem: Problem) : IOException()

    fun read(
        resolver: ContentResolver, uri: Uri, signal: CancellationSignal? = null,
        onStream: (InputStream) -> Unit = {},
    ): String {
        if (uri.scheme != ContentResolver.SCHEME_CONTENT) throw Rejected(Problem.FORMAT)
        val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null, signal)?.use {
            val nameIndex = it.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            if (nameIndex >= 0 && it.moveToFirst()) it.getString(nameIndex) else null
        }
        if (!accepts(name, resolver.getType(uri))) throw Rejected(Problem.FORMAT)
        return resolver.openAssetFileDescriptor(uri, "r", signal)?.use { descriptor ->
            descriptor.createInputStream().use { input ->
                onStream(input)
                decode(input)
            }
        } ?: throw Rejected(Problem.UNREADABLE)
    }

    fun accepts(name: String?, mime: String?): Boolean = when (name?.substringAfterLast('.', "")?.lowercase()) {
        "txt" -> mime.equals("text/plain", ignoreCase = true)
        "md" -> mime?.lowercase() in markdownMimeTypes
        "csv" -> mime.equals("text/csv", ignoreCase = true) || mime.equals("text/plain", ignoreCase = true)
        else -> false
    }

    fun decode(input: InputStream): String {
        val bytes = ByteArray(MAX_PROMPT_BYTES + 1)
        var size = 0
        while (size < bytes.size) {
            val read = input.read(bytes, size, bytes.size - size)
            if (read == -1) break
            if (read == 0) throw Rejected(Problem.UNREADABLE)
            size += read
        }
        if (size > MAX_PROMPT_BYTES) throw Rejected(Problem.TOO_LARGE)
        val text = try {
            Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes, 0, size)).toString().removePrefix("\uFEFF")
        } catch (_: CharacterCodingException) {
            throw Rejected(Problem.FORMAT)
        }
        if (text.isBlank() || text.any { it.isISOControl() && it !in "\r\n\t" }) throw Rejected(Problem.FORMAT)
        return text
    }

    fun append(draft: String, text: String): String {
        val separator = if (draft.isEmpty() || draft.endsWith("\n")) "" else "\n"
        if (draft.toByteArray().size + separator.length + text.toByteArray().size > MAX_PROMPT_BYTES) {
            throw Rejected(Problem.TOO_LARGE)
        }
        return draft + separator + text
    }
}
