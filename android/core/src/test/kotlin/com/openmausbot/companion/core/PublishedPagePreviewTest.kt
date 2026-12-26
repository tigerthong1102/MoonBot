package com.openmausbot.companion.core

import kotlinx.serialization.Serializable
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class PublishedPagePreviewTest {
    @Serializable private data class Vector(val name: String, val value: PublishedPagePreview, val state: String, val owner: Boolean, val url: String?)

    @Test fun explicitNullCannotExposeFallbackInTextOrAppRows() {
        for (kind in listOf("text", "app")) {
            val plain = CompanionJson.decodeFromString<Message>(
                """{"id":"m","role":"bot","kind":"$kind","at":1,"text":"ordinary"}""",
            )
            assertNull(plain.publishedPage)
            assertEquals("ordinary", plain.text)
            assertNull(CompanionJson.decodeFromString<Message>(CompanionJson.encodeToString(plain)).publishedPage)
            val row = CompanionJson.decodeFromString<Message>(
                """{"id":"m","role":"bot","kind":"$kind","at":1,"text":"/api/published-pages/private?omb_page_code=fixture","publishedPage":null}""",
            )
            assertEquals(PublishedPagePreview.State.UNAVAILABLE, row.publishedPage?.state)
            assertNull(row.publishedPage?.publicUrl)
            assertEquals("", rosterPreview(listOf(row), ActivityDetail.REDUCED))
        }
    }

    @Test fun `shared receipt vectors expose only canonical public links and round-trip without private paths`() {
        val fixture = checkNotNull(javaClass.getResourceAsStream("/published-page-receipts.json")).bufferedReader().use { it.readText() }
        val cases = CompanionJson.decodeFromString<List<Vector>>(fixture)
        assertTrue(cases.size >= 20)
        for (row in cases) {
            assertEquals(row.state, row.value.state.name.lowercase(), row.name)
            assertEquals(row.owner, row.value.ownerOnly, row.name)
            assertEquals(row.url, row.value.publicUrl, row.name)
            val safe = CompanionJson.encodeToString(row.value)
            assertFalse("private-fixture-marker" in safe, row.name)
            assertEquals(row.value, CompanionJson.decodeFromString<PublishedPagePreview>(safe), row.name)
        }
    }

    @Test fun `typed and unknown receipts survive whole-message decoding and untyped messages remain unchanged`() {
        fun message(extra: String = "") = CompanionJson.decodeFromString<Message>(
            """{"id":"m","role":"bot","kind":"text","at":1,"text":"private-fixture-marker"$extra}""",
        )
        val owner = message(""","publishedPage":{"state":"live","visibility":"owner","title":"Private note","url":"private-fixture-marker"}""")
        assertTrue(owner.publishedPage?.ownerOnly == true)
        assertNull(owner.publishedPage?.publicUrl)
        assertEquals("Private note", rosterPreview(listOf(owner), ActivityDetail.REDUCED))
        val addressTitle = message(""","publishedPage":{"state":"live","visibility":"owner","title":"/api/published-pages/private-fixture-marker"}""")
        assertEquals("", rosterPreview(listOf(addressTitle), ActivityDetail.REDUCED))
        val intermediate = owner.copy(turnId = "turn")
        val last = message().copy(id = "end", turnId = "turn", turnTerminal = true)
        assertTrue(transcriptRows(listOf(intermediate, last), ActivityDetail.REDUCED).first() is TranscriptRow.Single)
        val unknown = message(""","publishedPage":"unrecognized receipt" """)
        assertEquals(PublishedPagePreview.State.UNAVAILABLE, unknown.publishedPage?.state)
        val hit = SearchHit("t", "m", 1.0, Message.Role.BOT, Message.Kind.TEXT, "clipped marker", 0, 0, name = "Fixture", onActivePath = true)
        assertEquals("Private note", hit.displayedPublishedPageSnippet(owner))
        assertEquals("", hit.copy(snippet = "/api/published-pages/private").displayedPublishedPageSnippet(null))
        assertEquals("", hit.copy(snippet = "?omb_page_code=fixture").displayedPublishedPageSnippet(null))
        assertEquals("Ordinary snippet", hit.copy(snippet = "Ordinary snippet").displayedPublishedPageSnippet(null))
        assertNull(message().publishedPage)
        assertEquals("private-fixture-marker", message().text)
    }
}
