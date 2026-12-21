package com.openmausbot.companion.ui

import android.content.res.AssetManager
import org.json.JSONArray
import java.text.Normalizer

/** On-device rules only. The caller passes a new, acknowledged message and receives a fixed code. */
internal class QuestionHints(private val terms: List<Pair<String, String>>, private val excluded: List<String>) {
    fun match(message: String): String? {
        if (message.isBlank() || message.startsWith("/") || message.startsWith("@") || message.length > 480 || skip.containsMatchIn(message)) return null
        val clean = Normalizer.normalize(message, Normalizer.Form.NFC).lowercase()
        if (excluded.any { clean.contains(it) }) return null
        val words = " " + split.replace(clean, " ").trim() + " "
        return terms.firstOrNull { words.contains(it.second) }?.first
    }

    companion object {
        private val split = Regex("[^\\p{L}\\p{M}\\p{N}]+")
        private val skip = Regex("[\\n\\r\\x60]|\\d{6}")
        private var cached: QuestionHints? = null
        private fun JSONArray.strings() = List(length()) { getString(it) }
        @Synchronized fun load(assets: AssetManager): QuestionHints {
            cached?.let { return it }
            fun data(file: String) = JSONArray(assets.open("discovery/$file").bufferedReader().use { it.readText() })
            val rules = data("prompts.json")
            val terms = (0 until rules.length()).flatMap { index ->
                val rule = rules.getJSONObject(index)
                rule.getJSONArray("terms").strings().map {
                    val term = split.replace(it, " ").trim()
                    val wide = term.any { c -> c in '\u4e00'..'\u9fff' || c in '\u30a0'..'\u30ff' }
                    rule.getString("id") to if (wide) term else " $term "
                }
            }.sortedByDescending { it.second.length }
            return QuestionHints(terms, data("exclude.json").strings()).also { cached = it }
        }
    }
}
