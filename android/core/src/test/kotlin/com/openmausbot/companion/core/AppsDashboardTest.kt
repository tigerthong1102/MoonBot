package com.openmausbot.companion.core

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.decodeFromString
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class AppsDashboardTest {
    private val page = "abcdefghijklmnopqrst"
    private val site = "https://$page.mausbot.page/"

    @Test
    fun metadataReadCannotFollowACompanionRedirect() = runBlocking {
        MockWebServer().use { server ->
            server.start()
            val connection = requireNotNull(Connection.parse(server.url("/").toString())).copy(companionDeviceId = "fixture-device").forNewPairing()
            val client = CompanionClient(connection, "paired-token")
            server.enqueue(MockResponse().setResponseCode(302).setHeader("Location", server.url("/api/other-private-route")))
            server.enqueue(MockResponse().setBody("""{"apps":[]}"""))
            assertFailsWith<APIError.Status> { client.dashboardSavedApps() }
            assertEquals(1, server.requestCount)
            assertEquals("/api/local-apps", server.takeRequest().path)
        }
    }

    @Test
    fun opensOnlyValidatedPublicSites() {
        fun link(raw: String, access: String = "link", status: String? = null, source: String = "page", id: String = "page-$page") =
            dashboardPublicUrl(raw, id, source, access, status)
        assertEquals(site, link(site)?.toString())
        val netlify = "https://studio.netlify.app/"
        assertEquals(netlify, link(netlify, source = "netlify", access = "public")?.toString())
        listOf("owner", "unknown", "netlify-team", "future").forEach { assertNull(link(site, access = it)) }
        listOf("not_live", "taken_down", "future").forEach { assertNull(link(site, status = it)) }
        assertNull(link(site, source = "included"))
        assertNull(link(site, id = "page-zzzzzzzzzzzzzzzzzzzz"))
        listOf("http://$page.mausbot.page", "https://$page.mausbot.page.attacker.invalid",
            "https://user@$page.mausbot.page", "https://$page.mausbot.page:443", "https://$page.mausbot.page:/", "https://$page.mausbot.page/?token=example",
            "https://$page.mausbot.page/#fragment", "https://$page.mausbot.page/%2F", "https://%61bcdefghijklmnopqrst.mausbot.page",
            "https://$page.mausbot.page\\@attacker.invalid", "file:///tmp/test", "").forEach { assertNull(link(it), it) }
        assertNull(link("https://studio.netlify.app/docs", source = "netlify", access = "public"))
        assertNull(link(netlify, source = "netlify", access = "link"))
        assertNull(link("https://netlify.app", source = "netlify", access = "public"))
        assertNull(link("https://studio.netlify.app.evil.invalid", source = "netlify", access = "public"))
    }

    @Test
    fun readsOnlyScopedMetadataUsingPairedCredential() = runBlocking {
        val server = MockWebServer()
        server.start()
        try {
            val connection = requireNotNull(Connection.parse(server.url("/").toString())).copy(companionDeviceId = "fixture-device").forNewPairing()
            val client = CompanionClient(connection, "paired-token")
            server.enqueue(MockResponse().setBody("""{"apps":[{"id":"la_abcde","name":"Saved","bot":null,"manifest":{"description":"Report"},"canChange":true}]}"""))
            assertEquals("Saved", client.dashboardSavedApps().apps.single().name)
            server.enqueue(MockResponse().setBody("""{"apps":[{"id":"page-$page","title":"Site","bot":{"id":"bot","name":"Writer"},"source":"page","url":"$site","access":"owner","manageUrl":"https://private.invalid/","canDelete":true}],"included":{"used":9,"max":20}}"""))
            val row = client.dashboardPublishedSites().apps.single()
            assertEquals("Site", row.title)
            assertNull(row.safeOpenUrl)
            listOf("/api/local-apps", "/api/published-apps").forEach {
                val request = server.takeRequest()
                assertEquals(it, request.path)
                assertEquals("GET", request.method)
                assertEquals("no-cache, no-store", request.getHeader("Cache-Control"))
                assertEquals("Bearer paired-token", request.getHeader("Authorization"))
            }
            assertEquals(2, server.requestCount)
        } finally { server.shutdown() }
    }

    @Test
    fun privateLinksAreNotRetainedAsMetadata() {
        val saved = CompanionJson.decodeFromString<DashboardSavedAppsWire>("""{"apps":[{"id":"saved","name":"https://private.invalid/secret","bot":{"name":"omb_page_code=secret"},"manifest":{"description":"%2Fapi%2Fowner-page-files%2Fsecret"}}]}""").apps.single().visible()
        assertEquals("", saved.name)
        assertEquals("", saved.bot?.name)
        assertEquals("", saved.manifest.description)
        val site = CompanionJson.decodeFromString<DashboardPublishedSitesWire>("""{"apps":[{"id":"private","title":"https%3A%2F%2Fprivate.invalid%2Fsecret","bot":{"name":"/api/published-pages/secret"},"source":"page","url":"https://private.invalid/secret","access":"owner"}]}""").apps.single().visible()
        assertEquals("", site.title)
        assertEquals("", site.bot.name)
        assertNull(site.safeOpenUrl)
    }

    @Test
    fun standaloneAndNonAdminNeverRequestDashboard() = runBlocking {
        val server = MockWebServer()
        server.start()
        try {
            val connection = requireNotNull(Connection.parse(server.url("/").toString())).copy(companionDeviceId = "fixture-device").forNewPairing()
            val legacy = requireNotNull(Connection.parse(server.url("/").toString()))
            assertFalse(mayReadAppsDashboard(legacy))
            assertFalse(mayReadAppsDashboard(legacy.copy(companionDeviceId = "fixture-device")))
            assertTrue(mayReadAppsDashboard(connection))
            assertFailsWith<APIError.Transport> { CompanionClient(legacy, "legacy-token").dashboardSavedApps() }
            val account = connection.copy(serverEnvironmentId = "startupbot-mobile:account", serverScopes = listOf("admin"))
            val member = connection.copy(serverEnvironmentId = "cloud:workspace", serverScopes = listOf("client"))
            assertFalse(mayReadAppsDashboard(account))
            assertFalse(mayReadAppsDashboard(member))
            assertFailsWith<APIError.Transport> { CompanionClient(account, "account-token").dashboardPublishedSites() }
            assertFailsWith<APIError.Transport> { CompanionClient(member, "member-token").dashboardSavedApps() }
            assertEquals(0, server.requestCount)
        } finally { server.shutdown() }
    }
}
