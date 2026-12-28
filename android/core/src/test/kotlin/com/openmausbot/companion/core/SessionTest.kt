// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.core

import java.net.ConnectException
import java.net.UnknownHostException
import kotlin.coroutines.CoroutineContext
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.encodeToString
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer

@OptIn(ExperimentalCoroutinesApi::class)
class SessionTest {
    @Test
    fun coldReconnectFetchesWaitingChannelTasksBeforeCommittingTheCursor() = runBlocking {
        val server = MockWebServer()
        server.start()
        val scope = CoroutineScope(Job() + kotlinx.coroutines.Dispatchers.Default)
        try {
            val connection = requireNotNull(Connection.parse(server.url("/").toString()))
            val room = Room("room", "selected", "Fixture", emptyList(), GroupResponder("all"), "", false, 1.0,
                tasks = listOf(BotTask("background", "Review", 1.0, activity = "waiting-on-you")))
            val fleet = Fleet(emptyList(), listOf(room))
            server.enqueue(MockResponse().setHeader("Content-Type", "application/json").setBody("""{"messages":[{"id":"pending","role":"bot","kind":"options","at":1,"card":{"title":"Allow?","subtitle":"","options":["Allow","Deny"],"requestId":"request","tool":"fixture"}}]}"""))
            val session = Session(scope = scope, connectionStore = FakeConnectionStore(connection),
                tokenStore = FakeTokenStore().apply { saved[connection.id] = "fixture-token" },
                onboardingStore = InMemoryOnboardingStore(), deviceNameProvider = { "Fixture" },
                eventsFn = { _, _, _ -> flow { emit(StreamFrame(Frame.Hello("cold:1", false), 1)); awaitCancellation() } },
                hydrateFn = { _, _ -> fleet.copy(groups = listOf(room)) }, instancesFn = { emptyList() },
                metadataFn = { throw APIError.Status(404) })
            session.awaitRestored()
            session.connect()
            val state = kotlinx.coroutines.withTimeout(5_000) { session.state.first { it.cursor == "cold:1" } }
            assertEquals(listOf("background"), state.pendingApprovals.map { it.threadId })
            assertEquals("/api/threads/background/messages?limit=50", server.takeRequest(5, java.util.concurrent.TimeUnit.SECONDS)?.path)
        } finally { scope.cancel(); server.shutdown() }
    }

    @Test
    fun textOnlySendsReportAcknowledgmentAndKeepTheRetryIdentity() = runTest {
        val server = MockWebServer()
        server.start()
        try {
            val connection = requireNotNull(Connection.parse(server.url("/").toString()))
            val tokens = FakeTokenStore().apply { saved[connection.id] = "fixture-token" }
            val session = session(connectionStore = FakeConnectionStore(connection), tokenStore = tokens)
            session.awaitRestored()
            assertTrue(session.mobileSharing.set(requireNotNull(session.mobileSharing.choice.value), true))
            val bot = decodeFixture<Fleet>("bots-paged").bots.first()
            val chat = Chat.BotChat(bot)
            var firstSendId: String? = null
            for (status in listOf(500, 200)) {
                server.enqueue(MockResponse().setResponseCode(status).setHeader("Content-Type", "application/json").setBody("{}"))
                assertEquals(status == 200, session.send("retryable draft", chat))
                val request = assertNotNull(server.takeRequest(5, java.util.concurrent.TimeUnit.SECONDS))
                val body = kotlinx.serialization.json.Json.parseToJsonElement(request.body.readUtf8()).jsonObject
                val sendId = body["sendId"].toString()
                assertTrue(sendId != "null")
                if (firstSendId == null) firstSendId = sendId else assertEquals(firstSendId, sendId)
                assertEquals("\"${bot.threadId}\"", body["threadId"].toString())
            }
            assertFalse(session.send("stale draft", emptyList(), chat, "other-computer"))
            assertEquals(2, server.requestCount)
        } finally { server.shutdown() }
    }

    @Test
    fun structuredQuestionRemainsRetryableUntilTheServerAcknowledgesIt() = runTest {
        val server = MockWebServer()
        server.start()
        try {
            val connection = requireNotNull(Connection.parse(server.url("/").toString()))
            val tokens = FakeTokenStore().apply { saved[connection.id] = "fixture-token" }
            val session = session(connectionStore = FakeConnectionStore(connection), tokenStore = tokens)
            session.awaitRestored()
            assertTrue(session.mobileSharing.set(requireNotNull(session.mobileSharing.choice.value), true))
            val card = OptionCard(title = "Question", subtitle = "", options = emptyList(), requestId = "ask",
                tool = "AskUserQuestion", questionRequest = QuestionRequestCardData(questions = listOf(AskQuestion("Notes?"))))
            for (status in listOf(500, 200, 401)) {
                server.enqueue(MockResponse().setResponseCode(status).setHeader("Content-Type", "application/json").setBody("{}"))
                assertEquals(status == 200, session.answerQuestion("thread", card, "fixture answer"))
                if (status == 200) assertNull(session.actionError)
                val request = assertNotNull(server.takeRequest(5, java.util.concurrent.TimeUnit.SECONDS))
                assertEquals("/api/threads/thread/respond", request.path)
                assertTrue(request.body.readUtf8().contains("\"behavior\":\"answer\""))
            }
            assertEquals(Session.Status.Unauthorized, session.status.value)
        } finally { server.shutdown() }
    }

    @Test
    fun restoreWithMissingConnectionStaysUnpaired() = runTest {
        val session = session()
        session.awaitRestored()
        assertEquals(Session.Status.Unpaired, session.status.value)
        assertEquals(Session.RestoreState.Unpaired, session.restoreState.value)
        assertNull(session.connection.value)
    }

    @Test
    fun lockedTokenIsOfflineNotUnpaired() = runTest {
        val connection = Connection(id = "c1", name = "Mac", host = "192.168.1.2", port = 8810)
        val tokens = FakeTokenStore().apply {
            unavailable["c1"] = TokenStore.ReadResult.Unavailable(locked = true, message = "locked")
        }
        val session = session(
            connectionStore = FakeConnectionStore(connection),
            tokenStore = tokens,
            events = { _, _ -> emptyFlow() },
        )
        session.awaitRestored()
        assertEquals(connection, session.connection.value)
        assertEquals(Session.RestoreState.Pending, session.restoreState.value)
        val status = assertIs<Session.Status.Offline>(session.status.value)
        assertEquals("Unlock this phone to reach your computer.", status.message)
    }

    @Test
    fun unavailableTokenErrorRemainsPendingWithoutLockedCopy() = runTest {
        val connection = Connection(id = "c1", name = "Mac", host = "192.168.1.2", port = 8810)
        val tokens = FakeTokenStore().apply {
            unavailable["c1"] = TokenStore.ReadResult.Unavailable(
                locked = false,
                message = "Secure storage is temporarily unavailable.",
            )
        }
        val session = session(
            connectionStore = FakeConnectionStore(connection),
            tokenStore = tokens,
            events = { _, _ -> emptyFlow() },
        )

        session.awaitRestored()

        assertEquals(connection, session.connection.value)
        assertEquals(Session.RestoreState.Pending, session.restoreState.value)
        assertEquals(
            "Secure storage is temporarily unavailable.",
            assertIs<Session.Status.Offline>(session.status.value).message,
        )
    }

    @Test
    fun restoredTokenIsReady() = runTest {
        val connection = Connection(id = "c1", name = "Mac", host = "192.168.1.2", port = 8810)
        val session = session(
            connectionStore = FakeConnectionStore(connection),
            tokenStore = FakeTokenStore().apply { saved["c1"] = "device-token" },
            events = { _, _ -> emptyFlow() },
        )

        session.awaitRestored()

        assertEquals(Session.RestoreState.Ready, session.restoreState.value)
        assertEquals(Session.Status.Connecting, session.status.value)
    }

    @Test
    fun pairPersistsTokenAndConnectionNeverCredential() = runTest {
        val connections = FakeConnectionStore()
        val tokens = FakeTokenStore()
        var pairedCredential: String? = null
        val session = session(
            connectionStore = connections,
            tokenStore = tokens,
            pairFn = { _, credential, deviceName ->
                pairedCredential = credential
                assertEquals("Pixel", deviceName)
                PairResponse(
                    token = "device-token-abc",
                    device = PairedDevice("d1", "Pixel", 1.0, 1.0),
                    serverName = "Ada's Mac",
                    hosts = listOf("mac.ts.net", "192.168.1.2"),
                )
            },
            events = { _, _ -> emptyFlow() },
        )
        session.awaitRestored()

        session.pair(
            Connection(name = "invite", host = "192.168.1.2", port = 8810),
            "omb_pair_abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLM",
        )
        advanceUntilIdle()

        assertEquals("omb_pair_abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLM", pairedCredential)
        assertEquals("device-token-abc", tokens.saved[connections.saved!!.id])
        assertEquals("Ada's Mac", connections.saved!!.name)
        assertEquals("d1", connections.saved!!.companionDeviceId)
        assertTrue(mayReadAppsDashboard(connections.saved))
        assertTrue(tokens.saved.values.none { it.startsWith("omb_pair_") })
    }

    @Test
    fun pairEstablishesPolicyBeforeAnyProbeAndFiltersTheResponse() = runTest {
        val connections = FakeConnectionStore()
        val selected = assertNotNull(
            CompanionEndpoint.create("http://192.168.1.42:8810", CompanionEndpointKind.LAN, 0),
        )
        val advertisedSelected = assertNotNull(
            CompanionEndpoint.create("http://192.168.1.42:8810", CompanionEndpointKind.LAN, 200),
        )
        val otherLocal = assertNotNull(
            CompanionEndpoint.create("http://192.168.1.99:8810", CompanionEndpointKind.LAN, 50),
        )
        val tailnet = assertNotNull(
            CompanionEndpoint.create(
                "http://mac.tail1234.ts.net:8810",
                CompanionEndpointKind.TAILNET,
                100,
            ),
        )
        val hosted = assertNotNull(
            CompanionEndpoint.create("https://mac.example", CompanionEndpointKind.HOSTED, 0),
        )
        val session = session(
            connectionStore = connections,
            pairOutcomeFn = { invited, _, _, _ ->
                assertEquals(
                    setOf(CompanionEndpointKind.LAN, CompanionEndpointKind.HOSTED),
                    invited.allowedRouteKinds,
                    "the consent boundary must exist before pairFirstReachable probes or posts",
                )
                assertEquals(setOf(selected.url), invited.allowedLocalRouteURLs)
                PairingOutcome(
                    response = PairResponse(
                        token = "device-token",
                        device = PairedDevice("d1", "Pixel", 1.0, 1.0),
                        serverName = "Mac",
                        hosts = listOf(otherLocal.host, selected.host, tailnet.host),
                        endpoints = listOf(otherLocal, tailnet, hosted, advertisedSelected),
                    ),
                    connection = invited,
                )
            },
            events = { _, _ -> emptyFlow() },
        )
        session.awaitRestored()

        session.pair(
            Connection(
                name = "Mac",
                host = selected.host,
                port = selected.port,
                activeEndpoint = selected,
                endpoints = listOf(selected),
            ),
            "123456",
        )
        advanceUntilIdle()

        val stored = assertNotNull(connections.saved)
        assertEquals(
            setOf(CompanionEndpointKind.LAN, CompanionEndpointKind.HOSTED),
            stored.allowedRouteKinds,
        )
        assertEquals(setOf(selected.url), stored.allowedLocalRouteURLs)
        assertEquals(
            listOf(hosted.url, advertisedSelected.url),
            stored.endpoints.orEmpty().map { it.url },
            "the pair response must not persist unconsented authorities even if reads filter them",
        )
        assertEquals(listOf(hosted.url, selected.url), stored.orderedEndpoints.map { it.url })
        assertEquals(listOf(selected.host), stored.hosts)
    }

    @Test
    fun pairPersistsTypedEndpointMetadataAndKeepsTheRedeemingHttpsRouteActive() = runTest {
        val connections = FakeConnectionStore()
        val hosted = assertNotNull(
            CompanionEndpoint.create("https://mac.example", CompanionEndpointKind.HOSTED, 0),
        )
        val lan = assertNotNull(
            CompanionEndpoint.create("http://192.168.1.42:8810", CompanionEndpointKind.LAN, 200),
        )
        val session = session(
            connectionStore = connections,
            pairFn = { _, _, _ ->
                PairResponse(
                    token = "device-token",
                    device = PairedDevice("d1", "Pixel", 1.0, 1.0),
                    serverName = "Ada's Mac",
                    endpoints = listOf(hosted, lan),
                )
            },
            events = { _, _ -> emptyFlow() },
        )
        session.awaitRestored()

        val invitation = assertNotNull(Connection.parse("https://mac.example"))
        session.pair(invitation, "123456")
        advanceUntilIdle()

        val stored = assertNotNull(connections.saved)
        assertEquals("https://mac.example", stored.activeEndpoint?.url)
        assertEquals(listOf(hosted), stored.endpoints)
        assertEquals(setOf(CompanionEndpointKind.HOSTED), stored.allowedRouteKinds)
        assertEquals("https://mac.example", stored.baseUrl.toString())
        assertFalse(CompanionJson.encodeToString(stored).contains("device-token"))
    }

