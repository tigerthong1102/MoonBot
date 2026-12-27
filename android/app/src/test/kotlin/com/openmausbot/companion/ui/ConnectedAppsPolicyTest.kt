package com.openmausbot.companion.ui

import com.openmausbot.companion.core.ConnectorAccount
import com.openmausbot.companion.core.ConnectorCard
import com.openmausbot.companion.core.ConnectorCatalog
import com.openmausbot.companion.core.ConnectorStatus
import com.openmausbot.companion.core.ConnectorStatuses
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ConnectedAppsPolicyTest {
    @Test
    fun `unavailable credential store preserves the last authoritative inventory`() {
        val known = ConnectedAppsInventory(
            statuses = mapOf("gmail" to ConnectorStatus(connected = true)),
        )
        val afterFailure = ConnectedAppsPolicy.accept(
            known,
            ConnectorStatuses(
                configured = false,
                credentialStore = "unavailable",
                services = emptyMap(),
            ),
        )

        assertEquals(known.statuses, afterFailure.statuses)
        assertTrue(afterFailure.credentialStoreUnreadable)
        assertFalse(
            ConnectedAppsPolicy.showSetupNotice(
                ConnectorCatalog(configured = false, cards = emptyList()),
                afterFailure.credentialStoreUnreadable,
            ),
            "an unreadable store is ignorance, not evidence that setup is missing",
        )
    }

    @Test
    fun `first unreadable response remains unknown rather than disconnected`() {
        val afterFailure = ConnectedAppsPolicy.accept(
            ConnectedAppsInventory(),
            ConnectorStatuses(
                configured = false,
                credentialStore = "unavailable",
                services = emptyMap(),
            ),
        )

        assertNull(afterFailure.statuses)
        assertTrue(afterFailure.credentialStoreUnreadable)
    }

    @Test
    fun `authoritative refresh replaces stale inventory and clears its warning`() {
        val refreshed = ConnectedAppsPolicy.accept(
            ConnectedAppsInventory(
                statuses = mapOf("gmail" to ConnectorStatus(connected = true)),
                credentialStoreUnreadable = true,
            ),
            ConnectorStatuses(
                configured = true,
                credentialStore = "ok",
                services = mapOf("slack" to ConnectorStatus(connected = true)),
            ),
        )

        assertEquals(setOf("slack"), refreshed.statuses?.keys)
        assertFalse(refreshed.credentialStoreUnreadable)
    }

    @Test
    fun `only a configured fresh inventory authorizes an app`() {
        val catalog = ConnectorCatalog(configured = true, cards = emptyList())
        val known = ConnectedAppsInventory(statuses = emptyMap())
        assertTrue(ConnectedAppsPolicy.canAuthorize(known, catalog, refreshing = false))
        assertFalse(ConnectedAppsPolicy.canAuthorize(known, catalog, refreshing = true))
        assertFalse(ConnectedAppsPolicy.canAuthorize(known.copy(credentialStoreUnreadable = true), catalog, refreshing = false))
        assertFalse(ConnectedAppsPolicy.canAuthorize(ConnectedAppsInventory(), catalog, refreshing = false))
        assertFalse(ConnectedAppsPolicy.canAuthorize(known, catalog.copy(configured = false), refreshing = false))
        val unconfigured = ConnectedAppsPolicy.accept(known,
            ConnectorStatuses(configured = false, services = emptyMap(), credentialStore = "ok"))
        assertFalse(ConnectedAppsPolicy.canAuthorize(unconfigured, catalog, refreshing = false))
    }

    @Test
    fun `a wire status is read as words, not as a protocol token`() {
        assertEquals("Active", ConnectedAppsPolicy.statusLabel("ACTIVE"))
        assertEquals("Initiated", ConnectedAppsPolicy.statusLabel("initiated"))
        assertEquals("Not Connected", ConnectedAppsPolicy.statusLabel("not_connected"))
        assertEquals("Expired Token", ConnectedAppsPolicy.statusLabel("EXPIRED_TOKEN"))
        assertEquals("", ConnectedAppsPolicy.statusLabel(""))
    }

    @Test
    fun `search matches label and slug without changing order`() {
        val gmail = ConnectorCard("gmail", "Gmail", "Mail")
        val calendar = ConnectorCard("google-calendar", "Calendar", "Events")
        val slack = ConnectorCard("slack", "Slack", "Messages")

        assertEquals(listOf(calendar), ConnectedAppsPolicy.filterCards(listOf(gmail, calendar, slack), "GOOGLE"))
        assertEquals(listOf(slack), ConnectedAppsPolicy.filterCards(listOf(gmail, calendar, slack), "sla"))
        assertEquals(listOf(gmail, calendar, slack), ConnectedAppsPolicy.filterCards(listOf(gmail, calendar, slack), "  "))
    }

    @Test
    fun currentInventoryMustBeCompleteAndTheCardMustBeOfferedByTheLiveHost() {
        val gmail = ConnectorCard("gmail", "Gmail", "Mail")
        val catalog = ConnectorCatalog(true, cards = listOf(gmail))
        val offered = ConnectorStatuses(true, emptyMap(), "ok", true)
        fun mayAdd(response: ConnectorStatuses?, host: ConnectorCatalog? = catalog) =
            ConnectedAppsPolicy.permits(gmail, false, ConnectedAppsPolicy.current(response), host, false)
        assertTrue(mayAdd(offered))
        assertFalse(mayAdd(null))
        assertFalse(mayAdd(offered, null))
        assertFalse(mayAdd(offered, catalog.copy(cards = emptyList())))
        assertFalse(mayAdd(offered, catalog.copy(cards = listOf(gmail,gmail))))
        assertFalse(mayAdd(offered.copy(inventoryComplete = false)))
        assertFalse(mayAdd(offered.copy(inventoryComplete = null)))
        assertFalse(mayAdd(offered.copy(credentialStore = null)))
        assertFalse(mayAdd(offered.copy(credentialStore = "unknown")))
        assertFalse(mayAdd(offered.copy(credentialStore = "unavailable")))
        assertFalse(mayAdd(offered.copy(services = mapOf("gmail" to ConnectorStatus(true)))))
        assertFalse(mayAdd(offered.copy(services = mapOf("gmail" to ConnectorStatus(false, pending = true)))))
    }

    @Test
    fun removalRequiresAVerifiedDistinctAccountAndExplicitAccountOnlyHost() {
        val card = ConnectorCard("gmail", "Gmail", "Mail")
        val catalog = ConnectorCatalog(true, cards = listOf(card))
        val account = ConnectorAccount("ca_a", "Work", "ACTIVE")
        val service = ConnectorStatus(true, accounts = listOf(account))
        val inventory = ConnectorStatuses(true, mapOf(card.slug to service), "ok", true, "account-v1")
        fun allowed(response: ConnectorStatuses?, offered: ConnectorCatalog? = catalog, refreshing: Boolean = false) =
            ConnectedAppsPolicy.canDisconnect(card, account, ConnectedAppsPolicy.current(response), offered, refreshing)
        fun row(status: ConnectorStatus) = allowed(inventory.copy(services = mapOf(card.slug to status)))
        assertTrue(allowed(inventory))
        assertFalse(allowed(null))
        assertFalse(allowed(inventory, refreshing = true))
        assertFalse(allowed(inventory, offered = null))
        assertFalse(allowed(inventory, catalog.copy(cards = listOf(card, card))))
        assertFalse(allowed(inventory.copy(accountDisconnectScope = null)))
        assertFalse(allowed(inventory.copy(accountDisconnectScope = "service")))
        assertFalse(allowed(inventory.copy(credentialStore = "unavailable")))
        assertFalse(allowed(inventory.copy(inventoryComplete = false)))
        assertFalse(allowed(inventory.copy(ownApps = true)))
        assertFalse(allowed(inventory.copy(services = mapOf("different" to service))))
        assertFalse(allowed(inventory.copy(services = mapOf(card.slug to service, "other" to service))))
        assertFalse(row(service.copy(own = true)))
        assertFalse(row(service.copy(pending = true)))
        for (state in listOf(" PENDING ", "initiated", "Initializing")) {
            assertFalse(row(service.copy(status = state)))
            assertFalse(row(service.copy(accounts = listOf(account, account.copy(id = "ca_b", status = state)))))
        }
        assertFalse(row(service.copy(accounts = listOf(account, account))))
        assertFalse(row(service.copy(accounts = listOf(account.copy(alias = "Changed")))))
        assertFalse(row(service.copy(accounts = listOf(account.copy(id = "ca_b")))))
        assertFalse(ConnectedAppsPolicy.canDisconnect(card, account,
            ConnectedAppsInventory(statuses = inventory.services), catalog, false))
    }

    @Test
    fun directorySearchUsesLocalizedCategoriesWithoutPromotingAnOfflineApp() {
        val gmail = ConnectorCard("gmail","Gmail","Mail", categories = listOf("Communication"))
        val docs = ConnectorCard("googledocs","Google Docs","Document", categories = listOf("Productivity"))
        val remote = listOf(gmail.copy(categories = null), docs, gmail.copy(slug = "../unsafe"))
        val bundled = listOf(gmail, docs)
        val labels = mapOf("Communication" to "Liên lạc")
        val results = MobileConnectorDirectory.grouped(remote, bundled, "liên MAIL", labels)
        assertEquals(listOf(remote.first()),results["Communication"])
        assertEquals(listOf("Productivity","Communication"),
            MobileConnectorDirectory.grouped(remote,bundled,"",labels).keys.toList())
        assertTrue(MobileConnectorDirectory.grouped(remote + remote.first(), bundled, "gmail", labels).isEmpty())
        assertTrue(MobileConnectorDirectory.grouped(remote.drop(1), bundled, "gmail", labels).isEmpty())
    }
}
