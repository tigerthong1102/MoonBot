package com.openmausbot.companion.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertSame

class ZaloCustomerHistoryTest {
    private val shop = ZaloShopSummary("main", phase = "active", thread = "shop")
    private val owner = ZaloConnection("ready", "owner", accounts = listOf(shop))

    private fun order(
        number: Int, ref: String? = "DH001", phase: String = "done", paid: Long = 80_000,
        refunded: Boolean = false, expired: Boolean = false, customer: String = "An",
    ) = ZaloDesk.Order(
        "DH" + number.toString().padStart(3, '0'), number.toLong(), 3, customer, phase,
        listOf(ZaloDesk.Item("Tea", 2.0)), 80_000, paid, 0, dispatched = false, pickup = true,
        hold = false, offerQr = false, refunded = refunded, contactExpired = expired, customerRef = ref,
    )

    private fun desk(vararg rows: ZaloDesk.Order) = ZaloDesk(
        "main", "shop", 11, 2, true, true, 0, 1, ZaloDesk.Totals(0, 0, 0, 0, 0, 0, 0),
        orders = rows.toList(), stock = emptyList(), tickets = emptyList(), messages = emptyList(),
    )

    @Test fun onlyLiveOrdersWithTheSameShopReferenceContributeToHistory() {
        val first = order(1, paid = 20_000)
        val next = order(2, customer = "An Nguyễn")
        val ready = order(3, phase = "shipping", paid = 1_000)
        val quote = order(4, phase = "quote", paid = 0)
        val cancelled = order(5, phase = "cancelled", paid = 25_000)
        val refunded = order(6, phase = "cancelled", paid = 60_000, refunded = true)
        val other = order(7, ref = "DH007", paid = 30_000)
        val ignored = listOf(order(8, expired = true, paid = 0), order(9, ref = null, paid = 0),
            order(10, ref = "", paid = 0), order(11, ref = "DH001 ", paid = 0), order(12, ref = "An", paid = 0))
        val histories = desk(first, next, ready, quote, cancelled, refunded, other, *ignored.toTypedArray()).customerHistories()
        val history = histories.getValue(first)
        assertSame(history, histories[next])
        assertEquals(listOf(refunded, cancelled, quote, ready, next, first), history.orders)
        assertEquals(2, history.completed)
        assertEquals(2, history.processing)
        assertEquals(60_000L, history.due)
        assertEquals(25_000L, history.refund)
        assertEquals(listOf(other), histories.getValue(other).orders)
        assertEquals(50_000L, histories.getValue(other).due)
        for (hidden in ignored) assertNull(histories[hidden])
        assertNull(histories[order(1)])
    }

    @Test fun singleOrdersOnlyShowOutstandingPaymentsOrRefundsAndNeverSendTheGroupingKey() {
        val paid = order(1)
        val advance = order(2, phase = "kitchen", paid = 30_000)
        val refund = order(3, phase = "cancelled", paid = 45_000)
        val settled = order(4, phase = "cancelled", paid = 45_000, refunded = true)
        for (row in listOf(paid, advance, settled)) assertEquals(emptyMap(), desk(row).customerHistories())
        assertEquals(45_000L, desk(refund).customerHistories().getValue(refund).refund)
        val due = order(5, paid = 10_000)
        val data = desk(due)
        assertEquals(70_000L, data.customerHistories().getValue(due).due)
        val payload = ZaloRequest.Change(owner, data, ZaloRequest.Receipt(due)).payload()
        assertEquals(JsonPrimitive("DH005"), payload["id"])
        assertFalse(payload.toString().contains("DH001"))
        assertFalse("customerRef" in payload)
    }

    @Test fun olderDesksKeepConditionalReadsAndQuotaExhaustionForcesAFullRefresh() {
        fun read(extra: String) = Json.decodeFromString<ZaloDesk>(
            """{"slot":"main","thread":"shop","revision":11,"authority":2,"active":true,"automatic":true,
            "ticketPage":0,"ticketPages":1,"orders":[],"stock":[],"tickets":[],"messages":[],
            "totals":{"finished":0,"gross":0,"received":0,"unsettled":0,"cod":0,"advances":0,"refund":0}$extra}"""
        )
        fun request(desk: ZaloDesk) = ZaloRequest.Desk(owner, shop, 0, desk.refreshRevision).payload()
        val normal = read("")
        assertFalse(normal.sendLimitReached)
        assertEquals(JsonPrimitive(11), request(normal)["revision"])
        val limited = read(""","sendLimitReached":true""")
        assertFalse("revision" in request(limited))
        assertEquals(JsonPrimitive(11), request(read(""","sendLimitReached":false"""))["revision"])
    }

    @Test fun ticketFocusIsReadOnlyAndCannotBeConfusedWithAnOrder() {
        val focused = ZaloRequest.Desk(owner, shop, 0, null, focusTicket = "YC-123-ab").payload()
        assertEquals(JsonPrimitive("YC-123-ab"), focused["focusTicket"])
        assertEquals(JsonPrimitive("desk"), focused["action"])
        assertFalse("consent" in focused)
        assertFalse("focusTicket" in ZaloRequest.Desk(owner, shop, 1, null).payload())
        for (invalid in listOf("DH003", "YC-", "YC-bad/page", "YC-" + "x".repeat(65))) {
            assertFailsWith<IllegalArgumentException> {
                ZaloRequest.Desk(owner, shop, 0, null, focusTicket = invalid).payload()
            }
        }
    }

    @Test fun suggestionsAreOptionalBoundedAndSpecificToReplyableTickets() {
        val old = Json.decodeFromString<ZaloDesk.Ticket>(
            """{"id":"YC-123","state":"open","canReply":true,"version":1,"messages":[]}"""
        )
        assertEquals(emptyList(), old.quickReplies)
        fun ticket(allowed: Boolean) = ZaloDesk.Ticket(
            "YC-123", "open", allowed, 1, messages = emptyList(),
            suggestions = listOf("  ", "x".repeat(1501), " Yes. ", "Yes.", "No.", "Let me check.", "Other."),
        )
        assertEquals(emptyList(), ticket(false).quickReplies)
        assertEquals(listOf("Yes.", "No.", "Let me check."), ticket(true).quickReplies)
    }
}
