package com.openmausbot.companion.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

@Serializable
data class ZaloShopSummary(val slot: String, val name: String? = null, val phase: String, val thread: String? = null)

@Serializable
class ZaloConnection(
    val phase: String, val binding: String? = null, val slot: String? = null, val account: String? = null,
    val name: String? = null, val id: String? = null, val accountId: String? = null,
    val termsVersion: String? = null, val terms: List<String> = emptyList(), val providerPlan: Boolean? = null,
    val thread: String? = null, val desk: ZaloDesk? = null, val profiles: List<OaProfile> = emptyList(),
    val connected: Boolean = false, val attention: ZaloAttention? = null,
    val limit: Int? = null, val accounts: List<ZaloShopSummary> = emptyList(),
    val maxLimit: Int? = null, val allowPlan: Boolean = false,
)

@Serializable
class ZaloAttention(val thread: String, val id: String, val kind: String, val count: Int, val topic: String? = null)

@Serializable
class OaProfile(val oaId: String, val name: String, val version: String, val checked: Long)

@Serializable
class ZaloDesk(
    val slot: String, val thread: String, val revision: Long, val authority: Long, val active: Boolean,
    val automatic: Boolean, val ticketPage: Int, val ticketPages: Int, val totals: Totals,
    val pricing: Boolean = false,
    val printing: String? = null,
    val printBlock: String? = null,
    val unitNames: Map<String, List<String>> = emptyMap(),
    val orders: List<Order>, val stock: List<Stock>, val tickets: List<Ticket>, val messages: List<Message>,
    val draftVersions: Map<String, Long> = emptyMap(),
    val sendLimitReached: Boolean = false,
    val answers: Answers? = null,
    val phase: String? = null, val canManage: Boolean = false,
    val answerReview: Boolean = false,
    val sendingPaused: Boolean = false,
) {
    @Serializable
    class Answers(val text: String, val automatic: Boolean, val draftOnly: Boolean = false)
    val refreshRevision: Long? get() = revision.takeUnless { sendLimitReached }

    @Serializable
    class Totals(val finished: Long, val gross: Long, val received: Long, val unsettled: Long, val cod: Long, val advances: Long, val refund: Long)
    @Serializable
    class Item(val name: String, val count: Double, val unit: String? = null)
    @Serializable
    class Stock(val name: String, val price: Long, val available: Double, val held: Double, val low: Boolean, val unit: String? = null)
    @Serializable
    class Order(
        val id: String, val at: Long, val revision: Long, val customer: String, val phase: String,
        val items: List<Item>, val total: Long, val paid: Long, val fee: Long, val dispatched: Boolean, val pickup: Boolean,
        val hold: Boolean, val offerQr: Boolean, val refunded: Boolean = false, val paymentReview: Boolean = false,
        val canPrint: Boolean = false, val printState: String? = null,
        val address: String? = null, val instruction: String? = null, val proposedAddress: String? = null,
        val contactExpired: Boolean = false,
        val customerRef: String? = null, val customerDelivery: String? = null,
        val deliveryFailed: Boolean = false,
        val canRetryDelivery: Boolean = false, val canWriteOff: Boolean = false, val writtenOff: Boolean = false,
        val driverDelivery: String? = null,
    ) {
        val hasPricedItems: Boolean get() = total > 0 && items.isNotEmpty() && items.all { it.count > 0 } &&
            phase in listOf("quote", "kitchen", "shipping", "done")
        val canShareSlip: Boolean get() = hasPricedItems && !hold && !paymentReview && !contactExpired && paid in 0L..total
        val confirmationCode: String? get() = if (canShareSlip && phase == "quote" && revision > 0) "$id-$revision" else null
        val needsAttention: Boolean get() = paymentReview || (phase == "cancelled" && paid > 0 && !refunded) ||
            (hold && !contactExpired)
    }
    class CustomerHistory internal constructor(val orders: List<Order>) {
        val completed = orders.count { it.phase == "done" }
        val processing = orders.count { it.phase != "done" && it.phase != "cancelled" }
        val due = orders.sumOf { if (it.phase == "done" && it.paid in 0L..it.total) it.total - it.paid else 0L }
        val refund = orders.sumOf { if (it.phase == "cancelled" && !it.refunded && it.paid > 0) it.paid else 0L }
    }

    fun customerHistories(): Map<Order, CustomerHistory> {
        val reference = Regex("DH[0-9]{3,12}")
        val customers = orders.filter { !it.contactExpired && it.customerRef?.matches(reference) == true }
            .groupBy { it.customerRef }
        return buildMap {
            for (rows in customers.values) {
                val history = CustomerHistory(rows.sortedByDescending { it.at })
                if (rows.size > 1 || history.due > 0 || history.refund > 0) {
                    for (row in rows) put(row, history)
                }
            }
        }
    }

    @Serializable
    class Message(val text: String, val from: String? = null, val to: String? = null, val order: String? = null)
    @Serializable
    class OwnerCheck(val vi: String, val en: String)
    @Serializable
    class Ticket(
        val id: String, val state: String, val canReply: Boolean, val version: Long, val delivery: String? = null,
        val messages: List<Message>, val suggestions: List<String> = emptyList(),
        val check: OwnerCheck? = null, val draftOnly: Boolean = false,
    ) {
        val canKeepDraft: Boolean get() = state != "closed" && (canReply || draftOnly)
        val quickReplies: List<String> get() = if (!canReply) emptyList() else suggestions.asSequence()
            .map { it.trim() }.filter { it.length in 1..1500 }.distinct().take(3).toList()
    }
    fun retainedReplies(previous: ZaloDesk?, drafts: Map<String, String>): Map<String, String> {
        if (previous == null || !active || slot != previous.slot || thread != previous.thread ||
            authority != previous.authority) return emptyMap()
        return drafts.filterKeys { id ->
            val ticket = tickets.firstOrNull { it.id == id }
            val prior = previous.tickets.firstOrNull { it.id == id }
            if (ticket?.canKeepDraft == false || prior?.canKeepDraft == false) return@filterKeys false
            if (ticket == null || prior == null) {
                val version = prior?.version ?: previous.draftVersions[id] ?: return@filterKeys false
                return@filterKeys version == (ticket?.version ?: draftVersions[id])
            }
            ticket.version == prior.version && ticket.state == prior.state &&
                ticket.delivery == prior.delivery && ticket.messages.size == prior.messages.size &&
                ticket.messages.zip(prior.messages).all { (a, b) ->
                    a.text == b.text && a.from == b.from && a.to == b.to && a.order == b.order
                }
        }
    }
}

