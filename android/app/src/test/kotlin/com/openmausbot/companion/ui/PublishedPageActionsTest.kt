package com.openmausbot.companion.ui

import com.openmausbot.companion.core.CompanionJson
import com.openmausbot.companion.core.Message
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class PublishedPageActionsTest {
    @Test fun `a typed receipt never offers the raw fallback in copy select or edit`() {
        val json = """{"id":"m","kind":"text","role":"user","at":1,"text":"private-fixture-marker","publishedPage":{"state":"live","title":"Private note","visibility":"owner","url":"private-fixture-marker"}}"""
        val message = CompanionJson.decodeFromString<Message>(json)
        assertEquals("Private note", MessageActions.copyableText(message))
        assertNull(MessageActions.editableText(message))
        val unknown = CompanionJson.decodeFromString<Message>(json.substringBefore(""","publishedPage":""") + ""","publishedPage":false}""")
        assertNull(MessageActions.copyableText(unknown))
        assertNull(MessageActions.editableText(unknown))
        val plain = message.copy(publishedPage = null, text = "Unchanged")
        assertEquals("Unchanged", MessageActions.copyableText(plain))
        assertEquals("Unchanged", MessageActions.editableText(plain))
    }
}
