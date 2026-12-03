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
