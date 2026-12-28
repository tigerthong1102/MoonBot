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
    @Test fun onlySharesPricedCurrentSlipsAndClearsSettledAlerts() {
        fun row(fields: String, revision: Int = 1) = kotlinx.serialization.json.Json.decodeFromString<ZaloDesk.Order>(
            """{"id":"DH001","customer":"Customer","at":1,"revision":$revision,"fee":15000,"pickup":false,
            "dispatched":false,"offerQr":false,"items":[{"name":"Rice","count":1}],$fields}"""
        )
        val priced = """"phase":"quote","paid":0,"total":60000,"hold":false"""
        assertEquals(true, row(priced).canShareSlip)
        assertEquals("DH001-1", row(priced).confirmationCode)
        assertEquals("DH001-7", row(priced, 7).confirmationCode)
        assertEquals(null, row(priced + ""","paymentReview":true""").confirmationCode)
        assertEquals(null, row(priced.replace("quote", "kitchen")).confirmationCode)
        assertEquals(false, row(priced + ""","contactExpired":true""").canShareSlip)
        assertEquals(false, row(priced + ""","paymentReview":true""").canShareSlip)
        assertEquals(false, row(""""phase":"details","paid":0,"total":0,"hold":false""").hasPricedItems)
        val cancel = """"phase":"cancelled","paid":75000,"total":0,"hold":false"""
        assertEquals(true, row(cancel).needsAttention)
        assertEquals(false, row(cancel + ""","refunded":true""").needsAttention)
        val due = row(cancel)
        val body = ZaloRequest.Change(owner, shop(null, due), ZaloRequest.Refund(due)).payload()
        assertEquals(JsonPrimitive("refund"), body["action"])
        assertEquals(JsonPrimitive(75000), body["amount"])
        assertEquals(JsonPrimitive(true), body["consent"])
        for (invalid in listOf(row(priced), row(cancel + ""","refunded":true"""), row(cancel + ""","paymentReview":true"""))) {
            assertFailsWith<IllegalArgumentException> {
                ZaloRequest.Change(owner, shop(null, invalid), ZaloRequest.Refund(invalid)).payload()
            }
        }
    }
    private fun shop(mode: String?, row: ZaloDesk.Order = order) = ZaloDesk(
        "main", "shop", 3, 2, true, true, 0, 1, ZaloDesk.Totals(0, 0, 0, 0, 0, 0, 0),
        printing = mode, orders = listOf(row), stock = emptyList(), tickets = emptyList(), messages = emptyList()
    )

    @Test fun onlyRetainsRepliesToUnchangedAuthorizedTickets() {
        fun view(authority: Long = 1, version: Long = 1, allowed: Boolean = true, text: String? = "Hello") = ZaloDesk(
            "main", "shop", 3, authority, true, true, 0, 1, ZaloDesk.Totals(0, 0, 0, 0, 0, 0, 0),
            orders = emptyList(), stock = emptyList(), messages = emptyList(),
            tickets = listOf(ZaloDesk.Ticket("YC1", "open", allowed, version,
                messages = listOfNotNull(text?.let { ZaloDesk.Message(it) })))
        )
        val drafts = mapOf("YC1" to "answer", "YC2" to "withdrawn")
        assertEquals(mapOf("YC1" to "answer"), view().retainedReplies(view(), drafts))
        fun otherPage(version: Long) = ZaloDesk(
            "main", "shop", 4, 1, true, true, 1, 2, ZaloDesk.Totals(0, 0, 0, 0, 0, 0, 0),
            orders = emptyList(), stock = emptyList(), messages = emptyList(), tickets = emptyList(),
            draftVersions = mapOf("YC1" to version)
        )
        assertEquals(mapOf("YC1" to "answer"), otherPage(1).retainedReplies(view(), drafts))
        assertEquals(mapOf("YC1" to "answer"), view().retainedReplies(otherPage(1), drafts))
        assertEquals(emptyMap(), otherPage(2).retainedReplies(otherPage(1), drafts))
        for (changed in listOf(view(authority = 2), view(version = 2), view(allowed = false), view(text = null), shop(null))) {
            assertEquals(emptyMap(), changed.retainedReplies(view(), drafts))
        }
    }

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
