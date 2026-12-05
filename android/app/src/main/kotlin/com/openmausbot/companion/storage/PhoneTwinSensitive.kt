package com.openmausbot.companion.storage

import java.text.Normalizer

/** A local safeguard for recognized credential formats. Never put input in an error or log. */
internal object PhoneTwinSensitive {
    private val patterns = listOf(
        Regex("""(?m)^\s*(?:(?:a|dap):\s*)?[0-9]{6}\s*$"""),
        Regex("""\b(?:password|passwd|passphrase|passcode|(?:recovery|seed)[ _-]+phrase|ma[ _-]+dang[ _-]+nhap|mat\s*khau|senha|api[\s_-]*key|access[\s_-]*key|private[\s_-]*key|client[\s_-]*secret|secret[\s_-]*key|authorization|(?:refresh[\s_-]*|access[\s_-]*|auth[\s_-]*)?token|pin|otp|ma\s*(?:otp|xac\s*thuc)|(?:one[\s-]*time|verification|security)[\s-]*(?:passcode|code)|card\s*(?:number|no)|so\s*the|cvv|cvc)\b["']?\s*(?::|=|\bis\b|\bla\b|\be\b)"""),
        Regex("""\b(?:password|passwd|passphrase|passcode|(?:recovery|seed)[ _-]+phrase|ma[ _-]+dang[ _-]+nhap|mat\s*khau|senha|api[\s_-]*key|token|pin|otp|ma\s*xac\s*thuc|verification\s*code)\b(?:[^?\n]{0,48}[?？])?[ \t]*\r?\n\s*\S"""),
        Regex("""\bbearer\s+[a-z0-9+/_.=-]{4,}|\b(?:otp|pin|cvv|cvc|ma\s*xac\s*thuc|verification\s*code)\D{0,20}\d{3,8}\b"""),
        Regex("""(?:\bsk-(?:proj-|ant-|live-)?[a-z0-9_-]{8,}|\b(?:gh[pousr]_|github_pat_|xox[baprs]-|akia|asia|aiza|rk_live_|sk_live_|sk_test_)[a-z0-9_-]{8,}|-----begin [a-z ]*private key-----|\beyj[a-z0-9_-]{5,}\.[a-z0-9_-]{6,}\.[a-z0-9_-]{6,})"""),
    )
    private val policySentence = Regex("""(?m)^[ \t]*(?:(?:q|a|hoi|dap):[ \t]*)?(?:(?:(?:your|the|a)[ \t]+)?password[ \t]+is[ \t]+(?:case[- ](?:in)?sensitive|required|optional)|(?:the[ \t]+)?api[ _-]+key[ \t]+is[ \t]+(?:created|generated|managed|configured)[ \t]+(?:in|under)[ \t]+(?:the[ \t]+)?(?:account[ \t]+|developer[ \t]+)?settings)\.?[ \t]*$""")
    private val basic = Regex("""(?i)\bbasic\s+([a-z0-9+/]+={0,2})""")
    private val uuid = Regex("""(?<![a-z0-9])[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}(?![a-z0-9])""")
    private val card = Regex("""(?<![0-9])(?:[0-9][\s-]?){12,18}[0-9](?![0-9])""")

    fun blocks(input: String): Boolean {
        val text = buildString {
            val folded = Normalizer.normalize(input, Normalizer.Form.NFKD)
            folded.codePoints().forEach { code ->
                when (Character.getType(code)) {
                    Character.FORMAT.toInt(), Character.NON_SPACING_MARK.toInt() -> Unit
                    Character.DECIMAL_DIGIT_NUMBER.toInt() -> append(Character.digit(code, 10))
                    else -> appendCodePoint(code)
                }
            }
        }
        if (basic.findAll(text).any { match ->
            val decoded = try { java.util.Base64.getDecoder().decode(match.groupValues[1]) }
            catch (_: IllegalArgumentException) { null }
            decoded?.contains(0x3a.toByte()) == true
        }) return true
        val remaining = policySentence.replace(text.lowercase().replace('đ', 'd'), "")
        if (patterns.any { it.containsMatchIn(remaining) }) return true
        return card.findAll(uuid.replace(remaining, "x")).any { match ->
            val digits = match.value.filter { it in '0'..'9' }
            digits.any { it != digits.first() } && digits.reversed().mapIndexed { index, digit ->
                val value = digit.digitToInt() * if (index % 2 == 0) 1 else 2
                if (value > 9) value - 9 else value
            }.sum() % 10 == 0
        }
    }
}
