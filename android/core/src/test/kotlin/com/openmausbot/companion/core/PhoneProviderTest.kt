package com.openmausbot.companion.core

import java.io.File
import kotlin.test.*
import kotlinx.serialization.json.Json
import okio.Buffer

class PhoneProviderTest {
    private val fake = "phone-fixture-only"

    @Test
    fun onlyAConfirmedNewThreadChangesTheNextRequest() {
        val before = PhoneTranscript().accept("old", "older answer", false)
        assertEquals(listOf("fresh"), before.request("fresh", true))
        assertEquals(3, before.nextCount)
        assertEquals(listOf("old", "older answer", "fresh"), before.request("fresh", false))
        val after = before.accept("fresh", "new answer", true)
        assertEquals(setOf(2), after.boundaries)
        assertEquals(4, after.visible.size)
        assertEquals(3, after.nextCount)
        assertEquals(listOf("fresh", "new answer", "next"), after.request("next", false))
    }

    @Test
    fun preservesSharedCatalogAndDoesNotLeakKeysInPayloads() {
        val source = File("../../shared/direct-models.json").readText()
        assertEquals(source, File("../app/src/main/assets/direct-models.json").readText())
        val models = Json.decodeFromString<Map<String,List<String>>>(source)
        assertEquals(PhoneProvider.entries.map { it.catalog }.toSet(), models.keys)
        PhoneProvider.entries.forEach { provider ->
            val choices = models.getValue(provider.catalog)
            assertTrue(choices.size > 1)
            assertEquals(choices.size, choices.distinct().size)
            choices.forEach { id ->
                val request = provider.chatRequest(fake,id,listOf("Hello"))
                assertEquals(provider.host,request.url.host)
                assertEquals("https",request.url.scheme)
                assertFalse(request.url.toString().contains(fake))
                val output = Buffer()
                request.body!!.writeTo(output)
                val body = output.readUtf8()
                assertFalse(body.contains(fake))
                if (provider == PhoneProvider.OPENAI) assertTrue(body.contains("\"store\":false"))
            }
        }
    }

    @Test
    fun detectsSpecificPrefixesAndNeverForwardsThemToAnotherService() {
        assertNull(PhoneProvider.detect("sk-local-ambiguous"))
        PhoneProvider.entries.forEach { expected ->
            expected.prefixes.forEach { prefix ->
                val key = prefix + fake
                assertEquals(expected,PhoneProvider.detect(" $key "))
                PhoneProvider.entries.filterNot { it == expected }.forEach { wrong ->
                    assertFailsWith<IllegalArgumentException> { wrong.chatRequest(key,"test",listOf("hello")) }
                }
            }
        }
    }

    @Test
    fun partialAnswersKeepUsableText() {
        val result = PhoneProvider.OPENAI.decodeAnswer("""{"choices":[{"finish_reason":"length","message":{"content":"Draft"}}]}""",fake)
        assertTrue(result.partial)
        assertEquals("Draft",result.text)
    }

    @Test
    fun refreshUpdatesTheListAndRemovesStoppedModels() = kotlinx.coroutines.runBlocking<Unit> {
        assertTrue(PhoneProvider.needsRefresh(null, 0L))
        assertFalse(PhoneProvider.needsRefresh(1000L, 900999L))
        assertTrue(PhoneProvider.needsRefresh(1000L, 901000L))
        assertTrue(PhoneProvider.needsRefresh(1000L, 999L))
        val api = PhoneProvider.OPENAI
        val latest = api.collectModels(fake) {
            """{"data":[{"id":"old-chat","status":"retired"},{"id":"new-chat"},{"id":"closed","active":false}]}"""
        }
        assertEquals(listOf("new-chat"), latest)
        assertTrue(api.collectModels(fake) { """{"data":[]}""" }.isEmpty())
    }

    @Test
    fun joinsPagesWithoutAnArbitraryModelLimitAndRejectsCyclicCursors() = kotlinx.coroutines.runBlocking<Unit> {
        val source = PhoneProvider.OPENAI
        val pages = mutableListOf<String?>()
        val list = source.collectModels(fake) { request ->
            assertEquals("api.openai.com",request.url.host)
            pages.add(request.url.queryParameter("after"))
            if (pages.size == 1) """{"data":[{"id":"first"},{"id":"audio-1"}],"last_id":"audio-1","has_more":true}"""
            else """{"data":[{"id":"first"},{"id":"image-2"},{"id":"chat-instruct"}]}"""
        }
        assertEquals(listOf(null,"audio-1"),pages)
        assertEquals(listOf("chat-instruct","first"),list)
        assertFailsWith<IllegalArgumentException> {
            source.collectModels(fake) { """{"data":[{"id":"same"}],"last_id":"same","has_more":true}""" }
        }
        assertFailsWith<IllegalArgumentException> { source.chatRequest(fake,"m",listOf("copy: $fake")) }
    }
}