    @Test
    fun pairPersistsTheFallbackEndpointThatActuallyReturnedTheToken() = runTest {
        val connections = FakeConnectionStore()
        val hosted = assertNotNull(
            CompanionEndpoint.create("https://mac.example", CompanionEndpointKind.HOSTED, 0),
        )
        val tailnet = assertNotNull(
            CompanionEndpoint.create(
                "http://mac.tail1234.ts.net:8810",
                CompanionEndpointKind.TAILNET,
                100,
            ),
        )
        val invitation = Connection(
            name = "Mac",
            host = tailnet.host,
            port = tailnet.port,
            activeEndpoint = tailnet,
            endpoints = listOf(tailnet, hosted),
        )
        val session = session(
            connectionStore = connections,
            pairOutcomeFn = { invited, _, _, _ ->
                PairingOutcome(
                    PairResponse(
                        token = "device-token",
                        device = PairedDevice("d1", "Pixel", 1.0, 1.0),
                        serverName = "Mac",
                        endpoints = listOf(hosted, tailnet),
                    ),
                    invited.dialing(tailnet),
                )
            },
            events = { _, _ -> emptyFlow() },
        )
        session.awaitRestored()

        session.pair(invitation, "123456", "request-id-winner")
        advanceUntilIdle()

        val stored = assertNotNull(connections.saved)
        assertEquals(tailnet, stored.activeEndpoint)
        assertEquals(tailnet.host, stored.host)
        assertEquals(listOf(tailnet.host), stored.hosts)
        assertEquals(
            setOf(CompanionEndpointKind.TAILNET, CompanionEndpointKind.HOSTED),
            stored.allowedRouteKinds,
        )
        assertEquals(tailnet, session.connection.value?.activeEndpoint)
    }

    @Test
    fun hostedFailureNeverDialsOrPersistsLanCleartextWithTheToken() = runTest {
        val hosted = assertNotNull(Connection.parse("https://mac.example")).copy(
            id = "hosted",
            name = "Mac",
            hosts = listOf("mac.example", "192.168.1.42"),
        )
        val connections = FakeConnectionStore(hosted)
        val attempts = mutableListOf<Pair<Connection, String?>>()
        var opens = 0
        val session = session(
            connectionStore = connections,
            tokenStore = FakeTokenStore().apply { saved[hosted.id] = "device-token" },
            clientFactory = { connection, token ->
                attempts += connection to token
                CompanionClient(connection, token)
            },
            events = { _, _ ->
                opens++
                if (opens == 1) {
                    flow { throw ConnectException("refused") }
                } else {
                    flow {
                        emit(StreamFrame(Frame.Hello(cursor = "hosted:1", resumed = true), seq = 1))
                    }
                }
            },
        )
        session.awaitRestored()

        session.connect()
        runCurrent()

        assertEquals(1, attempts.size)
        assertTrue(attempts.all { (connection, token) ->
            connection.baseUrl.toString() == "https://mac.example" && token == "device-token"
        })
        val offline = assertIs<Session.Status.Offline>(session.status.value).message
        assertFalse(offline.contains("192.168.1.42"))
        assertFalse(offline.contains("Trying"))

        advanceTimeBy(1_000)
        runCurrent()

        assertEquals("https://mac.example", session.connection.value?.activeEndpoint?.url)
        assertEquals("https://mac.example", connections.saved?.activeEndpoint?.url)
    }

    @Test
    fun aSavedTailnetRecordNeverWalksToItsLegacyLanFallback() = runTest {

        val saved = Connection(
            id = "legacy",
            name = "Mac",
            host = "mac.tail1234.ts.net",
            port = 8810,
            hosts = listOf("mac.tail1234.ts.net", "192.168.1.42", "openmausbot-aa.local"),
        )
        val connections = FakeConnectionStore(saved)
        val dialed = mutableListOf<String>()
        val session = session(
            connectionStore = connections,
            tokenStore = FakeTokenStore().apply { this.saved["legacy"] = "device-token" },
            clientFactory = { connection, token ->
                dialed += connection.baseUrl.toString()
                CompanionClient(connection, token)
            },
            events = { _, _ -> flow { throw UnknownHostException("mac.tail1234.ts.net") } },
        )
        session.awaitRestored()

        session.connect()
        runCurrent()
        advanceTimeBy(4_000)
        runCurrent()

        assertEquals(listOf("http://mac.tail1234.ts.net:8810"), dialed.distinct())
        val offline = assertIs<Session.Status.Offline>(session.status.value).message
        assertFalse(offline.contains("192.168.1.42"))
        assertFalse(offline.contains("openmausbot-aa.local"))
        assertFalse(offline.contains("Trying"))
    }

    @Test
    fun aTunnelGatewayFailureWalksToTheNextProtectedRouteAndSaysSo() = runTest {
        val hosted = assertNotNull(
            CompanionEndpoint.create("https://mac.example", CompanionEndpointKind.HOSTED, 0),
        )
        val tailnet = assertNotNull(
            CompanionEndpoint.create("http://mac.tail1234.ts.net:8810", CompanionEndpointKind.TAILNET, 100),
        )
        val lan = assertNotNull(
            CompanionEndpoint.create("http://192.168.1.42:8810", CompanionEndpointKind.LAN, 200),
        )
        val saved = Connection(
            id = "hosted",
            name = "Mac",
            host = hosted.host,
            port = hosted.port,
            activeEndpoint = hosted,
            endpoints = listOf(hosted, tailnet, lan),
        )
        val dialed = mutableListOf<String>()
        val connections = FakeConnectionStore(saved)
        var opens = 0
        val session = session(
            connectionStore = connections,
            tokenStore = FakeTokenStore().apply { this.saved["hosted"] = "device-token" },
            clientFactory = { connection, token ->
                dialed += connection.baseUrl.toString()
                CompanionClient(connection, token)
            },
            events = { _, _ ->
                opens += 1
                if (opens == 1) {
                    flow { throw APIError.Status(522) }
                } else {
                    flow {
                        emit(StreamFrame(Frame.Hello(cursor = "s:1", resumed = true), seq = 1))
                        awaitCancellation()
                    }
                }
            },
        )
        session.awaitRestored()

        session.connect()
        runCurrent()

        assertEquals(
            listOf("https://mac.example", "http://mac.tail1234.ts.net:8810"),
            dialed,
        )
        val offline = assertIs<Session.Status.Offline>(session.status.value).message
        assertTrue(offline.contains("HTTP 522"))
        assertTrue(offline.contains("Trying mac.tail1234.ts.net next."))
        assertFalse(offline.contains("192.168.1.42"))

        advanceTimeBy(1_100)
        runCurrent()

        assertEquals(Session.Status.Live, session.status.value)
        val stored = assertNotNull(connections.saved)
        assertEquals(tailnet.url, stored.activeEndpoint?.url)
        assertEquals("http://mac.tail1234.ts.net:8810", stored.baseUrl.toString())
        assertTrue(stored.orderedEndpoints.any { it.url == hosted.url })
    }

    @Test
    fun anApplicationErrorStaysOnTheRouteThatProducedIt() = runTest {
        val hosted = assertNotNull(
            CompanionEndpoint.create("https://mac.example", CompanionEndpointKind.HOSTED, 0),
        )
        val tailnet = assertNotNull(
            CompanionEndpoint.create("http://mac.tail1234.ts.net:8810", CompanionEndpointKind.TAILNET, 100),
        )
        val saved = Connection(
            id = "hosted",
            name = "Mac",
            host = hosted.host,
            port = hosted.port,
            activeEndpoint = hosted,
            endpoints = listOf(hosted, tailnet),
        )
        val dialed = mutableListOf<String>()
        val session = session(
            connectionStore = FakeConnectionStore(saved),
            tokenStore = FakeTokenStore().apply { this.saved["hosted"] = "device-token" },
            clientFactory = { connection, token ->
                dialed += connection.baseUrl.toString()
                CompanionClient(connection, token)
            },
            events = { _, _ -> flow { throw APIError.Status(500) } },
        )
        session.awaitRestored()

        session.connect()
        runCurrent()

        assertEquals(listOf("https://mac.example"), dialed)
        assertFalse(assertIs<Session.Status.Offline>(session.status.value).message.contains("Trying"))
    }

    @Test
    fun aLiveStreamLearnsHostedRoutesWithoutSwitchingTheRouteCarryingIt() = runTest {
        val local = assertNotNull(
            CompanionEndpoint.create("http://192.168.1.42:8810", CompanionEndpointKind.LAN, 200),
        )
        val hosted = assertNotNull(
            CompanionEndpoint.create("https://mac.example", CompanionEndpointKind.HOSTED, 0),
        )
        val tailnet = assertNotNull(
            CompanionEndpoint.create(
                "http://mac.tail1234.ts.net:8810",
                CompanionEndpointKind.TAILNET,
                100,
            ),
        )
        val otherLocal = assertNotNull(
            CompanionEndpoint.create("http://192.168.1.99:8810", CompanionEndpointKind.LAN, 50),
        )
        val saved = Connection(
            id = "local",
            name = "Mac",
            host = local.host,
            port = local.port,
            activeEndpoint = local,
            endpoints = listOf(local),
        ).establishingRoutePolicyFromInvite()
        val connections = FakeConnectionStore(saved)
        val dialed = mutableListOf<String>()
        val session = session(
            connectionStore = connections,
            tokenStore = FakeTokenStore().apply { this.saved["local"] = "device-token" },
            clientFactory = { connection, token ->
                dialed += connection.baseUrl.toString()
                CompanionClient(connection, token)
            },
            events = { _, _ ->
                flow {
                    emit(StreamFrame(Frame.Hello(cursor = "s:1", resumed = true), seq = 1))
                    awaitCancellation()
                }
            },
            metadata = {
                CompanionConnectionMetadata(
                    serverName = "Ada's Mac",
                    hosts = listOf(tailnet.host, otherLocal.host, local.host),
                    endpoints = listOf(otherLocal, tailnet, hosted, local),
                )
            },
        )
        session.awaitRestored()

        session.connect()
        runCurrent()

        assertEquals(Session.Status.Live, session.status.value)
        val stored = assertNotNull(connections.saved)
        assertEquals("Ada's Mac", stored.name)
        assertEquals(
            listOf(hosted, local),
            stored.endpoints,
            "the authenticated refresh must not persist unconsented authorities",
        )
        assertEquals(listOf(local.host), stored.hosts)
        assertEquals(listOf(hosted.url, local.url), stored.orderedEndpoints.map { it.url })
        assertEquals(listOf("http://192.168.1.42:8810"), dialed)
        assertEquals(local.url, stored.activeEndpoint?.url)

        assertFalse(CompanionJson.encodeToString(stored).contains("device-token"))
    }

    @Test
    fun aLearnedHostedRouteBecomesTheUpgradeWhenTheChosenLocalRouteFails() = runTest {
        val local = assertNotNull(
            CompanionEndpoint.create("http://192.168.1.42:8810", CompanionEndpointKind.LAN, 200),
        )
        val hosted = assertNotNull(
            CompanionEndpoint.create("https://mac.example", CompanionEndpointKind.HOSTED, 0),
        )
        val saved = Connection(
            id = "local",
            name = "Mac",
            host = local.host,
            port = local.port,
            activeEndpoint = local,
            endpoints = listOf(local),
        )
        val dialed = mutableListOf<String>()
        var opens = 0
        val session = session(
            connectionStore = FakeConnectionStore(saved),
            tokenStore = FakeTokenStore().apply { this.saved["local"] = "device-token" },
            clientFactory = { connection, token ->
                dialed += connection.baseUrl.toString()
                CompanionClient(connection, token)
            },
            events = { _, _ ->
                opens += 1
                if (opens == 1) {
                    flow {
                        emit(StreamFrame(Frame.Hello(cursor = "s:1", resumed = true), seq = 1))
                        throw UnknownHostException("192.168.1.42")
                    }
                } else {
                    flow { throw UnknownHostException("192.168.1.42") }
                }
            },
            metadata = {
                CompanionConnectionMetadata(
                    serverName = "Mac",
                    hosts = null,
                    endpoints = listOf(hosted, local),
                )
            },
        )
        session.awaitRestored()

        session.connect()
        runCurrent()

        assertEquals(listOf("http://192.168.1.42:8810"), dialed)
        assertFalse(assertIs<Session.Status.Offline>(session.status.value).message.contains("Trying"))

        advanceTimeBy(1_100)
        runCurrent()

        assertEquals(listOf("http://192.168.1.42:8810", "https://mac.example"), dialed)
        val offline = assertIs<Session.Status.Offline>(session.status.value).message
        assertTrue(offline.contains("192.168.1.42"))
        assertTrue(offline.contains("Trying https://mac.example next."))
    }

    @Test
    fun aProtectedFailoverDoesNotOutrankTheDesktopPolicyOnTheNextLaunch() = runTest {




        val hosted = assertNotNull(
            CompanionEndpoint.create("https://mac.example", CompanionEndpointKind.HOSTED, 0),
        )
        val tailnet = assertNotNull(
            CompanionEndpoint.create("http://mac.tail1234.ts.net:8810", CompanionEndpointKind.TAILNET, 100),
        )
        val lan = assertNotNull(
            CompanionEndpoint.create("http://192.168.1.42:8810", CompanionEndpointKind.LAN, 200),
        )
        val connections = FakeConnectionStore(
            Connection(
                id = "c1",
                name = "Mac",
                host = hosted.host,
                port = hosted.port,
                activeEndpoint = hosted,
                endpoints = listOf(hosted, tailnet),
            ),
        )
        val tokens = FakeTokenStore().apply { saved["c1"] = "device-token" }
        var dialing = ""
        val first = session(
            connectionStore = connections,
            tokenStore = tokens,
            clientFactory = { connection, token ->
                dialing = connection.baseUrl.toString()
                CompanionClient(connection, token)
            },
            events = { _, _ ->
                if (dialing == hosted.url) {
                    flow { throw APIError.Status(522) }
                } else {
                    flow {
                        emit(StreamFrame(Frame.Hello(cursor = "s:1", resumed = true), seq = 1))
                        awaitCancellation()
                    }
                }
            },
            metadata = {
                CompanionConnectionMetadata(
                    serverName = "Mac",
                    hosts = null,
                    endpoints = listOf(hosted, tailnet, lan),
                )
            },
        )
        first.awaitRestored()

        first.connect()
        runCurrent()
        advanceTimeBy(1_100)
        runCurrent()

        assertEquals(Session.Status.Live, first.status.value)
        first.disconnect()

        val persisted = assertNotNull(connections.saved)
        assertEquals(tailnet.url, persisted.activeEndpoint?.url, "tailnet carried the stream")
        assertEquals(
            listOf(hosted, tailnet),
            persisted.automaticEndpoints,
            "but the computer's advertised priority still governs between two protected routes",
        )

        val secondDialed = mutableListOf<String>()
        val second = session(
            connectionStore = FakeConnectionStore(persisted),
            tokenStore = tokens,
            clientFactory = { connection, token ->
                secondDialed += connection.baseUrl.toString()
                CompanionClient(connection, token)
            },
            events = { _, _ -> emptyFlow() },
            metadata = { throw APIError.Status(404) },
        )
        second.awaitRestored()

        assertEquals(
            listOf(hosted.url),
            secondDialed,
            "the launch goes back to the route the computer put first",
        )
    }