sealed interface ZaloRequest {
    enum class Control(val action: String) : Edit {
        PAUSE("pause"), RECONNECT("reconnect"), DISCONNECT("disconnect");
        fun allowed(desk: ZaloDesk) = desk.canManage && desk.active == (desk.phase == "active") && when (this) {
            PAUSE -> desk.phase == "active"
            RECONNECT -> desk.phase == "paused" || desk.phase == "repair"
            DISCONNECT -> desk.phase in listOf("active", "paused", "repair", "disconnecting")
        }
    }
    class Answers(val text: String, val automatic: Boolean, val authority: Long) : Edit
    class Attention(val binding: String?) : ZaloRequest
    class Add(val name: String, val price: Long, val limit: Double, val unit: String) : Edit
    class OA(val owner: ZaloConnection, val action: String, val id: String? = null, val version: String? = null, val token: String? = null) : ZaloRequest
    class Desk(
        val owner: ZaloConnection, val shop: ZaloShopSummary, val page: Int, val known: Long?,
        val draftIds: List<String> = emptyList(), val focusTicket: String? = null,
    ) : ZaloRequest
    class Change(val owner: ZaloConnection, val desk: ZaloDesk, val edit: Edit, val draftIds: List<String> = emptyList()) : ZaloRequest
    sealed interface Edit
    class Step(val order: ZaloDesk.Order, val step: String, val skipQr: Boolean) : Edit
    class Receipt(val order: ZaloDesk.Order) : Edit
    class Refund(val order: ZaloDesk.Order) : Edit
    class PrintSlip(val order: ZaloDesk.Order) : Edit
    class PrintMode(val mode: String) : Edit
    class Reply(val ticket: ZaloDesk.Ticket, val text: String) : Edit
    data object ListBots : ZaloRequest
    class Verify(val owner: ZaloConnection, val token: String, val vi: Boolean) : ZaloRequest
    class Approve(val owner: ZaloConnection, val candidate: ZaloConnection, val dailyLimit: Int? = null) : ZaloRequest
}

