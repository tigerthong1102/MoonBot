// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.core

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody

@OptIn(ExperimentalCoroutinesApi::class)
class MultiComputerSessionTest {
    private val air = Connection(id = "air", name = "MacBook Air", host = "air.local", port = 8810)
    private val pro = Connection(id = "pro", name = "MacBook Pro", host = "pro.local", port = 8810)

    @Test
    fun switchAndRemovalKeepTokensAndRoutesIsolatedByConnectionId() = runTest {
        val connections = RegistryStore(ConnectionRegistry(listOf(air, pro), air.id))
        val tokens = Tokens(mapOf(air.id to "air-token", pro.id to "pro-token"))
        val dialed = mutableListOf<Pair<String, String?>>()
        val session = Session(
            scope = backgroundScope,
            connectionStore = connections,
            tokenStore = tokens,
            onboardingStore = InMemoryOnboardingStore(),
            deviceNameProvider = { "Pixel" },
            clientFactory = { connection, token ->
                dialed += connection.id to token
                CompanionClient(connection, token)
            },
            eventsFn = { _, _, _ -> emptyFlow() },
        )

        session.awaitRestored()
        assertEquals(air, session.connection.value)

        session.switchComputer(pro.id)
        runCurrent()
        assertEquals(pro, session.connection.value)
        assertEquals(pro.id, connections.registry.activeConnectionId)
        assertEquals("air-token", tokens.tokens[air.id])
        assertEquals("pro-token", tokens.tokens[pro.id])
        assertEquals(pro.id to "pro-token", dialed.last())

        session.forgetConnection(pro.id)
        runCurrent()
        assertEquals(air, session.connection.value)
        assertEquals(listOf(air), connections.registry.connections)
        assertNull(tokens.tokens[pro.id])
        assertEquals("air-token", tokens.tokens[air.id])
    }

    @Test
    fun shareClientForAnotherComputerDoesNotSwitchTheLiveSession() = runTest {
        val connections = RegistryStore(ConnectionRegistry(listOf(air, pro), air.id))
        val tokens = Tokens(mapOf(air.id to "air-token", pro.id to "pro-token"))
        val session = Session(
            scope = backgroundScope,
            connectionStore = connections,
            tokenStore = tokens,
            onboardingStore = InMemoryOnboardingStore(),
            deviceNameProvider = { "Pixel" },
            clientFactory = { connection, _ -> CompanionClient(connection, "token") },
            eventsFn = { _, _, _ -> emptyFlow() },
        )
        session.awaitRestored()
        val dialed = session.withPairedShareClient(pro.id) { it.connection.id }
        assertEquals(pro.id, dialed)
        assertEquals(air, session.connection.value)
        assertEquals(air.id, connections.registry.activeConnectionId)
    }

    @Test
    fun aRejectedShareOnAnotherComputerLeavesThisSessionsStatusAlone() = runTest {
        val connections = RegistryStore(ConnectionRegistry(listOf(air, pro), air.id))
        val tokens = Tokens(mapOf(air.id to "air-token", pro.id to "pro-token"))
        val session = Session(
            scope = backgroundScope,
            connectionStore = connections,
            tokenStore = tokens,
            onboardingStore = InMemoryOnboardingStore(),
            deviceNameProvider = { "Pixel" },
            clientFactory = { connection, _ -> CompanionClient(connection, "token") },
            eventsFn = { _, _, _ -> emptyFlow() },
        )
        session.awaitRestored()
        val seen = mutableListOf<Session.Status>()
        backgroundScope.launch { session.status.collect(seen::add) }
        runCurrent()

        var attempts = 0
        val refusal = assertFailsWith<APIError.Status> {
            session.withPairedShareClient(pro.id) {
                attempts += 1
                throw APIError.Status(401)
            }
        }

        assertEquals(401, refusal.code)
        assertEquals(1, attempts)
        assertNotEquals(Session.Status.Unauthorized, session.status.value)
        assertFalse(
            seen.contains(Session.Status.Unauthorized),
            "a 401 from the other computer's pairing must not unauthorize the one on screen",
        )
        assertEquals(air, session.connection.value)
        assertEquals(air.id, connections.registry.activeConnectionId)
    }

    @Test
    fun removingTheActiveComputerRestoresTheRemainingOne() = runTest {
        val connections = RegistryStore(ConnectionRegistry(listOf(air, pro), air.id))
        val tokens = Tokens(mapOf(air.id to "air-token", pro.id to "pro-token"))
        val streamOpens = mutableListOf<String>()
        val session = Session(
            scope = backgroundScope,
            connectionStore = connections,
            tokenStore = tokens,
            onboardingStore = InMemoryOnboardingStore(),
            deviceNameProvider = { "Pixel" },
            clientFactory = { connection, _ -> CompanionClient(connection, "token") },
            eventsFn = { client, _, _ ->
                streamOpens += client.connection.id
                flow { awaitCancellation() }
            },
        )
        session.awaitRestored()
        session.connect()
        runCurrent()
        assertTrue(streamOpens.contains(air.id), "restore must open the active computer's stream")
        val opensBeforeSignOut = streamOpens.size

        session.signOutAndAwait()
        runCurrent()
        assertEquals(pro, session.connection.value)
        assertEquals(listOf(pro), connections.registry.connections)
        assertNull(tokens.tokens[air.id])
        assertEquals("pro-token", tokens.tokens[pro.id])
        assertTrue(
            streamOpens.drop(opensBeforeSignOut).contains(pro.id),
            "signOut must call connect() so the remaining computer's stream reopens",
        )
        assertEquals(pro.id, streamOpens.last())
    }

    @Test
    fun share401AfterSwitchDoesNotUnauthorizeTheNewActiveComputer() = runTest {
        val connections = RegistryStore(ConnectionRegistry(listOf(air, pro), air.id))
        val tokens = Tokens(mapOf(air.id to "air-token", pro.id to "pro-token"))
        val session = Session(
            scope = backgroundScope,
            connectionStore = connections,
            tokenStore = tokens,
            onboardingStore = InMemoryOnboardingStore(),
            deviceNameProvider = { "Pixel" },
            clientFactory = { connection, _ -> CompanionClient(connection, "token") },
            eventsFn = { _, _, _ -> flow { awaitCancellation() } },
        )
        session.awaitRestored()

        val seen = mutableListOf<Session.Status>()
        backgroundScope.launch { session.status.collect(seen::add) }
        runCurrent()

        val testScope = this
        assertFailsWith<APIError.Status> {
            session.withPairedShareClient(air.id) {
                session.switchComputer(pro.id)
                testScope.runCurrent()
                assertEquals(pro, session.connection.value)
                throw APIError.Status(401)
            }
        }
        assertNotEquals(Session.Status.Unauthorized, session.status.value)
        assertFalse(seen.contains(Session.Status.Unauthorized))
        assertEquals(pro, session.connection.value)
        assertEquals(pro.id, connections.registry.activeConnectionId)
    }

    @Test
    fun share401OnTheActiveComputerMarksUnauthorized() = runTest {
        val connections = RegistryStore(ConnectionRegistry(listOf(air, pro), air.id))
        val tokens = Tokens(mapOf(air.id to "air-token", pro.id to "pro-token"))
        val session = Session(
            scope = backgroundScope,
            connectionStore = connections,
            tokenStore = tokens,
            onboardingStore = InMemoryOnboardingStore(),
            deviceNameProvider = { "Pixel" },
            clientFactory = { connection, _ -> CompanionClient(connection, "token") },
            eventsFn = { _, _, _ -> flow { awaitCancellation() } },
        )
        session.awaitRestored()

        assertFailsWith<APIError.Status> {
            session.withPairedShareClient(air.id) { throw APIError.Status(401) }
        }
        assertEquals(Session.Status.Unauthorized, session.status.value)
        assertEquals(air, session.connection.value)
    }

