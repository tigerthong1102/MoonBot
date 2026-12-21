package com.openmausbot.companion.ui

import java.util.Locale
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import org.json.JSONObject
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class AnimalDictionaryTest {
    @Test
    fun namesMatchExactlyThreeLooksInEveryLanguage() {
        val app = RuntimeEnvironment.getApplication()
        val dictionary = AnimalDictionary(app)
        val aliases = app.assets.open("words.json").bufferedReader().use { JSONObject(it.readText()).getJSONObject("aliases") }
        val animals = dictionary.icons.values.distinctBy { it.key }
        assertEquals(69, dictionary.languages.size)
        assertEquals(100, animals.size)
        assertEquals(300, dictionary.icons.size)
        for (tag in dictionary.languages) {
            val lang = dictionary.language(Locale.forLanguageTag(tag))
            assertEquals(tag, lang)
            for (field in listOf("title", "search", "clear", "close", "random", "empty")) {
                assertTrue(dictionary.text(lang, field).isNotBlank())
            }
            for (icon in animals) {
                val name = dictionary.name(icon, lang)
                assertTrue(name.isNotBlank())
                val results = dictionary.matches(name, lang)
                assertEquals(listOf(icon.id, "${icon.id}-2", "${icon.id}-3"), results.map { it.id }, "$lang $name")
                assertEquals(3, results.map { it.file to it.hue }.distinct().size)
                aliases.getJSONObject(lang).optJSONArray(icon.key)?.let { list ->
                    for (i in 0 until list.length()) {
                        val query = list.getString(i)
                        assertEquals(results, dictionary.matches(query, lang), "$lang $query")
                    }
                }
            }
        }
        for ((tag, query) in mapOf("vi-VN" to " RAN ", "zh-Hant" to "蛇", "ja-JP" to "へび", "de" to "Schlange", "tr" to "YILAN")) {
            val lang = dictionary.language(Locale.forLanguageTag(tag))
            assertEquals(listOf("animal-snake", "animal-snake-2", "animal-snake-3"), dictionary.matches(query, lang).map { it.id })
        }
        assertEquals("zh-tw", dictionary.language(Locale.forLanguageTag("zh-HK")))
        assertEquals("pt-br", dictionary.language(Locale.forLanguageTag("pt-BR")))
        assertEquals("en", dictionary.language(Locale.ROOT))
        assertTrue(dictionary.matches("no-such-query", "en").isEmpty())
    }
}
