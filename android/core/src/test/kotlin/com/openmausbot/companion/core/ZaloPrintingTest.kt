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
    @Test fun cappedApprovalAndLiveShopPhase() {
        val fresh = ZaloConnection("overview", "binding", slot = "main")
        val candidate = ZaloConnection("candidate", slot = "main", id = "verify", accountId = "17",
            termsVersion = "v", terms = listOf("terms"), limit = 12, maxLimit = 1000, allowPlan = true, providerPlan = true)
        val capped = ZaloRequest.Approve(fresh, candidate, 5).payload()
        assertEquals(JsonPrimitive(5), capped["dailyLimit"])
        assertEquals(JsonPrimitive(false), capped["providerPlan"])
        assertEquals(JsonPrimitive(true), capped["acceptLimit"])
        assertEquals(JsonPrimitive(true), ZaloRequest.Approve(fresh, candidate).payload()["providerPlan"])
        for (cap in listOf(0, 1001)) assertFailsWith<IllegalArgumentException> {
            ZaloRequest.Approve(fresh, candidate, cap).payload()
        }
        fun send(edit: ZaloRequest.Edit, manage: Boolean = true, thread: String = "shop") = ZaloRequest.Change(owner, ZaloDesk(
            "main", thread, 20, 9, false, true, 0, 1, ZaloDesk.Totals(0, 0, 0, 0, 0, 0, 0),
            orders = emptyList(), stock = emptyList(), tickets = emptyList(), messages = emptyList(),
            phase = "paused", canManage = manage, answers = ZaloDesk.Answers("Hours = 8am", true)
        ), edit).payload()
        assertEquals(JsonPrimitive("answers"), send(ZaloRequest.Answers("", false, 9))["action"])
        assertEquals(JsonPrimitive("reconnect"), send(ZaloRequest.Control.RECONNECT)["action"])
        val removal = send(ZaloRequest.Control.DISCONNECT)
        assertEquals(JsonPrimitive(20), removal["revision"])
        assertEquals(JsonPrimitive(9), removal["authority"])
        assertEquals(JsonPrimitive(true), removal["consent"])
        assertFailsWith<IllegalArgumentException> { send(ZaloRequest.Control.PAUSE) }
        assertFailsWith<IllegalArgumentException> { send(ZaloRequest.Control.DISCONNECT, manage = false) }
        assertFailsWith<IllegalArgumentException> { send(ZaloRequest.Control.DISCONNECT, thread = "another") }
    }

    @Test fun emptyPublicAnswerEditClearsAutomaticReplies() {
        val view = ZaloDesk(
            "main", "shop", 3, 2, true, true, 0, 1, ZaloDesk.Totals(0, 0, 0, 0, 0, 0, 0),
            orders = emptyList(), stock = emptyList(), tickets = emptyList(), messages = emptyList(),
            answers = ZaloDesk.Answers("Hours = 8am", true)
        )
        fun save(text: String) = ZaloRequest.Change(owner, view, ZaloRequest.Answers(text, true, 2)).payload()
        for (text in listOf("", " \t\n ")) {
            val body = save(text)
            assertEquals(JsonPrimitive(""), body["text"])
            assertEquals(JsonPrimitive(false), body["automatic"])
        }
        val body = save("Hours = 9am")
        assertEquals(JsonPrimitive("Hours = 9am"), body["text"])
        assertEquals(JsonPrimitive(true), body["automatic"])
    }

    @Test fun pausedBotOnlyAllowsWithdrawingPublicAnswers() {
        val paused = ZaloConnection("ready", "owner", accounts = listOf(ZaloShopSummary("main", phase = "paused", thread = "shop")))
        val view = ZaloDesk(
            "main", "shop", 3, 2, false, true, 0, 1, ZaloDesk.Totals(0, 0, 0, 0, 0, 0, 0),
            orders = emptyList(), stock = emptyList(), tickets = emptyList(), messages = emptyList(),
            answers = ZaloDesk.Answers("Hours = 8am", true)
        )
        fun change(text: String, auto: Boolean, version: Long = 2) =
            ZaloRequest.Change(paused, view, ZaloRequest.Answers(text, auto, version)).payload()
        val clear = change("", false)
        assertEquals(JsonPrimitive("answers"), clear["action"])
        assertEquals(JsonPrimitive(""), clear["text"])
        assertEquals(JsonPrimitive(false), clear["automatic"])
        assertFailsWith<IllegalArgumentException> { change("Hours = 9am", false) }
        assertFailsWith<IllegalArgumentException> { change("", true) }
        assertFailsWith<IllegalArgumentException> { change("", false, 1) }
    }

    @Test fun confirmedReturnNeverCombinesRestockWithLossOrRetry() {
        fun request(action: String, enabled: Boolean = true): kotlinx.serialization.json.JsonObject {
            val held = ZaloDesk.Order("DH001", 123, 4, "Customer", "shipping", order.items, 90000, 30000, 0,
                dispatched = true, pickup = false, hold = true, offerQr = false, deliveryFailed = true,
                canWriteOff = enabled, canRetryDelivery = enabled)
            return ZaloRequest.Change(owner, shop(null, held), ZaloRequest.Step(held, action, false)).payload()
        }
        for (action in listOf("cancel", "writeOff")) {
            val body = request(action)
            assertEquals(JsonPrimitive("cancel"), body["step"])
            assertEquals(JsonPrimitive(true), body["stopped"])
            assertEquals(JsonPrimitive(true), body[if (action == "cancel") "restocked" else "writeOff"])
            assertEquals(null, body[if (action == "cancel") "writeOff" else "restocked"])
            assertEquals(null, body["amount"])
        }
        assertEquals(JsonPrimitive(true), request("resume")["retryDelivery"])
        assertEquals(null, request("resume")["stopped"])
        for (action in listOf("writeOff", "resume")) {
            assertFailsWith<IllegalArgumentException> { request(action, false) }
        }
    }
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
        fun view(authority: Long = 1, version: Long = 1, allowed: Boolean = true, text: String? = "Hello", draftOnly: Boolean = false) = ZaloDesk(
            "main", "shop", 3, authority, true, true, 0, 1, ZaloDesk.Totals(0, 0, 0, 0, 0, 0, 0),
            orders = emptyList(), stock = emptyList(), messages = emptyList(),
            tickets = listOf(ZaloDesk.Ticket("YC1", "open", allowed, version,
                messages = listOfNotNull(text?.let { ZaloDesk.Message(it) }), draftOnly = draftOnly))
        )
        val drafts = mapOf("YC1" to "answer", "YC2" to "withdrawn")
        assertEquals(mapOf("YC1" to "answer"), view().retainedReplies(view(), drafts))
        val paused = view(allowed = false, draftOnly = true)
        assertEquals(false, paused.tickets.single().canReply)
        assertEquals(mapOf("YC1" to "answer"), paused.retainedReplies(view(), drafts))
        assertEquals(mapOf("YC1" to "answer"), view().retainedReplies(paused, drafts))
        assertEquals(emptyMap(), paused.retainedReplies(view(version = 2), drafts))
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