    @Test
    fun perform401AfterSwitchDoesNotUnauthorizeTheNewActiveComputer() = runTest {
        val started = CountDownLatch(1)
        val release = CountDownLatch(1)
        val parkOnce = AtomicBoolean(true)
        val http = parkingUnauthorizedClient(started, release, parkOnce)
        val connections = RegistryStore(ConnectionRegistry(listOf(air, pro), air.id))
        val tokens = Tokens(mapOf(air.id to "air-token", pro.id to "pro-token"))
        val session = Session(
            scope = backgroundScope,
            connectionStore = connections,
            tokenStore = tokens,
            onboardingStore = InMemoryOnboardingStore(),
            deviceNameProvider = { "Pixel" },
            clientFactory = { connection, token -> CompanionClient(connection, token, http) },
            eventsFn = { _, _, _ -> flow { awaitCancellation() } },
        )
        session.awaitRestored()

        val seen = mutableListOf<Session.Status>()
        backgroundScope.launch { session.status.collect(seen::add) }
        runCurrent()

        val action = async { session.interrupt(sampleBot) }
        assertTrue(withContext(Dispatchers.IO) { started.await(5, TimeUnit.SECONDS) })
        session.switchComputer(pro.id)
        runCurrent()
        assertEquals(pro, session.connection.value)
        release.countDown()
        action.await()

        assertNotEquals(Session.Status.Unauthorized, session.status.value)
        assertFalse(seen.contains(Session.Status.Unauthorized))
        assertEquals(pro, session.connection.value)
        assertEquals(pro.id, connections.registry.activeConnectionId)
    }

    @Test
    fun perform401OnTheActiveComputerMarksUnauthorized() = runTest {
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            unauthorizedResponse(chain.request())
        }.build()
        val connections = RegistryStore(ConnectionRegistry(listOf(air, pro), air.id))
        val tokens = Tokens(mapOf(air.id to "air-token", pro.id to "pro-token"))
        val session = Session(
            scope = backgroundScope,
            connectionStore = connections,
            tokenStore = tokens,
            onboardingStore = InMemoryOnboardingStore(),
            deviceNameProvider = { "Pixel" },
            clientFactory = { connection, token -> CompanionClient(connection, token, http) },
            eventsFn = { _, _, _ -> flow { awaitCancellation() } },
        )
        session.awaitRestored()

        session.interrupt(sampleBot)