    @Test
    fun anUpgradeAwayFromAHandTypedLocalRouteSurvivesIntoTheNextSession() = runTest {
        val hosted = assertNotNull(
            CompanionEndpoint.create("https://mac.example", CompanionEndpointKind.HOSTED, 100),
        )
        val connections = FakeConnectionStore(
            Connection(
                id = "c1",
                name = "Mac",
                host = hosted.host,
                port = hosted.port,
                activeEndpoint = hosted,
                endpoints = listOf(hosted),
            ),
        )
        val tokens = FakeTokenStore().apply { saved["c1"] = "device-token" }
        val firstDialed = mutableListOf<String>()
        var dialing = ""
        val first = session(
            connectionStore = connections,
            tokenStore = tokens,
            clientFactory = { connection, token ->
                dialing = connection.baseUrl.toString()
                firstDialed += dialing
                CompanionClient(connection, token)
            },
            events = { _, _ ->
                if (dialing.startsWith("http://192.168.")) {
                    flow { throw ConnectException("refused") }
                } else {
                    flow {
                        emit(StreamFrame(Frame.Hello(cursor = "s:1", resumed = true), seq = 1))
                        awaitCancellation()
                    }
                }
            },
            metadata = { throw APIError.Status(404) },
        )
        first.awaitRestored()
        first.connect()
        runCurrent()
        assertEquals(Session.Status.Live, first.status.value)

        assertTrue(first.updateAddressAndAwait("192.168.1.42"))
        runCurrent()

        assertEquals(
            listOf("https://mac.example", "http://192.168.1.42:8810", "https://mac.example"),
            firstDialed,
        )
        assertEquals(
            "http://192.168.1.42:8810",
            assertNotNull(connections.saved).activeEndpoint?.url,
            "and it is the explicit choice while it is being tried",
        )

        advanceTimeBy(1_100)
        runCurrent()

        assertEquals(Session.Status.Live, first.status.value)
        assertEquals(hosted.url, firstDialed.last(), "the failed local route upgraded to hosted")
        first.disconnect()

        val persisted = assertNotNull(connections.saved)
        assertEquals(hosted.url, persisted.activeEndpoint?.url)
        assertTrue(
            persisted.endpoints.orEmpty().any { it.url == "http://192.168.1.42:8810" },
            "the superseded route stays stored for display and a later explicit choice",
        )
        assertEquals(
            listOf(hosted),
            persisted.automaticEndpoints,
            "but it is no longer a route the credential may walk to on its own",
        )

        val secondDialed = mutableListOf<String>()
        val second = session(
            connectionStore = FakeConnectionStore(persisted),
            tokenStore = tokens,
            clientFactory = { connection, token ->
                secondDialed += connection.baseUrl.toString()
                CompanionClient(connection, token)
            },
            events = { _, _ -> flow { throw ConnectException("refused") } },
            metadata = { throw APIError.Status(404) },
        )
        second.awaitRestored()

        second.connect()
        runCurrent()
        advanceTimeBy(4_000)
        runCurrent()

        assertEquals(
            listOf(hosted.url),
            secondDialed.distinct(),
            "the pruned cleartext route never carries the bearer again",
        )
        assertFalse(
            assertIs<Session.Status.Offline>(second.status.value).message.contains("192.168.1.42"),
        )
    }

    @Test
    fun aStoreThatCannotWriteTheRefreshedSnapshotDoesNotEndTheStream() = runTest {
        val local = assertNotNull(
            CompanionEndpoint.create("http://192.168.1.42:8810", CompanionEndpointKind.LAN, 200),
        )
        val hosted = assertNotNull(
            CompanionEndpoint.create("https://mac.example", CompanionEndpointKind.HOSTED, 0),
        )
        val connections = object : ConnectionStore {
            override suspend fun load() = Connection(
                id = "local",
                name = "Mac",
                host = local.host,
                port = local.port,
                activeEndpoint = local,
                endpoints = listOf(local),
            )
            override suspend fun save(connection: Connection): Unit =
                throw IllegalStateException("Secure storage is busy.")
            override suspend fun clear() = Unit
        }
        val session = session(
            connectionStore = connections,
            tokenStore = FakeTokenStore().apply { saved["local"] = "device-token" },
            events = { _, _ ->
                flow {
                    emit(StreamFrame(Frame.Hello(cursor = "s:1", resumed = true), seq = 1))
                    awaitCancellation()
                }
            },
            metadata = {
                CompanionConnectionMetadata(
                    serverName = "Mac",
                    hosts = null,
                    endpoints = listOf(hosted, local),
                )
            },
        )
        session.awaitRestored()

        session.connect()
        runCurrent()

        assertEquals(Session.Status.Live, session.status.value)
        assertTrue(backgroundScope.isActive)
    }

    @Test
    fun anEndpointRefreshThatFailsLeavesTheLiveSessionAlone() = runTest {
        val saved = Connection(id = "c1", name = "Mac", host = "192.168.1.42", port = 8810)
        val connections = FakeConnectionStore(saved)
        var refreshCalls = 0
        val session = session(
            connectionStore = connections,
            tokenStore = FakeTokenStore().apply { this.saved["c1"] = "device-token" },
            events = { _, _ ->
                flow {
                    emit(StreamFrame(Frame.Hello(cursor = "s:1", resumed = true), seq = 1))
                    awaitCancellation()
                }
            },
            metadata = {
                refreshCalls += 1
                throw APIError.Status(404)
            },
        )
        session.awaitRestored()

        session.connect()
        runCurrent()

        assertEquals(1, refreshCalls)
        assertEquals(Session.Status.Live, session.status.value)
        val stored = assertNotNull(connections.saved)
        assertEquals("http://192.168.1.42:8810", stored.baseUrl.toString())
        assertEquals("Mac", stored.name)
        assertNull(stored.endpoints)
    }

    @Test
    fun editingAddressPersistsAndDialsTheCompleteHttpsAuthority() = runTest {
        val original = Connection(id = "c1", name = "Mac", host = "192.168.1.42", port = 8810)
        val connections = FakeConnectionStore(original)
        val session = session(
            connectionStore = connections,
            tokenStore = FakeTokenStore().apply { saved[original.id] = "device-token" },
            events = { _, _ -> emptyFlow() },
        )
        session.awaitRestored()

        assertTrue(session.updateAddressAndAwait("https://new.example:9443"))

        val updated = assertNotNull(connections.saved)
        assertEquals(original.id, updated.id)
        assertEquals("https://new.example:9443", updated.activeEndpoint?.url)
        assertEquals("https://new.example:9443", updated.baseUrl.toString())
        assertEquals(setOf(CompanionEndpointKind.HOSTED), updated.allowedRouteKinds)
        assertEquals(emptySet(), updated.allowedLocalRouteURLs)
        assertEquals(updated, session.connection.value)
    }

    @Test
    fun editingTheAddressStopsPersistingThePreviouslyConsentedAuthorities() = runTest {
        val hosted = assertNotNull(
            CompanionEndpoint.create("https://mac.example", CompanionEndpointKind.HOSTED, 0),
        )
        val tailnet = assertNotNull(
            CompanionEndpoint.create(
                "http://mac.tail1234.ts.net:8810",
                CompanionEndpointKind.TAILNET,
                100,
            ),
        )
        val typed = assertNotNull(
            CompanionEndpoint.create("http://192.168.1.42:8810", CompanionEndpointKind.LAN, 0),
        )
        val paired = Connection(
            id = "tailnet",
            name = "Mac",
            host = tailnet.host,
            port = tailnet.port,
            hosts = listOf(tailnet.host),
            activeEndpoint = tailnet,
            endpoints = listOf(tailnet, hosted),
        ).establishingRoutePolicyFromInvite()
        val connections = FakeConnectionStore(paired)
        val session = session(
            connectionStore = connections,
            tokenStore = FakeTokenStore().apply { saved[paired.id] = "device-token" },
            events = { _, _ -> emptyFlow() },
        )
        session.awaitRestored()

        assertTrue(session.updateAddressAndAwait("192.168.1.42:8810"))

        val stored = assertNotNull(connections.saved)
        assertEquals(
            setOf(CompanionEndpointKind.LAN, CompanionEndpointKind.HOSTED),
            stored.allowedRouteKinds,
        )
        assertEquals(setOf(typed.url), stored.allowedLocalRouteURLs)
        assertEquals(
            listOf(typed, hosted),
            stored.endpoints,
            "the tailnet route the user replaced by hand must not stay on disk",
        )
        assertEquals(listOf(typed.host), stored.hosts)
        assertEquals(stored, session.connection.value)
    }

    @Test
    fun pairedPhoneAcceptsAnInviteForAnotherComputer() = runTest {
        val connection = Connection(id = "c1", name = "Mac", host = "192.168.1.2", port = 8810)
        val tokens = FakeTokenStore().apply { saved["c1"] = "tok" }
        val session = session(
            connectionStore = FakeConnectionStore(connection),
            tokenStore = tokens,
            events = { _, _ -> emptyFlow() },
        )
        session.awaitRestored()
        session.receivePairingURL("openmausbot://pair?address=10.0.0.1:8810&code=123456")
        assertNotNull(session.pairingInvite.value)
        assertTrue(session.pairingRequested.value)
    }

    @Test
    fun pairAddsAndSelectsAnotherComputer() = runTest {
        val connection = Connection(id = "c1", name = "Mac", host = "192.168.1.2", port = 8810)
        val connections = FakeConnectionStore(connection)
        val tokens = FakeTokenStore().apply { saved["c1"] = "tok" }
        var pairCalls = 0
        val session = session(
            connectionStore = connections,
            tokenStore = tokens,
            pairFn = { paired, _, _ ->
                pairCalls++
                PairResponse(
                    token = "other-token",
                    device = PairedDevice("other-device", "Pixel", 1.0, 1.0),
                    serverName = paired.name,
                    hosts = null,
                )
            },
            events = { _, _ -> emptyFlow() },
        )
        session.awaitRestored()
        session.pair(Connection(name = "other", host = "10.0.0.1", port = 8810), "123456")
        assertEquals(1, pairCalls)
        assertEquals("tok", tokens.saved["c1"])
        val persisted = connections.loadRegistry().registry
        assertEquals(2, persisted.connections.size)
        assertEquals("other", persisted.activeConnection?.name)
        assertEquals("other", session.connection.value?.name)
    }

    @Test
    fun signOutThenBeginPairingKeepsPairingRequested() = runTest {
        val connection = Connection(id = "c1", name = "Mac", host = "192.168.1.2", port = 8810)
        val removeStarted = CompletableDeferred<Unit>()
        val releaseRemove = CompletableDeferred<Unit>()
        val innerTokens = FakeTokenStore().apply { saved["c1"] = "tok" }
        val tokens = object : TokenStore {
            override suspend fun save(connectionId: String, token: String) =
                innerTokens.save(connectionId, token)
            override suspend fun read(connectionId: String) = innerTokens.read(connectionId)
            override suspend fun remove(connectionId: String) {

                removeStarted.complete(Unit)
                releaseRemove.await()
                innerTokens.remove(connectionId)
            }
        }
        val session = session(
            connectionStore = FakeConnectionStore(connection),
            tokenStore = tokens,
            events = { _, _ -> flow { awaitCancellation() } },
        )
        session.awaitRestored()

        val unpair = launch { session.signOutAndAwait() }
        removeStarted.await()
        session.beginPairing()
        assertTrue(session.pairingRequested.value)
        releaseRemove.complete(Unit)
        unpair.join()

        assertTrue(session.pairingRequested.value)
    }

    @Test
    fun signOutWithNothingPairedClearsPairingRequested() = runTest {
        val session = session(events = { _, _ -> emptyFlow() })
        session.awaitRestored()
        assertNull(session.connection.value)

        session.beginPairing()
        assertTrue(session.pairingRequested.value)

        session.signOutAndAwait()
        assertFalse(session.pairingRequested.value)
    }

    @Test
    fun deferredInviteReceivedBeforeLogoutIsClearedAfterPairingFailure() = runTest {
        val entered = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val qr = "omb_pair_" + "b".repeat(43)
        val session = session(
            pairOutcomeFn = { connection, _, _, _ ->
                entered.complete(Unit)
                release.await()
                throw PairingRouteError(listOf(connection.displayAddress))
            },
            events = { _, _ -> emptyFlow() },
        )
        session.awaitRestored()
        session.receivePairingURL("openmausbot://pair?address=192.168.1.2:8810&token=$qr")
        val first = requireNotNull(session.pairingInvite.value)
        val pairing = backgroundScope.launch { runCatching { session.pair(first) } }
        runCurrent()
        entered.await()
        session.receivePairingURL("openmausbot://pair?address=10.0.0.1:8810&code=654321")
        session.signOut()
        runCurrent()
        release.complete(Unit)
        pairing.join()
        runCurrent()
        assertNull(session.pairingInvite.value)
        assertFalse(session.pairingRequested.value)
    }