internal fun ZaloRequest.payload() = buildJsonObject {
    when (val input = this@payload) {
        is ZaloRequest.Attention -> {
            put("action", "attention")
            input.binding?.let { put("binding", it) }
        }
        is ZaloRequest.OA -> {
            require(input.action in listOf("oaList", "oaConnect", "oaRefresh", "oaDisconnect"))
            put("binding", requireNotNull(input.owner.binding))
            put("action", input.action)
            if (input.action != "oaList") {
                val id = requireNotNull(input.id)
                require(id.matches(Regex("[0-9]{1,32}")))
                put("oaId", id)
                put("consent", true)
                input.version?.let { put("version", it) }
                if (input.action == "oaConnect") {
                    val token = requireNotNull(input.token)
                    require(token.length in 1..4096 && token.all { it in '!'..'~' && it != ':' })
                    put("accessToken", token)
                }
            }
        }
        is ZaloRequest.Desk -> {
            require(input.shop in input.owner.accounts && input.page >= 0)
            put("action", "desk")
            put("binding", requireNotNull(input.owner.binding))
            put("slot", input.shop.slot)
            put("thread", requireNotNull(input.shop.thread))
            put("ticketPage", input.page)
            input.focusTicket?.let {
                require(it.matches(Regex("YC-[a-zA-Z0-9-]{1,64}")))
                if (!it.startsWith("YC-held-")) put("focusTicket", it)
            }
            if (input.draftIds.isNotEmpty()) put("draftIds", JsonArray(input.draftIds.take(128).map { JsonPrimitive(it) }))
            input.known?.let { put("revision", it) }
        }
        is ZaloRequest.Change -> {
            val desk = input.desk
            val clear = input.edit is ZaloRequest.Answers && input.edit.text.isEmpty() && !input.edit.automatic
            val shop = requireNotNull(input.owner.accounts.singleOrNull { it.slot == desk.slot && it.thread == desk.thread })
            val phase = desk.phase ?: shop.phase
            require(desk.active == (phase == "active"))
            if (input.edit is ZaloRequest.Control) require(input.edit.allowed(desk))
            else require(desk.active || clear && phase == "paused")
            put("binding", requireNotNull(input.owner.binding))
            put("slot", desk.slot)
            put("thread", desk.thread)
            put("authority", desk.authority)
            put("revision", desk.revision)
            put("ticketPage", desk.ticketPage)
            if (input.draftIds.isNotEmpty()) put("draftIds", JsonArray(input.draftIds.take(128).map { JsonPrimitive(it) }))
            put("consent", true)
            when (val change = input.edit) {
                is ZaloRequest.Control -> put("action", change.action)
                is ZaloRequest.Answers -> {
                    require(desk.answers != null && desk.authority == change.authority && change.text.length <= 6000)
                    val clearing = change.text.isBlank()
                    put("action", "answers")
                    put("text", if (clearing) "" else change.text)
                    put("automatic", !clearing && change.automatic)
                }
                is ZaloRequest.Add -> {
                    require(desk.pricing && change.name.isNotBlank() && change.price in 1L..1_000_000_000L)
                    require(change.limit > 0 && change.limit <= 100_000)
                    put("action", "addProduct")
                    put("firstCatalog", !desk.automatic)
                    put("product", buildJsonObject {
                        put("name", change.name)
                        put("price", change.price)
                        put("limit", change.limit)
                        put("unit", change.unit)
                    })
                }
                is ZaloRequest.PrintMode -> {
                    require(desk.printing != null && change.mode in listOf("off", "manual", "auto"))
                    put("action", "printMode")
                    put("mode", change.mode)
                }
                is ZaloRequest.PrintSlip -> {
                    val order = change.order
                    require(desk.printing in listOf("manual", "auto") && order.canPrint && order in desk.orders)
                    put("action", "printSlip")
                    put("id", order.id)
                    put("orderAt", order.at)
                    put("orderRevision", order.revision)
                }
                is ZaloRequest.Refund -> {
                    val order = change.order
                    require(order in desk.orders && order.phase == "cancelled" && order.paid > 0)
                    require(!order.refunded && !order.paymentReview)
                    put("action", "refund")
                    put("id", order.id)
                    put("orderRevision", order.revision)
                    put("orderAt", order.at)
                    put("amount", order.paid)
                }
                is ZaloRequest.Receipt -> {
                    val order = change.order
                    require(order in desk.orders && order.phase == "done" && !order.hold && !order.paymentReview)
                    require(order.paid >= 0 && order.total > order.paid)
                    put("action", "recordReceipt")
                    put("id", order.id)
                    put("orderRevision", order.revision)
                    put("orderAt", order.at)
                    put("amount", order.total - order.paid)
                }
                is ZaloRequest.Step -> {
                    require(change.order in desk.orders)
                    if (change.step == "cancel" || change.step == "writeOff") {
                        require(change.order.phase == "shipping" && !change.order.pickup && (!change.order.dispatched || change.order.deliveryFailed))
                        put("stopped", true)
                        if (change.step == "writeOff") {
                            require(change.order.canWriteOff)
                            put("writeOff", true)
                        } else if (change.order.deliveryFailed) put("restocked", true)
                    } else if (change.step == "resume") {
                        require(change.order.canRetryDelivery)
                        put("retryDelivery", true)
                    } else require(!change.order.hold)
                    put("action", "step")
                    put("id", change.order.id)
                    put("step", if (change.step == "writeOff") "cancel" else change.step)
                    put("orderRevision", change.order.revision)
                    put("orderAt", change.order.at)
                    if (change.step == "delivered" && change.skipQr) put("skipQr", true)
                }
                is ZaloRequest.Reply -> {
                    require(change.ticket in desk.tickets && change.ticket.canReply)
                    put("action", "ticketReply")
                    put("id", change.ticket.id)
                    put("ticketVersion", change.ticket.version)
                    put("text", change.text)
                }
            }
        }
        ZaloRequest.ListBots -> put("action", "list")
        is ZaloRequest.Verify -> {
            require(input.token.matches(Regex("[0-9]{1,32}:[A-Za-z0-9_-]{1,256}")))
            put("action", "begin")
            put("slot", requireNotNull(input.owner.slot))
            put("binding", requireNotNull(input.owner.binding))
            put("language", if (input.vi) "vi" else "en")
            put("token", input.token)
        }
        is ZaloRequest.Approve -> {
            val candidate = input.candidate
            require(candidate.slot == input.owner.slot && candidate.phase == "candidate" && candidate.terms.isNotEmpty())
            put("action", "activate")
            put("slot", requireNotNull(input.owner.slot))
            put("binding", requireNotNull(input.owner.binding))
            put("id", requireNotNull(candidate.id))
            put("accountId", requireNotNull(candidate.accountId))
            put("termsVersion", requireNotNull(candidate.termsVersion))
            val plan = requireNotNull(candidate.providerPlan)
            put("providerPlan", plan && input.dailyLimit == null)
            input.dailyLimit?.let {
                require(it in 1..requireNotNull(candidate.maxLimit) && (!plan || candidate.allowPlan))
                put("dailyLimit", it)
                put("acceptLimit", true)
            }
            put("consent", true)
        }
    }
}
