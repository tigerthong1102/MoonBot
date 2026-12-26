// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.core

import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ConnectedAppsClientTest {
    private lateinit var server: MockWebServer
    private lateinit var connection: Connection
    private lateinit var client: CompanionClient

    @BeforeTest
    fun setUp() {
        server = MockWebServer()
        server.start()
        connection = requireNotNull(Connection.parse(server.url("/").toString()))
        client = CompanionClient(connection, "paired-token")
    }

    @AfterTest
    fun tearDown() {
        server.shutdown()
    }

    @Test
    fun anUnreadableCredentialStoreIsNotAnEmptyInventory() {
        val unreadable = CompanionJson.decodeFromString<ConnectorStatuses>(
            """{"configured":false,"credentialStore":"unavailable","services":{}}""",
        )
        assertFalse(
            unreadable.isAuthoritative,
            "the store could not be read, so this empty map is ignorance, not an inventory",
        )
        assertTrue(unreadable.services.isEmpty())

        val readable = CompanionJson.decodeFromString<ConnectorStatuses>(
            """{"configured":true,"credentialStore":"ok","services":{}}""",
        )
        assertTrue(
            readable.isAuthoritative,
            "a store that was read and holds nothing is a real answer",
        )

        val older = CompanionJson.decodeFromString<ConnectorStatuses>(
            """{"configured":true,"services":{}}""",
        )
        assertTrue(
            older.isAuthoritative,
            "a desktop too old to send the field still answers for itself",
        )

        val switchedOff = CompanionJson.decodeFromString<ConnectorStatuses>(
            """{"configured":false,"credentialStore":"ok","services":{}}""",
        )
        assertTrue(
            switchedOff.isAuthoritative,
            "Composio being unconfigured is knowledge, and only an unreadable store is not",
        )

        listOf("Unavailable", "UNAVAILABLE", "unavailable ", "degraded", "", "unknown")
            .forEach { value ->
                val decoded = CompanionJson.decodeFromString<ConnectorStatuses>(
                    """{"configured":true,"credentialStore":"$value","services":{}}""",
                )
                assertTrue(
                    decoded.isAuthoritative,
                    "only the exact string \"unavailable\" withdraws authority, not \"$value\"",
                )
            }
    }

    @Test
    fun accountStatusAndDisplayRulesMatchSwift() {
        val statuses = CompanionJson.decodeFromString<ConnectorStatuses>(
            """{
              "configured":true,
              "services":{
                "gmail":{
                  "connected":true,
                  "pending":false,
                  "status":"ACTIVE",
                  "accounts":[
                    {"id":"ca_work","alias":" Work ","status":" ACTIVE "},
                    {"id":"ca_personal","status":"INACTIVE"}
                  ]
                },
                "weather":{"connected":true,"pending":false,"status":"ACTIVE","accounts":[]},
                "slack":{"connected":false,"pending":true}
              }
            }""",
        )

        val gmail = requireNotNull(statuses.services["gmail"])
        val accounts = requireNotNull(gmail.accounts)
        assertEquals(listOf("ca_work", "ca_personal"), accounts.map(ConnectorAccount::id))
        assertEquals("Work", accounts[0].displayName)
        assertEquals("Primary account", accounts[1].displayName)
        assertEquals("Primary account", ConnectorAccount("ca_blank", " \n ", "ACTIVE").displayName)
        assertTrue(accounts[0].isActive)
        assertFalse(accounts[1].isActive)
        assertFalse(ConnectorAccount("ca_other", null, "REACTIVE").isActive)
        assertEquals(emptyList(), statuses.services["weather"]?.accounts)
        assertEquals(true, statuses.services["slack"]?.pending)
        assertNull(statuses.services["slack"]?.accounts)
    }

    @Test
    fun additionalAccountAliasRulesTrimCapAndStopAtFiveAccounts() {
        assertNull(ConnectedAppsRules.firstAccountAlias)
        assertNull(ConnectedAppsRules.additionalAccountAlias("  \n\t "))
        assertEquals(
            "a".repeat(64),
            ConnectedAppsRules.additionalAccountAlias("  ${"a".repeat(65)}  "),
        )
        assertTrue(ConnectedAppsRules.canAddAnotherAccount(accounts(4)))
        assertFalse(ConnectedAppsRules.canAddAnotherAccount(accounts(5)))
        assertEquals(64, ConnectedAppsRules.MAX_ACCOUNT_ALIAS_LENGTH)
        assertEquals(5, ConnectedAppsRules.MAX_ACCOUNTS_PER_CONNECTOR)
    }

    @Test
    fun catalogAndCompleteInventoryUseSeparateAuthenticatedCalls() = runBlocking {
        server.enqueue(json(
            """{"configured":true,"mode":"composio","source":"toolkits","cards":[{"slug":"slack","label":"Slack","blurb":"Team messages","logo":"https://cdn.example/slack.png","domain":"slack.com"}]}""",
        ))
        server.enqueue(json(
            """{"configured":true,"services":{"slack":{"connected":true,"accounts":[{"id":"ca_work","alias":"Work","status":"ACTIVE"},{"id":"ca_client","alias":"Client","status":"ACTIVE"}]}}}""",
        ))

        val catalog = client.connectorCatalog()
        val statuses = client.allConnectorStatuses()

        assertEquals(listOf("slack"), catalog.cards.map(ConnectorCard::slug))
        assertEquals("composio", catalog.mode)
        assertEquals("toolkits", catalog.source)
        assertEquals("https://cdn.example/slack.png", catalog.cards.single().logo)
        assertEquals("slack.com", catalog.cards.single().domain)
        assertEquals(listOf("Work", "Client"), statuses.services["slack"]?.accounts?.map { it.alias })
        val requests = listOf(server.takeRequest(), server.takeRequest())
        assertEquals(
            listOf("GET /api/connectors/catalog", "GET /api/connectors/connected"),
            requests.map { "${it.method} ${it.path}" },
        )
        requests.forEach {
            assertEquals("Bearer paired-token", it.getHeader("Authorization"))
            assertEquals("no-cache", it.getHeader("Cache-Control"))
        }
    }

    @Test
    fun firstAuthorizationOmitsAliasAndAnotherAccountSendsOnlyTheTrimmedAlias() = runBlocking {
        server.enqueue(json("""{"url":"https://auth.example/connect"}"""))
        server.enqueue(json("""{"url":"https://auth.example/connect/personal"}"""))
        server.enqueue(json("""{"url":"https://auth.example/connect/primary"}"""))

        assertEquals(
            "https://auth.example/connect",
            client.authorizeConnector("gmail", ConnectedAppsRules.firstAccountAlias).toString(),
        )
        val first = server.takeRequest()
        assertEquals("POST", first.method)
        assertEquals("/api/connectors/gmail/authorize", first.path)
        assertEquals(0, first.bodySize)
        assertNull(first.getHeader("Content-Type"))

        assertEquals(
            "https://auth.example/connect/personal",
            client.authorizeConnector("google-calendar", "  Personal  ").toString(),
        )
        val additional = server.takeRequest()
        assertEquals("POST", additional.method)
        assertEquals("/api/connectors/google-calendar/authorize", additional.path)
        val body = CompanionJson.parseToJsonElement(additional.body.readUtf8()).jsonObject
        assertEquals(setOf("alias"), body.keys)
        assertEquals("Personal", body.getValue("alias").jsonPrimitive.content)
        assertEquals("Bearer paired-token", additional.getHeader("Authorization"))

        client.authorizeConnector("gmail", "  \n  ")
        val whitespaceOnly = server.takeRequest()
        assertEquals(0, whitespaceOnly.bodySize)
        assertNull(whitespaceOnly.getHeader("Content-Type"))
    }

    @Test
    fun unsafeSlugsAndNonHttpsAuthorizationUrlsAreRejectedLocally() = runBlocking {
        assertFailsWith<APIError.BadUrl> { client.authorizeConnector("café", null) }
        assertFailsWith<APIError.BadUrl> { client.authorizeConnector("bad/slash", null) }
        assertEquals(0, server.requestCount)

        listOf(
            "http://auth.example/connect",
            "https:///path",
            "https://user@auth.example/path",
            "https:auth.example/connect",
            "javascript:alert(1)",
        ).forEach { url ->
            server.enqueue(json("""{"url":"$url"}"""))
            assertFailsWith<APIError.BadUrl> { client.authorizeConnector("gmail", null) }

            val request = server.takeRequest()
            assertEquals("POST", request.method)
            assertEquals("/api/connectors/gmail/authorize", request.path)
            assertEquals("Bearer paired-token", request.getHeader("Authorization"))
        }
    }

    @Test
    fun sessionWrappersReturnOnlyValidatedContractValues() = runTest {
        val connectionStore = MemoryConnectionStore(connection)
        val tokenStore = MemoryTokenStore(connection.id, "paired-token")
        val session = Session(
            scope = backgroundScope,
            connectionStore = connectionStore,
            tokenStore = tokenStore,
            onboardingStore = InMemoryOnboardingStore(),
            deviceNameProvider = { "Pixel" },
            eventsFn = { _, _, _ -> flow {
                emit(StreamFrame(Frame.Hello(cursor = "fixture:1", resumed = false)))
                awaitCancellation()
            } },
            hydrateFn = { _, _ -> Fleet(emptyList(),emptyList()) },
            instancesFn = { emptyList() },
            metadataFn = { error("Fixture has no route updates") },
        )
        session.awaitRestored()
        assertNull(session.loadConnectorCatalog())
        assertNull(session.authorizeConnector("gmail", null))
        assertEquals(0, server.requestCount)
        session.connect()
        session.status.first { it == Session.Status.Live }
        val bound = requireNotNull(session.workspaceResourceScope)
        assertNull(session.authorizeConnector("gmail", null, bound) { false })
        assertFalse(session.disconnectConnectorAccount(mail, work, bound) { false })
        assertEquals(0, server.requestCount)
        server.enqueue(json(
            """{"configured":true,"cards":[{"slug":"gmail","label":"Gmail","blurb":"Mail"}]}""",
        ))
        server.enqueue(json(
            """{"configured":true,"services":{"gmail":{"connected":false,"pending":true}}}""",
        ))
        server.enqueue(json("""{"url":"https://auth.example/connect"}"""))
        server.enqueue(json("""{"url":"http://auth.example/connect"}"""))

        assertEquals("gmail", session.loadConnectorCatalog()?.cards?.single()?.slug)
        assertEquals(true, session.loadAllConnectorStatuses()?.services?.get("gmail")?.pending)
        assertEquals(
            "https://auth.example/connect",
            session.authorizeConnector("gmail", null)?.toString(),
        )
        assertNull(session.authorizeConnector("gmail", null))
        assertEquals("That address doesn't look right.", session.actionError)

        assertEquals(
            listOf(
                "/api/connectors/catalog",
                "/api/connectors/connected",
                "/api/connectors/gmail/authorize",
                "/api/connectors/gmail/authorize",
            ),
            List(4) { server.takeRequest().path },
        )
        session.disconnect()
        assertNull(session.loadAllConnectorStatuses(bound))
        assertNull(session.authorizeConnector("gmail", null, bound))
        assertFalse(session.disconnectConnectorAccount(mail, work, bound) { true })
        assertEquals(4, server.requestCount)
    }

    @Test
    fun unauthorizedConnectorsNeverReachTheServer() = runBlocking<Unit> {
        val cloud = CompanionClient(connection.copy(serverEnvironmentId = "startupbot-mobile:https://account.invalid"), "sb_mobile_fixture")
        val member = CompanionClient(connection.copy(serverEnvironmentId = "server", serverScopes = listOf("client")), "omb_sess_fixture")
        for (restricted in listOf(cloud, member)) {
            assertFailsWith<APIError.BadUrl> { restricted.connectorCatalog() }
            assertFailsWith<APIError.BadUrl> { restricted.allConnectorStatuses() }
            assertFailsWith<APIError.BadUrl> { restricted.authorizeConnector("gmail", null) }
            assertFailsWith<APIError.BadUrl> { restricted.disconnectConnectorAccount(mail, work) {} }
        }
        assertEquals(0, server.requestCount)
    }

    @Test
    fun stalePresentationAndRedirectCannotStartASecondAuthorization() = runBlocking<Unit> {
        assertFailsWith<kotlinx.coroutines.CancellationException> {
            client.authorizeConnector("gmail",null) { throw kotlinx.coroutines.CancellationException("Paused") }
        }
        assertEquals(0, server.requestCount)
        server.enqueue(MockResponse().setResponseCode(302).addHeader("Location", server.url("/unexpected")))
        server.enqueue(json("""{"url":"https://auth.example/unexpected"}"""))
        assertFailsWith<APIError.Status> { client.authorizeConnector("gmail",null) }
        assertEquals(1,server.requestCount)
    }

    private val mail = ConnectorCard("gmail", "Gmail", "Mail")
    private val work = ConnectorAccount("ca_work", "Work", "ACTIVE")
    private val offered = """{"configured":true,"cards":[{"slug":"gmail","label":"Gmail","blurb":"Mail"}]}"""
    private val linked = """{"configured":true,"credentialStore":"ok","inventoryComplete":true,
        "accountDisconnectScope":"account-v1","services":{"gmail":{"connected":true,"accounts":[
        {"id":"ca_work","alias":"Work","status":"ACTIVE"},{"id":"ca_other","status":"ACTIVE"}]}}}"""

    @Test
    fun removeExactlyOneAccountAfterCheckingTheLatestOfferAndInventory() = runBlocking {
        server.enqueue(json(offered))
        server.enqueue(json(linked))
        server.enqueue(json("""{"removed":1,"kept":true}"""))
        var checks = 0
        assertTrue(client.disconnectConnectorAccount(mail, work) { checks++ })
        assertEquals(3, checks)
        val requests = List(3) { server.takeRequest() }
        assertEquals(listOf("GET /api/connectors/catalog", "GET /api/connectors/connected",
            "DELETE /api/connectors/gmail/accounts/ca_work"), requests.map { "${it.method} ${it.path}" })
        requests.forEach { assertEquals("Bearer paired-token", it.getHeader("Authorization")) }
        assertEquals("no-cache", requests[1].getHeader("Cache-Control"))
        assertEquals(0L, requests.last().bodySize)
    }

    @Test
    fun removalRejectsInvalidTargetsOldHostsAndAccountChangesWithoutDeleting() = runBlocking {
        for (id in listOf("", "-bad", "../service", "ca?work", "a".repeat(129))) {
            assertFailsWith<APIError.BadUrl> { client.disconnectConnectorAccount(mail, work.copy(id = id)) {} }
        }
        assertFailsWith<APIError.BadUrl> { client.disconnectConnectorAccount(mail.copy(slug = "../gmail"), work) {} }
        assertEquals(0, server.requestCount)
        server.enqueue(json(offered.replace("Gmail", "Other")))
        assertFalse(client.disconnectConnectorAccount(mail, work) {})
        assertEquals(1, server.requestCount)
        for (state in listOf(linked.replace("account-v1", "service"), linked.replace("Work", "Changed"),
            linked.replace("ca_work", "ca_other"), linked.replace("ACTIVE", "PENDING"),
            linked.replaceFirst("{", """{"ownApps":true,"""))) {
            server.enqueue(json(offered))
            server.enqueue(json(state))
            assertFalse(client.disconnectConnectorAccount(mail, work) {})
        }
        assertEquals(11, server.requestCount)
        repeat(11) { assertEquals("GET", server.takeRequest().method) }
    }

    @Test
    fun pendingServiceWithoutPendingFlagCannotDispatchDelete() = runBlocking {
        server.enqueue(json(offered))
        server.enqueue(json(linked.replaceFirst("\"connected\":true", "\"connected\":true,\"status\":\" initiated \"")))
        assertFalse(client.disconnectConnectorAccount(mail, work) {})
        assertEquals(2, server.requestCount)
        repeat(2) { assertEquals("GET", server.takeRequest().method) }
    }

    @Test
    fun removalRequiresAnAuthoritativeRereadWithNoMatchingIdInAnyService() {
        val remaining = work.copy(id = "ca_other")
        val service = ConnectorStatus(connected = true, accounts = listOf(remaining))
        val fresh = ConnectorStatuses(true, mapOf(mail.slug to service), "ok", true, "account-v1")
        fun confirms(response: ConnectorStatuses) = response.confirmsDisconnect(mail.slug, work)
        fun row(state: ConnectorStatus) = confirms(fresh.copy(services = mapOf(mail.slug to state)))
        assertTrue(confirms(fresh))
        assertTrue(confirms(fresh.copy(services = emptyMap())))
        assertTrue(row(ConnectorStatus(connected = false, accounts = emptyList())))
        assertFalse(confirms(fresh.copy(configured = false)))
        assertFalse(confirms(fresh.copy(credentialStore = "unavailable")))
        assertFalse(confirms(fresh.copy(inventoryComplete = false)))
        assertFalse(confirms(fresh.copy(accountDisconnectScope = null)))
        assertFalse(confirms(fresh.copy(ownApps = true)))
        assertFalse(confirms(fresh.copy(services = mapOf("other" to service.copy(accounts = listOf(work))))))
        assertFalse(row(service.copy(own = true)))
        assertFalse(row(service.copy(accounts = listOf(work))))
        assertFalse(row(service.copy(accounts = null)))
        assertFalse(row(service.copy(accounts = emptyList())))
        assertFalse(row(service.copy(connected = false)))
        assertFalse(row(service.copy(pending = true)))
        assertFalse(row(service.copy(status = " Initializing ")))
        assertFalse(row(service.copy(accounts = listOf(remaining.copy(status = "PENDING")))))
    }

    @Test
    fun removalRechecksPresentationBeforeDeleteAndNeverReplaysOnRetryAfter() = runBlocking {
        server.enqueue(json(offered))
        server.enqueue(json(linked))
        var checks = 0
        assertFailsWith<kotlinx.coroutines.CancellationException> {
            client.disconnectConnectorAccount(mail, work) {
                if (++checks == 3) throw kotlinx.coroutines.CancellationException("Expired presentation")
            }
        }
        assertEquals(2, server.requestCount)
        server.enqueue(json(offered))
        server.enqueue(json(linked))
        server.enqueue(MockResponse().setResponseCode(503).addHeader("Retry-After", "0"))
        server.enqueue(json("""{"removed":1}"""))
        assertFailsWith<APIError.Status> { client.disconnectConnectorAccount(mail, work) {} }
        assertEquals(5, server.requestCount)
    }

    @Test
    fun removalRejectsNonExactReceiptsAndDoesNotFollowRedirects() = runBlocking {
        for (receipt in listOf("""{"removed":0}""", """{"removed":2}""", """{"removed":"1"}""", """{"ok":true}""")) {
            server.enqueue(json(offered))
            server.enqueue(json(linked))
            server.enqueue(json(receipt))
            assertFalse(client.disconnectConnectorAccount(mail, work) {})
        }
        server.enqueue(json(offered))
        server.enqueue(json(linked))
        server.enqueue(MockResponse().setResponseCode(307).addHeader("Location", server.url("/unexpected")))
        server.enqueue(json("""{"removed":1}"""))
        assertFailsWith<APIError.Status> { client.disconnectConnectorAccount(mail, work) {} }
        assertEquals(15, server.requestCount)
    }

    private fun accounts(count: Int): List<ConnectorAccount> =
        List(count) { index -> ConnectorAccount("ca_$index", "Account $index", "ACTIVE") }

    private fun json(body: String): MockResponse = MockResponse()
        .setResponseCode(200)
        .setHeader("Content-Type", "application/json")
        .setBody(body)
}

private class MemoryConnectionStore(initial: Connection) : ConnectionStore {
    private var value: Connection? = initial

    override suspend fun load(): Connection? = value

    override suspend fun save(connection: Connection) {
        value = connection
    }

    override suspend fun clear() {
        value = null
    }
}

private class MemoryTokenStore(connectionId: String, token: String) : TokenStore {
    private val values = mutableMapOf(connectionId to token)

    override suspend fun save(connectionId: String, token: String) {
        values[connectionId] = token
    }

    override suspend fun read(connectionId: String): TokenStore.ReadResult =
        values[connectionId]?.let(TokenStore.ReadResult::Found) ?: TokenStore.ReadResult.Missing

    override suspend fun remove(connectionId: String) {
        values.remove(connectionId)
    }
}