    @Test
    fun logoutClearsInviteReceivedBeforeColdStartRestorationFinishes() = runTest {
        val restoreGate = CompletableDeferred<Unit>()
        val connections = object : ConnectionStore {
            override suspend fun load(): Connection? {
                restoreGate.await()
                return null
            }
            override suspend fun save(connection: Connection) = Unit
            override suspend fun clear() = Unit
        }
        val session = session(connectionStore = connections, events = { _, _ -> emptyFlow() })
        session.receivePairingURL("openmausbot://pair?address=10.0.0.1:8810&code=123456")
        session.signOut()
        runCurrent()
        restoreGate.complete(Unit)
        session.awaitRestored()
        advanceUntilIdle()
        assertNull(session.pairingInvite.value)
        assertFalse(session.pairingRequested.value)
    }

    @Test
    fun delayedColdStartInviteCannotReappearAfterLogoutFinishes() = runTest {
        val restoreGate = CompletableDeferred<Unit>()
        val connections = object : ConnectionStore {
            override suspend fun load(): Connection? {
                restoreGate.await()
                return null
            }
            override suspend fun save(connection: Connection) = Unit
            override suspend fun clear() = Unit
        }
        val session = session(connectionStore = connections, events = { _, _ -> emptyFlow() })
        session.receivePairingURL("openmausbot://pair?address=10.0.0.1:8810&code=123456")
        val logout = backgroundScope.launch(start = kotlinx.coroutines.CoroutineStart.UNDISPATCHED) {
            session.signOutAndAwait()
        }
        runCurrent()
        restoreGate.complete(Unit)
        logout.join()
        advanceUntilIdle()
        assertNull(session.pairingInvite.value)
        assertFalse(session.pairingRequested.value)
    }

    @Test
    fun coldStartDeepLinkWaitsForRestoreBeforeAccepting() = runTest {
        val connection = Connection(id = "c1", name = "Mac", host = "192.168.1.2", port = 8810)
        val restoreGate = CompletableDeferred<Unit>()
        val connections = object : ConnectionStore {
            override suspend fun load(): Connection? {
                restoreGate.await()
                return connection
            }
            override suspend fun save(connection: Connection) = Unit
            override suspend fun clear() = Unit
        }
        val session = session(
            connectionStore = connections,
            tokenStore = FakeTokenStore().apply { saved["c1"] = "tok" },
            events = { _, _ -> emptyFlow() },
        )
        session.receivePairingURL(
            "openmausbot://pair?address=10.0.0.1:8810&token=omb_pair_" + "a".repeat(43),
        )
        runCurrent()
        assertNull(session.pairingInvite.value)

        restoreGate.complete(Unit)
        session.awaitRestored()
        advanceUntilIdle()
        assertNotNull(session.pairingInvite.value)
        assertTrue(session.pairingRequested.value)
    }

    @Test
    fun routeFailureKeepsQrInviteAndReusesTheSameLogicalRequest() = runTest {
        val qr = "omb_pair_" + "b".repeat(43)
        val requestId = "4c825d5b-cf40-4db7-aac5-2455f805a8ec"
        var attempts = 0
        val requestIds = mutableListOf<String>()
        val session = session(
            pairOutcomeFn = { connection, _, _, seenRequestId ->
                attempts++
                requestIds += seenRequestId
                if (attempts == 1) throw PairingRouteError(listOf(connection.displayAddress))
                PairingOutcome(
                    PairResponse(
                        token = "device-token",
                        device = PairedDevice("d1", "Pixel", 1.0, 1.0),
                        serverName = "Mac",
                    ),
                    connection,
                )
            },
            events = { _, _ -> emptyFlow() },
        )
        session.awaitRestored()
        session.receivePairingURL("openmausbot://pair?address=192.168.1.2:8810&token=$qr&code=123456")
        assertEquals(qr, session.pairingInvite.value?.credential)

        assertFailsWith<PairingRouteError> {
            session.pair(session.pairingInvite.value!!, requestId)
        }
        assertEquals(qr, session.pairingInvite.value?.credential)
        assertFalse(session.actionError!!.contains("rescan", ignoreCase = true))

        session.pair(session.pairingInvite.value!!, requestId)
        advanceUntilIdle()
        assertEquals(2, attempts)
        assertEquals(listOf(requestId, requestId), requestIds)
        assertNotNull(session.connection.value)
    }

    @Test
    fun authoritativeQrRejectionBurnsInviteAndRejectsReplay() = runTest {
        val qr = "omb_pair_" + "e".repeat(43)
        var attempts = 0
        val session = session(
            pairOutcomeFn = { _, _, _, _ ->
                attempts++
                throw APIError.Status(401, "pairing expired")
            },
            events = { _, _ -> emptyFlow() },
        )
        session.awaitRestored()
        session.receivePairingURL("openmausbot://pair?address=192.168.1.2:8810&token=$qr")

        assertFailsWith<APIError.Status> {
            session.pair(session.pairingInvite.value!!, "request-id-authoritative")
        }
        assertNull(session.pairingInvite.value)
        assertTrue(session.actionError!!.contains("rescan the new QR code"))

        assertFailsWith<SpentPairingCredentialException> {
            session.pair(Connection(name = "Mac", host = "192.168.1.2", port = 8810), qr)
        }
        assertEquals(1, attempts)

        session.receivePairingURL("openmausbot://pair?address=192.168.1.2:8810&token=$qr&code=123456")
        assertNull(session.pairingInvite.value)
        assertTrue(session.actionError!!.contains("already used") || session.actionError!!.contains("rescan"))
    }

    @Test
    fun failedCodeRedeemRemainsRetryable() = runTest {
        var attempts = 0
        val session = session(
            pairFn = { _, _, _ ->
                attempts++
                if (attempts == 1) throw APIError.Transport("wrong code")
                PairResponse(
                    token = "device-token",
                    device = PairedDevice("d1", "Pixel", 1.0, 1.0),
                    serverName = "Mac",
                    hosts = null,
                )
            },
            events = { _, _ -> emptyFlow() },
        )
        session.awaitRestored()
        assertFailsWith<APIError.Transport> {
            session.pair(Connection(name = "Mac", host = "192.168.1.2", port = 8810), "123456")
        }
        session.pair(Connection(name = "Mac", host = "192.168.1.2", port = 8810), "123456")
        advanceUntilIdle()
        assertEquals(2, attempts)
        assertTrue(session.connection.value != null)
    }

    @Test
    fun concurrentPairOnlyOneWins() = runTest {
        val connections = FakeConnectionStore()
        val tokens = FakeTokenStore()
        val firstEntered = CompletableDeferred<Unit>()
        val releaseFirst = CompletableDeferred<Unit>()
        var pairCalls = 0
        val session = session(
            connectionStore = connections,
            tokenStore = tokens,
            pairFn = { _, credential, _ ->
                pairCalls++
                if (pairCalls == 1) {
                    firstEntered.complete(Unit)
                    releaseFirst.await()
                }
                PairResponse(
                    token = "tok-$credential",
                    device = PairedDevice("d1", "Pixel", 1.0, 1.0),
                    serverName = "Mac-$credential",
                    hosts = null,
                )
            },
            events = { _, _ -> emptyFlow() },
        )
        session.awaitRestored()

        var firstResult: Result<Unit>? = null
        var secondResult: Result<Unit>? = null
        val first = launch {
            firstResult = runCatching {
                session.pair(Connection(name = "a", host = "10.0.0.1", port = 8810), "111111")
            }
        }
        firstEntered.await()
        val second = launch {
            secondResult = runCatching {
                session.pair(Connection(name = "b", host = "10.0.0.2", port = 8810), "222222")
            }
        }
        runCurrent()
        assertTrue(second.isActive)
        releaseFirst.complete(Unit)
        advanceUntilIdle()
        first.join()
        second.join()

        assertEquals(2, pairCalls)
        assertTrue(firstResult!!.isSuccess)
        assertTrue(secondResult!!.isSuccess)
        assertEquals(setOf("tok-111111", "tok-222222"), tokens.saved.values.toSet())
        val persisted = connections.loadRegistry().registry
        assertEquals(2, persisted.connections.size)
        assertEquals(
            setOf("Mac-111111", "Mac-222222"),
            persisted.connections.map { it.name }.toSet(),
        )
        assertEquals("Mac-222222", persisted.activeConnection?.name)
        assertEquals("Mac-222222", connections.saved!!.name)
    }

    @Test
    fun qrBurnedWhenSaveFailsAfterSuccessfulRedeem() = runTest {
        val qr = "omb_pair_" + "c".repeat(43)
        var attempts = 0
        val tokens = object : TokenStore by FakeTokenStore() {
            override suspend fun save(connectionId: String, token: String) {
                error("disk full")
            }
        }
        val session = session(
            tokenStore = tokens,
            pairFn = { _, _, _ ->
                attempts++
                PairResponse(
                    token = "device-token",
                    device = PairedDevice("d1", "Pixel", 1.0, 1.0),
                    serverName = "Mac",
                    hosts = null,
                )
            },
            events = { _, _ -> emptyFlow() },
        )
        session.awaitRestored()

        assertFailsWith<IllegalStateException> {
            session.pair(Connection(name = "Mac", host = "192.168.1.2", port = 8810), qr)
        }
        assertNull(session.connection.value)
        assertTrue(session.actionError!!.contains("rescan the new QR code"))

        assertFailsWith<SpentPairingCredentialException> {
            session.pair(Connection(name = "Mac", host = "192.168.1.2", port = 8810), qr)
        }
        assertEquals(1, attempts)
    }

    @Test
    fun cancelledQrAttemptCanResumeWithTheSameLogicalRequest() = runTest {
        val qr = "omb_pair_" + "d".repeat(43)
        val requestId = "d350b2ac-7f92-4f30-bf80-21e040c1494b"
        var attempts = 0
        val requestIds = mutableListOf<String>()
        val redeemStarted = CompletableDeferred<Unit>()
        val blockRedeem = CompletableDeferred<Unit>()
        val session = session(
            pairOutcomeFn = { connection, _, _, seenRequestId ->
                attempts++
                requestIds += seenRequestId
                if (attempts == 1) {
                    redeemStarted.complete(Unit)
                    blockRedeem.await()
                }
                PairingOutcome(
                    PairResponse(
                        token = "device-token",
                        device = PairedDevice("d1", "Pixel", 1.0, 1.0),
                        serverName = "Mac",
                        hosts = null,
                    ),
                    connection,
                )
            },
            events = { _, _ -> emptyFlow() },
        )
        session.awaitRestored()

        val job = launch {
            session.pair(
                Connection(name = "Mac", host = "192.168.1.2", port = 8810),
                qr,
                requestId,
            )
        }
        redeemStarted.await()
        job.cancel()
        advanceUntilIdle()
        assertTrue(job.isCancelled)
        assertNull(session.connection.value)

        session.pair(
            Connection(name = "Mac", host = "192.168.1.2", port = 8810),
            qr,
            requestId,
        )
        advanceUntilIdle()
        assertEquals(2, attempts)
        assertEquals(listOf(requestId, requestId), requestIds)
        assertNotNull(session.connection.value)
    }

    @Test
    fun unpairClearsLocalStateOnly() = runTest {
        val connection = Connection(id = "c1", name = "Mac", host = "192.168.1.2", port = 8810)
        val connections = FakeConnectionStore(connection)
        val tokens = FakeTokenStore().apply { saved["c1"] = "tok" }
        val session = session(
            connectionStore = connections,
            tokenStore = tokens,
            events = { _, _ -> emptyFlow() },
        )
        session.awaitRestored()
        session.signOutAndAwait()
        assertEquals(Session.Status.Unpaired, session.status.value)
        assertNull(connections.saved)
        assertTrue(tokens.saved.isEmpty())
    }

