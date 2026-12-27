package com.openmausbot.companion.core

import java.util.concurrent.TimeUnit
import kotlin.test.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer

class ProviderDiagnosticsClientTest {
    private val body = """{"version":1,"cachedAt":1000000,"truncated":false,"providers":[{"provider":"Claude","ordinal":1,"healthState":"available","healthAt":999000,"usageState":"recorded","usageAt":999000,"windows":[{"window":"5-hour","usedPercent":27,"resetsAt":2000000}]}]}"""
    private fun json(body: String, code: Int = 200) = MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(body)
    @Test fun boundedProjectionAndNoFallbackOnOldHost() = runBlocking<Unit> {
        MockWebServer().use { server ->
            server.start(); val connection = assertNotNull(Connection.parse(server.url("/").toString())); val client = CompanionClient(connection, "fixture")
            server.enqueue(json(body)); assertEquals(27.0, client.providerDiagnostics().providers.single().windows.single().usedPercent)
            server.enqueue(json("{}", 404)); assertFailsWith<APIError> { client.providerDiagnostics() }
            for (malformed in listOf(body.replace("Claude", "private.example.invalid"), body.replace("\"usedPercent\":27", "\"usedPercent\":127"), body.replace("\"version\":1", "\"version\":2"), body.replace("\"cachedAt\":1000000", "\"cachedAt\":1e200"))) {
                server.enqueue(json(malformed)); assertFailsWith<APIError> { client.providerDiagnostics() }
            }
            assertEquals(6, server.requestCount)
            assertTrue(List(6) { assertNotNull(server.takeRequest(1, TimeUnit.SECONDS)) }.all { it.path == "/api/provider-diagnostics" && it.method == "GET" })
        }
    }
    @Test fun memberStandaloneAndChangedScopeFailClosed() = runBlocking<Unit> {
        MockWebServer().use { server ->
            server.start(); val connection = assertNotNull(Connection.parse(server.url("/").toString()))
            val denied = connection.copy(serverEnvironmentId = "fixture-env", serverScopes = listOf("client"))
            assertFailsWith<APIError> { CompanionClient(denied, "fixture").providerDiagnostics() }
            val standalone = connection.copy(serverEnvironmentId = "startupbot-mobile:https://fixture.invalid", serverScopes = listOf("admin"))
            assertFailsWith<APIError> { CompanionClient(standalone, "fixture").providerDiagnostics() }
            for (deniedToken in listOf("", " ", "sb_mobile_fixture")) assertFailsWith<APIError> { CompanionClient(connection, deniedToken).providerDiagnostics() }
            assertEquals(0, server.requestCount)
            val admin = connection.copy(serverEnvironmentId = "fixture-env", serverScopes = listOf("admin"))
            server.enqueue(json("""{"environmentId":"fixture-env","label":"Fixture"}"""))
            assertFailsWith<CancellationException> { CompanionClient(admin, "fixture").providerDiagnostics { throw CancellationException("stale") } }
            val request = assertNotNull(server.takeRequest(1, TimeUnit.SECONDS)); assertEquals("/.well-known/openmausbot/environment", request.path)
            assertNull(request.getHeader("Authorization")); assertEquals(1, server.requestCount)
        }
    }
}
