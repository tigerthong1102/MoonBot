package com.openmausbot.companion.core

import java.util.Locale
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject

class BusinessReportTest {
    @Test fun reportDestinationExcludesClosedArchivedAndInternalChats() {
        val open = BotTask("open", "Open", 1.0)
        val tasks = listOf(
            open, open.copy(closedBy = ThreadCloser(name = "Ken", at = 5.0)),
            open.copy(closedAt = 5.0), open.copy(archivedAt = 0.0), open.copy(routineRunId = "run"),
        )
        assertEquals(listOf(open), tasks.filter { it.canReceiveBusinessReport })
    }

    @Test fun reportLanguagesPreferExplicitScriptsAndFollowRegistryAliases() {
        val cases = mapOf(
            "zh-Hans-HK" to "zh", "zh-Hant-CN" to "zh-tw", "zh-MO" to "zh-tw", "zh" to "zh",
            "pt-BR" to "pt-br", "in-ID" to "id", "iw-IL" to "he", "tl-PH" to "fil", "no-NO" to "nb",
            "vi-VN" to "vi", "yo-NG" to "yo",
        )
        cases.forEach { (tag, expected) ->
            assertEquals(expected, businessReportLanguage(Locale.forLanguageTag(tag)), tag)
        }
    }

    @Test fun pausedReadOnlyPayload() {
        val offer = BusinessReportOffer("business-offer:test", "Gmail", "invoices")
        val draft = BusinessReportDraft(offer, "bot", "Invoices", "Review", 7, 8, 5, "1-5", "Asia/Ho_Chi_Minh", null)
        val body = draft.body()
        assertEquals(JsonPrimitive(false), body["enabled"])
        assertEquals(JsonPrimitive(true), body["fromBusinessOffer"])
        assertEquals(JsonPrimitive("read-gmail"), body["access"])
        assertEquals(JsonNull, body["resultsThreadId"])
        assertEquals(JsonPrimitive("5 8 * * 1-5"), body.getValue("schedule").jsonObject["expression"])
        assertEquals(JsonPrimitive("here"), draft.copy(thread = "here").body()["resultsThreadId"])
        assertFailsWith<IllegalArgumentException> { draft.copy(days = 2).body() }
        assertFailsWith<IllegalArgumentException> { draft.copy(offer = offer.copy(source = "Google Calendar")).body() }
    }

    @Test fun equivalentQuestionSnapshotOnlyRestoresOptions() {
        val cache = QuestionSelections()
        val key = QuestionSelections.Key(1L, "thread", "message", 4.0)
        val first = AskQuestion("Which?", options = listOf(AskQuestionOption("A")))
        val request = QuestionRequestCardData(questions = listOf(first, AskQuestion("Other?")))
        val picks = mapOf(0 to setOf("A"))
        cache.remember(key, "one", request, picks + (1 to setOf("never retain")))
        assertEquals(picks, cache.restore(key, "one", request.copy()))
        assertTrue(cache.restore(key.copy(epoch = 2L), "one", request).isEmpty())
        val changed = request.copy(questions = listOf(first.copy(question = "Different?"), AskQuestion("Other?")))
        assertTrue(cache.restore(key, "one", changed).isEmpty())
        assertTrue(cache.restore(key, "one", request).isEmpty())
        cache.remember(key, "one", request, picks)
        assertTrue(cache.restore(key, "two", request).isEmpty())
    }
}
