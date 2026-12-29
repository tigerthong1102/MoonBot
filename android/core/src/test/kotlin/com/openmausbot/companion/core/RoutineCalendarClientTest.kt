package com.openmausbot.companion.core

import java.util.concurrent.TimeUnit
import kotlin.test.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer

class RoutineCalendarClientTest {
    private val range = RoutineCalendarRange(1000,10_000)
    private val body = """{"routines":[{"id":"a","name":"Brief","enabled":true,"nextRunAt":3000}],"runs":[{"id":"outside","routineId":"a","routineName":"Outside","scheduledFor":10000,"status":"completed","manual":false}]}"""
    private fun json(body: String, code: Int = 200) = MockResponse().setResponseCode(code).setHeader("Content-Type","application/json").setBody(body)
    @Test fun exactRangeReadAndNoFallback() = runBlocking<Unit> {
        MockWebServer().use { server ->
            server.start(); val connection = assertNotNull(Connection.parse(server.url("/").toString()))
            val client = CompanionClient(connection,"fixture")
            server.enqueue(json(body)); assertEquals(listOf("Brief"),client.routineCalendar(range).entries.map { it.title })
            val request = assertNotNull(server.takeRequest(1,TimeUnit.SECONDS)); assertEquals("GET",request.method)
            assertEquals("/api/routines?from=1000&to=9999",request.path); assertEquals("Bearer fixture",request.getHeader("Authorization"))
            server.enqueue(json("{}",403)); assertFailsWith<APIError> { client.routineCalendar(range) }; assertEquals(2,server.requestCount)
        }
    }
    @Test fun deniedCredentialStandaloneAndChangedIdentityScopeDoNotRead() = runBlocking<Unit> {
        MockWebServer().use { server ->
            server.start(); val connection = assertNotNull(Connection.parse(server.url("/").toString()))
            for (token in listOf(""," ","sb_mobile_fixture")) assertFailsWith<APIError> { CompanionClient(connection,token).routineCalendar(range) }
            val mobile=connection.copy(serverEnvironmentId="startupbot-mobile:https://fixture.invalid")
            assertFailsWith<APIError> { CompanionClient(mobile,"fixture").routineCalendar(range) }; assertEquals(0,server.requestCount)
            val paired=connection.copy(serverEnvironmentId="fixture-env",serverScopes=listOf("client"))
            server.enqueue(json("""{"environmentId":"fixture-env","label":"Fixture"}"""))
            assertFailsWith<CancellationException> { CompanionClient(paired,"fixture").routineCalendar(range) { throw CancellationException("stale") } }
            val request=assertNotNull(server.takeRequest(1,TimeUnit.SECONDS)); assertEquals("/.well-known/openmausbot/environment",request.path)
            assertNull(request.getHeader("Authorization")); assertEquals(1,server.requestCount)
        }
    }
}
