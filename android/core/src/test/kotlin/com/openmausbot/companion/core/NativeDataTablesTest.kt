// Modified for StartupBot.
package com.openmausbot.companion.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlin.test.assertFailsWith
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer

class NativeDataTablesTest {
    private val ref = "a".repeat(43)
    private val table = """{"ref":"$ref","name":"Báo cáo","columns":[{"name":"total","type":"decimal"}],"partialColumns":false}"""
    @Test fun exactScopedRequestsAndNoHostedFallback() = runBlocking {
        val server = MockWebServer(); server.start()
        try {
            val connection = requireNotNull(Connection.parse(server.url("/").toString())).copy(companionDeviceId = "fixture-device").forNewPairing()
            val client = CompanionClient(connection,"paired-token")
            server.enqueue(MockResponse().setHeader("Content-Type","application/json").setBody("""{"botId":"bot-a","tables":[$table],"limited":false}"""))
            val selected = client.nativeDataSummary("bot-a").tables.single()
            assertEquals("Báo cáo", selected.name)
            server.enqueue(MockResponse().setHeader("Content-Type","application/json").setBody("""{"botId":"bot-a","table":$table,"rows":[[{"text":"9007199254740993.001","omitted":false}]],"moreRows":false}"""))
            assertEquals("9007199254740993.001",client.nativeDataPreview("bot-a",selected).rows.single().single().text)
            val list = server.takeRequest(); val preview = server.takeRequest()
            assertEquals("GET",list.method); assertEquals("/api/bots/bot-a/data-summary",list.path)
            assertEquals("POST",preview.method); assertEquals("/api/bots/bot-a/data-preview",preview.path)
            assertEquals("""{"ref":"$ref"}""",preview.body.readUtf8())
            assertEquals("Bearer paired-token",preview.getHeader("Authorization"))
            assertEquals("no-cache, no-store",preview.getHeader("Cache-Control"))
            val hosted = connection.copy(serverEnvironmentId = "cloud:workspace", serverScopes = listOf("admin"))
            assertFalse(mayReadNativeData(hosted))
            assertFailsWith<APIError.Transport> { CompanionClient(hosted,"paired-token").nativeDataSummary("bot-a") }
            assertFailsWith<APIError.Transport> { client.nativeDataSummary("../bot-b") }
            assertEquals(2,server.requestCount)
        } finally { server.shutdown() }
    }
    @Test fun strictMetadataAndCellValidation() {
        val summary = CompanionJson.decodeFromString<NativeDataSummary>("""{"botId":"bot-b","tables":[$table],"limited":false}""")
        assertFalse(summary.valid("bot-a")); assertTrue(summary.tables.single().valid())
        val invalid = CompanionJson.decodeFromString<NativeDataPreview>("""{"botId":"bot-a","table":$table,"rows":[[{"text":"secret","omitted":true}]],"moreRows":false}""")
        assertFalse(invalid.valid("bot-a",summary.tables.single()))
        assertFalse(NativeDataPolicy.name("table/path")); assertFalse(NativeDataPolicy.tableRef(ref+"\n")); assertTrue(NativeDataPolicy.name("Báo cáo"))
        assertTrue(NativeDataPolicy.cell("🌱".repeat(96))); assertFalse(NativeDataPolicy.cell("🌱".repeat(97)))
    }
}
