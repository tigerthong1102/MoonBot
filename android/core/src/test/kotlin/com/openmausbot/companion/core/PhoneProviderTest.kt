package com.openmausbot.companion.core

import java.io.File
import kotlin.test.*
import kotlinx.serialization.encodeToString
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
    fun retryAfterFailedSplitNeverReattachesOldTurns() {
        val old = PhoneTranscript().accept("Hello", "☕", false)
        assertEquals(8, old.historyBytes)
        assertTrue(old.canIncludeHistory("a".repeat(127992)))
        assertFalse(old.canIncludeHistory("a".repeat(127993)))
        val retry = old.begin(true).begin(false)
        assertEquals(2, retry.visible.size)
        assertEquals(0, retry.historyBytes)
        assertEquals(1, retry.nextCount)
        assertEquals(listOf("Fresh"), retry.request("Fresh", false))
        val next = retry.accept("Fresh","New",false)
        assertEquals(setOf(2), next.boundaries)
        assertTrue(next.canIncludeHistory("Next"))
        assertEquals(8, next.historyBytes)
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
                assertTrue(request.body!!.isOneShot())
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
    fun responsesOnlyModelsStayEditableButCannotReceiveChatCompletions() = kotlinx.coroutines.runBlocking<Unit> {
        val api = PhoneProvider.OPENAI
        val list = api.collectModels(fake) {
            """{"data":[{"id":"gpt-5.4-pro"},{"id":"o3-pro-2025-06-10"},{"id":"gpt-5.4-mini"}]}"""
        }
        assertEquals(listOf("gpt-5.4-mini"), list)
        for (id in listOf("gpt-5.2-pro", "gpt-5.4-PRO-2026-01-01", "ft:gpt-5.4-pro:org:custom")) {
            assertTrue(api.accepts(fake, id))
            assertFalse(api.supportsChat(id))
            assertFailsWith<IllegalArgumentException> { api.chatRequest(fake, id, listOf("hello")) }
        }
        assertTrue(api.supportsChat("ft:gpt-5.4-mini:some-pro:custom"))
        assertTrue(PhoneProvider.GEMINI.supportsChat("gemini-3-pro"))
        assertTrue(PhoneProvider.OPENROUTER.supportsChat("openai/gpt-5.4-pro"))
    }

    @Test
    fun everyProviderAppliesTheSamePolicyOfflineAndAfterRefresh() = kotlinx.coroutines.runBlocking<Unit> {
        val cases = Json.decodeFromString<Map<String, Map<String, List<String>>>>(
            File("../../shared/direct-chat-cases.json").readText()
        )
        assertEquals(PhoneProvider.entries.map { it.catalog }.toSet(), cases.keys)
        for (api in PhoneProvider.entries) {
            val sample = cases.getValue(api.catalog)
            val keep = sample.getValue("keep") + "future-chat"
            val drop = sample.getValue("drop")
            val result = api.collectModels(fake) {
                Json.encodeToString(mapOf("data" to (keep + drop).map { mapOf("id" to it) }))
            }
            assertEquals(keep.sorted(), result, api.title)
            keep.forEach { api.chatRequest(fake, it, listOf("hello")) }
            drop.forEach { id ->
                assertTrue(api.accepts(fake, id), id)
                assertFailsWith<IllegalArgumentException>(id) { api.chatRequest(fake, id, listOf("hello")) }
            }
        }
    }

    @Test
    fun respectsRoutesAliasesAndNonChatMetadata() = kotlinx.coroutines.runBlocking<Unit> {
        val api = PhoneProvider.MISTRAL
        val rows = """[{"id":"small","aliases":["latest","latest"]},{"id":"old","archived":true,"aliases":["v1"]},{"id":"embedder","capabilities":{"completion_chat":false}},{"id":"speech-only","aliases":["bad"]}]"""
        for (data in listOf(rows, """{"data":$rows}""")) {
            assertEquals(listOf("latest","small"), api.collectModels(fake) { data })
        }
        val reply = api.decodeAnswer("""{"choices":[{"message":{"content":[{"type":"thinking","text":"private"},{"type":"text","text":"OK"}]},"finish_reason":"stop"}]}""", fake)
        assertEquals("OK", reply.text)
        val grok = PhoneProvider.GROK.collectModels(fake) {
            """{"models":[{"id":"one","aliases":["a","a","conflict"],"input_modalities":["PROMPT_MODALITY_TEXT"],"output_modalities":["SAMPLER_MODALITY_TEXT"]},{"id":"two","aliases":["conflict"]}]}"""
        }
        assertEquals(listOf("a","one","two"), grok)
        val models = PhoneProvider.GEMINI.collectModels(fake) {
            """{"models":[{"name":"models/flash","supportedGenerationMethods":["generateContent"]},{"name":"models/not-chat","supportedGenerationMethods":["embedContent"]}]}"""
        }
        assertEquals(listOf("flash"), models)
        val routed = PhoneProvider.OPENROUTER.collectModels(fake) {
            """{"data":[{"id":"a/pro","supported_endpoints":["/v1/chat/completions"]},{"id":"a/b","supported_endpoints":["/v1/responses"]},{"id":"a/c","architecture":{"output_modalities":["audio"]}}]}"""
        }
        assertEquals(listOf("a/pro"), routed)
    }

    @Test
    fun malformedCatalogDoesNotReplaceTheLastGoodList() = kotlinx.coroutines.runBlocking<Unit> {
        for (row in listOf("""{"id":null}""", """{"id":4}""", """{"name":"not-an-id"}""", """{"id":""}""")) {
            assertFailsWith<IllegalArgumentException> {
                PhoneProvider.OPENAI.collectModels(fake) { """{"data":[{"id":"good"},$row]}""" }
            }
        }
    }

    @Test
    fun onlyModelErrorsTriggerAnotherGetAndNeverRetryThePost() {
        val api = PhoneProvider.OPENAI
        for (code in listOf(400, 403, 404, 410, 422)) {
            assertFailsWith<PhoneProvider.RefreshModels> { api.checkResponse("POST", code) }
        }
        assertFailsWith<PhoneProvider.Rejected> { api.checkResponse("POST", 401) }
        assertFailsWith<PhoneProvider.Rejected> { api.checkResponse("GET", 403) }
        api.checkResponse("GET", 404)
    }

    @Test
    fun malformedMetadataAndInvalidIDsFailDiscovery() = kotlinx.coroutines.runBlocking<Unit> {
        for (row in listOf("""{"id":"bad id"}""", """{"id":"new-chat","supported_endpoints":"responses"}""")) {
            assertFailsWith<IllegalArgumentException> {
                PhoneProvider.OPENAI.collectModels(fake) { """{"data":[$row]}""" }
            }
        }
    }

    @Test
    fun invalidFieldsNeverCommitTheReplyOrAPartialCatalog() = kotlinx.coroutines.runBlocking<Unit> {
        for (field in listOf("null","41")) {
            assertFails { PhoneProvider.MISTRAL.decodeAnswer("""{"choices":[{"message":{"content":[{"type":"text","text":$field}]},"finish_reason":"stop"}]}""", fake) }
            assertFails { PhoneProvider.CLAUDE.decodeAnswer("""{"content":[{"type":"text","text":$field}],"stop_reason":"end_turn"}""", fake) }
            assertFails { PhoneProvider.OPENAI.decodeAnswer("""{"choices":[{"message":{"content":$field},"finish_reason":"stop"}]}""", fake) }
        }
        for (json in listOf("""{"data":[{"id":"a"}],"has_more":1}""", """{"data":[{"id":"a","capabilities":"no-chat"}]}""")) {
            assertFails { PhoneProvider.OPENAI.collectModels(fake) { json } }
        }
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
