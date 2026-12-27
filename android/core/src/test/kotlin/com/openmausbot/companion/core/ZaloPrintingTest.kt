package com.openmausbot.companion.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlinx.serialization.json.JsonPrimitive

class ZaloPrintingTest {
    private val owner = ZaloConnection("ready", "owner", accounts = listOf(
        ZaloShopSummary("main", phase = "active", thread = "shop")
    ))
    private fun item(printable: Boolean = true) = ZaloDesk.Order(
        "DH001", 123, 4, "Sample", "kitchen", listOf(ZaloDesk.Item("Rice", 2.0)),
        90000, 0, 0, dispatched = false, pickup = true, hold = false, offerQr = false, canPrint = printable
    )
    private val order = item()
    private fun shop(mode: String?, row: ZaloDesk.Order = order) = ZaloDesk(
        "main", "shop", 3, 2, true, true, 0, 1, ZaloDesk.Totals(0, 0, 0, 0, 0, 0, 0),
        printing = mode, orders = listOf(row), stock = emptyList(), tickets = emptyList(), messages = emptyList()
    )

    @Test fun sendsOnlyTheApprovedOrderReference() {
        val body = ZaloRequest.Change(owner, shop("manual"), ZaloRequest.PrintSlip(order)).payload()
        assertEquals(setOf("binding", "slot", "thread", "authority", "revision", "ticketPage", "consent",
            "action", "id", "orderAt", "orderRevision"), body.keys)
        assertEquals(JsonPrimitive("printSlip"), body["action"])
        assertEquals(JsonPrimitive(order.id), body["id"])
        assertEquals(JsonPrimitive(order.at), body["orderAt"])
        assertEquals(JsonPrimitive(order.revision), body["orderRevision"])
        assertEquals(JsonPrimitive(true), body["consent"])
    }

    @Test fun rejectsDisabledPrintersAndStaleOrIneligibleOrders() {
        val held = item(false)
        for ((desk, row) in listOf(shop(null) to order, shop("off") to order, shop("auto") to item(),
            shop("manual", held) to held)) {
            assertFailsWith<IllegalArgumentException> {
                ZaloRequest.Change(owner, desk, ZaloRequest.PrintSlip(row)).payload()
            }
        }
        for ((current, target) in listOf(null to "auto", "manual" to "unknown")) {
            assertFailsWith<IllegalArgumentException> {
                ZaloRequest.Change(owner, shop(current), ZaloRequest.PrintMode(target)).payload()
            }
        }
        val change = ZaloRequest.Change(owner, shop("off"), ZaloRequest.PrintMode("manual")).payload()
        assertEquals(JsonPrimitive("printMode"), change["action"])
        assertEquals(JsonPrimitive("manual"), change["mode"])
    }
}
