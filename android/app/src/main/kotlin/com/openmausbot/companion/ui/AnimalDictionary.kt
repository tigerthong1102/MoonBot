package com.openmausbot.companion.ui

import android.content.Context
import org.json.JSONObject
import java.text.Normalizer
import java.util.Locale

private val marks = Regex("[\\u0300-\\u036f]+")
private fun literal(value: String) = Normalizer.normalize(value.trim().lowercase(), Normalizer.Form.NFC)
private fun clean(value: String) = Normalizer.normalize(
    Normalizer.normalize(value.trim().lowercase(), Normalizer.Form.NFD).replace(marks, ""), Normalizer.Form.NFC,
).replace('đ', 'd').replace('ı', 'i').replace('’', '\'').replace('‘', '\'')
private typealias SearchIndex = MutableMap<String, MutableSet<String>>
private fun SearchIndex.add(term: String, key: String) {
    getOrPut(term) { mutableSetOf() }.add(key)
}

internal data class AnimalIcon(val id: String, val key: String, val file: String, val hue: Int)

internal class AnimalDictionary(context: Context) {
    private val assets = context.assets
    private fun read(file: String) = assets.open(file).bufferedReader().use { JSONObject(it.readText()) }
    private fun JSONObject.strings() = keys().asSequence().associateWith { getString(it) }
    private val words = read("words.json")
    private val names = words.getJSONObject("names")
    val languages = names.keys().asSequence().toSet()
    private val byLiteral = mutableMapOf<String, SearchIndex>()
    private val byTerm = mutableMapOf<String, SearchIndex>()
    private val index: SearchIndex = mutableMapOf()
    val icons: Map<String, AnimalIcon>

    init {
        languages.forEach { lang ->
            val aliases = words.getJSONObject("aliases").getJSONObject(lang)
            val raw = byLiteral.getOrPut(lang) { mutableMapOf() }
            val local = byTerm.getOrPut(lang) { mutableMapOf() }
            names.getJSONObject(lang).strings().forEach { (key, name) ->
                fun add(value: String) {
                    val term = clean(value)
                    raw.add(literal(value), key)
                    local.add(term, key)
                    index.add(term, key)
                }
                add(name)
                aliases.optJSONArray(key)?.let { list ->
                    for (i in 0 until list.length()) add(list.getString(i))
                }
            }
        }
        val rows = read("catalog.json").getJSONArray("animals")
        val files = List(rows.length()) { rows.getJSONObject(it).getString("id") }.toSet()
        val keys = List(rows.length()) { rows.getJSONObject(it).getString("key") }.distinct()
        icons = keys.flatMap { key ->
            val base = "animal-$key"
            listOf("", "-2", "-3").map { suffix ->
                val id = base + suffix
                if (id in files) AnimalIcon(id, key, id, 0)
                else AnimalIcon(id, key, base, if (suffix == "-2") 110 else -110)
            }
        }.associateBy { it.id }
    }

    fun language(locale: Locale): String {
        val code = when (locale.language) {
            "zh" -> if (locale.script == "Hant" || locale.country in listOf("TW", "HK", "MO")) "zh-tw" else "zh"
            "pt" -> "pt-br"
            "tl" -> "fil"
            "iw" -> "he"
            "in" -> "id"
            "no" -> "nb"
            else -> locale.language
        }
        return if (code in languages) code else "en"
    }

    fun name(icon: AnimalIcon, lang: String): String = names.getJSONObject(lang).getString(icon.key)
    fun label(icon: AnimalIcon, lang: String): String {
        val number = icon.id.substringAfterLast('-').toIntOrNull()
        return name(icon, lang) + (number?.let { " $it" } ?: "")
    }
    fun text(lang: String, key: String): String = words.getJSONObject("ui").getJSONObject(lang).getString(key)

    fun exactCommandIcon(query: String): String? {
        val term = clean(query)
        val candidates = byTerm["vi"]?.get(term).orEmpty() + byTerm["en"]?.get(term).orEmpty()
        val key = candidates.singleOrNull() ?: return null
        return "animal-$key".takeIf { it in icons }
    }

    fun matches(query: String, lang: String): List<AnimalIcon> {
        val q = clean(query)
        if (q.isEmpty()) return icons.values.toList()
        val local = byTerm.getValue(lang)
        val hits = byLiteral.getValue(lang)[literal(query)] ?: local[q] ?: index[q] ?: local.filterKeys { q in it }
            .values.flatten().toSet().ifEmpty { index.filterKeys { q in it }.values.flatten().toSet() }
        return icons.values.filter { it.key in hits }
    }
}
