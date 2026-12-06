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