        assertEquals(Session.Status.Unauthorized, session.status.value)
        assertEquals(air, session.connection.value)
    }

    @Test
    fun aDownloadThatCompletesDuringAComputerSwitchDiscardsTheOldBytes() = runTest {
        val transferred = CompletableDeferred<Unit>()
        val releaseResult = CompletableDeferred<Unit>()
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            Response.Builder()
                .request(chain.request())
                .protocol(Protocol.HTTP_1_1)
                .code(200)
                .message("OK")
                .header("Content-Type", "text/plain")
                .header("Content-Disposition", "attachment; filename=\"old.txt\"")
                .body("old computer".toResponseBody("text/plain".toMediaType()))
                .build()
        }.build()
        val connections = RegistryStore(ConnectionRegistry(listOf(air, pro), air.id))
        val tokens = Tokens(mapOf(air.id to "air-token", pro.id to "pro-token"))
        val session = Session(
            scope = backgroundScope,
            connectionStore = connections,
            tokenStore = tokens,
            onboardingStore = InMemoryOnboardingStore(),
            deviceNameProvider = { "Pixel" },
            clientFactory = { connection, token -> CompanionClient(connection, token, http) },
            eventsFn = { _, _, _ -> emptyFlow() },
            afterAttachmentDownload = {
                transferred.complete(Unit)
                releaseResult.await()
            },
        )
        session.awaitRestored()

        val result = async {
            session.downloadFile("thread-1", "message-1", "/private/old.txt")
        }
        transferred.await()
        session.switchComputer(pro.id)
        runCurrent()
        assertEquals(pro, session.connection.value)
        releaseResult.complete(Unit)

        assertNull(result.await())
        assertNull(session.actionError)
    }

    @Test
    fun overviewResponsesFromPreviousComputerAreDiscarded() = runTest {
        for (status in listOf(200, 500)) {
            val started = CountDownLatch(1)
            val release = CountDownLatch(1)
            val http = OkHttpClient.Builder().addInterceptor { chain ->
                started.countDown()
                check(release.await(5, TimeUnit.SECONDS)) { "overview request was never released" }
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(status)
                    .message("Fixture")
                    .body((if (status == 200) fixtureText("bot-overview") else """{"error":"old computer failed"}""")
                        .toResponseBody("application/json".toMediaType()))
                    .build()
            }.build()
            val session = Session(
                scope = backgroundScope,
                connectionStore = RegistryStore(ConnectionRegistry(listOf(air, pro), air.id)),
                tokenStore = Tokens(mapOf(air.id to "air-token", pro.id to "pro-token")),
                onboardingStore = InMemoryOnboardingStore(),
                deviceNameProvider = { "Pixel" },
                clientFactory = { connection, token -> CompanionClient(connection, token, http) },
                eventsFn = { _, _, _ -> flow { awaitCancellation() } },
            )
            session.awaitRestored()

            val result = async { session.loadOverview("bot-1") }
            try {
                assertTrue(withContext(Dispatchers.IO) { started.await(5, TimeUnit.SECONDS) })
                session.switchComputer(pro.id)
                runCurrent()
                assertEquals(pro, session.connection.value)
            } finally {
                release.countDown()
            }

            assertNull(result.await(), "old computer's $status must not replace the new overview")
            assertNull(session.actionError, "old computer's $status must not raise an error on the new one")
        }
    }

    @Test
    fun mobileLogoutKeepsTheChosenBearerWhileTheServerReplyIsPending() = runTest {
        val environment = "startupbot-mobile:https://mobile.example.invalid"
        val mobile = requireNotNull(Connection.parse("https://mobile.example.invalid")).copy(
            id = "first", serverEnvironmentId = environment,
        )
        val second = mobile.copy(id = "second")
        val firstToken = "sb_mobile_first"
        val secondToken = "sb_mobile_second"
        val tokens = Tokens(mapOf(mobile.id to firstToken, second.id to secondToken, pro.id to "desktop"))
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        val accepted = mutableListOf<String>()
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val json = if (request.url.encodedPath == "/api/auth/logout") {
                assertEquals("POST", request.method)
                accepted.add(requireNotNull(request.header("Authorization")))
                entered.countDown()
                check(release.await(5, TimeUnit.SECONDS))
                """{"ok":true}"""
            } else {
                assertNull(request.header("Authorization"))
                """{"environmentId":"$environment","label":"Fixture"}"""
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body(json.toResponseBody("application/json".toMediaType())).build()
        }.build()
        val session = Session(
            scope = backgroundScope, connectionStore = RegistryStore(ConnectionRegistry(listOf(mobile, pro, second), mobile.id)),
            tokenStore = tokens, onboardingStore = InMemoryOnboardingStore(), deviceNameProvider = { "Pixel" },
            httpClient = http, eventsFn = { _, _, _ -> flow { awaitCancellation() } },
        )
        session.awaitRestored()
        session.switchComputer(pro.id)
        session.signOut()
        runCurrent()
        try {
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
            while (!entered.await(10, TimeUnit.MILLISECONDS) && System.nanoTime() < deadline) runCurrent()
            assertEquals(0L, entered.count)
            assertEquals(firstToken, tokens.tokens[mobile.id])
            session.switchComputer(second.id)
            runCurrent()
            assertEquals(second.id, session.connection.value?.id)
            assertEquals(secondToken, tokens.tokens[second.id])
            assertEquals("desktop", tokens.tokens[pro.id])
        } finally { release.countDown() }
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (tokens.tokens[mobile.id] != null && System.nanoTime() < deadline) {
            runCurrent()
            Thread.sleep(10)
        }
        assertNull(tokens.tokens[mobile.id])
        assertEquals(listOf("Bearer $firstToken"), accepted)
        assertNull(session.logoutNotice.value)
    }

    @Test
    fun pendingPdfCannotAppendAfterReturningToTheSameAccount() = runTest {
        val mobile = requireNotNull(Connection.parse("https://mobile.example.invalid")).copy(
            id = "pdf", serverEnvironmentId = "startupbot-mobile:https://mobile.example.invalid",
        )
        val session = Session(backgroundScope, RegistryStore(ConnectionRegistry(listOf(mobile, air), mobile.id)),
            Tokens(mapOf(mobile.id to "sb_mobile_pdf", air.id to "desktop")), InMemoryOnboardingStore(), { "Pixel" },
            httpClient = OkHttpClient.Builder().addInterceptor { throw java.io.IOException("offline") }.build(),
            eventsFn = { _, _, _ -> flow { awaitCancellation() } })
        session.awaitRestored()
        val origin = requireNotNull(session.mobileDraftGuard(mobile.id))
        assertTrue(origin())
        session.switchComputer(air.id)
        runCurrent()
        assertFalse(origin())
        session.switchComputer(mobile.id)
        runCurrent()
        assertFalse(origin())
        assertTrue(requireNotNull(session.mobileDraftGuard(mobile.id))())
    }

    @Test
    fun desktopSignOutDoesNotForgetAMobileAccountSelectedBeforeTheQueuedRemoval() = runTest {
        val mobile = requireNotNull(Connection.parse("https://mobile.example.invalid")).copy(
            id = "other", serverEnvironmentId = "startupbot-mobile:https://mobile.example.invalid",
        )
        val tokens = Tokens(mapOf(mobile.id to "sb_mobile_other", air.id to "desktop"))
        val session = Session(
            scope = backgroundScope, connectionStore = RegistryStore(ConnectionRegistry(listOf(air, mobile), air.id)),
            tokenStore = tokens, onboardingStore = InMemoryOnboardingStore(), deviceNameProvider = { "Pixel" },
            eventsFn = { _, _, _ -> flow { awaitCancellation() } },
        )
        session.awaitRestored()
        session.switchComputer(mobile.id)
        session.signOut()
        runCurrent()
        assertEquals(mobile.id, session.connection.value?.id)
        assertEquals("sb_mobile_other", tokens.tokens[mobile.id])
        assertNull(tokens.tokens[air.id])
    }

    @Test
    fun offlineMobileForgetDiscardsLocalBearerAndReportsUnconfirmedRevocation() = runTest {
        val mobile = requireNotNull(Connection.parse("https://mobile.example.invalid")).copy(
            id = "offline", serverEnvironmentId = "startupbot-mobile:https://mobile.example.invalid",
        )
        val tokens = Tokens(mapOf(mobile.id to "sb_mobile_fixture", air.id to "desktop"))
        val http = OkHttpClient.Builder().addInterceptor { throw java.io.IOException("offline") }.build()
        val session = Session(
            scope = backgroundScope, connectionStore = RegistryStore(ConnectionRegistry(listOf(air, mobile), air.id)),
            tokenStore = tokens, onboardingStore = InMemoryOnboardingStore(), deviceNameProvider = { "Pixel" },
            httpClient = http, eventsFn = { _, _, _ -> flow { awaitCancellation() } },
        )
        session.awaitRestored()
        session.forgetConnection(mobile.id)
        runCurrent()
        awaitLogoutNotice(session)
        assertEquals(Session.LogoutNotice.REMOTE_UNCONFIRMED, session.logoutNotice.value)
        assertNull(tokens.tokens[mobile.id])
        assertEquals(air.id, session.connection.value?.id)
        assertEquals("desktop", tokens.tokens[air.id])
    }

    @Test
    fun replacingTheBearerPreservesTheNewSignInAndReportsOnlyThePreviousSession() = runTest {
        val environment = "startupbot-mobile:https://mobile.example.invalid"
        val mobile = requireNotNull(Connection.parse("https://mobile.example.invalid")).copy(
            id = "same-account", serverEnvironmentId = environment,
        )
        val tokens = Tokens(mapOf(mobile.id to "sb_mobile_old", air.id to "desktop"))
        val logoutBearers = mutableListOf<String>()
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            if (request.url.encodedPath == "/api/auth/logout") {
                logoutBearers.add(requireNotNull(request.header("Authorization")))
                throw java.io.IOException("fixture lost response")
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body("""{"environmentId":"$environment","label":"Fixture"}""".toResponseBody()).build()
        }.build()
        val session = Session(backgroundScope, RegistryStore(ConnectionRegistry(listOf(mobile, air), mobile.id)),
            tokens, InMemoryOnboardingStore(), { "Pixel" }, httpClient = http,
            eventsFn = { _, _, _ -> flow { awaitCancellation() } })
        session.awaitRestored()
        session.switchComputer(air.id)
        session.signOut()
        tokens.save(mobile.id, "sb_mobile_replacement")
        awaitLogoutNotice(session)
        assertEquals(listOf("Bearer sb_mobile_old"), logoutBearers)
        assertEquals(Session.LogoutNotice.PREVIOUS_SESSION_UNCONFIRMED, session.logoutNotice.value)
        assertEquals("sb_mobile_replacement", tokens.tokens[mobile.id])
        assertTrue(session.connections.value.any { it.id == mobile.id })
        assertEquals(air.id, session.connection.value?.id)
    }

    private fun kotlinx.coroutines.test.TestScope.awaitLogoutNotice(session: Session) {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (session.logoutNotice.value == null && System.nanoTime() < deadline) {
            runCurrent()
            Thread.sleep(10)
        }
    }

    @Test
    fun activeLogoutDoesNotDeleteAReplacementAlreadyWrittenToStorage() = runTest {
        val mobile = requireNotNull(Connection.parse("https://mobile.example.invalid")).copy(
            id = "replacement-active", serverEnvironmentId = "startupbot-mobile:https://mobile.example.invalid",
        )
        val tokens = Tokens(mapOf(mobile.id to "sb_mobile_old"))
        val session = Session(backgroundScope, RegistryStore(ConnectionRegistry(listOf(mobile), mobile.id)),
            tokens, InMemoryOnboardingStore(), { "Pixel" },
            httpClient = OkHttpClient.Builder().addInterceptor { throw java.io.IOException("offline") }.build(),
            eventsFn = { _, _, _ -> flow { awaitCancellation() } })
        session.awaitRestored()
        tokens.save(mobile.id, "sb_mobile_replacement")
        session.signOutAndAwait()
        assertEquals("sb_mobile_replacement", tokens.tokens[mobile.id])
        assertEquals(mobile.id, session.connection.value?.id)
        assertEquals(Session.LogoutNotice.PREVIOUS_SESSION_UNCONFIRMED, session.logoutNotice.value)
        session.dismissLogoutNotice()
        session.signOutAndAwait()
        assertNull(tokens.tokens[mobile.id])
        assertTrue(session.connections.value.none { it.id == mobile.id })
    }

    @Test
    fun confirmedOldLogoutReportsThatReplacementRemains() = runTest {
        val origin = "https://mobile.example.invalid"
        val environment = "startupbot-mobile:$origin"
        val mobile = requireNotNull(Connection.parse(origin)).copy(id = "replacement-confirmed", serverEnvironmentId = environment)
        val tokens = Tokens(mapOf(mobile.id to "sb_mobile_old"))
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val json = if (request.url.encodedPath == "/api/auth/logout") """{"ok":true}"""
                else """{"environmentId":"$environment","label":"Fixture"}"""
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body(json.toResponseBody("application/json".toMediaType())).build()
        }.build()
        val session = Session(backgroundScope, RegistryStore(ConnectionRegistry(listOf(mobile), mobile.id)),
            tokens, InMemoryOnboardingStore(), { "Pixel" }, httpClient = http,
            eventsFn = { _, _, _ -> flow { awaitCancellation() } })
        session.awaitRestored()
        tokens.save(mobile.id, "sb_mobile_new")
        session.signOut()
        awaitLogoutNotice(session)
        assertEquals("sb_mobile_new", tokens.tokens[mobile.id])
        assertEquals(Session.LogoutNotice.REPLACEMENT_RETAINED, session.logoutNotice.value)
    }

    @Test
    fun forgetDuringInactiveReplacementKeepsNewLogin() = runTest {
        val origin = "https://mobile.example.invalid"
        val environment = "startupbot-mobile:$origin"
        val base = requireNotNull(Connection.parse(origin))
        val mobile = base.copy(id = "pending", serverEnvironmentId = environment)
        val saved = Tokens(mapOf(mobile.id to "sb_mobile_old"))
        val backing = RegistryStore(ConnectionRegistry(listOf(mobile), null))
        val entered = CountDownLatch(1)
        val release = CompletableDeferred<Unit>()
        val registry = object : ConnectionStore by backing {
            override suspend fun saveRegistry(registry: ConnectionRegistry) {
                entered.countDown()
                release.await()
                backing.saveRegistry(registry)
            }
        }
        val revoked = AtomicBoolean()
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            if (request.url.encodedPath == "/api/auth/logout") revoked.set(true)
            val json = if (request.url.encodedPath == "/mobile/login")
                """{"token":"sb_mobile_new","connectionId":"pending","environment":{"environmentId":"$environment","label":"Fixture"}}"""
            else """{"environmentId":"$environment","label":"Fixture"}"""
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body(json.toResponseBody("application/json".toMediaType())).build()
        }.build()
        val session = Session(backgroundScope, registry, saved, InMemoryOnboardingStore(), { "Pixel" },
            httpClient = http, eventsFn = { _, _, _ -> flow { awaitCancellation() } })
        session.awaitRestored()
        val delayedConfirmation = session.prepareRemoval(mobile.id, signOut = false)
        val login = backgroundScope.async { session.signInToMobile(base, "user@example.invalid", "123456", false) }
        try {
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
            while (!entered.await(10, TimeUnit.MILLISECONDS) && System.nanoTime() < deadline) runCurrent()
            assertEquals(0L, entered.count)
            assertEquals("sb_mobile_new", saved.tokens[mobile.id])
            session.forgetConnection(mobile.id)
            runCurrent()
        } finally { release.complete(Unit) }
        login.await()
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (!revoked.get() && session.logoutNotice.value == null && System.nanoTime() < deadline) {
            runCurrent()
            Thread.sleep(10)
        }
        assertFalse(revoked.get())
        assertEquals(Session.LogoutNotice.REPLACEMENT_RETAINED, session.logoutNotice.value)
        assertEquals("sb_mobile_new", saved.tokens[mobile.id])
        assertEquals(mobile.id, backing.registry.activeConnectionId)
        session.dismissLogoutNotice()
        delayedConfirmation()
        runCurrent()
        assertEquals(Session.LogoutNotice.REPLACEMENT_RETAINED, session.logoutNotice.value)
        assertFalse(revoked.get())
        assertEquals("sb_mobile_new", saved.tokens[mobile.id])
    }

    @Test
    fun failedLoginDuringConfirmedLogoutReportsRetryWhenTheBearerWasUnchanged() = runTest {
        val origin = "https://mobile.example.invalid"
        val environment = "startupbot-mobile:$origin"
        val base = requireNotNull(Connection.parse(origin))
        val mobile = base.copy(id = "failed-write-race", serverEnvironmentId = environment)
        val saved = Tokens(mapOf(mobile.id to "sb_mobile_old"))
        val tokens = object : TokenStore by saved {
            override suspend fun save(connectionId: String, token: String) {
                if (token == "sb_mobile_new") throw java.io.IOException("fixture write failed")
                saved.save(connectionId, token)
            }
        }
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val json = when (request.url.encodedPath) {
                "/api/auth/logout" -> {
                    entered.countDown()
                    check(release.await(5, TimeUnit.SECONDS))
                    """{"ok":true}"""
                }
                "/mobile/login" -> """{"token":"sb_mobile_new","connectionId":"${mobile.id}","environment":{"environmentId":"$environment","label":"Fixture"}}"""
                else -> """{"environmentId":"$environment","label":"Fixture"}"""
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body(json.toResponseBody("application/json".toMediaType())).build()
        }.build()
        val session = Session(backgroundScope, RegistryStore(ConnectionRegistry(listOf(mobile), mobile.id)),
            tokens, InMemoryOnboardingStore(), { "Pixel" }, httpClient = http,
            eventsFn = { _, _, _ -> flow { awaitCancellation() } })
        session.awaitRestored()
        session.signOut()
        runCurrent()
        try {
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
            while (!entered.await(10, TimeUnit.MILLISECONDS) && System.nanoTime() < deadline) runCurrent()
            assertEquals(0L, entered.count)
            val login = backgroundScope.async { runCatching { session.signInToMobile(base, "user@example.invalid", "123456", false) } }
            val loginDeadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(4)
            while (!login.isCompleted && System.nanoTime() < loginDeadline) { runCurrent(); Thread.sleep(10) }
            assertTrue(login.isCompleted)
            assertTrue(login.await().exceptionOrNull() is java.io.IOException)
        } finally { release.countDown() }
        awaitLogoutNotice(session)
        assertEquals("sb_mobile_old", saved.tokens[mobile.id])
        assertEquals(Session.LogoutNotice.LOCAL_REMOVAL_FAILED, session.logoutNotice.value)
        session.dismissLogoutNotice()
        session.signOut()
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (session.connections.value.any { it.id == mobile.id } && System.nanoTime() < deadline) { runCurrent(); Thread.sleep(10) }
        assertNull(saved.tokens[mobile.id])
        assertTrue(session.connections.value.none { it.id == mobile.id })
    }

    @Test
    fun unreadableReplacementAfterFailedLoginIsNotDeletedByAnOlderLogout() = runTest {
        val origin = "https://mobile.example.invalid"
        val environment = "startupbot-mobile:$origin"
        val base = requireNotNull(Connection.parse(origin))
        val mobile = base.copy(id = "same-account-race", serverEnvironmentId = environment)
        val saved = Tokens(mapOf(mobile.id to "sb_mobile_old"))
        var unreadable = false
        val tokens = object : TokenStore by saved {
            override suspend fun read(connectionId: String): TokenStore.ReadResult =
                if (unreadable) TokenStore.ReadResult.Unavailable(false, "temporarily unreadable") else saved.read(connectionId)
            override suspend fun save(connectionId: String, token: String) {
                saved.save(connectionId, token)
                if (token == "sb_mobile_new") unreadable = true
            }
        }
        val backingRegistry = RegistryStore(ConnectionRegistry(listOf(mobile), mobile.id))
        var rejectRegistry = false
        val connections = object : ConnectionStore by backingRegistry {
            override suspend fun saveRegistry(registry: ConnectionRegistry) {
                if (rejectRegistry) throw java.io.IOException("registry commit failed")
                backingRegistry.saveRegistry(registry)
            }
        }
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val json = when (request.url.encodedPath) {
                "/api/auth/logout" -> {
                    entered.countDown()
                    check(release.await(5, TimeUnit.SECONDS))
                    throw java.io.IOException("lost logout response")
                }
                "/mobile/login" -> """{"token":"sb_mobile_new","connectionId":"${mobile.id}","environment":{"environmentId":"$environment","label":"Fixture"}}"""
                else -> """{"environmentId":"$environment","label":"Fixture"}"""
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body(json.toResponseBody("application/json".toMediaType())).build()
        }.build()
        val session = Session(backgroundScope, connections, tokens, InMemoryOnboardingStore(), { "Pixel" }, httpClient = http,
            eventsFn = { _, _, _ -> flow { awaitCancellation() } })
        session.awaitRestored()
        session.signOut()
        runCurrent()
        try {
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
            while (!entered.await(10, TimeUnit.MILLISECONDS) && System.nanoTime() < deadline) runCurrent()
            assertEquals(0L, entered.count)
            rejectRegistry = true
            val login = backgroundScope.async { runCatching { session.signInToMobile(base, "user@example.invalid", "123456", false) } }
            val loginDeadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(4)
            while (!login.isCompleted && System.nanoTime() < loginDeadline) { runCurrent(); Thread.sleep(10) }
            assertTrue(login.isCompleted)
            assertTrue(login.await().exceptionOrNull() is java.io.IOException)
        } finally { release.countDown() }
        awaitLogoutNotice(session)
        assertEquals("sb_mobile_new", saved.tokens[mobile.id])
        assertEquals(Session.LogoutNotice.LOCAL_REMOVAL_FAILED, session.logoutNotice.value)
        assertTrue(session.connections.value.any { it.id == mobile.id })
        session.dismissLogoutNotice()
        rejectRegistry = false
        session.signOutAndAwait()
        assertEquals("sb_mobile_new", saved.tokens[mobile.id])
        assertTrue(session.connections.value.any { it.id == mobile.id })
        assertEquals(Session.LogoutNotice.LOCAL_REMOVAL_FAILED, session.logoutNotice.value)
    }

    @Test
    fun inviteReceivedDuringRemoteLogoutRemainsAvailable() = runTest {
        for (code in listOf("654321", "123456")) {
            val origin = "https://mobile.example.invalid"
            val environment = "startupbot-mobile:$origin"
            val mobile = requireNotNull(Connection.parse(origin)).copy(id = "invite-race", serverEnvironmentId = environment)
            val entered = CountDownLatch(1)
            val release = CountDownLatch(1)
            val http = OkHttpClient.Builder().addInterceptor { chain ->
                val request = chain.request()
                if (request.url.encodedPath == "/api/auth/logout") {
                    entered.countDown()
                    check(release.await(5, TimeUnit.SECONDS))
                    throw java.io.IOException("fixture lost response")
                }
                Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                    .body("""{"environmentId":"$environment","label":"Fixture"}""".toResponseBody()).build()
            }.build()
            val session = Session(backgroundScope, RegistryStore(ConnectionRegistry(listOf(mobile), mobile.id)),
                Tokens(mapOf(mobile.id to "sb_mobile_old")), InMemoryOnboardingStore(), { "Pixel" }, httpClient = http,
                eventsFn = { _, _, _ -> flow { awaitCancellation() } })
            session.awaitRestored()
            session.receivePairingURL("openmausbot://pair?address=10.0.0.1:8810&code=123456")
            session.signOut()
            runCurrent()
            try {
                val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
                while (!entered.await(10, TimeUnit.MILLISECONDS) && System.nanoTime() < deadline) runCurrent()
                assertEquals(0L, entered.count)
                session.receivePairingURL("openmausbot://pair?address=10.0.0.1:8810&code=$code")
            } finally { release.countDown() }
            awaitLogoutNotice(session)
            assertEquals(code, session.pairingInvite.value?.credential)
            assertTrue(session.pairingRequested.value)
        }
    }

    @Test
    fun activeLogoutFinishesWhenItsStoredCredentialIsAlreadyMissing() = runTest {
        val mobile = requireNotNull(Connection.parse("https://mobile.example.invalid")).copy(
            id = "missing-active", serverEnvironmentId = "startupbot-mobile:https://mobile.example.invalid",
        )
        val tokens = Tokens(mapOf(mobile.id to "sb_mobile_old"))
        val session = Session(backgroundScope, RegistryStore(ConnectionRegistry(listOf(mobile), mobile.id)),
            tokens, InMemoryOnboardingStore(), { "Pixel" },
            httpClient = OkHttpClient.Builder().addInterceptor { throw java.io.IOException("offline") }.build(),
            eventsFn = { _, _, _ -> flow { awaitCancellation() } })
        session.awaitRestored()
        tokens.remove(mobile.id)
        session.signOutAndAwait()
        assertNull(session.connection.value)
        assertTrue(session.connections.value.none { it.id == mobile.id })
        assertEquals(Session.LogoutNotice.REMOTE_UNCONFIRMED, session.logoutNotice.value)
    }

    @Test
    fun forgettingUnreadableMobileCredentialRemovesItLocally() = runTest {
        val mobile = requireNotNull(Connection.parse("https://mobile.example.invalid")).copy(
            id = "unreadable", serverEnvironmentId = "startupbot-mobile:https://mobile.example.invalid",
        )
        val saved = Tokens(mapOf(mobile.id to "unreadable-value"))
        val tokens = object : TokenStore by saved {
            override suspend fun read(connectionId: String) = TokenStore.ReadResult.Unavailable(false, "corrupted", damaged = true)
        }
        val session = Session(backgroundScope, RegistryStore(ConnectionRegistry(listOf(mobile), null)),
            tokens, InMemoryOnboardingStore(), { "Pixel" },
            httpClient = OkHttpClient.Builder().addInterceptor { throw java.io.IOException("offline") }.build(),
            eventsFn = { _, _, _ -> flow { awaitCancellation() } })
        session.awaitRestored()
        session.forgetConnection(mobile.id)
        runCurrent()
        assertTrue(session.connections.value.none { it.id == mobile.id })
        assertEquals(null, saved.tokens[mobile.id])
        assertEquals(Session.LogoutNotice.REMOTE_UNCONFIRMED, session.logoutNotice.value)
    }

    @Test
    fun transientCredentialReadFailureDoesNotDeleteAValidCredential() = runTest {
        val mobile = requireNotNull(Connection.parse("https://mobile.example.invalid")).copy(
            id = "temporary-read-error", serverEnvironmentId = "startupbot-mobile:https://mobile.example.invalid",
        )
        val saved = Tokens(mapOf(air.id to "desktop", mobile.id to "sb_mobile_valid"))
        var unavailable = true
        val tokens = object : TokenStore by saved {
            override suspend fun read(connectionId: String): TokenStore.ReadResult =
                if (connectionId == mobile.id && unavailable) TokenStore.ReadResult.Unavailable(false, "temporary I/O failure")
                else saved.read(connectionId)
        }
        val session = Session(backgroundScope, RegistryStore(ConnectionRegistry(listOf(air, mobile), air.id)),
            tokens, InMemoryOnboardingStore(), { "Pixel" },
            httpClient = OkHttpClient.Builder().addInterceptor { throw java.io.IOException("offline") }.build(),
            eventsFn = { _, _, _ -> flow { awaitCancellation() } })
        session.awaitRestored()
        session.forgetConnection(mobile.id)
        runCurrent()
        assertEquals("sb_mobile_valid", saved.tokens[mobile.id])
        assertTrue(session.connections.value.any { it.id == mobile.id })
        assertEquals(Session.LogoutNotice.LOCAL_REMOVAL_FAILED, session.logoutNotice.value)
        unavailable = false
        session.dismissLogoutNotice()
        session.forgetConnection(mobile.id)
        awaitLogoutNotice(session)
        assertNull(saved.tokens[mobile.id])
        assertTrue(session.connections.value.none { it.id == mobile.id })
        assertEquals(Session.LogoutNotice.REMOTE_UNCONFIRMED, session.logoutNotice.value)
    }

    @Test
    fun forgettingLockedMobileCredentialPreservesItLocally() = runTest {
        val mobile = requireNotNull(Connection.parse("https://mobile.example.invalid")).copy(
            id = "unreadable", serverEnvironmentId = "startupbot-mobile:https://mobile.example.invalid",
        )
        val saved = Tokens(mapOf(mobile.id to "unreadable-value"))
        val tokens = object : TokenStore by saved {
            override suspend fun read(connectionId: String) = TokenStore.ReadResult.Unavailable(true, "locked")
        }
        val session = Session(backgroundScope, RegistryStore(ConnectionRegistry(listOf(mobile), null)),
            tokens, InMemoryOnboardingStore(), { "Pixel" },
            httpClient = OkHttpClient.Builder().addInterceptor { throw java.io.IOException("offline") }.build(),
            eventsFn = { _, _, _ -> flow { awaitCancellation() } })
        session.awaitRestored()
        session.forgetConnection(mobile.id)
        runCurrent()
        assertTrue(session.connections.value.any { it.id == mobile.id })
        assertEquals("unreadable-value", saved.tokens[mobile.id])
        assertEquals(Session.LogoutNotice.LOCAL_REMOVAL_FAILED, session.logoutNotice.value)
    }

    @Test
    fun failedTokenRemovalRestoresTheInMemoryCredential() = runTest {
        val mobile = requireNotNull(Connection.parse("https://mobile.example.invalid")).copy(
            id = "partial-remove", serverEnvironmentId = "startupbot-mobile:https://mobile.example.invalid",
        )
        val saved = Tokens(mapOf(mobile.id to "sb_mobile_retained"))
        val tokens = object : TokenStore by saved {
            override suspend fun remove(connectionId: String) {
                saved.remove(connectionId)
                throw java.io.IOException("commit failed after in-memory deletion")
            }
        }
        val session = Session(backgroundScope, RegistryStore(ConnectionRegistry(listOf(mobile), mobile.id)),
            tokens, InMemoryOnboardingStore(), { "Pixel" },
            httpClient = OkHttpClient.Builder().addInterceptor { throw java.io.IOException("offline") }.build(),
            eventsFn = { _, _, _ -> flow { awaitCancellation() } })
        session.awaitRestored()
        session.signOutAndAwait()
        assertEquals("sb_mobile_retained", saved.tokens[mobile.id])
        assertEquals(mobile.id, session.connection.value?.id)
        assertEquals(Session.LogoutNotice.LOCAL_REMOVAL_FAILED, session.logoutNotice.value)
    }

    @Test
    fun localRemovalFailureRetainsConnectionAndCanBeRetried() = runTest {
        val mobile = requireNotNull(Connection.parse("https://mobile.example.invalid")).copy(
            id = "retained", serverEnvironmentId = "startupbot-mobile:https://mobile.example.invalid",
        )
        val saved = Tokens(mapOf(mobile.id to "sb_mobile_retained"))
        var fail = true
        val tokens = object : TokenStore by saved {
            override suspend fun remove(connectionId: String) {
                if (fail) throw java.io.IOException("fixture storage failure")
                saved.remove(connectionId)
            }
        }
        val session = Session(backgroundScope, RegistryStore(ConnectionRegistry(listOf(mobile), mobile.id)),
            tokens, InMemoryOnboardingStore(), { "Pixel" },
            httpClient = OkHttpClient.Builder().addInterceptor { throw java.io.IOException("offline") }.build(),
            eventsFn = { _, _, _ -> flow { awaitCancellation() } })
        session.awaitRestored()
        session.signOutAndAwait()
        assertEquals(Session.LogoutNotice.LOCAL_REMOVAL_FAILED, session.logoutNotice.value)
        assertEquals(mobile.id, session.connection.value?.id)
        assertEquals("sb_mobile_retained", saved.tokens[mobile.id])
        fail = false
        session.dismissLogoutNotice()
        session.signOutAndAwait()
        assertNull(session.connection.value)
        assertNull(saved.tokens[mobile.id])
        assertEquals(Session.LogoutNotice.REMOTE_UNCONFIRMED, session.logoutNotice.value)
    }

    @Test
    fun registryFailureAfterTokenRemovalRetainsInactiveBearerEvenIfLogoutReplyWasLost() = runTest {
        val environment = "startupbot-mobile:https://mobile.example.invalid"
        val mobile = requireNotNull(Connection.parse("https://mobile.example.invalid")).copy(
            id = "inactive", serverEnvironmentId = environment,
        )
        val tokens = Tokens(mapOf(air.id to "desktop", mobile.id to "sb_mobile_old"))
        val persistentRegistry = RegistryStore(ConnectionRegistry(listOf(air, mobile), air.id))
        var failSave = true
        val store = object : ConnectionStore by persistentRegistry {
            override suspend fun saveRegistry(registry: ConnectionRegistry) {
                if (failSave) {
                    assertNull(tokens.tokens[mobile.id])
                    throw java.io.IOException("fixture registry unavailable")
                }
                persistentRegistry.saveRegistry(registry)
            }
        }
        val authorizations = mutableListOf<String>()
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val body = if (request.url.encodedPath == "/api/auth/logout") {
                authorizations.add(requireNotNull(request.header("Authorization")))
                if (authorizations.size == 1) throw java.io.IOException("fixture lost response")
                """{"ok":true}"""
            } else """{"environmentId":"$environment","label":"Fixture"}"""
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body(body.toResponseBody()).build()
        }.build()
        val session = Session(backgroundScope, store, tokens, InMemoryOnboardingStore(), { "Pixel" },
            httpClient = http, eventsFn = { _, _, _ -> flow { awaitCancellation() } })
        session.awaitRestored()
        session.forgetConnection(mobile.id)
        awaitLogoutNotice(session)
        assertEquals(Session.LogoutNotice.LOCAL_REMOVAL_FAILED, session.logoutNotice.value)
        assertEquals("sb_mobile_old", tokens.tokens[mobile.id])
        assertTrue(persistentRegistry.registry.connections.any { it.id == mobile.id })
        failSave = false
        session.dismissLogoutNotice()
        session.forgetConnection(mobile.id)
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (tokens.tokens[mobile.id] != null && System.nanoTime() < deadline) {
            runCurrent()
            Thread.sleep(10)
        }
        assertEquals(listOf("Bearer sb_mobile_old", "Bearer sb_mobile_old"), authorizations)
        assertNull(tokens.tokens[mobile.id])
        assertNull(session.logoutNotice.value)
        assertEquals(air.id, session.connection.value?.id)
    }

    @Test
    fun desktopRemovalAfterRegistryFailureCanBeRetriedAfterRestartWithoutRemoteLogout() = runTest {
        val tokens = Tokens(mapOf(air.id to "desktop-original"))
        val persistent = RegistryStore(ConnectionRegistry(listOf(air), air.id))
        var saveFails = true
        val store = object : ConnectionStore by persistent {
            override suspend fun saveRegistry(registry: ConnectionRegistry) {
                if (saveFails) {
                    assertNull(tokens.tokens[air.id])
                    throw java.io.IOException("registry unavailable")
                }
                persistent.saveRegistry(registry)
            }
        }
        val network = OkHttpClient.Builder().addInterceptor { error("unexpected desktop logout request") }.build()
        fun restoredSession() = Session(backgroundScope, store, tokens, InMemoryOnboardingStore(), { "Pixel" },
            httpClient = network, eventsFn = { _, _, _ -> flow { awaitCancellation() } })

        val first = restoredSession()
        first.awaitRestored()
        first.signOutAndAwait()
        assertEquals(Session.LogoutNotice.LOCAL_REMOVAL_FAILED, first.logoutNotice.value)
        assertEquals("desktop-original", tokens.tokens[air.id])
        assertEquals(air.id, persistent.registry.activeConnectionId)

        saveFails = false
        val restarted = restoredSession()
        restarted.awaitRestored()
        assertEquals(air.id, restarted.connection.value?.id)
        restarted.signOutAndAwait()
        assertNull(restarted.logoutNotice.value)
        assertNull(tokens.tokens[air.id])
        assertTrue(persistent.registry.connections.isEmpty())
    }

    @Test
    fun failureToClearOnboardingMarkerDoesNotKeepTheRemovedSessionActive() = runTest {
        val mobile = requireNotNull(Connection.parse("https://mobile.example.invalid")).copy(
            id = "last", serverEnvironmentId = "startupbot-mobile:https://mobile.example.invalid",
        )
        val tokens = Tokens(mapOf(mobile.id to "sb_mobile_last"))
        val markers = object : OnboardingStore by InMemoryOnboardingStore() {
            override suspend fun setNotificationOnboardingPending(pending: Boolean) {
                throw java.io.IOException("fixture onboarding marker unavailable")
            }
        }
        val store = RegistryStore(ConnectionRegistry(listOf(mobile), mobile.id))
        val session = Session(backgroundScope, store, tokens, markers, { "Pixel" },
            httpClient = OkHttpClient.Builder().addInterceptor { throw java.io.IOException("offline") }.build(),
            eventsFn = { _, _, _ -> flow { awaitCancellation() } })
        session.awaitRestored()
        session.signOutAndAwait()
        assertNull(session.connection.value)
        assertNull(tokens.tokens[mobile.id])
        assertTrue(store.registry.connections.isEmpty())
        assertEquals(Session.Status.Unpaired, session.status.value)
        assertEquals(Session.LogoutNotice.REMOTE_UNCONFIRMED, session.logoutNotice.value)
        assertEquals("fixture onboarding marker unavailable", session.actionError)
    }

    @Test
    fun cancellingALocalRemovalFinishesItsCommitOrRollbackAcrossRestart() = runTest {
        val mobile = requireNotNull(Connection.parse("https://mobile.example.invalid")).copy(
            id = "mobile", serverEnvironmentId = "startupbot-mobile:https://mobile.example.invalid",
        )
        for (connection in listOf(air, mobile)) {
            for (cut in RemovalBoundary.entries) {
                val bearer = if (connection.isMobileAccount) "sb_mobile_boundary" else "desktop-boundary"
                val persistedTokens = Tokens(mapOf(connection.id to bearer))
                val persistedRegistry = RegistryStore(ConnectionRegistry(listOf(connection), connection.id))
                val entered = CompletableDeferred<Unit>()
                val release = CompletableDeferred<Unit>()
                val tokens = object : TokenStore by persistedTokens {
                    override suspend fun remove(connectionId: String) {
                        persistedTokens.remove(connectionId)
                        if (cut == RemovalBoundary.TOKEN_REMOVED) {
                            entered.complete(Unit)
                            release.await()
                        }
                    }

                    override suspend fun save(connectionId: String, token: String) {
                        kotlinx.coroutines.currentCoroutineContext().ensureActive()
                        persistedTokens.save(connectionId, token)
                    }
                }
                val store = object : ConnectionStore by persistedRegistry {
                    override suspend fun saveRegistry(registry: ConnectionRegistry) {
                        if (cut != RemovalBoundary.TOKEN_REMOVED) {
                            entered.complete(Unit)
                            release.await()
                        }
                        if (cut == RemovalBoundary.REGISTRY_WRITE_FAILED) throw java.io.IOException("fixture write failed")
                        persistedRegistry.saveRegistry(registry)
                    }
                }
                val session = Session(backgroundScope, store, tokens, InMemoryOnboardingStore(), { "Pixel" },
                    httpClient = OkHttpClient.Builder().addInterceptor { throw java.io.IOException("offline") }.build(),
                    eventsFn = { _, _, _ -> flow { awaitCancellation() } })
                session.awaitRestored()
                val removal = launch { session.signOutAndAwait() }
                entered.await()
                removal.cancel()
                runCurrent()
                assertFalse(removal.isCompleted)
                release.complete(Unit)
                removal.join()
                val restarted = Session(backgroundScope, persistedRegistry, persistedTokens, InMemoryOnboardingStore(), { "Pixel" })
                restarted.awaitRestored()
                if (cut == RemovalBoundary.REGISTRY_WRITE_FAILED) {
                    assertEquals(connection.id, restarted.connection.value?.id)
                    assertEquals(bearer, persistedTokens.tokens[connection.id])
                } else {
                    assertNull(restarted.connection.value)
                    assertNull(persistedTokens.tokens[connection.id])
                    assertTrue(persistedRegistry.registry.connections.isEmpty())
                }
            }
        }
    }

    @Test
    fun accountSearchRetriesFromTheLastConnectedParent() = runTest {
        val origin = "https://mobile.example.invalid"
        val identity = "startupbot-mobile:$origin"
        val mobile = requireNotNull(Connection.parse(origin)).copy(id = "standalone", serverEnvironmentId = identity)
        val anchors = mutableListOf<String?>()
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            var status = 200
            val body = when (request.url.encodedPath) {
                "/.well-known/openmausbot/environment" -> """{"environmentId":"$identity","label":"Fixture"}"""
                "/api/threads/thread-1/messages" -> {
                    anchors.add(request.url.queryParameter("around"))
                    when (anchors.size) {
                        1 -> """{"messages":[{"id":"c","parentId":"b","role":"bot","kind":"text","at":3}],"hasMore":true,"activeLeafId":"d"}"""
                        2 -> { status = 503; "{}" }
                        else -> """{"messages":[{"id":"a","role":"bot","kind":"text","at":1},{"id":"b","parentId":"a","role":"bot","kind":"text","at":2}],"hasMore":false,"activeLeafId":"d"}"""
                    }
                }
                else -> error("Unexpected account request")
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(status).message("Fixture")
                .body(body.toResponseBody("application/json".toMediaType())).build()
        }.build()
        val bot = sampleBot.copy(activeLeafId = "d", hasMore = true, messages = listOf(
            Message("d", Message.Role.BOT, Message.Kind.TEXT, 4.0, parentId = "c"),
        ))
        val session = Session(backgroundScope, RegistryStore(ConnectionRegistry(listOf(mobile), mobile.id)),
            Tokens(mapOf(mobile.id to "sb_mobile_fixture")), InMemoryOnboardingStore(), { "Pixel" },
            httpClient = http, instancesFn = { emptyList() }, eventsFn = { _, _, _ -> flow {
                emit(StreamFrame(Frame.Hello(cursor = "account:1", resumed = false)))
                awaitCancellation()
            } }, hydrateFn = { _, _ -> Fleet(listOf(bot), emptyList()) })
        session.awaitRestored()
        session.connect()
        session.status.first { it == Session.Status.Live }
        assertEquals(listOf("d"), session.state.value.transcript(bot.threadId).map(Message::id))
        val hit = SearchHit(bot.threadId, "a", 1.0, Message.Role.BOT, Message.Kind.TEXT, "A", 0, 1,
            botId = bot.id, name = bot.name, onActivePath = true)
        assertNull(session.open(hit))
        assertEquals(listOf("c", "d"), session.state.value.transcript(bot.threadId).map(Message::id))
        assertEquals(true, session.state.value.hasMore[bot.threadId])
        assertNotNull(session.open(hit))
        assertEquals(listOf("a", "b", "c", "d"), session.state.value.visibleTranscript(bot.threadId).map(Message::id))
        assertEquals(false, session.state.value.hasMore[bot.threadId])
        assertEquals(listOf<String?>("c", "b", "b"), anchors)
        session.disconnect()
    }

    private fun accountEnvironment(identity: String) = OkHttpClient.Builder().addInterceptor { chain ->
        val request = chain.request()
        check(request.url.encodedPath == "/.well-known/openmausbot/environment")
        Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK")
            .body("""{"environmentId":"$identity","label":"Fixture"}""".toResponseBody("application/json".toMediaType())).build()
    }.build()

    @Test
    fun accountRotationKeepsThreadsStableUntilRevocation() = checkAccountRenewal(true)

    @Test
    fun accountRotationReportsOutageIfNoReadSucceeds() = checkAccountRenewal(false)

    private fun checkAccountRenewal(readable: Boolean) = runTest {
        val origin = "https://mobile.example.invalid"
        val identity = "startupbot-mobile:$origin"
        val mobile = requireNotNull(Connection.parse(origin)).copy(id = "standalone", serverEnvironmentId = identity)
        val close = CompletableDeferred<Unit>()
        val first = CompletableDeferred<Unit>()
        val second = CompletableDeferred<Unit>()
        val expire = CompletableDeferred<Unit>()
        var opens = 0
        var reads = 0
        val session = Session(backgroundScope, RegistryStore(ConnectionRegistry(listOf(mobile), mobile.id)),
            Tokens(mapOf(mobile.id to "sb_mobile_fixture")), InMemoryOnboardingStore(), { "Pixel" },
            httpClient = accountEnvironment(identity), instancesFn = { emptyList() }, eventsFn = { _, _, _ -> flow {
                when (++opens) {
                    1 -> {
                        emit(StreamFrame(Frame.Hello(cursor = "account:1", resumed = false)))
                        first.complete(Unit)
                        close.await()
                    }
                    2 -> {
                        second.complete(Unit)
                        expire.await()
                        throw APIError.Status(401)
                    }
                    else -> error("A rejected login must not reconnect")
                }
            } }, hydrateFn = { _, _ ->
                reads++
                if (reads > 2 || (reads == 2 && !readable)) awaitCancellation()
                Fleet(emptyList(), emptyList())
            })
        session.awaitRestored()
        session.connect()
        first.await()
        assertEquals(Session.Status.Live, session.status.value)
        close.complete(Unit)
        runCurrent()
        assertEquals(Session.Status.Live, session.status.value)
        advanceTimeBy(1_001)
        // OkHttp verifies the server identity off the virtual test clock.
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (!second.isCompleted && System.nanoTime() < deadline) {
            Thread.sleep(2)
            runCurrent()
        }
        assertTrue(second.isCompleted)
        assertEquals(Session.Status.Live, session.status.value)
        advanceTimeBy(3_100)
        assertEquals(2, reads)
        if (readable) {
            assertEquals(Session.Status.Live, session.status.value)
        } else {
            assertTrue(session.status.value is Session.Status.Offline)
        }
        expire.complete(Unit)
        runCurrent()
        assertEquals(Session.Status.Unauthorized, session.status.value)
        advanceTimeBy(10_000)
        assertEquals(Session.Status.Unauthorized, session.status.value)
        assertEquals(2, opens)
        session.disconnect()
    }

    @Test
    fun accountWithBufferedEventsLoadsHistoryButNeverInventsACursor() = runTest {
        val origin = "https://mobile.example.invalid"
        val identity = "startupbot-mobile:$origin"
        val mobile = requireNotNull(Connection.parse(origin)).copy(id = "standalone", serverEnvironmentId = identity)
        val started = CompletableDeferred<Unit>()
        val greeting = CompletableDeferred<Unit>()
        val http = accountEnvironment(identity)
        var snapshots = 0
        val session = Session(backgroundScope, RegistryStore(ConnectionRegistry(listOf(mobile), mobile.id)),
            Tokens(mapOf(mobile.id to "sb_mobile_fixture")), InMemoryOnboardingStore(), { "Pixel" },
            httpClient = http, instancesFn = { emptyList() }, eventsFn = { _, _, _ -> flow {
                started.complete(Unit)
                greeting.await()
                emit(StreamFrame(Frame.Hello(cursor = "account:1", resumed = false)))
                awaitCancellation()
            } }, hydrateFn = { _, _ -> snapshots++; Fleet(emptyList(), emptyList()) })
        session.awaitRestored()
        session.connect()
        started.await()
        advanceTimeBy(1_999)
        assertEquals(0, snapshots)
        advanceTimeBy(2)
        assertEquals(Session.Status.Live, session.status.value)
        assertNull(session.state.value.cursor)
        assertEquals(1, snapshots)
        greeting.complete(Unit)
        runCurrent()
        assertEquals("account:1", session.state.value.cursor)
        advanceTimeBy(30_000)
        assertEquals(2, snapshots)
        session.disconnect()
    }

    private enum class RemovalBoundary { TOKEN_REMOVED, REGISTRY_WRITE, REGISTRY_WRITE_FAILED }

    private val sampleBot = Bot(
        id = "bot-1",
        threadId = "thread-1",
        name = "Scout",
        title = "coder",
        description = "",
        notifications = true,
        color = "green",
        unread = false,
        modelSelection = ModelSelection("i", "m"),
        createdAt = 1.0,
    )

    private fun parkingUnauthorizedClient(
        started: CountDownLatch,
        release: CountDownLatch,
        parkOnce: AtomicBoolean,
    ): OkHttpClient = OkHttpClient.Builder().addInterceptor { chain ->
        if (parkOnce.compareAndSet(true, false)) {
            started.countDown()
            check(release.await(5, TimeUnit.SECONDS)) { "timed out waiting to release parked 401" }
        }
        unauthorizedResponse(chain.request())
    }.build()

    private fun unauthorizedResponse(request: okhttp3.Request): Response = Response.Builder()
        .request(request)
        .protocol(Protocol.HTTP_1_1)
        .code(401)
        .message("Unauthorized")
        .body("""{"error":"revoked"}""".toResponseBody("application/json".toMediaType()))
        .build()

    private class RegistryStore(initial: ConnectionRegistry) : ConnectionStore {
        var registry = initial
        override suspend fun load(): Connection? = registry.activeConnection
        override suspend fun save(connection: Connection) {
            registry = registry.upsert(connection)
        }
        override suspend fun clear() {
            registry = ConnectionRegistry()
        }
        override suspend fun loadRegistry() = ConnectionRegistryRestore(registry, migratedLegacyConnection = false)
        override suspend fun saveRegistry(registry: ConnectionRegistry) {
            this.registry = registry.normalized()
        }
    }

    private class Tokens(initial: Map<String, String>) : TokenStore {
        val tokens = initial.toMutableMap()
        override suspend fun save(connectionId: String, token: String) {
            tokens[connectionId] = token
        }
        override suspend fun read(connectionId: String): TokenStore.ReadResult =
            tokens[connectionId]?.let(TokenStore.ReadResult::Found) ?: TokenStore.ReadResult.Missing
        override suspend fun remove(connectionId: String) {
            tokens.remove(connectionId)
        }
    }
}
