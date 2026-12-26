package com.openmausbot.companion.core
import kotlinx.serialization.json.*
import kotlin.test.*
class PageReviewHintTest {
    @Test fun currentStaticHintOnlyAndNoCachedGrant(){
        val doc="a".repeat(64);val base=buildJsonObject{put("v",1);put("source","html");put("doc",doc);put("rev",2);put("bytes",40)}
        fun hint(x:JsonElement)=CompanionJson.decodeFromJsonElement(PageReviewHint.serializer(),x)
        val v=hint(base);assertEquals(doc,v.doc);assertNull(hint(CompanionJson.encodeToJsonElement(PageReviewHint.serializer(),v)).doc)
        for((k,x) in mapOf("source" to JsonPrimitive("mcp"),"format" to JsonPrimitive("jsx"),"bytes" to JsonPrimitive(1048577),"live" to JsonPrimitive(true),"doc" to JsonPrimitive("bad")))assertNull(hint(JsonObject(base+mapOf(k to x))).doc)
    }

    @Test fun privateReceiptIsNotAReview(){
        for(s in listOf("published","uncertain","reviewed","executing")){
            val r=MobilePageReviewReceipt(java.util.UUID.randomUUID().toString(),2,"owner",s,System.currentTimeMillis()+60000L)
            assertEquals(s!="reviewed",r.valid(true));assertEquals(s=="reviewed",r.isValid);assertFalse(r.copy(visibility="public").valid(true))
        }
    }
    private val doc = "a".repeat(64)
    private val source = PageReviewSource("mac", 1, 1, "bot", "thread", "message", PageReviewHint(doc, 2), false)
    private val candidate = PageReviewCandidate(2, doc, "Fixture")

    @Test fun remountAndLostPostUseOriginalKeyAndReadOnlyStatus() {
        val requests = PageReviewRequests()
        val send = PageReviewAction.Submit(candidate, "public")
        val first = assertNotNull(requests.begin(source, send))
        assertNull(requests.begin(source, send))
        requests.finish(source, first, null)
        assertTrue(requests.state.value[source]?.failed == true)
        assertNull(requests.begin(source, PageReviewAction.Check("unknown")))
        assertNull(requests.begin(source, send.copy(visibility = "owner")))
        for (other in listOf(source.copy(connectionId = "other"), source.copy(epoch = 2), source.copy(stream = 2),
            source.copy(botId = "other"), source.copy(thread = "other"), source.copy(message = "other"),
            source.copy(hint = source.hint.copy(rev = 3)), source.copy(publishing = true))) {
            assertNull(requests.state.value[other])
        }
        // The recomposed row reconstructs the exact source, without keeping the old view.
        val retry = assertNotNull(requests.begin(source.copy(), send))
        assertEquals(first.requestId, retry.requestId)
        val receipt = MobilePageReviewReceipt(java.util.UUID.randomUUID().toString(), 2, "public", "pending",
            System.currentTimeMillis() + 60_000L)
        requests.finish(source, retry, receipt)
        assertEquals(receipt, requests.state.value[source.copy()]?.receipt)
        assertNull(requests.begin(source, send))
        assertNull(requests.begin(source, PageReviewAction.Check(java.util.UUID.randomUUID().toString())))
        val read = PageReviewAction.Check(receipt.id)
        val check = assertNotNull(requests.begin(source, read))
        requests.finish(source, check, receipt.copy(id = java.util.UUID.randomUUID().toString(), state = "reviewed"))
        assertEquals(receipt, requests.state.value[source]?.receipt)
        assertTrue(requests.state.value[source]?.failed == true)
        val next = assertNotNull(requests.begin(source, read))
        requests.finish(source, next, receipt.copy(state = "reviewed"))
        assertEquals("reviewed", requests.state.value[source]?.receipt?.state)
    }

    @Test fun privateRequestsPinManifestAndLateCompletionCannotRestoreClearedState() {
        val target = source.copy(publishing = true)
        val requests = PageReviewRequests()
        val send = PageReviewAction.Submit(candidate.copy(manifest = doc), "owner")
        assertNull(requests.begin(target, send.copy(visibility = "public")))
        val first = assertNotNull(requests.begin(target, send))
        requests.finish(target, first, null)
        assertNull(requests.begin(target, send.copy(page = candidate.copy(manifest = "b".repeat(64)))))
        val retry = assertNotNull(requests.begin(target, send))
        assertEquals(first.requestId, retry.requestId)
        requests.clear()
        val receipt = MobilePageReviewReceipt(java.util.UUID.randomUUID().toString(), 2, "owner", "published",
            System.currentTimeMillis() + 60_000L)
        requests.finish(target, retry, receipt)
        assertTrue(requests.state.value.isEmpty())
    }

    @Test fun onlyMatchingServerExpiryAllowsExplicitReplacement() {
        for (publishing in listOf(false, true)) {
            val target = source.copy(publishing = publishing)
            val page = candidate.copy(manifest = if (publishing) doc else null)
            val id = java.util.UUID.randomUUID().toString()
            val receipt = MobilePageReviewReceipt(id, 2, "owner", "pending", 1L)
            val send = PageReviewAction.Submit(page, "owner")
            val fresh = page.copy(title = "Fresh", manifest = if (publishing) "b".repeat(64) else null)
            val replace = PageReviewAction.Submit(fresh, if (publishing) "owner" else "public", id)
            val read = PageReviewAction.Check(id)
            val closed = listOf("declined", "revoked", "stale") +
                if (publishing) listOf("published", "uncertain", "failed") else listOf("reviewed")
            for (state in closed + "expired") {
                val requests = PageReviewRequests()
                val first = assertNotNull(requests.begin(target, send))
                assertNull(requests.begin(target, replace))
                requests.finish(target, first, null)
                assertNull(requests.begin(target, replace), "Unknown delivery cannot start a new request")
                val retry = assertNotNull(requests.begin(target, send))
                requests.finish(target, retry, receipt)
                assertNull(requests.begin(target, replace), "Local time cannot expire a pending receipt")
                val wrong = assertNotNull(requests.begin(target, read))
                requests.finish(target, wrong, receipt.copy(state = "expired", id = java.util.UUID.randomUUID().toString()))
                assertNull(requests.begin(target, replace))
                val check = assertNotNull(requests.begin(target, read))
                requests.finish(target, check, receipt.copy(state = state))
                assertNull(requests.begin(target, read))
                assertNull(requests.begin(target, send))
                if (state != "expired") {
                    assertNull(requests.begin(target, replace))
                    continue
                }
                assertTrue(requests.canRenew(target, id))
                assertNull(requests.begin(target, replace.copy(replacingExpired = java.util.UUID.randomUUID().toString())))
                val next = assertNotNull(requests.begin(target, replace))
                assertNotEquals(first.requestId, next.requestId)
                assertEquals(fresh.manifest, next.manifest)
                assertNull(requests.begin(target, replace))
                requests.finish(target, check, receipt.copy(state = "expired"))
                assertEquals(next, requests.state.value[target])
            }
        }
    }
}
