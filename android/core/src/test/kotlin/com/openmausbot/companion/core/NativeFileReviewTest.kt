// Modified for StartupBot.
package com.openmausbot.companion.core

import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFails
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class NativeFileReviewTest {
    private val source = "prefix\r\nTiếng Việt 🌍\r\nLast"
    private val target = requireNotNull(NativeFileReviewTarget.create("bot-a", "thread-a", "source-a", "/workspace/article.md"))
    private val snapshot = requireNotNull(NativeFileReviewSnapshot.create(target, source.toByteArray(), "article.md", "text/markdown"))
    private val review = requireNotNull(snapshot.stage(8, 21, "Sửa lại ✓", "0123456789abcdef"))

    @Test fun exactSnapshotSharedHashAndReopenIdentity() {
        assertEquals("nfc1_0123456789abcdef_CvD6FWnKw-XilQV3Xbg7U9fB_q4a-O2g3-F1X9mManI", review.sendId)
        assertEquals("Tiếng Việt 🌍", review.quote)
        assertEquals("prefix\r\n", review.before)
        assertEquals("\r\nLast", review.after)
        assertEquals(2, review.startLine)
        assertEquals(2, review.endLine)
        assertNull(snapshot.stage(8, 20, "split"))
        assertNull(snapshot.stage(8, 21, " "))
        assertNull(NativeFileReviewSnapshot.create(target, byteArrayOf(0xff.toByte(), 0xfe.toByte()), "article.md", "text/markdown"))
        assertNull(NativeFileReviewSnapshot.create(target, byteArrayOf(0xef.toByte(), 0xbb.toByte(), 0xbf.toByte()) + source.toByteArray(), "article.md", "text/markdown"))
        assertNull(NativeFileReviewSnapshot.create(target, source.toByteArray(), "article.pdf", "text/markdown"))
        assertEquals(review, assertNotNull(snapshot.stage(8, 21, "Sửa lại ✓", "1234567890abcdef")).reusingSendId(review.sendId))
        assertNull(assertNotNull(snapshot.stage(8, 21, "Different")).reusingSendId(review.sendId))
    }

    @Test fun strictReceiptsAndExactTransport() = runBlocking {
        MockWebServer().use { server ->
            server.start()
            val client = CompanionClient(requireNotNull(Connection.parse(server.url("/").toString())), "paired-token")
            fun json(value: String) = MockResponse().setResponseCode(202).setHeader("Content-Type", "application/json").setBody(value)
            for (bad in listOf("""{"ok":true}""", """{"ok":true,"threadId":"other","queued":true,"queueId":"q1"}""",
                """{"ok":true,"threadId":"thread-a","transferred":true,"queueId":"q1"}""",
                """{"ok":true,"threadId":"thread-a","queued":true,"queueId":"../q1"}""")) {
                server.enqueue(json(bad))
                assertFails { client.sendFileReview(review) }
                assertEquals("/api/bots/bot-a/messages/file-comment", server.takeRequest().path)
            }
            server.enqueue(json("""{"ok":true,"threadId":"thread-a","queued":true,"queueId":"q1"}"""))
            assertEquals(SendReceipt.Queued("q1", "thread-a"), client.sendFileReview(review))
            val request = server.takeRequest()
            assertEquals("Bearer paired-token", request.getHeader("Authorization"))
            assertTrue(request.body.readUtf8().contains(review.sendId))
            val ack = """{"ok":true,"threadId":"thread-a","message":{"id":"m1","role":"user","kind":"text","at":1,"text":"","sendId":"${review.sendId}","pointed":[{"appId":"","label":"Review"}]}}"""
            server.enqueue(json(ack))
            assertEquals(SendReceipt.Sent("thread-a", false), client.sendFileReview(review))
            server.takeRequest()
            server.enqueue(json(ack.replace(review.sendId, "other")))
            assertFails { client.sendFileReview(review) }
            server.takeRequest()
        }
    }

    @Test fun reviewNeverFollowsRedirectOrRetriesTransport() = runBlocking {
        MockWebServer().use { server ->
            MockWebServer().use { redirect ->
                server.start(); redirect.start()
                val client = CompanionClient(requireNotNull(Connection.parse(server.url("/").toString())), "paired-token")
                server.enqueue(MockResponse().setResponseCode(307).setHeader("Location", redirect.url("/receive")))
                redirect.enqueue(MockResponse().setResponseCode(200))
                assertFails { client.sendFileReview(review) }
                assertEquals(0, redirect.requestCount)
                server.takeRequest()
                server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AT_START))
                val count = server.requestCount
                assertFails { client.sendFileReview(review) }
                assertTrue(server.requestCount - count <= 1)
            }
        }
    }
}
