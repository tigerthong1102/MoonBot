package com.openmausbot.companion.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer

class AiTwinClientTest {
    @Test fun desktopRequestsExcludePrivateMemory() {
        for (prompt in listOf("Mở Excel", "Nhờ mở Excel", "Mở ứng dụng quản lý kho", "Please launch the app Acme Books", "Mở Microsoft Word", "Open /Users/me/Documents/report.pdf", "Mở tệp doanh-thu.xlsx", "Nhờ bạn mở MISA", "Hãy đối chiếu sổ sách trong MISA", "Nhập hóa đơn vào MISA", "Please open the file on my computer", "Update the totals in Excel", "Please take a screenshot of my desktop", "Find the invoice in my Downloads folder", "Install the software on my cloud PC", "Could you launch Google Chrome?", "Run npm test in my terminal", "Move the report from my laptop to my desktop", "Would you please open Word", "Would you run a word count on my computer",
            "/search flowers", "Tìm kiếm trên mạng hoa lan", "Please search the web for orchids")) {
            assertEquals(false,ChatMemory.allowed(prompt),prompt)
        }
        for (prompt in listOf("Hướng dẫn tôi mở MISA", "Nhờ bạn hướng dẫn tôi mở Excel", "Viết công thức Excel tính thuế", "Mở rộng bài viết về ứng dụng quản lý kho", "Explain how to open Microsoft Word", "Explain how QuickBooks works", "Run a word count on the following paragraph", "Run word count on this text", "How do I install Excel on my cloud PC?", "Please explain how to take a screenshot of my desktop", "Write a script to rename files on my laptop", "Compare cloud PCs with laptops", "Dịch tài liệu này sang tiếng Anh", "Lập kế hoạch chiến dịch")) {
            assertEquals(true,ChatMemory.allowed(prompt),prompt)
        }
    }

    @Test
    fun deviceDraftWaitsForGenerationAndChecksConsentBeforeDispatch() = runBlocking {
        val origin = "https://mobile.example.invalid"
        val connection = requireNotNull(Connection.parse(origin)).copy(
            id = "mobile-" + "a".repeat(64), serverEnvironmentId = "startupbot-mobile:$origin",
        )
        val drafts = mutableListOf<Pair<Int, String>>()
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val response = when (request.url.encodedPath) {
                "/.well-known/openmausbot/environment" -> """{"environmentId":"startupbot-mobile:$origin","label":"Fixture"}"""
                "/api/device-twin/preview" -> {
                    val buffer = Buffer()
                    requireNotNull(request.body).writeTo(buffer)
                    drafts += chain.readTimeoutMillis() to buffer.readUtf8()
                    """{"draft":"A private response"}"""
                }
                else -> throw AssertionError("Unexpected path")
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body(response.toResponseBody("application/json".toMediaType())).build()
        }.build()
        val client = CompanionClient(connection,"sb_mobile_fixture",http)
        val skill = DeviceSource("twin","SKILL.md","skill","Use a warm greeting")
        val id = java.util.UUID.randomUUID().toString()
        assertFailsWith<IllegalStateException> {
            client.deviceTwinDraft(id,"Hello",listOf(skill)) { error("Consent revoked") }
        }
        assertFailsWith<IllegalStateException> {
            client.send("Hello", MessageDestination.Bot("bot", "thread"), id, {
                error("Sharing revoked after environment check")
            }, listOf(skill.copy(scope = "personal")))
        }
        assertEquals(0, drafts.size)
        assertEquals("A private response", client.deviceTwinDraft(id,"Hello",listOf(skill)) {})
        val (timeout, body) = drafts.single()
        assertEquals(120_000, timeout)
        val json = CompanionJson.parseToJsonElement(body).jsonObject
        assertEquals(JsonPrimitive("one-managed-twin-draft"), json["consent"])
        assertEquals(JsonPrimitive(connection.id), json["connection"])
        assertEquals(CompanionJson.parseToJsonElement("""[{"scope":"twin","kind":"skill","name":"SKILL.md","text":"Use a warm greeting"}]"""),
            json["localMemory"])
    }

    @Test
    fun twinUsesAKnownProtectedRouteAndLeavesEnoughTimeForDrafting() = runBlocking {
        val hosted = requireNotNull(CompanionEndpoint.create("https://paired.example", CompanionEndpointKind.HOSTED, 50))
        val lan = requireNotNull(CompanionEndpoint.direct("192.168.1.4", 8810, priority = 0))
        var lookupError = "twin_source_verifying"
        val requests = mutableListOf<Pair<String, Int>>()
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            assertEquals("https", request.url.scheme)
            assertEquals("paired.example", request.url.host)
            assertEquals("Bearer paired-token", request.header("Authorization"))
            requests += request.url.encodedPath to chain.readTimeoutMillis()
            val body = request.body
            val response = if (body == null) {
                """{"twin":{"id":"twin-1","name":"Owner","revision":2,"paused":false},"preview":{"key":"provider","name":"Fixture","model":"test"}}"""
            } else {
                val buffer = Buffer()
                body.writeTo(buffer)
                val json = CompanionJson.parseToJsonElement(buffer.readUtf8()).jsonObject
                assertEquals(JsonPrimitive(2), json["revision"])
                assertEquals(JsonPrimitive("provider"), json["key"])
                assertEquals(JsonPrimitive(true), json["useProvider"])
                assertEquals(JsonPrimitive(true).takeIf { request.url.encodedPath.endsWith("/preview") }, json["useMemory"])
                if (request.url.encodedPath.endsWith("/lookup")) """{"error":"$lookupError","verification":"scanning"}"""
                else """{"draft":"A private response"}"""
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(if (request.url.encodedPath.endsWith("/lookup")) 409 else 200).message("OK")
                .body(response.toResponseBody("application/json".toMediaType())).build()
        }.build()
        val connection = Connection(name = "Desktop", host = lan.host, port = lan.port, activeEndpoint = lan, endpoints = listOf(lan, hosted))
        val client = CompanionClient(connection, "paired-token", http)
        val status = client.aiTwin()
        val profile = requireNotNull(status.twin)
        val provider = requireNotNull(status.preview)
        assertEquals("scanning", client.askAiTwin(profile, "Can I learn?", AiTwinAction.Semantic, provider).verification)
        client.askAiTwin(profile, "Can I learn?", AiTwinAction.Draft, provider)
        assertEquals(listOf("/api/ai-twin" to 130_000, "/api/ai-twin/lookup" to 200_000, "/api/ai-twin/preview" to 200_000), requests)
        lookupError = "twin_revision_changed"
        val failure = assertFailsWith<APIError.Status> { client.askAiTwin(profile, "Can I learn?", AiTwinAction.Semantic, provider) }
        assertEquals(409, failure.code)
    }

    @Test
    fun plaintextLanDoesNotReceiveStatusOrQuestion() = runBlocking {
        var requests = 0
        val http = OkHttpClient.Builder().addInterceptor {
            requests += 1
            error("AI Twin tried to send a plaintext request")
        }.build()
        val connection = Connection(name = "LAN", host = "192.168.1.4", port = 8810)
        val client = CompanionClient(connection, "paired-token", http)
        assertFailsWith<APIError.Transport> { client.aiTwin() }
        assertFailsWith<APIError.Transport> { client.askAiTwin(AiTwinProfile("id", "Name", 1, false), "Private", AiTwinAction.Exact, null) }
        assertEquals(0, requests)
    }
}
