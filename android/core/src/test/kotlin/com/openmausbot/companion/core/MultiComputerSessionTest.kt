// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.core

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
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
    private fun signedInDesktopFixture() = requireNotNull(Connection.parse("https://mobile.example.invalid")).copy(
        id = "mobile-" + "a".repeat(64), serverEnvironmentId = "startupbot-mobile:https://mobile.example.invalid",
    )

    @Test
    fun accountDesktopRejectsMissingOwnerUnknownPairingAlternateRouteAndAmbiguity() {
        val mobile = signedInDesktopFixture()
        val owner = requireNotNull(PhoneTwinOwner.from(mobile))
        val computer = requireNotNull(Connection.parse("https://desk.example.invalid"))
            .establishingRoutePolicyFromInvite().forNewPairing().copy(companionDeviceId = "first-device")
        val link = requireNotNull(AccountDesktopLink.create(owner.directoryKey, computer))
        val registry = ConnectionRegistry(listOf(mobile, computer), mobile.id, listOf(link))
        assertEquals(computer, registry.normalized().linkedComputer(owner))
        val otherRoute = requireNotNull(Connection.parse("https://another.example.invalid")?.activeEndpoint)
        val changed = registry.upsert(computer.resettingRoutePolicy(otherRoute), false)
        assertTrue(changed.accountDesktops.isEmpty())
        assertNull(changed.upsert(computer, false).linkedComputer(owner))
        assertNull(registry.upsert(computer.copy(companionDeviceId = "different"), false).linkedComputer(owner))
        assertNull(registry.upsert(computer.copy(companionDeviceId = null), false).linkedComputer(owner))
        val admin = computer.copy(serverEnvironmentId = "studio", serverScopes = listOf("admin"), companionDeviceId = null)
        assertNull(registry.upsert(admin, false).linkedComputer(owner))
        val adminLink = requireNotNull(AccountDesktopLink.create(owner.directoryKey, admin))
        assertFalse(adminLink.matches(admin.copy(serverEnvironmentId = "different")))
        assertFalse(adminLink.matches(admin.copy(serverScopes = listOf("client"))))
        assertFalse(adminLink.matches(admin.copy(companionDeviceId = "conflict")))
        assertTrue(computer.acceptsDesktopCredential("device-fixture"))
        assertFalse(computer.acceptsDesktopCredential("omb_sess_fixture"))
        assertFalse(admin.acceptsDesktopCredential("device-fixture"))
        assertTrue(admin.acceptsDesktopCredential("omb_sess_fixture"))
        for (invalid in listOf("", "sb_mobile_fixture", "omb_pair_fixture")) {
            assertFalse(computer.acceptsDesktopCredential(invalid))
            assertFalse(admin.acceptsDesktopCredential(invalid))
        }
        assertNull(registry.copy(accountDesktops = emptyList()).linkedComputer(owner))
        assertNull(registry.copy(accountDesktops = listOf(link.copy(owner = "other"))).linkedComputer(owner))
        assertNull(registry.copy(accountDesktops = listOf(link.copy(desktopId = "other"))).linkedComputer(owner))
        assertNull(registry.copy(accountDesktops = listOf(link.copy(pairingId = "stale"))).linkedComputer(owner))
        assertNull(registry.copy(accountDesktops = listOf(link, link.copy(desktopId = "other"))).linkedComputer(owner))
        assertNull(registry.upsert(computer.copy(allowedRouteKinds = null), false).linkedComputer(owner))
        assertNull(registry.upsert(computer.copy(serverEnvironmentId = "team", serverScopes = listOf("client")), false).linkedComputer(owner))
        val lan = requireNotNull(CompanionEndpoint.direct("192.168.1.20", 8080, priority = 0))
        assertNull(registry.upsert(computer.copy(activeEndpoint = lan), false).linkedComputer(owner))
        assertTrue(registry.upsert(computer.forNewPairing(), false).accountDesktops.isEmpty())
        assertTrue(registry.remove(computer.id).accountDesktops.isEmpty())
        assertTrue(registry.remove(mobile.id).accountDesktops.isEmpty())
        assertTrue(registry.removingLinksFor(mobile).accountDesktops.isEmpty())
        assertTrue(registry.removingLinksFor(computer).accountDesktops.isEmpty())
    }

    @Test
    fun accountDesktopIsNeverSelectedDuringProbeAndRequiresTheSameLiveOwnerOnTap() = runBlocking {
        val mobile = signedInDesktopFixture()
        val owner = requireNotNull(PhoneTwinOwner.from(mobile))
        val computer = requireNotNull(Connection.parse("https://desk.example.invalid"))
            .establishingRoutePolicyFromInvite().forNewPairing().copy(serverEnvironmentId = "studio", serverScopes = listOf("admin"))
        val link = requireNotNull(AccountDesktopLink.create(owner.directoryKey, computer))
        val store = RegistryStore(ConnectionRegistry(listOf(mobile, computer), mobile.id, listOf(link)))
        val tokens = Tokens(mapOf(mobile.id to "sb_mobile_fixture", computer.id to "desktop-fixture"))
        val requests = java.util.concurrent.ConcurrentLinkedQueue<okhttp3.Request>()
        var workspace = "unrelated"
        var health = "stale"
        var resultCode = 200
        var afterHealth: (() -> Unit)? = null
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            if (request.url.host == "desk.example.invalid") requests.add(request)
            val identity = if (request.url.host == "mobile.example.invalid") mobile.serverEnvironmentId else workspace
            val inventory = request.url.encodedPath == "/api/provider-diagnostics"
            if (inventory) afterHealth?.invoke()
            val now = System.currentTimeMillis()
            val body = if (!inventory) """{"environmentId":"$identity","label":"Fixture"}""" else
                """{"version":1,"cachedAt":$now,"truncated":false,"providers":[{"provider":"Codex","ordinal":1,
                  "healthState":"$health","healthAt":$now,"usageState":"unknown","windows":[]}]}"""
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1)
                .code(if (inventory) resultCode else 200).message("Fixture")
                .body(body.toResponseBody("application/json".toMediaType())).build()
        }.build()
        val greeted = Channel<String>()
        val jobs = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val session = Session(jobs, store, tokens, InMemoryOnboardingStore(), { "Pixel" }, httpClient = http,
                pairFn = { invited, _, _, _ ->
                    PairingOutcome(PairResponse("desktop-new", PairedDevice("device", "Pixel", 1.0, 1.0), "Studio"), invited)
                },
                eventsFn = { client, _, _ -> flow {
                    emit(StreamFrame(Frame.Hello("greeting:1", false), 1))
                    greeted.send(client.connection.id)
                    awaitCancellation()
                } },
                hydrateFn = { _, _ -> Fleet(emptyList(), emptyList()) }, instancesFn = { emptyList() },
                metadataFn = { throw APIError.Status(404) })
            suspend fun live(id: String) = withTimeout(5_000) {
                assertEquals(id, greeted.receive())
                assertEquals(id, session.connection.value?.id)
                assertEquals(Session.Status.Live, session.status.value)
            }
            session.awaitRestored()
            session.connect()
            live(mobile.id)
            val current = requireNotNull(session.phoneTwinScope)
            assertNull(session.accountDesktop(current) { false })
            assertNull(session.accountDesktop(current.copy(clientEpoch = current.clientEpoch + 1)) { true })
            assertNull(session.accountDesktop(current) { true })
            assertTrue(requests.isEmpty())
            tokens.save(computer.id, "omb_sess_fixture")
            assertNull(session.accountDesktop(current) { true })
            assertEquals("/.well-known/openmausbot/environment", requests.single().url.encodedPath)
            assertNull(requests.single().header("Authorization"))
            workspace = "studio"
            assertNull(session.accountDesktop(current) { true })
            health = "available"
            val verified = assertNotNull(session.accountDesktop(current) { true })
            assertEquals(mobile.id, store.registry.activeConnectionId)
            assertTrue(requests.all { it.url.isHttps && it.method == "GET" &&
                if (it.url.encodedPath == "/api/provider-diagnostics") it.header("Authorization") == "Bearer omb_sess_fixture"
                else it.url.encodedPath == "/.well-known/openmausbot/environment" && it.header("Authorization") == null })
            assertFalse(session.selectAccountDesktop(verified) { false })
            val idle = java.util.concurrent.atomic.AtomicBoolean(true)
            afterHealth = { idle.set(false) }
            assertFalse(session.selectAccountDesktop(verified) { idle.get() })
            assertEquals(mobile.id, store.registry.activeConnectionId)
            afterHealth = { tokens.tokens[computer.id] = "sb_mobile_wrong" }
            assertFalse(session.selectAccountDesktop(verified) { true })
            assertEquals(mobile.id, store.registry.activeConnectionId)
            afterHealth = null
            tokens.save(computer.id, "omb_sess_fixture")
            health = "unavailable"
            assertFalse(session.selectAccountDesktop(verified) { true })
            assertTrue(session.isAccountDesktopSaved(verified))
            health = "available"
            assertEquals(mobile.id, store.registry.activeConnectionId)
            assertTrue(session.selectAccountDesktop(verified) { true })
            live(computer.id)
            session.switchComputer(mobile.id)
            live(mobile.id)
            assertFalse(session.isAccountDesktopSaved(verified))
            assertFalse(session.selectAccountDesktop(verified) { true })
            resultCode = 401
            assertNull(session.accountDesktop(requireNotNull(session.phoneTwinScope)) { true })
            assertTrue(store.registry.accountDesktops.isEmpty())
            val fresh = requireNotNull(Connection.parse("https://new.example.invalid"))
            session.pair(fresh, "123456")
            assertEquals(owner.directoryKey, store.registry.accountDesktops.single().owner)
            assertEquals(store.registry.activeConnection?.localPairingId, store.registry.accountDesktops.single().pairingId)
            session.pair(fresh, "234567")
            assertTrue(store.registry.accountDesktops.isEmpty())
        } finally { jobs.cancel() }
    }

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
            mobileSharing = approvedPairedSharing(pro, "pro-token"),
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
            mobileSharing = approvedPairedSharing(pro, "pro-token"),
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
            mobileSharing = approvedPairedSharing(air, "air-token"),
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
            mobileSharing = approvedPairedSharing(air, "air-token"),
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
    fun accountGatewayCannotBeEditedAsAPairedComputer() = runTest {
        val mobile = requireNotNull(Connection.parse("https://mobile.example.invalid")).copy(
            id = "mobile", serverEnvironmentId = "startupbot-mobile:https://mobile.example.invalid",
        )
        val store = RegistryStore(ConnectionRegistry(listOf(mobile, air), mobile.id))
        val session = Session(backgroundScope, store,
            Tokens(mapOf(mobile.id to "sb_mobile_old", air.id to "air-token")),
            InMemoryOnboardingStore(), { "Pixel" },
            httpClient = OkHttpClient.Builder().addInterceptor { throw java.io.IOException("offline") }.build(),
            eventsFn = { _, _, _ -> flow { awaitCancellation() } })
        session.awaitRestored()
        assertEquals(mobile, session.connection.value)
        assertFalse(session.updateAddress("192.168.1.42"))
        assertFalse(session.updateAddressAndAwait("https://other.example.invalid"))
        assertFalse(session.updateAddressAndAwait("https://mobile.example.invalid:9443"))
        assertTrue(session.updateAddressAndAwait(requireNotNull(mobile.baseUrl).toString()))
        runCurrent()
        assertEquals(mobile, store.registry.activeConnection)
        assertEquals(mobile, session.connection.value)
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
    fun revocationClearsOnlyTheRevokedAccountsPortraitsWhenSwitchingComputers() = checkRevokedPortraits(switch = true)

    @Test
    fun revocationClearsTheCurrentAccountsPortraits() = checkRevokedPortraits(switch = false)

    private fun checkRevokedPortraits(switch: Boolean) = runTest {
        val origin = "https://mobile.example.invalid"
        val identity = "startupbot-mobile:$origin"
        val mobile = requireNotNull(Connection.parse(origin)).copy(id = "standalone", serverEnvironmentId = identity)
        val started = CompletableDeferred<Unit>()
        val expire = CompletableDeferred<Unit>()
        val erased = mutableListOf<String>()
        val session = Session(backgroundScope, RegistryStore(ConnectionRegistry(listOf(mobile, air), mobile.id)),
            Tokens(mapOf(mobile.id to "sb_mobile_fixture", air.id to "desktop")), InMemoryOnboardingStore(), { "Pixel" },
            forgetBotLooks = { erased.add(it) },
            httpClient = accountEnvironment(identity), instancesFn = { emptyList() }, eventsFn = { _, _, _ -> flow {
                if (started.isCompleted) awaitCancellation()
                emit(StreamFrame(Frame.Hello(cursor = "account:1", resumed = false)))
                started.complete(Unit)
                expire.await()
                throw APIError.Status(401)
            } }, hydrateFn = { _, _ -> Fleet(emptyList(), emptyList()) })
        session.awaitRestored()
        session.connect()
        started.await()
        assertEquals(Session.Status.Live, session.status.value)
        expire.complete(Unit)
        val statusBeforeSwitch = backgroundScope.async { session.status.value }
        if (switch) session.switchComputer(air.id)
        runCurrent()
        assertEquals(Session.Status.Unauthorized, statusBeforeSwitch.await())
        assertEquals(if (switch) air.id else mobile.id, session.connection.value?.id)
        assertEquals(listOf(mobile.id), erased)
        session.disconnect()
    }

    @Test
    fun queuedRevocationCannotClearPortraitsAfterSigningInAgain() = checkReplacementPortraits(failSave = false)

    @Test
    fun failedSignInDoesNotRetainRevokedPortraits() = checkReplacementPortraits(failSave = true)

    private fun checkReplacementPortraits(failSave: Boolean) = runTest {
        val origin = "https://mobile.example.invalid"
        val identity = "startupbot-mobile:$origin"
        val base = requireNotNull(Connection.parse(origin))
        val mobile = base.copy(id = "standalone", serverEnvironmentId = identity)
        val started = CompletableDeferred<Unit>()
        val expire = CompletableDeferred<Unit>()
        val saving = CompletableDeferred<Unit>()
        val resume = CompletableDeferred<Unit>()
        val saved = Tokens(mapOf(mobile.id to "sb_mobile_old"))
        val tokens = object : TokenStore by saved {
            override suspend fun save(connectionId: String, token: String) {
                saving.complete(Unit)
                resume.await()
                if (failSave) throw java.io.IOException("fixture write failed")
                saved.save(connectionId, token)
            }
        }
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val json = when (request.url.encodedPath) {
                "/mobile/login" -> """{"token":"sb_mobile_new","connectionId":"${mobile.id}","environment":{"environmentId":"$identity","label":"Fixture"}}"""
                "/.well-known/openmausbot/environment" -> """{"environmentId":"$identity","label":"Fixture"}"""
                else -> error("Unexpected fixture request")
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body(json.toResponseBody("application/json".toMediaType())).build()
        }.build()
        val erased = mutableListOf<String>()
        val session = Session(backgroundScope, RegistryStore(ConnectionRegistry(listOf(mobile), mobile.id)),
            tokens, InMemoryOnboardingStore(), { "Pixel" }, httpClient = http,
            forgetBotLooks = { erased.add(it) }, instancesFn = { emptyList() }, eventsFn = { _, _, _ -> flow {
                if (started.isCompleted) awaitCancellation()
                emit(StreamFrame(Frame.Hello(cursor = "account:1", resumed = false)))
                started.complete(Unit)
                expire.await()
                throw APIError.Status(401)
            } }, hydrateFn = { _, _ -> Fleet(emptyList(), emptyList()) })
        session.awaitRestored()
        session.connect()
        started.await()
        val login = async { runCatching { session.signInToMobile(base, "user@example.invalid", "123456", false) } }
        saving.await()
        expire.complete(Unit)
        runCurrent()
        assertEquals(Session.Status.Unauthorized, session.status.value)
        resume.complete(Unit)
        val result = login.await()
        runCurrent()
        if (failSave) {
            assertTrue(result.exceptionOrNull() is java.io.IOException)
            assertEquals("sb_mobile_old", saved.tokens[mobile.id])
            assertEquals(listOf(mobile.id), erased)
        } else {
            result.getOrThrow()
            assertEquals("sb_mobile_new", saved.tokens[mobile.id])
            assertTrue(erased.isEmpty())
        }
        session.disconnect()
    }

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

    @Test fun companyIndexRejectsOldAccountSnapshotAndLateUnauthorized() = runTest {
        val address = "https://mobile.example.invalid"
        val identity = "startupbot-mobile:$address"
        val first = requireNotNull(Connection.parse(address)).copy(id = "company-first", serverEnvironmentId = identity)
        val second = first.copy(id = "company-second")
        val a = "sb_mobile_" + "A".repeat(43)
        val b = "sb_mobile_" + "B".repeat(43)
        val started = CountDownLatch(1)
        val release = CountDownLatch(1)
        val calls = mutableListOf<String>()
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val who = if (req.header("Authorization") == "Bearer $a") "alice" else "bob"
            var status = 200
            val json = when (req.url.encodedPath) {
                "/.well-known/openmausbot/environment" -> """{"environmentId":"$identity","label":"Fixture"}"""
                "/api/today" -> """{"lines":[],"moreLines":0,"reminders":[],"opcAccount":"$who"}"""
                "/api/reminders" -> """{"account":"$who","revision":0,"reminders":[]}"""
                "/api/mobile-history" -> """{"account":"$who","historyGeneration":11}"""
                "/api/opc" -> {
                    assertEquals("11", req.header("X-StartupBot-History-Generation"))
                    calls.add(who)
                    if (who == "alice") {
                        started.countDown(); check(release.await(5, TimeUnit.SECONDS)); status = 401
                        """{"error":"signed_out"}"""
                    } else """{"version":0,"companies":[]}"""
                }
                else -> error("Unexpected request " + req.url.encodedPath)
            }
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(status).message("Fixture").header("Content-Type","application/json")
                .body(json.toResponseBody("application/json".toMediaType())).build()
        }.build()
        val session = Session(backgroundScope, RegistryStore(ConnectionRegistry(listOf(first, second), first.id)),
            Tokens(mapOf(first.id to a, second.id to b)), InMemoryOnboardingStore(), { "Pixel" },
            httpClient = http, instancesFn = { emptyList() }, eventsFn = { _, _, _ -> flow {
                emit(StreamFrame(Frame.Hello(cursor = "account:1", resumed = false))); awaitCancellation()
            } }, hydrateFn = { _, _ -> Fleet(emptyList(), emptyList()) })
        session.awaitRestored(); session.connect(); session.status.first { it == Session.Status.Live }
        session.companyReadScope.first { it != null }
        val old = assertNotNull(session.mobileToday(first.id, 0)?.company)
        val pending = async { old.read() }; runCurrent()
        try {
            val end = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
            while (!started.await(10, TimeUnit.MILLISECONDS) && System.nanoTime() < end) runCurrent()
            assertEquals(0L, started.count)
            session.switchComputer(second.id); runCurrent()
            session.status.first { it == Session.Status.Live }
            session.companyReadScope.first { it != null }
        } finally { release.countDown() }
        assertNull(pending.await())
        assertNull(old.read())
        assertEquals(Session.Status.Live, session.status.value)
        val current = assertNotNull(session.mobileToday(second.id, 0)?.company)
        assertNotNull(current.read())
        assertEquals(listOf("alice", "bob"), calls)
    }


    @Test fun companyLoginPrivateReadSaveAndAccountChangeNeverReplayOrMixRecords() = companyLoginPrivateAccess(false)
    @Test fun companyReviewersWithProfilePermissionCanManagePrivateDataWithoutChangingIdentityRules() =
        companyLoginPrivateAccess(true)

    private fun companyLoginPrivateAccess(mixed: Boolean) = runTest {
        val flags = if (mixed) ""","reviewOnly":true,"profileAccess":true""" else ""
        val address = "https://mobile.example.invalid"
        val environment = """{"environmentId":"startupbot-mobile:$address","label":"Fixture"}"""
        val connectionId = "mobile-" + "a".repeat(64)
        val token = "sb_mobile_" + "Q".repeat(43)
        val id = "11111111-1111-4111-8111-111111111111"
        val other = "22222222-2222-4222-8222-222222222222"
        val owner = java.util.concurrent.atomic.AtomicReference("owner")
        val calls = java.util.concurrent.ConcurrentLinkedQueue<String>()
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val json = when (req.url.encodedPath) {
                "/mobile/login" -> {
                    check(req.header("Authorization") == null && req.header("Origin") == address)
                    """{"token":"$token","environment":$environment,"connectionId":"$connectionId"}"""
                }
                "/.well-known/openmausbot/environment" -> environment
                "/api/mobile-history" -> """{"account":"${owner.get()}","historyGeneration":1}"""
                "/api/opc" -> {
                    check(req.header("Authorization") == "Bearer $token")
                    check(req.header("X-StartupBot-History-Generation") == "1")
                    val buffer = okio.Buffer()
                    req.body!!.writeTo(buffer)
                    val body = CompanionJson.parseToJsonElement(buffer.readUtf8()) as kotlinx.serialization.json.JsonObject
                    check(body["account"] == kotlinx.serialization.json.JsonPrimitive("owner"))
                    val action = (body.getValue("action") as kotlinx.serialization.json.JsonPrimitive).content
                    calls.add(action)
                    when (action) {
                        "list" -> """{"version":2,"companies":[{"id":"$id","revision":7,"name":"HQ"}]$flags}"""
                        "read" -> """{"id":"$id","name":"HQ","revision":7,"paused":false,"revoked":false,"stale":false,"available":[],"tasks":[],"registrationAvailable":true}"""
                        "registrationRead" -> """{"id":"$id","revision":0,"registration":null}"""
                        "memoryList" -> """{"id":"$id","companies":[{"id":"$id","name":"HQ","paused":false,"work":[]}],"items":[]}"""
                        "memorySave" -> """{"key":"$other","revision":1,"kind":"note","title":"HQ","note":"Private","location":"","approved":false,"companyIds":["$id"],"workIds":[]}"""
                        "registrationSave" -> {
                            check(body["revision"] == kotlinx.serialization.json.JsonPrimitive(0))
                            """{"id":"$id","revision":1,"registration":${body["registration"]}}"""
                        }
                        else -> error("Unexpected operation")
                    }
                }
                else -> error("Unexpected route")
            }
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(200).message("Fixture")
                .header("Content-Type", "application/json").body(json.toResponseBody("application/json".toMediaType())).build()
        }.build()
        val session = Session(backgroundScope, RegistryStore(ConnectionRegistry()), Tokens(emptyMap()),
            InMemoryOnboardingStore(), { "Pixel" }, httpClient = http, instancesFn = { emptyList() },
            eventsFn = { _, _, _ -> flow {
                emit(StreamFrame(Frame.Hello(cursor = "account:1", resumed = false))); awaitCancellation()
            } }, hydrateFn = { _, _ -> Fleet(emptyList(), emptyList()) })
        session.awaitRestored()
        assertNull(session.companyReadScope.value)
        session.signInToMobile(requireNotNull(Connection.parse(address)), "member@example.invalid", "123456", false)
        session.status.first { it == Session.Status.Live }
        val attempt = assertNotNull(session.companyReadScope.first { it != null })
        assertTrue(calls.isEmpty())
        val workspace = session.companyWorkspace(connectionId, attempt) { true }
        val details = CompanyRegistration(id, 0, BusinessRegistration("HQ Limited", "AB-1"))
        val dispatches = mutableListOf<String>()
        suspend fun registration(company: String, change: CompanyRegistration?) =
            workspace.registration(company, change) { dispatches.add(calls.last()) }
        assertEquals(mixed, workspace.index.reviewOnly)
        assertTrue(workspace.index.canManageProfiles)
        val saveMemory = MemoryRequest.Save(MemoryItem.new(id).copy(title = "HQ", note = "Private"))
        assertFailsWith<IllegalArgumentException> { workspace.memory(id, MemoryRequest.Load) }
        assertFailsWith<IllegalArgumentException> { registration(id, null) }
        workspace.perform(CompanyOperation.Read(id))
        assertFailsWith<IllegalArgumentException> { registration(other, null) }
        assertFailsWith<IllegalArgumentException> { registration(id, details) }
        assertEquals(CompanyRegistration(id, 0, null), registration(id, null))
        assertTrue(dispatches.isEmpty())
        owner.set("different")
        assertFailsWith<CompanyWorkspace.ScopeChanged> { registration(id, details) }
        assertTrue(dispatches.isEmpty())
        owner.set("owner")
        assertEquals(details.copy(revision = 1), registration(id, details))
        assertFailsWith<IllegalArgumentException> { registration(id, details) }
        assertFailsWith<IllegalArgumentException> { registration(id, details.copy(revision = 1)) }
        assertFailsWith<IllegalArgumentException> { workspace.memory(other, MemoryRequest.Load) }
        assertFailsWith<IllegalArgumentException> { workspace.memory(id, saveMemory) }
        assertEquals(id, (workspace.memory(id, MemoryRequest.Load) as CompanyMemory).id)
        assertEquals(other, (workspace.memory(id, saveMemory) as MemoryItem).key)
        assertFailsWith<IllegalArgumentException> { workspace.memory(id, saveMemory) }
        owner.set("different")
        assertFailsWith<CompanyWorkspace.ScopeChanged> { workspace.memory(id, MemoryRequest.Load) }
        assertFailsWith<CompanyWorkspace.ScopeChanged> { registration(id, null) }
        assertFailsWith<CompanyWorkspace.ScopeChanged> { session.companyWorkspace(connectionId, attempt, workspace.scopeKey) { true } }
        assertEquals(listOf("registrationRead"), dispatches)
        assertEquals(listOf("list", "read", "registrationRead", "registrationSave", "memoryList", "memorySave"), calls.toList())
        session.disconnect()
    }

    @Test fun companyUploadDismissalOnlyDiscardsWhileAccountAndHistoryRemainCurrent() = runTest {
        val address = "https://mobile.example.invalid"
        val identity = "startupbot-mobile:$address"
        val phone = requireNotNull(Connection.parse(address)).copy(id = "memory-phone", serverEnvironmentId = identity)
        val token = "sb_mobile_owned1_" + "Q".repeat(43)
        val id = "11111111-1111-4111-8111-111111111111"
        val visible = AtomicBoolean(true)
        val history = AtomicInteger(2)
        val owner = java.util.concurrent.atomic.AtomicReference("owner")
        val uploads = java.util.concurrent.ConcurrentLinkedQueue<String>()
        val discarded = java.util.concurrent.ConcurrentLinkedQueue<String>()
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val json = when (req.url.encodedPath) {
                "/.well-known/openmausbot/environment" -> """{"environmentId":"$identity","label":"Fixture"}"""
                "/api/mobile-history" -> """{"account":"${owner.get()}","historyGeneration":${history.get()}}"""
                "/api/opc" -> {
                    assertEquals("Bearer $token", req.header("Authorization"))
                    assertEquals("2", req.header("X-StartupBot-History-Generation"))
                    assertTrue(req.body!!.isOneShot())
                    val buffer = okio.Buffer()
                    req.body!!.writeTo(buffer)
                    val body = CompanionJson.parseToJsonElement(buffer.readUtf8()) as kotlinx.serialization.json.JsonObject
                    assertEquals(kotlinx.serialization.json.JsonPrimitive("owner"), body["account"])
                    when ((body.getValue("action") as kotlinx.serialization.json.JsonPrimitive).content) {
                        "list" -> """{"version":2,"companies":[{"id":"$id","revision":1,"name":"Shop"}]}"""
                        "read" -> """{"id":"$id","name":"Shop","revision":1,"paused":false,"revoked":false,"stale":false,"available":[],"tasks":[],"registrationAvailable":true}"""
                        "memoryList" -> """{"id":"$id","companies":[{"id":"$id","name":"Shop","paused":false,"work":[]}],"items":[]}"""
                        "memoryPart" -> {
                            assertEquals(kotlinx.serialization.json.JsonPrimitive(id), body["id"])
                            val upload = (body.getValue("upload") as kotlinx.serialization.json.JsonPrimitive).content
                            if (body["discard"] == kotlinx.serialization.json.JsonPrimitive(true)) {
                                assertFalse(visible.get())
                                discarded.add(upload)
                                """{"id":"$id","upload":"$upload","discarded":true}"""
                            } else {
                                uploads.add(upload)
                                visible.set(false)
                                if (uploads.size == 2) history.incrementAndGet()
                                if (uploads.size == 3) owner.set("other")
                                """{"id":"$id","upload":"$upload","part":0}"""
                            }
                        }
                        else -> error("No save or retry after dismissal")
                    }
                }
                else -> error("Unexpected route")
            }
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(200).message("Fixture")
                .header("Content-Type", "application/json").body(json.toResponseBody()).build()
        }.build()
        val session = Session(backgroundScope, RegistryStore(ConnectionRegistry(listOf(phone), phone.id)),
            Tokens(mapOf(phone.id to token)), InMemoryOnboardingStore(), { "Pixel" }, httpClient = http,
            instancesFn = { emptyList() }, eventsFn = { _, _, _ -> flow {
                emit(StreamFrame(Frame.Hello(cursor = "account:1", resumed = false))); awaitCancellation()
            } }, hydrateFn = { _, _ -> Fleet(emptyList(), emptyList()) })
        session.awaitRestored()
        session.connect()
        session.status.first { it == Session.Status.Live }
        val attempt = assertNotNull(session.companyReadScope.first { it != null })
        val workspace = session.companyWorkspace(phone.id, attempt, presented = visible::get)
        workspace.perform(CompanyOperation.Read(id))
        val file = MemoryAttachment(MemoryFile("guide.txt", "text/plain", 1), byteArrayOf(65))
        val save = MemoryRequest.Save(MemoryItem.new(id).copy(title = "Guide"), file)
        repeat(3) {
            visible.set(true)
            history.set(2)
            owner.set("owner")
            workspace.memory(id, MemoryRequest.Load)
            assertFailsWith<kotlinx.coroutines.CancellationException> {
                withContext(Dispatchers.Default) { workspace.memory(id, save) }
            }
        }
        assertEquals(3, uploads.distinct().size)
        assertEquals(listOf(uploads.first()), discarded.toList())
        session.disconnect()
    }

    @Test fun companyWorkspaceRequiresCurrentGreetingHistoryAndPresentationBeforeEveryAction() = runTest {
        val address = "https://mobile.example.invalid"
        val identity = "startupbot-mobile:$address"
        val phone = requireNotNull(Connection.parse(address)).copy(id = "company-phone", serverEnvironmentId = identity)
        val token = "sb_mobile_review1_" + "Q".repeat(43)
        val id = "11111111-1111-4111-8111-111111111111"
        val generation = AtomicInteger(2)
        val calls = AtomicInteger()
        val visible = AtomicBoolean(true)
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val json = when (req.url.encodedPath) {
                "/.well-known/openmausbot/environment" -> """{"environmentId":"$identity","label":"Fixture"}"""
                "/api/mobile-history" -> """{"account":"owner","historyGeneration":${generation.get()}}"""
                "/api/opc" -> {
                    assertEquals("Bearer $token", req.header("Authorization"))
                    assertEquals("2", req.header("X-StartupBot-History-Generation"))
                    val buffer = okio.Buffer()
                    req.body!!.writeTo(buffer)
                    val action = CompanionJson.parseToJsonElement(buffer.readUtf8()) as kotlinx.serialization.json.JsonObject
                    calls.incrementAndGet()
                    when ((action["action"] as kotlinx.serialization.json.JsonPrimitive).content) {
                        "list" -> """{"version":2,"companies":[{"id":"$id","revision":1,"name":"Shop"}],"reviewOnly":true}"""
                        "read" -> """{"id":"$id","name":"Shop","revision":1,"paused":false,"revoked":false,"stale":false,"available":[],"tasks":[]}"""
                        else -> error("Unapproved write")
                    }
                }
                else -> error("Unexpected request " + req.url.encodedPath)
            }
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(200).message("Fixture")
                .header("Content-Type", "application/json").body(json.toResponseBody("application/json".toMediaType())).build()
        }.build()
        val session = Session(backgroundScope, RegistryStore(ConnectionRegistry(listOf(phone), phone.id)),
            Tokens(mapOf(phone.id to token)), InMemoryOnboardingStore(), { "Pixel" }, httpClient = http,
            instancesFn = { emptyList() }, eventsFn = { _, _, _ -> flow {
                emit(StreamFrame(Frame.Hello(cursor = "account:1", resumed = false))); awaitCancellation()
            } }, hydrateFn = { _, _ -> Fleet(emptyList(), emptyList()) })
        session.awaitRestored()
        session.connect()
        session.status.first { it == Session.Status.Live }
        val attempt = assertNotNull(session.companyReadScope.first { it != null })
        assertFailsWith<kotlinx.coroutines.CancellationException> {
            session.companyWorkspace(phone.id, "old-attempt", presented = visible::get)
        }
        val workspace = session.companyWorkspace(phone.id, attempt, presented = visible::get)
        assertTrue(workspace.index.reviewOnly)
        val open = CompanyOperation.Read(id)
        assertEquals("Shop", workspace.perform(open).name)
        assertFailsWith<IllegalArgumentException> { workspace.perform(CompanyOperation.Pause(true)) }
        visible.set(false)
        assertFailsWith<kotlinx.coroutines.CancellationException> { workspace.perform(open) }
        visible.set(true)
        generation.incrementAndGet()
        assertFailsWith<CompanyWorkspace.ScopeChanged> { workspace.perform(open) }
        assertFailsWith<CompanyWorkspace.ScopeChanged> {
            session.companyWorkspace(phone.id, attempt, workspace.scopeKey, visible::get)
        }
        assertEquals(2, calls.get())
    }

    @Test fun companyIndexSameClientReconnectDropsLate200() = companyIndexReconnect(200)
    @Test fun companyIndexSameClientReconnectDropsLate401() = companyIndexReconnect(401)

    private fun companyIndexReconnect(oldStatus: Int) = runTest {
        val address = "https://mobile.example.invalid"
        val identity = "startupbot-mobile:$address"
        val mobile = requireNotNull(Connection.parse(address)).copy(id = "company-reconnect", serverEnvironmentId = identity)
        val token = "sb_mobile_" + "C".repeat(43)
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        val calls = AtomicInteger()
        val firstEnd = CompletableDeferred<Unit>()
        val attempts = AtomicInteger()
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            var status = 200
            val json = when(req.url.encodedPath) {
                "/.well-known/openmausbot/environment" -> """{"environmentId":"$identity","label":"Fixture"}"""
                "/api/today" -> """{"lines":[],"moreLines":0,"reminders":[],"opcAccount":"alice"}"""
                "/api/reminders" -> """{"account":"alice","revision":0,"reminders":[]}"""
                "/api/mobile-history" -> """{"account":"alice","historyGeneration":5}"""
                "/api/opc" -> {
                    assertEquals("5", req.header("X-StartupBot-History-Generation"))
                    if(calls.incrementAndGet() == 1) {
                        entered.countDown(); check(release.await(5,TimeUnit.SECONDS)); status = oldStatus
                        if(oldStatus == 401) """{"error":"signed_out"}""" else """{"version":1,"companies":[{"id":"a1234567-1234-4abc-9abc-123456789abc","revision":1,"name":"Old company"}]}"""
                    } else """{"version":0,"companies":[]}"""
                }
                else -> error("Unexpected request")
            }
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(status).message("Fixture")
                .header("Content-Type","application/json").body(json.toResponseBody("application/json".toMediaType())).build()
        }.build()
        val session=Session(backgroundScope,RegistryStore(ConnectionRegistry(listOf(mobile),mobile.id)),
            Tokens(mapOf(mobile.id to token)),InMemoryOnboardingStore(),{"Pixel"},
            httpClient=http,instancesFn={emptyList()},eventsFn={_,_,_->flow{
                val attempt=attempts.incrementAndGet()
                emit(StreamFrame(Frame.Hello(cursor="account:$attempt",resumed=false)))
                if(attempt==1)firstEnd.await() else awaitCancellation()
            }},hydrateFn={_,_->Fleet(emptyList(),emptyList())})
        session.awaitRestored();session.connect()
        val first=assertNotNull(session.companyReadScope.first{it!=null})
        val epoch=session.clientEpoch.value
        val old=assertNotNull(session.mobileToday(mobile.id,0)?.company)
        val pending=async{old.read()};runCurrent()
        try {
            val deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(5)
            while(!entered.await(10,TimeUnit.MILLISECONDS)&&System.nanoTime()<deadline)runCurrent()
            assertEquals(0L,entered.count)
            firstEnd.complete(Unit);runCurrent()
            assertNull(session.companyReadScope.value)
            assertNull(old.read());assertEquals(1,calls.get())
            advanceTimeBy(1001);runCurrent()
            val fresh=session.companyReadScope.first{it!=null&&it!=first}
            assertNotEquals(first,fresh);assertEquals(epoch,session.clientEpoch.value)
            assertNull(old.read());assertEquals(1,calls.get())
        } finally { release.countDown() }
        assertNull(pending.await());assertEquals(Session.Status.Live,session.status.value)
        val new=assertNotNull(session.mobileToday(mobile.id,0)?.company)
        assertNotEquals(old.scopeKey,new.scopeKey)
        assertEquals(emptyList(),assertNotNull(new.read()).companies)
        assertEquals(2,calls.get())
        session.disconnect();assertNull(session.companyReadScope.value)
    }

    @Test fun usageQuotaDropsLate401AfterNewGreeting() = usageResponse("quota-v1", 401)
    @Test fun usageQuotaDropsLateSuccessAfterNewGreeting() = usageResponse("quota-v1", 200)
    @Test fun usageBalanceDropsLate401AfterNewGreeting() = usageResponse("models-v1", 401)
    @Test fun usageBalanceDropsLateSuccessAfterNewGreeting() = usageResponse("models-v1", 200)
    @Test fun usageQuotaCurrent401StillRevokes() = usageResponse("quota-v1", 401, reconnect = false)
    @Test fun usageBalanceCurrent401StillRevokes() = usageResponse("models-v1", 401, reconnect = false)

    private fun usageResponse(header: String, code: Int, reconnect: Boolean = true) = runTest {
        val mobile = signedInDesktopFixture()
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        val resume = CompletableDeferred<Unit>()
        val attempts = AtomicInteger()
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val usage = req.url.encodedPath == "/api/account-usage"
            val json = when (req.url.encodedPath) {
                "/.well-known/openmausbot/environment" -> """{"environmentId":"${mobile.serverEnvironmentId}","label":"Fixture"}"""
                "/api/mobile-history" -> """{"account":"alice","historyGeneration":1}"""
                "/api/account-usage" -> {
                    check(req.header("X-StartupBot-Usage") == header)
                    entered.countDown()
                    check(release.await(5, TimeUnit.SECONDS))
                    if (code == 401) """{"error":"signed_out"}"""
                    else """{"account":"alice","unit":"microUSD","checkedAt":1,"engines":[],"available":42,
                        "expires":null,"byokTodayUTC":{"settled":0,"pending":0}}"""
                }
                else -> error("Unexpected usage operation")
            }
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(if (usage) code else 200)
                .message("Fixture").header("Content-Type", "application/json")
                .body(json.toResponseBody("application/json".toMediaType())).build()
        }.build()
        val session = Session(backgroundScope, RegistryStore(ConnectionRegistry(listOf(mobile), mobile.id)),
            Tokens(mapOf(mobile.id to ("sb_mobile_" + "E".repeat(43)))), InMemoryOnboardingStore(), { "Pixel" },
            httpClient = http, instancesFn = { emptyList() }, eventsFn = { _, _, _ -> flow {
                val n = attempts.incrementAndGet()
                emit(StreamFrame(Frame.Hello(cursor = "account:$n", resumed = false)))
                if (n == 1) resume.await() else awaitCancellation()
            } }, hydrateFn = { _, _ -> Fleet(emptyList(), emptyList()) })
        session.awaitRestored()
        session.connect()
        val first = session.workspaceLiveEpoch.first { it > 0 }
        val epoch = session.clientEpoch.value
        suspend fun read() = if (header == "quota-v1") session.engineQuota(mobile.id, false)?.checkedAt
            else session.mobileUsageRequest(mobile.id) { it.accountUsage(it.mobileHistoryScope().account).available }
        val pending = async { read() }
        try {
            awaitHttpAtCurrentTime { entered.count == 0L }
            if (reconnect) {
                resume.complete(Unit)
                runCurrent()
                advanceTimeBy(1001)
                awaitHttpAtCurrentTime { session.workspaceLiveEpoch.value > first && session.status.value == Session.Status.Live && attempts.get() == 2 }
                assertEquals(epoch, session.clientEpoch.value)
            }
        } finally { release.countDown() }
        assertNull(pending.await())
        assertEquals(if (reconnect) Session.Status.Live else Session.Status.Unauthorized, session.status.value)
        if (reconnect && code == 200) assertEquals(if (header == "quota-v1") 1L else 42L, read())
        session.disconnect()
    }

    @Test fun staleToday401CannotRevokeNewCompanyGreeting() = todayUnauthorized("/api/today", true)
    @Test fun staleReminder401CannotRevokeNewCompanyGreeting() = todayUnauthorized("/api/reminders", true)
    @Test fun currentToday401RevokesEvenWithBufferedHello() = todayUnauthorized("/api/today", false)
    @Test fun currentReminder401RevokesEvenWithBufferedHello() = todayUnauthorized("/api/reminders", false)

    private fun todayUnauthorized(delayed: String, reconnect: Boolean) = runTest {
        val address = "https://mobile.example.invalid"
        val identity = "startupbot-mobile:$address"
        val mobile = requireNotNull(Connection.parse(address)).copy(id = "today-auth", serverEnvironmentId = identity)
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        val resume = CompletableDeferred<Unit>()
        val attempts = AtomicInteger()
        val calls = AtomicInteger()
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val path = req.url.encodedPath
            val deny = path == delayed && calls.incrementAndGet() == 1
            val json = if (deny) {
                entered.countDown()
                check(release.await(5, TimeUnit.SECONDS))
                """{"error":"signed_out"}"""
            } else when (path) {
                "/.well-known/openmausbot/environment" -> """{"environmentId":"$identity","label":"Fixture"}"""
                "/api/today" -> """{"lines":[],"moreLines":0,"reminders":[],"opcAccount":"alice"}"""
                "/api/reminders" -> """{"account":"alice","revision":0,"reminders":[]}"""
                else -> error("Unexpected Company operation")
            }
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(if (deny) 401 else 200)
                .message("Fixture").header("Content-Type", "application/json")
                .body(json.toResponseBody("application/json".toMediaType())).build()
        }.build()
        val session = Session(backgroundScope, RegistryStore(ConnectionRegistry(listOf(mobile), mobile.id)),
            Tokens(mapOf(mobile.id to ("sb_mobile_" + "E".repeat(43)))), InMemoryOnboardingStore(), { "Pixel" },
            httpClient = http, instancesFn = { emptyList() }, eventsFn = { _, _, _ -> flow {
                val n = attempts.incrementAndGet()
                emit(StreamFrame(Frame.Hello(cursor = "account:$n", resumed = false)))
                if (n == 1) {
                    resume.await()
                    if (!reconnect) emit(StreamFrame(Frame.Hello(cursor = "buffered", resumed = true)))
                } else awaitCancellation()
            } }, hydrateFn = { _, _ -> Fleet(emptyList(), emptyList()) })
        session.awaitRestored()
        session.connect()
        val first = assertNotNull(session.companyReadScope.first { it != null })
        val pending = async { session.mobileToday(mobile.id, 0) }
        runCurrent()
        try {
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
            while (!entered.await(10, TimeUnit.MILLISECONDS) && System.nanoTime() < deadline) runCurrent()
            assertEquals(0L, entered.count)
            if (reconnect) {
                resume.complete(Unit)
                runCurrent()
                advanceTimeBy(1001)
                runCurrent()
                session.companyReadScope.first { it != null && it != first }
            }
        } finally { release.countDown() }
        assertNull(pending.await())
        if (reconnect) {
            assertEquals(Session.Status.Live, session.status.value)
            assertNotEquals(first, assertNotNull(session.companyReadScope.value))
            assertNotNull(session.mobileToday(mobile.id, 0)?.company)
        } else {
            assertEquals(Session.Status.Unauthorized, session.status.value)
            assertNull(session.companyReadScope.value)
            resume.complete(Unit)
            runCurrent()
            assertNull(session.companyReadScope.value)
            assertEquals(Session.Status.Unauthorized, session.status.value)
            assertNull(session.mobileToday(mobile.id, 0))
            assertEquals(1, calls.get())
        }
        session.disconnect()
    }

    private fun TestScope.awaitHttpAtCurrentTime(done: () -> Boolean) {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (!done() && System.nanoTime() < deadline) {
            runCurrent()
            if (!done()) Thread.sleep(2)
        }
        runCurrent()
        assertTrue(done(), "HTTP did not settle before the real-time deadline")
    }

    @Test fun createReminderStopsIfStreamChangesDuringPreflight() = lateReminderWrite(false, null)
    @Test fun updateReminderStopsIfStreamChangesDuringPreflight() = lateReminderWrite(true, null)
    @Test fun createReminderDropsOldSuccess() = lateReminderWrite(false, 200)
    @Test fun updateReminderDropsOldSuccess() = lateReminderWrite(true, 200)
    @Test fun createReminderDropsOldUnauthorized() = lateReminderWrite(false, 401)
    @Test fun updateReminderDropsOldUnauthorized() = lateReminderWrite(true, 401)

    private fun lateReminderWrite(updating: Boolean, oldStatus: Int?) = runTest {
        val address = "https://mobile.example.invalid"
        val identity = "startupbot-mobile:$address"
        val mobile = requireNotNull(Connection.parse(address)).copy(id = "write", serverEnvironmentId = identity)
        val environment = "/.well-known/openmausbot/environment"
        val writePath = if (updating) "/api/reminders/update" else "/api/reminders/create"
        val holdPath = if (oldStatus == null) environment else writePath
        val held = CountDownLatch(1)
        val release = CountDownLatch(1)
        val park = AtomicBoolean(false)
        val attempts = AtomicInteger()
        val writes = AtomicInteger()
        val calls = AtomicInteger()
        val close = CompletableDeferred<Unit>()
        val answer = AtomicInteger(oldStatus ?: 200)
        val list = """{"account":"alice","revision":42,"canEdit":true,"reminders":[{"id":"one","title":"First","time":"09:00","timeZone":"UTC","nextAt":1}]}"""
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            calls.incrementAndGet()
            if (path == holdPath && park.compareAndSet(true, false)) {
                held.countDown()
                check(release.await(10, TimeUnit.SECONDS))
            }
            var code = 200
            val json = when (path) {
                environment -> """{"environmentId":"$identity","label":"Fixture"}"""
                "/api/today" -> """{"lines":[],"moreLines":0,"reminders":[],"opcAccount":"alice"}"""
                "/api/reminders" -> list
                writePath -> {
                    check(request.method == "POST")
                    writes.incrementAndGet()
                    code = answer.get()
                    if (code == 401) """{"error":"signed_out"}""" else list
                }
                else -> error("Unexpected request $path")
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("Fixture")
                .body(json.toResponseBody("application/json".toMediaType())).build()
        }.build()
        val session = Session(backgroundScope, RegistryStore(ConnectionRegistry(listOf(mobile), mobile.id)),
            Tokens(mapOf(mobile.id to ("sb_mobile_" + "M".repeat(43)))), InMemoryOnboardingStore(), { "Pixel" },
            httpClient = http, instancesFn = { emptyList() }, eventsFn = { _, _, _ -> flow {
                val n = attempts.incrementAndGet()
                emit(StreamFrame(Frame.Hello(cursor = "account:$n", resumed = n > 1)))
                if (n == 1) close.await() else awaitCancellation()
            } }, hydrateFn = { _, _ -> Fleet(emptyList(), emptyList()) })

        suspend fun write(snapshot: Session.TodaySnapshot) =
            snapshot.editMobileReminder(if (updating) "one" else "two", "Changed", "10:00", "UTC", updating)

        session.awaitRestored()
        session.connect()
        val first = assertNotNull(session.companyReadScope.first { it != null })
        val epoch = session.clientEpoch.value
        val old = assertNotNull(session.mobileToday(mobile.id, 0))
        park.set(true)
        val pending = async { write(old) }
        try {
            awaitHttpAtCurrentTime { held.count == 0L }
            close.complete(Unit)
            runCurrent()
            assertNull(session.companyReadScope.value)
            advanceTimeBy(1_001)
            awaitHttpAtCurrentTime { session.companyReadScope.value != null }
            assertNotEquals(first, session.companyReadScope.value)
            assertEquals(epoch, session.clientEpoch.value)
            assertEquals(2, attempts.get())
        } finally { release.countDown() }
        awaitHttpAtCurrentTime { pending.isCompleted }
        if (oldStatus == null) {
            assertFailsWith<kotlinx.coroutines.CancellationException> { pending.await() }
        } else {
            assertNull(pending.await())
        }
        val sent = if (oldStatus == null) 0 else 1
        assertEquals(sent, writes.get())
        val before = calls.get()
        assertNull(write(old))
        assertEquals(before, calls.get(), "a stale editor must not start another preflight")
        assertEquals(Session.Status.Live, session.status.value)
        val fresh = assertNotNull(session.mobileToday(mobile.id, 0))
        assertNotNull(fresh.company)
        answer.set(200)
        assertNotNull(write(fresh))
        answer.set(401)
        assertNull(write(fresh))
        assertEquals(sent + 2, writes.get())
        assertEquals(Session.Status.Unauthorized, session.status.value)
        assertNull(session.companyReadScope.value)
        session.disconnect()
    }

    @Test fun reminderFromRetryGapNeedsFreshConfirmationAfterHello() = runTest {
        val address = "https://mobile.example.invalid"
        val identity = "startupbot-mobile:$address"
        val mobile = requireNotNull(Connection.parse(address)).copy(id = "gap-editor", serverEnvironmentId = identity)
        val list = """{"account":"alice","revision":7,"canEdit":true,"reminders":[{"id":"one","title":"Morning","time":"09:00","timeZone":"UTC","nextAt":1}]}"""
        val attempts = AtomicInteger()
        val writes = AtomicInteger()
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val json = when (req.url.encodedPath) {
                "/.well-known/openmausbot/environment" -> """{"environmentId":"$identity","label":"Fixture"}"""
                "/api/today" -> """{"lines":[],"moreLines":0,"reminders":[],"opcAccount":"alice"}"""
                "/api/reminders" -> list
                "/api/reminders/update" -> {
                    check(req.method == "POST")
                    writes.incrementAndGet()
                    list
                }
                else -> error("Unexpected request")
            }
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(200).message("Fixture")
                .body(json.toResponseBody("application/json".toMediaType())).build()
        }.build()
        val session = Session(backgroundScope, RegistryStore(ConnectionRegistry(listOf(mobile), mobile.id)),
            Tokens(mapOf(mobile.id to ("sb_mobile_" + "G".repeat(43)))), InMemoryOnboardingStore(), { "Pixel" },
            httpClient = http, instancesFn = { emptyList() }, eventsFn = { _, _, _ -> flow {
                val n = attempts.incrementAndGet()
                emit(StreamFrame(Frame.Hello(cursor = "account:$n", resumed = n > 1)))
                if (n > 1) awaitCancellation()
            } }, hydrateFn = { _, _ -> Fleet(emptyList(), emptyList()) })
        suspend fun edit(snapshot: Session.TodaySnapshot) =
            snapshot.editMobileReminder("one", "Changed", "10:00", "UTC", updating = true)
        session.awaitRestored()
        session.connect()
        awaitHttpAtCurrentTime { attempts.get() == 1 && session.status.value == Session.Status.Live }
        assertNull(session.companyReadScope.value)
        val reading = async { session.mobileToday(mobile.id, 0) }
        awaitHttpAtCurrentTime { reading.isCompleted }
        val gap = assertNotNull(reading.await())
        assertNull(gap.company)
        val unsent = async { edit(gap) }
        awaitHttpAtCurrentTime { unsent.isCompleted }
        assertNull(unsent.await())
        assertEquals(1, attempts.get())
        assertEquals(0, writes.get())
        advanceTimeBy(1_001)
        awaitHttpAtCurrentTime { session.companyReadScope.value != null }
        assertEquals(2, attempts.get())
        assertNull(edit(gap))
        val fresh = assertNotNull(session.mobileToday(mobile.id, 0))
        assertEquals(gap.list, fresh.list)
        assertEquals(0, writes.get())
        assertNotNull(edit(fresh))
        assertEquals(1, writes.get())
        session.disconnect()
    }

    @Test fun oldTodaySuccessMustNotCrossTwoRetryIntervals() = todayBetweenRetries(200)
    @Test fun oldTodayUnauthorizedMustNotCrossTwoRetryIntervals() = todayBetweenRetries(401)

    private fun todayBetweenRetries(status: Int) = runTest {
        val address = "https://mobile.example.invalid"
        val identity = "startupbot-mobile:$address"
        val mobile = requireNotNull(Connection.parse(address)).copy(id = "between-retries", serverEnvironmentId = identity)
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        val attempts = AtomicInteger()
        val reminders = AtomicInteger()
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            var code = 200
            val response = when (req.url.encodedPath) {
                "/.well-known/openmausbot/environment" -> """{"environmentId":"$identity","label":"Fixture"}"""
                "/api/today" -> {
                    entered.countDown()
                    check(release.await(5, TimeUnit.SECONDS))
                    code = status
                    if (code == 401) """{"error":"signed_out"}"""
                    else """{"lines":[],"moreLines":0,"reminders":[],"opcAccount":"alice"}"""
                }
                "/api/reminders" -> {
                    reminders.incrementAndGet()
                    """{"account":"alice","revision":0,"reminders":[]}"""
                }
                else -> error("Unexpected operation")
            }
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(code)
                .message("Fixture").header("Content-Type", "application/json")
                .body(response.toResponseBody("application/json".toMediaType())).build()
        }.build()
        val session = Session(backgroundScope, RegistryStore(ConnectionRegistry(listOf(mobile), mobile.id)),
            Tokens(mapOf(mobile.id to ("sb_mobile_" + "T".repeat(43)))), InMemoryOnboardingStore(), { "Pixel" },
            httpClient = http, instancesFn = { emptyList() }, eventsFn = { _, _, _ -> flow {
                val n = attempts.incrementAndGet()
                emit(StreamFrame(Frame.Hello(cursor = "account:$n", resumed = false)))
                if (n >= 3) awaitCancellation()
            } }, hydrateFn = { _, _ -> Fleet(emptyList(), emptyList()) })
        session.awaitRestored()
        session.connect()
        suspend fun waitForGap(n: Int) {
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
            while ((attempts.get() < n || session.companyReadScope.value != null) && System.nanoTime() < deadline) {
                runCurrent()
                Thread.sleep(5)
            }
            runCurrent()
            assertEquals(n, attempts.get())
            assertEquals(Session.Status.Live, session.status.value)
            assertNull(session.companyReadScope.value)
        }
        waitForGap(1)
        val pending = async { session.mobileToday(mobile.id, 0) }
        try {
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
            while (!entered.await(10, TimeUnit.MILLISECONDS) && System.nanoTime() < deadline) runCurrent()
            assertEquals(0L, entered.count)
            advanceTimeBy(1001)
            waitForGap(2)
        } finally { release.countDown() }
        awaitHttpAtCurrentTime { pending.isCompleted }
        assertEquals(2, attempts.get())
        assertNull(session.companyReadScope.value)
        assertNull(pending.await())
        assertEquals(0, reminders.get())
        assertEquals(Session.Status.Live, session.status.value)
        advanceTimeBy(2001)
        runCurrent()
        session.companyReadScope.first { it != null }
        assertEquals(3, attempts.get())
        session.disconnect()
    }

    @Test fun resumedHelloRefreshesInstancesBeforeOldReply() = resumedInstances(oldFirst = false)
    @Test fun oldReplyCannotSupplyInstancesWhileResumeIsPending() = resumedInstances(oldFirst = true)

    private fun resumedInstances(oldFirst: Boolean) = runTest {
        val endFirst = CompletableDeferred<Unit>()
        val oldReply = CompletableDeferred<Unit>()
        val freshReply = CompletableDeferred<Unit>()
        val reads = mutableListOf<String>()
        val snapshots = mutableListOf<String>()
        val cursors = mutableListOf<String?>()
        val session = Session(backgroundScope, RegistryStore(ConnectionRegistry(listOf(air, pro), air.id)),
            Tokens(mapOf(air.id to "air-token", pro.id to "pro-token")), InMemoryOnboardingStore(), { "Pixel" },
            instancesFn = { client ->
                reads += client.connection.id
                val name = when (reads.size) {
                    1 -> { oldReply.await(); "old" }
                    2 -> { freshReply.await(); "fresh" }
                    else -> awaitCancellation()
                }
                listOf(Instance(name, "test", snapshot = ProviderSnapshot("available"),
                    models = ModelCatalog("fixture", emptyList()), capabilities = InstanceCapabilities(queueing = true)))
            }, eventsFn = { _, since, _ -> flow {
                cursors += since
                emit(StreamFrame(Frame.Hello(cursor = "paired:1", resumed = since != null)))
                if (cursors.size == 1) endFirst.await() else awaitCancellation()
            } }, hydrateFn = { client, _ ->
                snapshots += client.connection.id
                Fleet(emptyList(), emptyList())
            }, metadataFn = { throw APIError.Status(404) })
        session.awaitRestored()
        session.connect()
        runCurrent()
        assertEquals(listOf(air.id), reads)
        endFirst.complete(Unit)
        runCurrent()
        advanceTimeBy(1_001)
        runCurrent()
        assertEquals(listOf(null, "paired:1"), cursors)
        assertEquals(listOf(air.id), snapshots)
        assertEquals(listOf(air.id, air.id), reads)
        assertTrue(session.hasActivePairedReadSession)
        if (oldFirst) {
            oldReply.complete(Unit)
            runCurrent()
            assertTrue(session.steeringInstanceIds.value.isEmpty())
        }
        freshReply.complete(Unit)
        runCurrent()
        assertEquals(setOf("fresh"), session.steeringInstanceIds.value)
        if (!oldFirst) {
            oldReply.complete(Unit)
            runCurrent()
            assertEquals(setOf("fresh"), session.steeringInstanceIds.value)
        }
        session.switchComputer(pro.id)
        runCurrent()
        assertEquals(listOf(air.id, air.id, pro.id), reads)
        assertTrue(session.steeringInstanceIds.value.isEmpty())
        session.disconnect()
    }

    @Test fun earlierFallbackInstancesCannotReplaceRealGreetingInstances() = runTest {
        val address = "https://mobile.example.invalid"
        val identity = "startupbot-mobile:$address"
        val mobile = requireNotNull(Connection.parse(address)).copy(id = "fallback-order", serverEnvironmentId = identity)
        val pending = CompletableDeferred<Unit>()
        val hello = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val reads = AtomicInteger()
        val entered = CompletableDeferred<Unit>()
        val session = Session(backgroundScope, RegistryStore(ConnectionRegistry(listOf(mobile), mobile.id)),
            Tokens(mapOf(mobile.id to ("sb_mobile_" + "A".repeat(43)))), InMemoryOnboardingStore(), { "Pixel" },
            httpClient = accountEnvironment(identity), instancesFn = {
                val old = reads.incrementAndGet() == 1
                if (old) {
                    pending.complete(Unit)
                    release.await()
                }
                listOf(Instance(if (old) "old" else "new", "test", snapshot = ProviderSnapshot("available"),
                    models = ModelCatalog("fixture", emptyList()), capabilities = InstanceCapabilities(queueing = true)))
            }, eventsFn = { _, _, _ -> flow {
                entered.complete(Unit)
                hello.await()
                emit(StreamFrame(Frame.Hello(cursor = "account:1", resumed = false)))
                awaitCancellation()
            } }, hydrateFn = { _, _ -> Fleet(emptyList(), emptyList()) })
        session.awaitRestored()
        session.connect()
        entered.await()
        advanceTimeBy(2001)
        runCurrent()
        pending.await()
        hello.complete(Unit)
        runCurrent()
        assertEquals(setOf("new"), session.steeringInstanceIds.value)
        release.complete(Unit)
        runCurrent()
        assertEquals(2, reads.get())
        assertEquals(setOf("new"), session.steeringInstanceIds.value)
        session.disconnect()
    }

    @Test fun revokedTodayStopsPreHelloSnapshotRecovery() = runTest {
        val address = "https://mobile.example.invalid"
        val identity = "startupbot-mobile:$address"
        val mobile = requireNotNull(Connection.parse(address)).copy(id = "pre-hello", serverEnvironmentId = identity)
        val snapshots = AtomicInteger()
        val entered = CompletableDeferred<Unit>()
        val instanceStarted = CompletableDeferred<Unit>()
        val releaseInstance = CompletableDeferred<Unit>()
        val returnedInstance = CompletableDeferred<Unit>()
        val attempts = AtomicInteger()
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val environment = req.url.encodedPath == "/.well-known/openmausbot/environment"
            if (!environment) assertEquals("/api/today", req.url.encodedPath)
            val body = if (environment) """{"environmentId":"$identity","label":"Fixture"}""" else """{"error":"signed_out"}"""
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(if (environment) 200 else 401)
                .message("Fixture").header("Content-Type","application/json")
                .body(body.toResponseBody("application/json".toMediaType())).build()
        }.build()
        val session = Session(backgroundScope, RegistryStore(ConnectionRegistry(listOf(mobile), mobile.id)),
            Tokens(mapOf(mobile.id to ("sb_mobile_" + "F".repeat(43)))), InMemoryOnboardingStore(), { "Pixel" },
            httpClient = http, instancesFn = {
                instanceStarted.complete(Unit)
                withContext(kotlinx.coroutines.NonCancellable) {
                    kotlinx.coroutines.withTimeout(60000) { releaseInstance.await() }
                }
                returnedInstance.complete(Unit)
                listOf(Instance("revoked", "test", snapshot = ProviderSnapshot("available"),
                    models = ModelCatalog("fixture", emptyList()), capabilities = InstanceCapabilities(queueing = true)))
            },
            eventsFn = { _, _, _ -> flow { attempts.incrementAndGet(); entered.complete(Unit); awaitCancellation() } },
            hydrateFn = { _, _ -> snapshots.incrementAndGet(); Fleet(emptyList(), emptyList()) })
        session.awaitRestored()
        session.connect()
        entered.await()
        advanceTimeBy(2001)
        runCurrent()
        session.status.first { it == Session.Status.Live }
        assertNull(session.companyReadScope.value)
        try {
            assertTrue(instanceStarted.isCompleted)
            val denied = async { session.mobileToday(mobile.id, 0) }
            awaitHttpAtCurrentTime { denied.isCompleted }
            assertNull(denied.await())
            assertEquals(Session.Status.Unauthorized, session.status.value)
            val before = snapshots.get()
            advanceTimeBy(45000)
            runCurrent()
            assertEquals(before, snapshots.get())
            assertNull(session.companyReadScope.value)
            assertEquals(Session.Status.Unauthorized, session.status.value)
            session.connect()
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
            while (attempts.get() < 2 && System.nanoTime() < deadline) {
                runCurrent()
                Thread.sleep(5)
            }
            assertEquals(2, attempts.get())
            assertFalse(returnedInstance.isCompleted)
        } finally { releaseInstance.complete(Unit) }
        runCurrent()
        assertTrue(returnedInstance.isCompleted)
        assertTrue(session.steeringInstanceIds.value.isEmpty())
        session.disconnect()
    }

    @Test fun companyIndexSnapshotFallbackLiveIsNotGreetingAuthority()=runTest {
        val address="https://mobile.example.invalid";val identity="startupbot-mobile:$address"
        val mobile=requireNotNull(Connection.parse(address)).copy(id="no-greeting",serverEnvironmentId=identity)
        val entered=CompletableDeferred<Unit>()
        val http=OkHttpClient.Builder().addInterceptor{chain->
            val req=chain.request();val json=when(req.url.encodedPath){
                "/.well-known/openmausbot/environment"->"""{"environmentId":"$identity","label":"Fixture"}"""
                "/api/today"->"""{"lines":[],"moreLines":0,"reminders":[],"opcAccount":"alice"}"""
                "/api/reminders"->"""{"account":"alice","revision":0,"reminders":[]}"""
                else->error("Company list or unexpected request during ungreeted fallback")
            }
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(200).message("Fixture").header("Content-Type","application/json")
                .body(json.toResponseBody("application/json".toMediaType())).build()
        }.build()
        val session=Session(backgroundScope,RegistryStore(ConnectionRegistry(listOf(mobile),mobile.id)),
            Tokens(mapOf(mobile.id to ("sb_mobile_"+"D".repeat(43)))),InMemoryOnboardingStore(),{"Pixel"},
            httpClient=http,instancesFn={emptyList()},eventsFn={_,_,_->flow{entered.complete(Unit);awaitCancellation()}},
            hydrateFn={_,_->Fleet(emptyList(),emptyList())})
        session.awaitRestored();session.connect();entered.await();advanceTimeBy(2001);runCurrent()
        session.status.first{it==Session.Status.Live}
        assertNull(session.companyReadScope.value)
        assertNull(assertNotNull(session.mobileToday(mobile.id,0)).company)
        session.disconnect()
    }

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
