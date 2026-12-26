package com.openmausbot.companion.core

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.test.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flow
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest

class RoutineCalendarSessionTest {
    @Test fun delayedUnauthorizedFromOldGreetingCannotInvalidateFreshCalendarSession() = runBlocking<Unit> {
        MockWebServer().use { server ->
            val entered=CompletableDeferred<Unit>(); val release=CountDownLatch(1)
            server.dispatcher=object: Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    if (request.path != "/api/routines?from=1000&to=9999") return MockResponse().setResponseCode(500)
                    entered.complete(Unit); release.await(5,TimeUnit.SECONDS)
                    return MockResponse().setResponseCode(401).setHeader("Content-Type","application/json").setBody("""{"error":"old greeting fixture"}""")
                }
            }
            server.start(); val connection=assertNotNull(Connection.parse(server.url("/").toString()))
            val owner=CoroutineScope(SupervisorJob()+Dispatchers.Default)
            val session=Session(owner,Store(connection),Tokens(),InMemoryOnboardingStore(), { "Fixture phone" },
                eventsFn={_,_,_->flow { emit(StreamFrame(Frame.Hello("fixture:1",false),1)); awaitCancellation() }},
                hydrateFn={_,_->Fleet(emptyList(),emptyList())}, instancesFn={emptyList()}, metadataFn={throw APIError.Status(404)})
            try {
                session.awaitRestored(); session.connect(); withTimeout(5_000){session.routineRunStreamEpoch.first{it!=null}}
                val bound=assertNotNull(session.routineRunScope()); val pending=async(Dispatchers.Default){session.loadRoutineCalendar(RoutineCalendarRange(1000,10_000),bound)}
                try {
                    withTimeout(5_000){entered.await()}; session.disconnect(); session.connect()
                    withTimeout(5_000){session.routineRunStreamEpoch.first{it!=null && it!=bound.streamEpoch}}
                    val renewed=assertNotNull(session.routineRunScope()); assertEquals(bound.clientEpoch,renewed.clientEpoch)
                    release.countDown(); assertNull(withTimeout(5_000){pending.await()}); assertEquals(Session.Status.Live,session.status.value)
                    assertEquals(renewed,session.routineRunScope()); assertNull(session.actionError); assertEquals(1,server.requestCount)
                } finally {release.countDown(); pending.cancelAndJoin()}
            } finally {session.disconnect();owner.cancel()}
        }
    }
    private class Store(private val connection: Connection):ConnectionStore {
        override suspend fun load()=connection; override suspend fun save(connection:Connection)=Unit; override suspend fun clear()=Unit
    }
    private class Tokens:TokenStore {
        override suspend fun read(connectionId:String)=TokenStore.ReadResult.Found("fixture-token")
        override suspend fun save(connectionId:String,token:String)=Unit; override suspend fun remove(connectionId:String)=Unit
    }
}