    @Test
    fun createRoomFoldsTheResultAndSurfacesFailure() = runTest {
        val server = MockWebServer()
        server.start()
        try {
            val connection = requireNotNull(Connection.parse(server.url("/").toString()))
            val tokens = FakeTokenStore().apply { saved[connection.id] = "tok" }
            val session = session(
                connectionStore = FakeConnectionStore(connection),
                tokenStore = tokens,
            )
            session.awaitRestored()

            server.enqueue(MockResponse()
                .setResponseCode(200)
                .setHeader("Content-Type", "application/json")
                .setBody("""{"group":${roomJson()}}"""))
            val room = session.createRoom("Launch Team", listOf("b1", "b2"))

            assertEquals("g-new", room?.id)
            assertEquals(room, session.state.value.rooms.single())
            assertEquals(emptyList(), session.state.value.transcript("t-new"))
            assertNull(session.actionError)

            val taskRoom = roomTaskJson("t-room-2", "Second")
            server.enqueue(MockResponse()
                .setResponseCode(200)
                .setHeader("Content-Type", "application/json")
                .setBody("""{"group":$taskRoom}"""))
            session.createTask(requireNotNull(room), "Second")
            assertEquals("t-room-2", session.state.value.rooms.single().threadId)

            val switchedRoom = roomTaskJson("t-room-3", "Third")
            server.enqueue(MockResponse()
                .setResponseCode(200)
                .setHeader("Content-Type", "application/json")
                .setBody("""{"group":$switchedRoom}"""))
            session.switchTask(BotTask("t-room-3", "Third", 3.0), session.state.value.rooms.single())
            assertEquals("t-room-3", session.state.value.rooms.single().threadId)

            server.enqueue(MockResponse()
                .setResponseCode(200)
                .setHeader("Content-Type", "application/json")
                .setBody("""{"group":$taskRoom}"""))
            session.deleteTask(BotTask("t-room-3", "Third", 3.0), session.state.value.rooms.single())
            assertEquals("t-room-2", session.state.value.rooms.single().threadId)

            server.enqueue(MockResponse()
                .setResponseCode(403)
                .setHeader("Content-Type", "application/json")
                .setBody("""{"error":"Room creation is not allowed."}"""))
            assertNull(session.createRoom(null, listOf("b1")))
            assertEquals("Room creation is not allowed.", session.actionError)
            assertEquals(listOf("g-new"), session.state.value.rooms.map(Room::id))
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun helloNotResumedHydratesBeforeCommittingCursor() = runTest {
        var hydrateCalls = 0
        var opens = 0
        val hang = MutableSharedFlow<StreamFrame>(extraBufferCapacity = 1)
        val session = session(
            connectionStore = FakeConnectionStore(
                Connection(id = "c1", name = "Mac", host = "127.0.0.1", port = 8810),
            ),
            tokenStore = FakeTokenStore().apply { saved["c1"] = "tok" },
            events = { _, _ ->
                opens++
                hang
            },
            hydrate = {
                hydrateCalls++
                Fleet(
                    bots = listOf(sampleBot(id = "b1", threadId = "t1")),
                    groups = emptyList(),
                )
            },
        )
        session.awaitRestored()
        session.connect()
        runCurrent()
        assertEquals(1, opens)
        hang.tryEmit(StreamFrame(Frame.Hello(cursor = "stream:7", resumed = false), seq = 0))
        runCurrent()
        yield()
        runCurrent()

        assertEquals(1, hydrateCalls)
        assertEquals("stream:7", session.state.value.cursor)
        assertEquals(1, session.state.value.bots.size)
        assertEquals(Session.Status.Live, session.status.value)
    }

    @Test
    fun pairedLiveObserversAlwaysSeeFreshGreetingAndNoOldScopeOnSameClientRetry() = runTest {
        val saved = Connection(id = "paired-fixture", name = "Fixture", host = "127.0.0.1", port = 8810,
            companionDeviceId = "fixture-device").forNewPairing()
        val finishFirst = CompletableDeferred<Unit>()
        val nextHello = CompletableDeferred<Unit>()
        var opens = 0
        val session = session(
            connectionStore = FakeConnectionStore(saved),
            tokenStore = FakeTokenStore().apply { this.saved[saved.id] = "paired-token" },
            events = { _, _ -> flow {
                val attempt = ++opens
                if (attempt == 1) {
                    emit(StreamFrame(Frame.Hello(cursor = "paired:1", resumed = true), seq = 1))
                    finishFirst.await()
                } else {
                    nextHello.await()
                    emit(StreamFrame(Frame.Hello(cursor = "paired:2", resumed = true), seq = 2))
                    awaitCancellation()
                }
            } },
        )
        val liveObservations = mutableListOf<Pair<Long, Boolean>>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            session.status.collect { status ->
                if (status == Session.Status.Live) {
                    val greeting = session.pairedReadStreamEpoch.value
                    liveObservations += greeting to session.isCurrentPairedReadScope(saved.id, session.clientEpoch.value, greeting)
                }
            }
        }
        session.awaitRestored()
        session.connect()
        runCurrent()
        val firstClient = session.clientEpoch.value
        val firstGreeting = session.pairedReadStreamEpoch.value
        assertEquals(listOf(1L to true), liveObservations)
        assertTrue(session.isCurrentPairedReadScope(saved.id, firstClient, firstGreeting))

        finishFirst.complete(Unit)
        runCurrent()
        assertIs<Session.Status.Offline>(session.status.value)
        assertFalse(session.pairedReadStreamLive.value, "clean transport end invalidates before retry")
        assertFalse(session.isCurrentPairedReadScope(saved.id, firstClient, firstGreeting))
        advanceTimeBy(1_000)
        runCurrent()
        assertEquals(2, opens)
        assertEquals(Session.Status.Connecting, session.status.value)
        assertFalse(session.hasActivePairedReadSession)
        assertNull(session.dashboardSavedApps(), "no new read before a current hello")
        nextHello.complete(Unit)
        runCurrent()
        assertEquals(firstClient, session.clientEpoch.value, "clean retry did not replace the client")
        assertEquals(firstGreeting + 1, session.pairedReadStreamEpoch.value)
        assertEquals(listOf(1L to true, 2L to true), liveObservations)
        assertFalse(session.isCurrentPairedReadScope(saved.id, firstClient, firstGreeting))
        assertTrue(session.isCurrentPairedReadScope(saved.id, firstClient, firstGreeting + 1))
        session.disconnect()
        assertFalse(session.pairedReadStreamLive.value)
        assertFalse(session.hasActivePairedReadSession)
    }

    @Test
    fun pairedScopeCannotPublishLiveAfterDisconnectDuringGreetingEpochPublication() = runTest {
        val saved = Connection(id = "paired-fixture", name = "Fixture", host = "127.0.0.1", port = 8810,
            companionDeviceId = "fixture-device").forNewPairing()
        val session = session(
            connectionStore = FakeConnectionStore(saved),
            tokenStore = FakeTokenStore().apply { this.saved[saved.id] = "paired-token" },
            events = { _, _ -> flow {
                emit(StreamFrame(Frame.Hello(cursor = "paired:1", resumed = true), seq = 1))
                awaitCancellation()
            } },
        )
        val lives = mutableListOf<Session.Status>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            session.pairedReadStreamEpoch.collect { if (it > 0) session.disconnect() }
        }
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            session.status.collect { if (it == Session.Status.Live) lives += it }
        }
        session.awaitRestored()
        session.connect()
        runCurrent()
        assertEquals(1L, session.pairedReadStreamEpoch.value)
        assertTrue(lives.isEmpty(), "interrupted greeting never becomes Live")
        assertFalse(session.pairedReadStreamLive.value)
        assertFalse(session.hasActivePairedReadSession)
    }

    @Test
    fun sameIdClientReplacementRequiresItsOwnAuthenticatedHello() = runTest {
        val saved = Connection(id = "paired-fixture", name = "Fixture", host = "127.0.0.1", port = 8810,
            companionDeviceId = "fixture-device").forNewPairing()
        val replacementHello = CompletableDeferred<Unit>()
        var opens = 0
        val session = session(connectionStore = FakeConnectionStore(saved),
            tokenStore = FakeTokenStore().apply { this.saved[saved.id] = "paired-token" },
            events = { _, _ -> flow {
                val attempt = ++opens
                if (attempt > 1) replacementHello.await()
                emit(StreamFrame(Frame.Hello(cursor = "paired:$attempt", resumed = true), seq = attempt))
                awaitCancellation()
            } })
        session.awaitRestored()
        session.connect()
        runCurrent()
        val previousClient = session.clientEpoch.value
        val previousGreeting = session.pairedReadStreamEpoch.value
        assertTrue(session.isCurrentPairedReadScope(saved.id, previousClient, previousGreeting))
        assertTrue(session.updateAddressAndAwait("127.0.0.1:8811"))
        runCurrent()
        assertEquals(saved.id, session.connection.value?.id)
        assertEquals(previousClient + 1, session.clientEpoch.value)
        assertEquals(previousGreeting, session.pairedReadStreamEpoch.value)
        assertFalse(session.pairedReadStreamLive.value)
        assertFalse(session.isCurrentPairedReadScope(saved.id, previousClient, previousGreeting))
        assertFalse(session.isCurrentPairedReadScope(saved.id, previousClient + 1, previousGreeting))
        assertNull(session.dashboardSavedApps())
        replacementHello.complete(Unit)
        runCurrent()
        assertEquals(previousGreeting + 1, session.pairedReadStreamEpoch.value)
        assertTrue(session.isCurrentPairedReadScope(saved.id, previousClient + 1, previousGreeting + 1))
        session.disconnect()
        assertFalse(session.pairedReadStreamLive.value)
    }

    @Test
    fun pairedDashboardDropsActualLateHttpResponseAfterSameIdReconnect() = lateDashboardResponseAfterSameIdReconnect(200)

    @Test
    fun pairedDashboardDropsActualLateUnauthorizedAfterSameIdReconnect() = lateDashboardResponseAfterSameIdReconnect(401)

    private fun lateDashboardResponseAfterSameIdReconnect(oldStatus: Int) = runBlocking {
        val server = MockWebServer()
        val oldRequest = java.util.concurrent.CountDownLatch(1)
        val releaseOld = java.util.concurrent.CountDownLatch(1)
        val requests = java.util.concurrent.atomic.AtomicInteger()
        val publishedRequests = java.util.concurrent.atomic.AtomicInteger()
        server.dispatcher = object : okhttp3.mockwebserver.Dispatcher() {
            override fun dispatch(request: okhttp3.mockwebserver.RecordedRequest): MockResponse {
                if (request.path == "/api/published-apps") {
                    publishedRequests.incrementAndGet()
                    return MockResponse().setHeader("Content-Type", "application/json").setBody("""{"apps":[]}""")
                }
                if (request.path != "/api/local-apps") return MockResponse().setResponseCode(404)
                val count = requests.incrementAndGet()
                if (count == 1) {
                    oldRequest.countDown()
                    releaseOld.await(10, java.util.concurrent.TimeUnit.SECONDS)
                    if (oldStatus == 401) return MockResponse().setResponseCode(401)
                }
                val name = if (count == 1) "Old greeting" else "Fresh greeting"
                return MockResponse().setHeader("Content-Type", "application/json")
                    .setBody("""{"apps":[{"id":"saved","name":"$name","bot":null,"manifest":{}}]}""")
            }
        }
        server.start()
        val scope = CoroutineScope(Job() + kotlinx.coroutines.Dispatchers.Default)
        try {
            val saved = requireNotNull(Connection.parse(server.url("/").toString()))
                .copy(companionDeviceId = "fixture-device").forNewPairing()
            val finishFirst = CompletableDeferred<Unit>()
            val secondOpened = CompletableDeferred<Unit>()
            val secondHello = CompletableDeferred<Unit>()
            val opens = java.util.concurrent.atomic.AtomicInteger()
            val session = Session(scope = scope, connectionStore = FakeConnectionStore(saved),
                tokenStore = FakeTokenStore().apply { this.saved[saved.id] = "paired-token" },
                onboardingStore = InMemoryOnboardingStore(), deviceNameProvider = { "Fixture" },
                eventsFn = { _, _, _ -> flow {
                    if (opens.incrementAndGet() == 1) {
                        emit(StreamFrame(Frame.Hello(cursor = "paired:1", resumed = false), seq = 1))
                        finishFirst.await()
                    } else {
                        secondOpened.complete(Unit)
                        secondHello.await()
                        emit(StreamFrame(Frame.Hello(cursor = "paired:2", resumed = true), seq = 2))
                        awaitCancellation()
                    }
                } }, hydrateFn = { _, _ -> Fleet(emptyList(), emptyList()) },
                instancesFn = { emptyList() }, metadataFn = { throw APIError.Status(404) })
            session.awaitRestored()
            session.connect()
            withTimeout(5_000) { session.status.first { it == Session.Status.Live } }
            val client = session.clientEpoch.value
            val oldGreeting = session.pairedReadStreamEpoch.value
            assertTrue(session.isCurrentPairedReadScope(saved.id, client, oldGreeting))
            val pending = scope.async { session.dashboardSavedApps(saved.id, client, oldGreeting) }
            val startOldUiEffect = CompletableDeferred<Unit>()
            val staleUiEffect = scope.async {
                startOldUiEffect.await()
                val local = session.dashboardSavedApps(saved.id, client, oldGreeting)
                val published = session.dashboardPublishedSites(saved.id, client, oldGreeting)
                local to published
            }
            assertTrue(withContext(kotlinx.coroutines.Dispatchers.IO) { oldRequest.await(5, java.util.concurrent.TimeUnit.SECONDS) })
            finishFirst.complete(Unit)
            withTimeout(5_000) { session.status.first { it is Session.Status.Offline } }
            assertFalse(session.pairedReadStreamLive.value)
            withTimeout(5_000) { secondOpened.await() }
            assertEquals(Session.Status.Connecting, session.status.value)
            assertNull(session.dashboardSavedApps())
            assertEquals(1, requests.get())
            secondHello.complete(Unit)
            withTimeout(5_000) { session.status.first { it == Session.Status.Live } }
            assertEquals(client, session.clientEpoch.value)
            assertEquals(oldGreeting + 1, session.pairedReadStreamEpoch.value)
            assertFalse(session.isCurrentPairedReadScope(saved.id, client, oldGreeting))
            assertTrue(session.isCurrentPairedReadScope(saved.id, client, oldGreeting + 1))
            startOldUiEffect.complete(Unit)
            val staleResults = withTimeout(5_000) { staleUiEffect.await() }
            assertNull(staleResults.first)
            assertNull(staleResults.second)
            assertNull(session.dashboardSavedApps("previous-account", client, oldGreeting + 1))
            assertNull(session.dashboardPublishedSites(saved.id, client - 1, oldGreeting + 1))
            assertEquals(1, requests.get(), "old rendered key must cause zero additional local GETs")
            assertEquals(0, publishedRequests.get(), "old rendered key must cause zero published GETs")
            releaseOld.countDown()
            assertNull(withTimeout(5_000) { pending.await() }, "old HTTP result cannot cross the greeting")
            assertEquals(Session.Status.Live, session.status.value, "an old 401 cannot revoke a fresh greeting")
            assertTrue(session.isCurrentPairedReadScope(saved.id, client, oldGreeting + 1))
            assertEquals("Fresh greeting", withTimeout(5_000) { session.dashboardSavedApps(saved.id, client, oldGreeting + 1) }?.apps?.single()?.name)
            assertEquals(emptyList(), withTimeout(5_000) { session.dashboardPublishedSites(saved.id, client, oldGreeting + 1) }?.apps)
            assertEquals(2, requests.get())
            assertEquals(1, publishedRequests.get())
            session.disconnect()
            assertFalse(session.hasActivePairedReadSession)
        } finally {
            releaseOld.countDown()
            scope.cancel()
            server.shutdown()
        }
    }

    private enum class ScopedOperation(val path: String) {
        COMMENT("/api/bots/writer/messages/file-comment"),
        FILE("/api/threads/t1/messages/m1/file"),
        SKILLS("/api/bots/writer/skills-summary"),
    }

    private enum class ScopeChange { DELETE_BOT, NEW_GREETING, REPLACE_CLIENT, HIDE_AND_RETURN }

    @Test
    fun unauthorizedStillRevokesCurrentGreetingAfterBotDeletion() = runBlocking {
        for (operation in ScopedOperation.entries) exerciseScopedReply(operation, ScopeChange.DELETE_BOT)
    }

    @Test
    fun lateFileCommentUnauthorizedCannotRevokeReplacement() = runBlocking {
        exerciseScopedReply(ScopedOperation.COMMENT, ScopeChange.NEW_GREETING)
        exerciseScopedReply(ScopedOperation.COMMENT, ScopeChange.REPLACE_CLIENT)
    }

    @Test
    fun fileCommentCanRetryAfterSourceBranchReturns() = runBlocking {
        exerciseScopedReply(ScopedOperation.COMMENT, ScopeChange.HIDE_AND_RETURN)
    }

    private suspend fun exerciseScopedReply(operation: ScopedOperation, change: ScopeChange) {
        val server = MockWebServer()
        val started = CompletableDeferred<Unit>()
        val release = java.util.concurrent.CountDownLatch(1)
        val calls = java.util.concurrent.CopyOnWriteArrayList<String>()
        server.dispatcher = object : okhttp3.mockwebserver.Dispatcher() {
            override fun dispatch(request: okhttp3.mockwebserver.RecordedRequest): MockResponse {
                if (request.path != operation.path) return MockResponse().setResponseCode(404)
                calls.add(request.body.readUtf8())
                if (calls.size == 1) {
                    started.complete(Unit)
                    if (!release.await(10, java.util.concurrent.TimeUnit.SECONDS)) return MockResponse().setResponseCode(504)
                }
                if (change != ScopeChange.HIDE_AND_RETURN) return MockResponse().setResponseCode(401)
                return MockResponse().setHeader("Content-Type", "application/json")
                    .setBody("""{"ok":true,"threadId":"t1","queued":true,"queueId":"q1"}""")
            }
        }
        server.start()
        val jobs = CoroutineScope(Job() + kotlinx.coroutines.Dispatchers.Default)
        try {
            val saved = requireNotNull(Connection.parse(server.url("/").toString()))
                .copy(companionDeviceId = "fixture-device").forNewPairing()
            val writer = CompanionJson.decodeFromString<Bot>("""
                {"id":"writer","threadId":"t1","name":"Writer","title":"","description":"",
                 "notifications":false,"color":"blue","unread":false,"modelSelection":{"instanceId":"fixture","model":"fake"},
                 "createdAt":1,"activeLeafId":"m1","messages":[{"id":"m1","role":"bot","kind":"text","at":1,"text":"article.md"},
                 {"id":"other","role":"bot","kind":"text","at":2,"text":"Other branch"}]}
            """.trimIndent())
            val frames = MutableSharedFlow<StreamFrame>()
            val session = Session(scope = jobs, connectionStore = FakeConnectionStore(saved),
                tokenStore = FakeTokenStore().apply { this.saved[saved.id] = "paired-token" },
                onboardingStore = InMemoryOnboardingStore(), deviceNameProvider = { "Fixture" },
                eventsFn = { _, _, _ -> flow {
                    emit(StreamFrame(Frame.Hello("paired:1", false), 1))
                    frames.collect { emit(it) }
                } },
                hydrateFn = { _, _ -> Fleet(listOf(writer), emptyList()) }, instancesFn = { emptyList() },
                metadataFn = { throw APIError.Status(404) })
            session.awaitRestored()
            session.connect()
            withTimeout(5_000) { frames.subscriptionCount.first { it == 1 } }
            val target = assertNotNull(NativeFileReviewTarget.create("writer", "t1", "m1", "/workspace/article.md"))
            val file = assertNotNull(NativeFileReviewSnapshot.create(target, "First line".toByteArray(), "article.md", "text/markdown"))
            val review = assertNotNull(file.stage(0, 5, "Edit", "0123456789abcdef"))
            val source = assertNotNull(session.nativeFileReviewScope(target))
            if (operation == ScopedOperation.COMMENT) {
                assertFalse(session.sendNativeFileReview(review, source))
                assertEquals(0, session.nativeFileReviewAttempts(review, source))
                assertTrue(calls.isEmpty())
                assertTrue(session.mobileSharing.set(requireNotNull(session.mobileSharing.choice.value), true))
            }
            val skills = assertNotNull(session.installedSkillsScope("writer"))
            val pending = jobs.async {
                when (operation) {
                    ScopedOperation.COMMENT -> session.sendNativeFileReview(review, source)
                    ScopedOperation.FILE -> session.loadNativeFileReview(source) != null
                    ScopedOperation.SKILLS -> session.loadInstalledSkills(skills) != null
                }
            }
            withTimeout(5_000) { started.await() }
            when (change) {
                ScopeChange.DELETE_BOT -> {
                    frames.emit(StreamFrame(Frame.BotDeleted("writer"), 2))
                    withTimeout(5_000) { session.state.first { it.bot("writer") == null } }
                }
                ScopeChange.HIDE_AND_RETURN -> {
                    frames.emit(StreamFrame(Frame.Thread("t1", "other"), 2))
                    withTimeout(5_000) { session.state.first { it.activeLeafIds["t1"] == "other" } }
                    assertFalse(session.nativeFileReviewIsCurrent(source))
                }
                ScopeChange.NEW_GREETING, ScopeChange.REPLACE_CLIENT -> {
                    if (change == ScopeChange.NEW_GREETING) {
                        frames.emit(StreamFrame(Frame.Hello("paired:2", true), 2))
                    } else {
                        assertTrue(session.updateAddressAndAwait(server.url("/").toString()))
                    }
                    withTimeout(5_000) { session.pairedReadStreamEpoch.first { it > source.streamEpoch } }
                    withTimeout(5_000) { session.status.first { it == Session.Status.Live } }
                    assertEquals(change == ScopeChange.NEW_GREETING, session.clientEpoch.value == source.clientEpoch)
                }
            }
            assertTrue(session.hasActivePairedReadSession)
            release.countDown()
            assertFalse(withTimeout(5_000) { pending.await() })
            assertEquals(if (change == ScopeChange.DELETE_BOT) Session.Status.Unauthorized else Session.Status.Live, session.status.value)
            assertEquals(change != ScopeChange.DELETE_BOT, session.hasActivePairedReadSession)
            assertEquals(1, calls.size)
            if (change == ScopeChange.HIDE_AND_RETURN) {
                assertTrue(session.state.value.pendingQueued["t1"].isNullOrEmpty())
                frames.emit(StreamFrame(Frame.Thread("t1", "m1"), 3))
                withTimeout(5_000) { session.state.first { it.activeLeafIds["t1"] == "m1" } }
                assertEquals(1, session.nativeFileReviewAttempts(review, source))
                val reopened = assertNotNull(file.stage(0, 5, "Edit", "1234567890abcdef"))
                assertTrue(withTimeout(5_000) { session.sendNativeFileReview(reopened, source) })
                assertEquals(2, calls.size)
                assertEquals(calls.first(), calls.last(), "The same review must reuse its original send ID")
            }
        } finally {
            release.countDown()
            jobs.cancel()
            server.shutdown()
        }
    }

    @Test
    fun nativeDataRequiresRenderedBotAndFencesOldAndCurrentUnauthorizedReplies() = runBlocking {
        for (oldCode in listOf(200,401)) {
            exerciseNativeDataOldReply(oldCode)
        }
    }

    private suspend fun exerciseNativeDataOldReply(oldCode: Int) {
        val server = MockWebServer()
        val calls = java.util.concurrent.atomic.AtomicInteger()
        val oldStarted = java.util.concurrent.CountDownLatch(1)
        val releaseOld = java.util.concurrent.CountDownLatch(1)
        val ok = """{"botId":"bot-a","tables":[],"limited":false}"""
        server.dispatcher = object : okhttp3.mockwebserver.Dispatcher() {
            override fun dispatch(request: okhttp3.mockwebserver.RecordedRequest): MockResponse {
                if (request.path != "/api/bots/bot-a/data-summary") return MockResponse().setResponseCode(404)
                val count = calls.incrementAndGet()
                val code = when (count) {
                    2 -> { oldStarted.countDown(); releaseOld.await(5, java.util.concurrent.TimeUnit.SECONDS); oldCode }
                    4 -> 401
                    else -> 200
                }
                return MockResponse().setResponseCode(code).setHeader("Content-Type","application/json").setBody(ok)
            }
        }
        server.start()
        val scope = CoroutineScope(Job() + kotlinx.coroutines.Dispatchers.Default)
        try {
            val saved = requireNotNull(Connection.parse(server.url("/").toString())).copy(companionDeviceId = "fixture-device").forNewPairing()
            val bot = CompanionJson.decodeFromString<Bot>("""{"id":"bot-a","threadId":"thread-a","name":"Reports","title":"","description":"","notifications":false,"color":"blue","unread":false,"modelSelection":{"instanceId":"fixture","model":"fake"},"createdAt":1}""")
            val fleet = Fleet(listOf(bot), emptyList())
            val opens = java.util.concurrent.atomic.AtomicInteger()
            val session = Session(scope = scope, connectionStore = FakeConnectionStore(saved),
                tokenStore = FakeTokenStore().apply { this.saved[saved.id] = "paired-token" }, onboardingStore = InMemoryOnboardingStore(), deviceNameProvider = { "Fixture" },
                eventsFn = { _, _, _ -> flow { val n = opens.incrementAndGet(); emit(StreamFrame(Frame.Hello("data:$n", false), n)); awaitCancellation() } },
                hydrateFn = { _, _ -> fleet }, instancesFn = { emptyList() }, metadataFn = { throw APIError.Status(404) })
            session.awaitRestored()
            assertNull(session.nativeDataScope("bot-a")); session.connect()
            withTimeout(5_000) { session.status.first { it == Session.Status.Live } }
            val rendered = assertNotNull(session.nativeDataScope("bot-a"))
            assertNull(session.nativeDataScope("unknown"))
            assertEquals("bot-a", session.nativeDataSummary(rendered)?.botId)
            val pending = scope.async { session.nativeDataSummary(rendered) }
            assertTrue(withContext(kotlinx.coroutines.Dispatchers.IO) { oldStarted.await(5, java.util.concurrent.TimeUnit.SECONDS) })
            session.disconnect(); session.connect()
            withTimeout(5_000) { session.status.first { it == Session.Status.Live } }
            assertFalse(session.nativeDataIsCurrent(rendered))
            assertNull(session.nativeDataSummary(rendered)); assertEquals(2,calls.get())
            releaseOld.countDown(); assertNull(withTimeout(5_000) { pending.await() }); assertEquals(Session.Status.Live,session.status.value)
            val fresh = assertNotNull(session.nativeDataScope("bot-a"))
            assertEquals("bot-a",session.nativeDataSummary(fresh)?.botId)
            assertEquals(3,calls.get())
            assertNull(session.nativeDataSummary(fresh)); assertEquals(Session.Status.Unauthorized,session.status.value)
            assertFalse(session.hasActivePairedReadSession)
            assertNull(session.nativeDataSummary(fresh)); assertEquals(4,calls.get())
        } finally { releaseOld.countDown(); scope.cancel(); server.shutdown() }
    }

    @Test
    fun currentDashboardUnauthorizedCannotBeUndoneByBufferedHello() = runBlocking {
        val server = MockWebServer()
        val calls = java.util.concurrent.atomic.AtomicInteger()
        server.dispatcher = object : okhttp3.mockwebserver.Dispatcher() {
            override fun dispatch(request: okhttp3.mockwebserver.RecordedRequest): MockResponse {
                if (request.path != "/api/local-apps") return MockResponse().setResponseCode(404)
                return if (calls.incrementAndGet() == 1) MockResponse().setResponseCode(401)
                else MockResponse().setHeader("Content-Type", "application/json")
                    .setBody("""{"apps":[{"id":"saved","name":"Fresh greeting","bot":null,"manifest":{}}]}""")
            }
        }
        server.start()
        val scope = CoroutineScope(Job() + kotlinx.coroutines.Dispatchers.Default)
        try {
            val saved = requireNotNull(Connection.parse(server.url("/").toString()))
                .copy(companionDeviceId = "fixture-device").forNewPairing()
            val releaseBufferedHello = CompletableDeferred<Unit>()
            val oldTransportEnded = CompletableDeferred<Unit>()
            val nextOpened = CompletableDeferred<Unit>()
            val releaseFreshHello = CompletableDeferred<Unit>()
            val opens = java.util.concurrent.atomic.AtomicInteger()
            val session = Session(scope = scope, connectionStore = FakeConnectionStore(saved),
                tokenStore = FakeTokenStore().apply { this.saved[saved.id] = "paired-token" },
                onboardingStore = InMemoryOnboardingStore(), deviceNameProvider = { "Fixture" },
                eventsFn = { _, _, _ -> flow {
                    if (opens.incrementAndGet() == 1) {
                        try {
                            emit(StreamFrame(Frame.Hello(cursor = "paired:1", resumed = false), seq = 1))
                            releaseBufferedHello.await()
                            emit(StreamFrame(Frame.Hello(cursor = "paired:2", resumed = true), seq = 2))
                            awaitCancellation()
                        } finally { oldTransportEnded.complete(Unit) }
                    } else {
                        nextOpened.complete(Unit)
                        releaseFreshHello.await()
                        emit(StreamFrame(Frame.Hello(cursor = "paired:3", resumed = false), seq = 3))
                        awaitCancellation()
                    }
                } }, hydrateFn = { _, _ -> Fleet(emptyList(), emptyList()) },
                instancesFn = { emptyList() }, metadataFn = { throw APIError.Status(404) })
            session.awaitRestored()
            session.connect()
            withTimeout(5_000) { session.status.first { it == Session.Status.Live } }
            val epoch = session.clientEpoch.value
            val oldGreeting = session.pairedReadStreamEpoch.value
            assertTrue(session.isCurrentPairedReadScope(saved.id, epoch, oldGreeting))
            assertNull(withTimeout(5_000) { session.dashboardSavedApps() })
            assertEquals(Session.Status.Unauthorized, session.status.value)
            assertFalse(session.pairedReadStreamLive.value)
            releaseBufferedHello.complete(Unit)
            withTimeout(5_000) { oldTransportEnded.await() }
            assertEquals(oldGreeting, session.pairedReadStreamEpoch.value, "duplicate hello cannot revive revoked attempt")
            assertEquals(Session.Status.Unauthorized, session.status.value)
            assertFalse(session.isCurrentPairedReadScope(saved.id, epoch, oldGreeting))
            assertNull(session.dashboardSavedApps())
            assertEquals(1, calls.get())
            val reconnect = scope.async { session.refresh() }
            withTimeout(5_000) { nextOpened.await() }
            assertFalse(session.hasActivePairedReadSession)
            assertNull(session.dashboardSavedApps())
            releaseFreshHello.complete(Unit)
            withTimeout(5_000) { reconnect.await() }
            assertEquals(Session.Status.Live, session.status.value)
            assertEquals(epoch, session.clientEpoch.value)
            assertEquals(oldGreeting + 1, session.pairedReadStreamEpoch.value)
            assertFalse(session.isCurrentPairedReadScope(saved.id, epoch, oldGreeting))
            assertEquals("Fresh greeting", withTimeout(5_000) { session.dashboardSavedApps() }?.apps?.single()?.name)
            assertEquals(2, calls.get())
        } finally {
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun disconnectMidHydrateDoesNotCommitCursorAndReconnectRequestsGap() = runTest {
        val hang = MutableSharedFlow<StreamFrame>(extraBufferCapacity = 1)
        val hydrateStarted = CompletableDeferred<Unit>()
        val hydrateRelease = CompletableDeferred<Unit>()
        val opens = mutableListOf<String?>()
        val session = session(
            connectionStore = FakeConnectionStore(
                Connection(id = "c1", name = "Mac", host = "127.0.0.1", port = 8810),
            ),
            tokenStore = FakeTokenStore().apply { saved["c1"] = "tok" },
            events = { since, _ ->
                opens += since
                hang
            },
            hydrate = {
                hydrateStarted.complete(Unit)
                hydrateRelease.await()
                Fleet(
                    bots = listOf(sampleBot(id = "b1", threadId = "t1")),
                    groups = emptyList(),
                )
            },
        )
        session.awaitRestored()
        session.connect()
        runCurrent()
        hang.tryEmit(StreamFrame(Frame.Hello(cursor = "stream:9", resumed = false), seq = 0))
        runCurrent()
        hydrateStarted.await()
        assertNull(session.state.value.cursor)

        session.disconnect()
        runCurrent()
        hydrateRelease.cancel()
        assertNull(session.state.value.cursor)
        assertEquals(listOf<String?>(null), opens)

        session.connect()
        runCurrent()
        assertEquals(listOf<String?>(null, null), opens)
        assertNull(session.state.value.cursor)
    }

    @Test
    fun screenWatcherTurnsScreensOnAndLastCloseClears() = runTest {
        val hang = MutableSharedFlow<StreamFrame>(extraBufferCapacity = 4)
        val opens = mutableListOf<Pair<String?, Boolean>>()
        val session = session(
            connectionStore = FakeConnectionStore(
                Connection(id = "c1", name = "Mac", host = "127.0.0.1", port = 8810),
            ),
            tokenStore = FakeTokenStore().apply { saved["c1"] = "tok" },
            events = { since, screens ->
                opens += since to screens
                hang
            },
            hydrate = {
                Fleet(
                    bots = listOf(sampleBot(id = "b1", threadId = "t1")),
                    groups = emptyList(),
                )
            },
        )
        session.awaitRestored()
        session.connect()
        runCurrent()
        hang.tryEmit(StreamFrame(Frame.Hello(cursor = "stream:1", resumed = false), seq = 0))
        runCurrent()
        yield()
        runCurrent()
        hang.tryEmit(
            StreamFrame(
                Frame.Screen(botId = "b1", png = "AA==", mime = "image/png"),
                seq = 2,
            ),
        )
        runCurrent()
        assertEquals(listOf<Pair<String?, Boolean>>(null to false), opens)
        assertTrue(session.state.value.screens.containsKey("b1"))
        assertEquals("stream:2", session.state.value.cursor)

        session.watchScreen("b1")
        runCurrent()
        assertEquals(
            listOf<Pair<String?, Boolean>>(null to false, "stream:2" to true),
            opens,
        )

        session.watchScreen("b1")
        runCurrent()
        assertEquals(2, opens.size)

        session.stopWatchingScreen("b1")
        runCurrent()
        assertEquals(2, opens.size)
        assertTrue(session.state.value.screens.containsKey("b1"))

        session.stopWatchingScreen("b1")
        runCurrent()
        assertEquals(
            listOf<Pair<String?, Boolean>>(
                null to false,
                "stream:2" to true,
                "stream:2" to false,
            ),
            opens,
        )
        assertTrue(session.state.value.screens.isEmpty())
    }

    @Test
    fun streamEndingBeforeHelloTriesTheNextProtectedRoute() = runTest {
        val primary = assertNotNull(CompanionEndpoint.create("https://primary.example", CompanionEndpointKind.HOSTED, 0))
        val backup = assertNotNull(CompanionEndpoint.create("https://backup.example", CompanionEndpointKind.HOSTED, 1))
        val saved = Connection(id = "c1", name = "Mac", host = primary.host, port = primary.port,
            activeEndpoint = primary, endpoints = listOf(primary, backup))
        val dialed = mutableListOf<String>()
        val session = session(
            connectionStore = FakeConnectionStore(saved),
            tokenStore = FakeTokenStore().apply { this.saved["c1"] = "tok" },
            clientFactory = { connection, token ->
                dialed += connection.baseUrl.toString()
                CompanionClient(connection, token)
            },
            events = { _, _ ->
                if (dialed.last() == primary.url) emptyFlow() else flow {
                    emit(StreamFrame(Frame.Hello(cursor = "s:4", resumed = true), seq = 4))
                    awaitCancellation()
                }
            },
        )
        session.awaitRestored()
        session.connect()
        runCurrent()
        advanceTimeBy(1_000)
        runCurrent()
        assertEquals(listOf(primary.url, backup.url), dialed)
        assertEquals(Session.Status.Live, session.status.value)
    }

    @Test
    fun streamEndingAfterHelloReconnectsOnTheWorkingRouteWithItsCursor() = runTest {
        assertWorkingRouteReconnect()
    }

    @Test
    fun truncatedStreamAfterHelloReconnectsOnTheWorkingRouteWithItsCursor() = runTest {
        assertWorkingRouteReconnect(APIError.Transport("Truncated chunk", java.io.EOFException()))
    }

    private suspend fun kotlinx.coroutines.test.TestScope.assertWorkingRouteReconnect(streamFailure: Throwable? = null) {
        val primary = assertNotNull(CompanionEndpoint.create("https://primary.example", CompanionEndpointKind.HOSTED, 0))
        val backup = assertNotNull(CompanionEndpoint.create("https://backup.example", CompanionEndpointKind.HOSTED, 1))
        val saved = Connection(id = "c1", name = "Mac", host = primary.host, port = primary.port,
            activeEndpoint = primary, endpoints = listOf(primary, backup))
        val dialed = mutableListOf<String>()
        val cursors = mutableListOf<String?>()
        val session = session(
            connectionStore = FakeConnectionStore(saved),
            tokenStore = FakeTokenStore().apply { this.saved["c1"] = "tok" },
            clientFactory = { connection, token ->
                dialed += connection.baseUrl.toString()
                CompanionClient(connection, token)
            },
            events = { since, _ -> flow {
                cursors += since
                emit(StreamFrame(Frame.Hello(cursor = "s:4", resumed = false), seq = 4))
                if (cursors.size > 1) awaitCancellation()
                streamFailure?.let { throw it }
            } },
        )
        session.awaitRestored()
        session.connect()
        runCurrent()
        advanceTimeBy(1_000)
        runCurrent()
        assertEquals(listOf(primary.url), dialed)
        assertEquals(listOf(null, "s:4"), cursors)
        assertEquals(Session.Status.Live, session.status.value)
    }

    @Test
    fun cleanStreamEndBacksOffOneTwoFourCappedAtFifteen() = runTest {
        var opens = 0
        val session = session(
            connectionStore = FakeConnectionStore(
                Connection(id = "c1", name = "Mac", host = "127.0.0.1", port = 8810),
            ),
            tokenStore = FakeTokenStore().apply { saved["c1"] = "tok" },
            events = { _, _ ->
                opens++
                emptyFlow()
            },
        )
        session.awaitRestored()
        session.connect()
        runCurrent()
        assertEquals(1, opens)
        assertEquals(Session.Status.Offline("Lost the connection."), session.status.value)

        advanceTimeBy(1_000)
        runCurrent()
        assertEquals(2, opens)

        advanceTimeBy(2_000)
        runCurrent()
        assertEquals(3, opens)

        advanceTimeBy(4_000)
        runCurrent()
        assertEquals(4, opens)

        advanceTimeBy(8_000)
        runCurrent()
        assertEquals(5, opens)

        advanceTimeBy(15_000)
        runCurrent()
        assertEquals(6, opens)
    }

    @Test
    fun unauthorizedDoesNotRetry() = runTest {
        var opens = 0
        val session = session(
            connectionStore = FakeConnectionStore(
                Connection(id = "c1", name = "Mac", host = "127.0.0.1", port = 8810),
            ),
            tokenStore = FakeTokenStore().apply { saved["c1"] = "tok" },
            events = { _, _ ->
                opens++
                flow { throw APIError.Status(401, "revoked") }
            },
        )
        session.awaitRestored()
        session.connect()
        advanceUntilIdle()
        advanceTimeBy(60_000)
        advanceUntilIdle()
        assertEquals(Session.Status.Unauthorized, session.status.value)
        assertEquals(1, opens)
    }

    @Test
    fun deliberateDisconnectIsNotRetried() = runTest {
        val hang = MutableSharedFlow<StreamFrame>(extraBufferCapacity = 1)
        var opens = 0
        val session = session(
            connectionStore = FakeConnectionStore(
                Connection(id = "c1", name = "Mac", host = "127.0.0.1", port = 8810),
            ),
            tokenStore = FakeTokenStore().apply { saved["c1"] = "tok" },
            events = { _, _ ->
                opens++
                hang
            },
        )
        session.awaitRestored()
        session.connect()
        runCurrent()
        hang.tryEmit(StreamFrame(Frame.Hello(cursor = "s:1", resumed = true), seq = 1))
        runCurrent()
        assertEquals(Session.Status.Live, session.status.value)

        session.disconnect()
        advanceTimeBy(60_000)
        advanceUntilIdle()
        assertEquals(1, opens)
    }

    @Test
    fun refreshWaitsUntilLeavingConnectingOrTenSeconds() = runTest {
        val hang = MutableSharedFlow<StreamFrame>()
        val session = session(
            connectionStore = FakeConnectionStore(
                Connection(id = "c1", name = "Mac", host = "127.0.0.1", port = 8810),
            ),
            tokenStore = FakeTokenStore().apply { saved["c1"] = "tok" },
            events = { _, _ -> hang },
        )
        session.awaitRestored()
        val job = launch { session.refresh() }
        runCurrent()
        assertEquals(Session.Status.Connecting, session.status.value)
        advanceTimeBy(9_999)
        assertTrue(job.isActive)
        advanceTimeBy(2)
        advanceUntilIdle()
        assertTrue(job.isCompleted)
    }

    @Test
    fun emptyPlanOnlyFleetIsInstalledWhileWaitingForStreamGreeting() = runTest {
        MockWebServer().use { server ->
            server.start()
            val environment = "startupbot-mobile:fixture"
            val mobile = requireNotNull(Connection.parse(server.url("/").toString())).copy(
                id = "account", serverEnvironmentId = environment,
            )
            server.enqueue(MockResponse().setBody("""{"environmentId":"$environment","label":"QA"}"""))
            server.enqueue(MockResponse().setResponseCode(404))
            val opened = CompletableDeferred<Unit>()
            val session = session(
                connectionStore = FakeConnectionStore(mobile),
                tokenStore = FakeTokenStore().apply { saved[mobile.id] = "sb_mobile_fixture" },
                events = { _, _ -> flow { opened.complete(Unit); awaitCancellation() } },
                hydrate = { Fleet(emptyList(), emptyList(), planOnly = true) },
            )
            session.awaitRestored()
            session.connect()
            opened.await()
            assertEquals("/.well-known/openmausbot/environment", server.takeRequest().path)
            assertFalse(session.state.value.planOnly)
            advanceTimeBy(2_001)
            runCurrent()
            assertTrue(session.state.value.planOnly)
            session.disconnect()
        }
    }

    @Test
    fun pullToRefreshReplacesTheRosterInsteadOfOnlyResumingEvents() = runTest {
        val opens = mutableListOf<String?>()
        var count = 0
        val session = session(
            connectionStore = FakeConnectionStore(Connection(id = "c1", name = "Mac", host = "127.0.0.1", port = 8810)),
            tokenStore = FakeTokenStore().apply { saved["c1"] = "tok" },
            events = { since, _ ->
                opens += since
                flow {
                    emit(StreamFrame(Frame.Hello(cursor = "s:${opens.size}", resumed = since != null), seq = 0))
                    awaitCancellation()
                }
            },
            hydrate = {
                count++
                Fleet(listOf(sampleBot(id = "b$count", threadId = "t$count")), emptyList())
            },
        )
        session.awaitRestored()
        session.connect()
        runCurrent()
        assertEquals("b1", session.state.value.bots.single().id)
        val refresh = launch { session.refresh() }
        runCurrent()
        advanceTimeBy(150)
        refresh.join()
        assertEquals(listOf<String?>(null, null), opens)
        assertEquals("b2", session.state.value.bots.single().id)
        assertEquals("s:2", session.state.value.cursor)
    }

    @Test
    fun refreshWhileLiveRestartsAndWaitsForSettlement() = runTest {
        val hang = MutableSharedFlow<StreamFrame>(extraBufferCapacity = 2)
        var opens = 0
        val session = session(
            connectionStore = FakeConnectionStore(
                Connection(id = "c1", name = "Mac", host = "127.0.0.1", port = 8810),
            ),
            tokenStore = FakeTokenStore().apply { saved["c1"] = "tok" },
            events = { _, _ ->
                opens++
                hang
            },
        )
        session.awaitRestored()
        session.connect()
        runCurrent()
        hang.tryEmit(StreamFrame(Frame.Hello(cursor = "s:1", resumed = true), seq = 1))
        runCurrent()
        assertEquals(Session.Status.Live, session.status.value)
        assertEquals(1, opens)

        val job = launch { session.refresh() }
        runCurrent()
        assertEquals(Session.Status.Connecting, session.status.value)
        assertTrue(job.isActive)
        assertEquals(2, opens)

        hang.tryEmit(StreamFrame(Frame.Hello(cursor = "s:1", resumed = true), seq = 2))
        runCurrent()
        advanceUntilIdle()
        assertEquals(Session.Status.Live, session.status.value)
        assertTrue(job.isCompleted)
    }

    @Test
    fun notifyFramesUseDedupeContractViaSink() = runTest {
        val notifications = RecordingNotifications()
        val hang = MutableSharedFlow<StreamFrame>(extraBufferCapacity = 2)
        val session = session(
            connectionStore = FakeConnectionStore(
                Connection(id = "c1", name = "Mac", host = "127.0.0.1", port = 8810),
            ),
            tokenStore = FakeTokenStore().apply { saved["c1"] = "tok" },
            notifications = notifications,
            events = { _, _ -> hang },
        )
        session.awaitRestored()
        session.connect()
        runCurrent()
        hang.tryEmit(StreamFrame(Frame.Hello(cursor = "s:1", resumed = true), seq = 1))
        hang.tryEmit(
            StreamFrame(
                Frame.Notify(
                    NotificationFrame(
                        kind = "approval",
                        botId = "b1",
                        botName = "Scout",
                        threadId = "t1",
                        title = "Allow?",
                        body = "rm -rf",
                    ),
                ),
                seq = 42,
            ),
        )
        runCurrent()
        assertEquals(1, notifications.delivered.size)
        assertEquals(42, notifications.delivered.single().second)
        assertEquals("Mac", notifications.lastComputerName)
    }

    @Test
    fun notifyFramesOnlySoundAfterTheGreetingCursorAndNeverDuringReplay() = runTest {
        val notifications = RecordingNotifications()
        val stream = MutableSharedFlow<StreamFrame>(extraBufferCapacity = 16)
        val session = session(
            connectionStore = FakeConnectionStore(Connection(id = "c1", name = "Mac", host = "127.0.0.1", port = 8810)),
            tokenStore = FakeTokenStore().apply { saved["c1"] = "tok" },
            notifications = notifications,
            events = { _, _ -> stream },
        )
        session.awaitRestored()
        session.connect()
        runCurrent()
        val done = Frame.Notify(NotificationFrame("done", "b1", "Scout", "t1", "Ready", ""))
        fun notify(seq: Int?) = assertTrue(stream.tryEmit(StreamFrame(done, seq)))
        notify(7) // No greeting yet.
        stream.emit(StreamFrame(Frame.Hello(cursor = "s:9", resumed = true)))
        notify(8)
        notify(9)
        notify(10)
        notify(null)
        notify(10)
        stream.emit(StreamFrame(Frame.Config, seq = 12))
        notify(11)
        notify(13)
        stream.emit(StreamFrame(Frame.Hello(cursor = "s:invalid", resumed = true)))
        notify(14)
        stream.emit(StreamFrame(Frame.Hello(cursor = "new:0", resumed = true)))
        notify(1)
        runCurrent()
        assertEquals(listOf(7, 8, 9, 10, null, 10, 11, 13, 14, 1), notifications.delivered.map { it.second })
        assertEquals(listOf(false, false, false, true, false, false, false, true, false, true), notifications.live)
    }

    @Test
    fun addressFailureWalksCandidates() {
        val failure = ConnectionAdvice.classify(ConnectException("refused"))
        assertEquals(ConnectionFailure.CANNOT_CONNECT_TO_HOST, failure)
        assertTrue(ConnectionAdvice.shouldTryAnotherHost(failure))
        val message = ConnectionAdvice.message(failure, "192.168.1.2", 8810, tryingNext = "mac.ts.net")
        assertTrue(message.contains("Trying mac.ts.net next."))
        assertTrue(message.contains("port 8810"))
    }

    @Test
    fun aConnectionStoreThatThrowsStaysPairedAndOfflineInsteadOfEscaping() = runTest {
        val session = session(connectionStore = ThrowingConnectionStore(IllegalStateException()))
        session.awaitRestored()
        advanceUntilIdle()

        assertEquals(Session.RestoreState.Pending, session.restoreState.value)
        assertEquals(
            Session.STORAGE_UNAVAILABLE_MESSAGE,
            assertIs<Session.Status.Offline>(session.status.value).message,
        )
        assertEquals(Session.RestoreState.Pending, session.restoreState.value)
    }

    @Test
    fun aTokenStoreThatThrowsKeepsTheConnectionAndReportsOffline() = runTest {
        val connection = Connection(id = "c1", name = "Mac", host = "192.168.1.2", port = 8810)
        val session = session(
            connectionStore = FakeConnectionStore(connection),
            tokenStore = ThrowingTokenStore(IllegalStateException("Secure storage is busy.")),
        )
        session.awaitRestored()
        advanceUntilIdle()

        assertEquals(connection, session.connection.value)
        assertEquals(Session.RestoreState.Pending, session.restoreState.value)
        assertEquals(
            "Secure storage is busy.",
            assertIs<Session.Status.Offline>(session.status.value).message,
        )
    }

    @Test
    fun aClientThatCannotBeRebuiltStaysPairedAndOffline() = runTest {
        val connection = Connection(id = "c1", name = "Mac", host = "192.168.1.2", port = 8810)
        val session = session(
            connectionStore = FakeConnectionStore(connection),
            tokenStore = FakeTokenStore().apply { saved["c1"] = "tok" },
            clientFactory = { _, _ -> throw IllegalStateException("The saved address can't be dialled.") },
        )
        session.awaitRestored()
        advanceUntilIdle()

        assertEquals(connection, session.connection.value)
        assertEquals(Session.RestoreState.Pending, session.restoreState.value)
        assertEquals(
            "The saved address can't be dialled.",
            assertIs<Session.Status.Offline>(session.status.value).message,
        )
    }

    @Test
    fun connectPublishesTheStreamHandleBeforeTheStreamCanClearIt() = runBlocking {
        val scope = CoroutineScope(EagerDispatcher + Job())
        var opens = 0
        val session = Session(
            scope = scope,
            connectionStore = FakeConnectionStore(
                Connection(id = "c1", name = "Mac", host = "127.0.0.1", port = 8810),
            ),
            tokenStore = FakeTokenStore().apply { saved["c1"] = "tok" },
            onboardingStore = InMemoryOnboardingStore(),
            deviceNameProvider = { "Pixel" },
            notificationSink = RecordingNotifications(),
            clientFactory = { connection, token -> CompanionClient(connection, token) },
            pairFn = { _, _, _, _ -> error("pair not expected") },
            eventsFn = { _, _, _ ->
                opens++
                flow { throw APIError.Status(401, "revoked") }
            },
            hydrateFn = { _, _ -> Fleet(emptyList(), emptyList()) },
        )
        session.awaitRestored()

        session.connect()
        assertEquals(1, opens)
        assertEquals(Session.Status.Unauthorized, session.status.value)

        session.connect()
        assertEquals(2, opens)
        scope.cancel()
    }

    private fun kotlinx.coroutines.test.TestScope.session(
        connectionStore: ConnectionStore = FakeConnectionStore(),
        tokenStore: TokenStore = FakeTokenStore(),
        pairFn: suspend (Connection, String, String) -> PairResponse = { _, _, _ -> error("pair not expected") },
        pairOutcomeFn: suspend (Connection, String, String, String) -> PairingOutcome =
            { connection, credential, deviceName, _ ->
                PairingOutcome(pairFn(connection, credential, deviceName), connection)
            },
        events: (String?, Boolean) -> Flow<StreamFrame> = { _, _ -> emptyFlow() },
        hydrate: suspend () -> Fleet = { Fleet(emptyList(), emptyList()) },
        notifications: NotificationSink = RecordingNotifications(),
        clientFactory: (Connection, String?) -> CompanionClient = { connection, token ->
            CompanionClient(connection, token)
        },
        metadata: suspend (CompanionClient) -> CompanionConnectionMetadata = { throw APIError.Status(404) },
    ): Session = Session(
        scope = backgroundScope,
        connectionStore = connectionStore,
        tokenStore = tokenStore,
        onboardingStore = InMemoryOnboardingStore(),
        deviceNameProvider = { "Pixel" },
        notificationSink = notifications,
        clientFactory = clientFactory,
        pairFn = pairOutcomeFn,
        eventsFn = { _, since, screens -> events(since, screens) },
        hydrateFn = { _, _ -> hydrate() },
        metadataFn = metadata,
    )

    private fun roomJson(): String = """{
        "id":"g-new",
        "threadId":"t-new",
        "name":"Launch Team",
        "memberIds":["b1","b2"],
        "defaultResponder":{"kind":"mentions"},
        "bulletin":"",
        "unread":false,
        "createdAt":3
    }""".trimIndent()

    private fun roomTaskJson(threadId: String, title: String): String = """{
        "id":"g-new",
        "threadId":"$threadId",
        "name":"Launch Team",
        "memberIds":["b1","b2"],
        "defaultResponder":{"kind":"mentions"},
        "bulletin":"",
        "unread":false,
        "createdAt":3,
        "tasks":[{"threadId":"$threadId","title":"$title","createdAt":3}],
        "messages":[{"id":"m-$threadId","role":"user","kind":"text","at":3,"text":"$title"}]
    }""".trimIndent()
}

private fun sampleBot(id: String, threadId: String) = Bot(
    id = id,
    threadId = threadId,
    name = "Scout",
    title = "coder",
    description = "",
    notifications = true,
    color = "green",
    unread = false,
    modelSelection = ModelSelection("i", "m"),
    createdAt = 1.0,
)

private class FakeConnectionStore(
    initial: Connection? = null,
) : ConnectionStore {
    var saved: Connection? = initial
    private var registry: ConnectionRegistry? = null
    override suspend fun load(): Connection? = saved
    override suspend fun save(connection: Connection) {
        saved = connection
    }
    override suspend fun clear() {
        saved = null
    }
    override suspend fun loadRegistry(): ConnectionRegistryRestore {
        registry?.let { return ConnectionRegistryRestore(it, migratedLegacyConnection = false) }
        val legacy = saved ?: return ConnectionRegistryRestore(ConnectionRegistry(), migratedLegacyConnection = false)
        return ConnectionRegistryRestore(
            ConnectionRegistry.restoring(listOf(legacy), legacy.id),
            migratedLegacyConnection = true,
        )
    }
    override suspend fun saveRegistry(registry: ConnectionRegistry) {
        this.registry = registry.normalized()
        saved = this.registry?.activeConnection
    }
    override suspend fun clearRegistry() {
        registry = ConnectionRegistry()
        saved = null
    }
}

private class FakeTokenStore : TokenStore {
    val saved = linkedMapOf<String, String>()
    val unavailable = linkedMapOf<String, TokenStore.ReadResult.Unavailable>()

    override suspend fun save(connectionId: String, token: String) {
        saved[connectionId] = token
        unavailable.remove(connectionId)
    }

    override suspend fun read(connectionId: String): TokenStore.ReadResult {
        unavailable[connectionId]?.let { return it }
        val token = saved[connectionId] ?: return TokenStore.ReadResult.Missing
        return TokenStore.ReadResult.Found(token)
    }

    override suspend fun remove(connectionId: String) {
        saved.remove(connectionId)
        unavailable.remove(connectionId)
    }
}

private class ThrowingConnectionStore(private val error: Throwable) : ConnectionStore {
    override suspend fun load(): Connection = throw error
    override suspend fun save(connection: Connection) = throw error
    override suspend fun clear() = throw error
}

private class ThrowingTokenStore(private val error: Throwable) : TokenStore {
    override suspend fun save(connectionId: String, token: String) = throw error
    override suspend fun read(connectionId: String): TokenStore.ReadResult = throw error
    override suspend fun remove(connectionId: String) = throw error
}

private object EagerDispatcher : CoroutineDispatcher() {
    override fun dispatch(context: CoroutineContext, block: Runnable) = block.run()
}

private class RecordingNotifications : NotificationSink {
    var lastComputerName: String? = null
    val delivered = mutableListOf<Pair<NotificationFrame, Int?>>()
    val live = mutableListOf<Boolean>()
    var lastBadge = 0
        private set
    override fun deliver(notification: NotificationFrame, sequence: Int?, connectionId: String, computerName: String, live: Boolean) {
        this.live += live
        deliver(notification, sequence, connectionId, computerName)
    }
    override fun deliver(notification: NotificationFrame, sequence: Int?, connectionId: String, computerName: String) {
        lastComputerName = computerName
        delivered += notification to sequence
    }
    override fun setBadge(count: Int) {
        lastBadge = count
    }
}
