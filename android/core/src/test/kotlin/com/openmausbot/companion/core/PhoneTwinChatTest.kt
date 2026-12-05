package com.openmausbot.companion.core

import kotlinx.serialization.json.Json
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class PhoneTwinChatTest {
    @Test fun replyTracksApprovalAndSourceAcrossRestart() {
        var chat = PhoneTwinChat().send("Q: Where?\nA: Here")!!.send("Where?")!!
        val (source, query) = chat.entries
        assertNull(chat.reply(query))
        chat = Json.decodeFromString(Json.encodeToString(chat.approve(source.id, true)))
        assertEquals("Here", chat.reply(query))
        chat = chat.send("Q: Where?\nA: Elsewhere")!!
        assertNull(chat.reply(query))
        chat = chat.remove(chat.entries.last().id)
        assertNull(chat.approve(source.id, false).reply(query))
        assertNull(chat.remove(source.id).reply(query))
    }

    @Test fun replyUsesOnlyTheSelectedQuestionAndDisappearsWithItsSource() {
        var chat = PhoneTwinChat()
        assertNull(chat.send("Here", "missing"))
        chat = chat.send("Where?")!!
        val question = chat.entries.first()
        chat = chat.send("Here", question.id)!!
        val answer = chat.entries.last()
        assertNull(chat.send("Not another question", answer.id))
        chat = chat.send("Where?")!!
        val query = chat.entries.last()
        assertNull(chat.reply(query))
        chat = chat.approve(answer.id, true)
        assertEquals("Here", chat.reply(query))
        chat = chat.remove(question.id)
        assertEquals(listOf(answer.id, query.id), chat.entries.map { it.id })
        assertNull(chat.lesson(answer))
        assertNull(chat.reply(query))
    }

    @Test fun malformedEntryAndCapacity() {
        var chat = PhoneTwinChat()
        assertNull(chat.send("a".repeat(2001)))
        chat = chat.send("Q: One?\nA: Two\nA: Three")!!
        assertNull(chat.lesson(chat.entries.first()))
        repeat(99) { chat = chat.send("Hello")!! }
        assertNull(chat.send("Another"))
    }
}
