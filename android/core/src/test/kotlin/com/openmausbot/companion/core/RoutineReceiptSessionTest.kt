package com.openmausbot.companion.core

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flow
import kotlinx.serialization.decodeFromString
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest

class RoutineReceiptSessionTest {
    private val receipt = """{"id":"run-1","routineId":"routine-1","routineName":"Brief","botId":"bot-1","runOn":"maus","scheduledFor":1,"status":"running","manual":true,"createdAt":1}"""
    private val environment = """{"environmentId":"fixture-env","label":"Fixture"}"""
    @Test fun disconnectDuringFinalProbeNeverDispatchesMutation() = runBlocking<Unit> {
        MockWebServer().use { server ->
            val probes = AtomicInteger(); val finalProbe = CompletableDeferred<Unit>(); val release = CountDownLatch(1)
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse = when (request.path) {
                    "/.well-known/openmausbot/environment" -> {
                        if (probes.incrementAndGet() == 3) { finalProbe.complete(Unit); release.await(5, TimeUnit.SECONDS) }
                        json(environment)
                    }
                    "/api/routines" -> json("""{"routines":[],"runs":[$receipt]}""")
                    else -> json("{}", 500)
                }
            }
            server.start()
            val connection = assertNotNull(Connection.parse(server.url("/").toString())).copy(serverEnvironmentId = "fixture-env")
            val owner = CoroutineScope(SupervisorJob() + Dispatchers.Default)
            val session = Session(owner, Store(connection), Tokens(), InMemoryOnboardingStore(), { "Fixture phone" },
                eventsFn = { _, _, _ -> flow { emit(StreamFrame(Frame.Hello("fixture:1", false), 1)); awaitCancellation() } },
                hydrateFn = { _, _ -> Fleet(emptyList(), emptyList()) }, instancesFn = { emptyList() })
            try {
                session.awaitRestored(); session.connect(); withTimeout(5_000) { session.routineRunStreamEpoch.first { it != null } }
                val shown = assertNotNull(session.routineRunScope())
                val pending = async(Dispatchers.Default) { session.changeRoutineRun(CompanionJson.decodeFromString(receipt), RoutineRunAction.CANCEL, shown) }
                try {
                    withTimeout(5_000) { finalProbe.await() }; session.disconnect(); assertNull(session.routineRunScope()); release.countDown()
                    withTimeout(5_000) { assertFailsWith<CancellationException> { pending.await() } }
                    val requests = List(4) { assertNotNull(server.takeRequest(1, TimeUnit.SECONDS)) }
                    assertEquals(4, server.requestCount); assertTrue(requests.all { it.method == "GET" })
                    assertEquals(listOf("/.well-known/openmausbot/environment", "/.well-known/openmausbot/environment", "/api/routines", "/.well-known/openmausbot/environment"), requests.map { it.path })
                } finally { release.countDown(); pending.cancelAndJoin() }
            } finally { session.disconnect(); owner.cancel() }
        }
    }
    @Test fun delayedUnauthorizedFromOldGreetingCannotInvalidateNewLiveStream() = runBlocking<Unit> {
        MockWebServer().use { server ->
            val entered = CompletableDeferred<Unit>(); val release = CountDownLatch(1)
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    if (request.path != "/api/routines") return json("{}", 500)
                    entered.complete(Unit); release.await(5, TimeUnit.SECONDS)
                    return json("""{"error":"fixture stale authorization"}""", 401)
                }
            }
            server.start(); val connection = assertNotNull(Connection.parse(server.url("/").toString()))
            val owner = CoroutineScope(SupervisorJob() + Dispatchers.Default)
            val session = Session(owner, Store(connection), Tokens(), InMemoryOnboardingStore(), { "Fixture phone" },
                eventsFn = { _, _, _ -> flow { emit(StreamFrame(Frame.Hello("fixture:1", false), 1)); awaitCancellation() } },
                hydrateFn = { _, _ -> Fleet(emptyList(), emptyList()) }, instancesFn = { emptyList() }, metadataFn = { throw APIError.Status(404) })
            try {
                session.awaitRestored(); session.connect(); withTimeout(5_000) { session.routineRunStreamEpoch.first { it != null } }
                val shown = assertNotNull(session.routineRunScope())
                val pending = async(Dispatchers.Default) { session.changeRoutineRun(CompanionJson.decodeFromString(receipt), RoutineRunAction.CANCEL, shown) }
                try {
                    withTimeout(5_000) { entered.await() }
                    session.disconnect(); session.connect()
                    withTimeout(5_000) { session.routineRunStreamEpoch.first { it != null && it != shown.streamEpoch } }
                    val renewed = assertNotNull(session.routineRunScope())
                    assertEquals(shown.connectionId, renewed.connectionId); assertEquals(shown.clientEpoch, renewed.clientEpoch); assertNotEquals(shown.streamEpoch, renewed.streamEpoch)
                    release.countDown(); assertNull(withTimeout(5_000) { pending.await() })
                    assertEquals(Session.Status.Live, session.status.value); assertEquals(renewed, session.routineRunScope()); assertNull(session.actionError)
                    assertEquals(1, server.requestCount)
                } finally { release.countDown(); pending.cancelAndJoin() }
            } finally { session.disconnect(); owner.cancel() }
        }
    }
    private class Store(private val connection: Connection) : ConnectionStore {
        override suspend fun load() = connection
        override suspend fun save(connection: Connection) = Unit
        override suspend fun clear() = Unit
    }
    private class Tokens : TokenStore {
        override suspend fun read(connectionId: String) = TokenStore.ReadResult.Found("fixture-token")
        override suspend fun save(connectionId: String, token: String) = Unit
        override suspend fun remove(connectionId: String) = Unit
    }
    private fun json(body: String, code: Int = 200) = MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(body)
}
