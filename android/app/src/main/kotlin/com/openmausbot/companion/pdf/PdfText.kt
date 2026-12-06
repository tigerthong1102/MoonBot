package com.openmausbot.companion.pdf

internal fun isReadablePdfText(text: String): Boolean {
    var i = 0
    while (i < text.length) {
        val code = text.codePointAt(i)
        if (code in 0xD800..0xDFFF || code == 0xFFFD ||
            code in 0x202A..0x202E || code in 0x2066..0x2069 ||
            (Character.isISOControl(code) && code != 9 && code != 10 && code != 13)) return false
        i += Character.charCount(code)
    }
    return true
}

internal data class PdfTextSlice(val text: String, val clipped: Boolean)

internal fun clipPdfText(parts: Iterable<String>, limit: Int): PdfTextSlice {
    require(limit >= 0)
    val result = StringBuilder()
    var bytes = 0
    for (part in parts) {
        if (result.isNotEmpty()) {
            if (bytes == limit) return PdfTextSlice(result.toString(), true)
            result.append('\n')
            bytes++
        }
        var offset = 0
        while (offset < part.length) {
            val code = part.codePointAt(offset)
            val size = when {
                code <= 0x7F -> 1
                code <= 0x7FF -> 2
                code <= 0xFFFF -> 3
                else -> 4
            }
            if (size > limit - bytes) return PdfTextSlice(result.toString(), true)
            result.appendCodePoint(code)
            bytes += size
            offset += Character.charCount(code)
        }
    }
    return PdfTextSlice(result.toString(), false)
}
