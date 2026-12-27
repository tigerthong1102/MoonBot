package com.openmausbot.companion.core

import java.util.concurrent.TimeUnit
import kotlin.test.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.decodeFromString
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer

class RoutineReceiptClientTest {
    private val shown = """{"id":"run-1","routineId":"routine-1","routineName":"Brief","botId":"bot-1","runOn":"maus","scheduledFor":1,"status":"running","manual":true,"createdAt":1}"""
    private fun json(body: String) = MockResponse().setHeader("Content-Type", "application/json").setBody(body)
    @Test fun exactPerRunActionsAcknowledgeAndRejectIneligibleInput() = runBlocking<Unit> {
        MockWebServer().use { server ->
            server.start()
            val connection = assertNotNull(Connection.parse(server.url("/").toString()))
            val client = CompanionClient(connection, "fixture")
            server.enqueue(json("""{"run":${shown.replace("\"running\"", "\"cancelled\"")}}"""))
            assertEquals("cancelled", client.changeRoutineRun("run-1", RoutineRunAction.CANCEL).status)
            val seen = shown.replace("\"running\"", "\"failed\"").replace("\"createdAt\":1", "\"createdAt\":1,\"seenAt\":2")
            server.enqueue(json("""{"run":$seen}"""))
            assertEquals(2.0, client.changeRoutineRun("run-1", RoutineRunAction.SEEN).seenAt)
            val requests = List(2) { assertNotNull(server.takeRequest(2, TimeUnit.SECONDS)) }
            assertEquals(listOf("/api/routine-runs/run-1/cancel", "/api/routine-runs/run-1/seen"), requests.map { it.path })
            assertTrue(requests.all { it.method == "POST" && it.getHeader("Authorization") == "Bearer fixture" })
            server.enqueue(json("""{"run":$shown}"""))
            assertFailsWith<APIError> { client.changeRoutineRun("run-1", RoutineRunAction.CANCEL) }
            for (id in listOf("../run", "run/1", "run?x", "")) assertFailsWith<APIError> { client.changeRoutineRun(id, RoutineRunAction.CANCEL) }
            val standalone = CompanionClient(connection.copy(serverEnvironmentId = "startupbot-mobile:https://fixture.invalid"), "fixture")
            assertFailsWith<APIError> { standalone.changeRoutineRun("run-1", RoutineRunAction.CANCEL) }
            for (deniedToken in listOf("", " ", "sb_mobile_fixture")) assertFailsWith<APIError> { CompanionClient(connection, deniedToken).changeRoutineRun("run-1", RoutineRunAction.CANCEL) }
            assertEquals(3, server.requestCount)
        }
    }
    @Test fun rechecksScopeAfterIdentityProbe() = runBlocking<Unit> {
        MockWebServer().use { server ->
            server.start()
            val connection = assertNotNull(Connection.parse(server.url("/").toString())).copy(serverEnvironmentId = "fixture-env")
            server.enqueue(json("""{"environmentId":"fixture-env","label":"Fixture"}"""))
            assertFailsWith<CancellationException> { CompanionClient(connection, "fixture").changeRoutineRun("run-1", RoutineRunAction.CANCEL) { throw CancellationException("stale") } }
            val request = assertNotNull(server.takeRequest(2, TimeUnit.SECONDS))
            assertEquals("/.well-known/openmausbot/environment", request.path)
            assertNull(request.getHeader("Authorization")); assertEquals(1, server.requestCount)
        }
    }
    @Test fun eligibilityAndStableReceiptIdentity() {
        val run = CompanionJson.decodeFromString<RoutineRun>(shown)
        for (status in listOf("queued", "running", "waiting", "completed", "cancelled", "failed", "missed", "unknown")) {
            val changed = run.copy(status = status)
            assertEquals(status in listOf("queued", "running", "waiting"), RoutineRunAction.CANCEL.permits(changed))
            assertEquals(status in listOf("failed", "missed"), RoutineRunAction.SEEN.permits(changed))
            assertFalse(RoutineRunAction.SEEN.permits(changed.copy(seenAt = 2.0))); assertTrue(run.sameReceipt(changed))
        }
        assertFalse(run.sameReceipt(run.copy(createdAt = 5.0))); assertFalse(run.sameReceipt(run.copy(botId = "other")))
    }
}
