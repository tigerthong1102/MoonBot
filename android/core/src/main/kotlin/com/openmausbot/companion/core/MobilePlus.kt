package com.openmausbot.companion.core

import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody
import okio.BufferedSink

sealed interface MobilePlusCheck {
    data object Unavailable : MobilePlusCheck
    data object Inactive : MobilePlusCheck
    class Active(val plan: MobilePlus) : MobilePlusCheck
}

/** The private plan allowance is a percentage. It has no cash or pilot-wallet equivalent. */
class MobilePlus internal constructor(
    internal val clientID: UUID,
    val scope: AccountWorkspaceScope,
    val tier: String,
    val account: String,
    val generation: Long,
    val ends: Long,
    val remaining: Double,
    val next: Long?,
    val settling: Boolean,
    val reconciling: Boolean,
    val receiptReview: Boolean,
    val models: List<String>,
    val attachments: Boolean = false,
    val images: Boolean = false,
    private val exhausted: Boolean = false,
    private val imageModels: Set<String>? = null,
    internal val chatScope: String? = null,
    val autoRenew: Boolean? = null,
    private val creditAvailable: Boolean = false,
) {
    val name: String get() = "Startup AI " + requireNotNull(PlanModels.tierName(tier))

    fun matches(owner: CompanionClient.MobileHistoryScope) =
        owner.account == account && owner.historyGeneration == generation

    // A system picker can suspend a live stream. Only a fresh grant for this exact
    // credential, account and period can restore its in-memory draft.
    fun sharesHistory(other: MobilePlus) = clientID == other.clientID &&
        scope.copy(liveEpoch = other.scope.liveEpoch) == other.scope && account == other.account &&
        generation == other.generation && tier == other.tier && ends == other.ends && chatScope == other.chatScope

    // A zero percentage can also mean a reservation. Never infer exhaustion from it.
    fun permitsFallback(from: MobilePlus, idle: Boolean, dispatched: Boolean, allowed: Boolean) =
        allowed && idle && !dispatched && scope == from.scope && sharesHistory(from) &&
            hasConfirmedExhaustion(System.currentTimeMillis())

    internal fun hasConfirmedExhaustion(now: Long) =
        ends > now && (next == null || next > now) && exhausted && !creditAvailable && remaining == 0.0 &&
            !reconciling && !settling && !receiptReview

    fun supportsImages(model: String) = images && model in models && imageModels?.contains(model) != false

    val hasAllowance: Boolean get() = remaining > 0 ||
        (creditAvailable && chatScope != null && !exhausted && !settling && !receiptReview && !reconciling)

    fun canSend(model: String) =
        ends > System.currentTimeMillis() && !settling && !receiptReview && hasAllowance && model in models

    companion object {
        private val modelID = Regex("~?[a-zA-Z0-9_-][a-zA-Z0-9_.-]*/[a-zA-Z0-9_-][a-zA-Z0-9_.+~-]*(?::[a-zA-Z0-9_-]+)?")

        internal fun validModel(id: String) = id.length <= 256 && modelID.matches(id)

        internal fun read(
            clientID: UUID, scope: AccountWorkspaceScope, owner: CompanionClient.MobileHistoryScope, data: JsonObject,
        ): MobilePlus? {
            fun scalar(key: String) = data.getValue(key).jsonPrimitive.also { require(!it.isString) }
            fun flag(key: String) = key in data && scalar(key).boolean
            if (data["ready"] == JsonPrimitive(false)) {
                require(!flag("paid") && !flag("pending") && !flag("review"))
                return null
            }
            require(data["ready"] == JsonPrimitive(true))
            val tier = data.getValue("plan").jsonPrimitive
            require(tier.isString && PlanModels.tierName(tier.content) != null)
            require(owner.account.isNotBlank() && owner.historyGeneration >= 0)
            val ends = scalar("ends").long
            val remaining = scalar("remaining").double
            require(ends in (System.currentTimeMillis() + 1)..9_007_199_254_740_991L && remaining in 0.0..100.0)
            val ids = data.getValue("models") as JsonArray
            require(ids.size in 1..4096)
            val models = ids.map {
                val id = it.jsonPrimitive
                require(id.isString && validModel(id.content))
                id.content
            }.distinct()
            val imageModels = data["imageModels"]?.let { values ->
                require(values is JsonArray && values.size <= 4096)
                values.map { it.jsonPrimitive.also { id -> require(id.isString) }.content }.toSet()
            }
            val next = if (data["next"] == null || data["next"] == JsonNull) null else scalar("next").long
            val reconciling = flag("reconciling")
            val blocked = flag("settling") || flag("pending") || flag("review") ||
                (reconciling && (data["settling"] != JsonPrimitive(false) ||
                    data["receiptReview"] != JsonPrimitive(false) || remaining == 0.0))
            return MobilePlus(clientID, scope, tier.content, owner.account, owner.historyGeneration, ends, remaining,
                next?.takeIf { it in 1 until ends }, blocked, reconciling,
                flag("receiptReview"), models,
                flag("attachments"), flag("images"),
                flag("exhausted") && !flag("pending") && !flag("review") && (next == null || next > 0), imageModels,
                chatScope = data["chatScope"]?.jsonPrimitive?.let {
                    require(it.isString && it.content.matches(Regex("[0-9a-f]{64}")))
                    it.content
                },
                autoRenew = when (data["autoRenew"]) {
                    JsonPrimitive(true) -> true
                    JsonPrimitive(false) -> false
                    else -> null
                },
                creditAvailable = flag("creditAvailable"))
        }
    }
}

class PlusTurn internal constructor(
    plan: MobilePlus, val question: String, val answer: String,
    val truncated: Boolean = false, val historyTruncated: Boolean = false, val routedModel: String? = null,
    val effectiveModel: String? = routedModel,
    val attachmentNames: List<String> = emptyList(),
) {
    private val clientID = plan.clientID
    private val tier = plan.tier
    private val account = plan.account
    private val generation = plan.generation
    private val chatScope = plan.chatScope
    private val ends = plan.ends

    internal fun matches(plan: MobilePlus) = plan.clientID == clientID && plan.tier == tier && plan.account == account &&
        plan.generation == generation && plan.ends == ends && plan.chatScope == chatScope
}

internal const val PLUS_REQUEST_LIMIT = 64 * 1024

internal class PlusBody(private val bytes: ByteArray, val historyTruncated: Boolean) : RequestBody() {
    override fun contentType() = "application/json".toMediaType()
    override fun contentLength() = bytes.size.toLong()
    override fun isOneShot() = true
    override fun writeTo(sink: BufferedSink) { sink.write(bytes) }
}

internal fun plusBody(
    id: UUID, model: String, text: String, history: List<PlusTurn>,
    attachments: JsonObject? = null, chatScope: String? = null,
): PlusBody {
    require(text.isNotBlank() && text.length <= 1000)
    val prompt = buildJsonObject {
        put("id", id.toString())
        put("model", model)
        put("text", text)
        chatScope?.let { put("chatScope", it) }
        put("stream", true)
    }
    val rows = ArrayDeque<JsonObject>()
    var space = PLUS_REQUEST_LIMIT - prompt.toString().toByteArray().size - ",\"history\":[]".length
    var trimmed = false
    for (turn in history.asReversed()) {
        if (turn.truncated && turn.answer.isBlank()) continue
        val row = buildJsonObject {
            put("question", turn.question)
            put("answer", turn.answer)
        }
        val bytes = row.toString().toByteArray().size + if (rows.isEmpty()) 0 else 1
        if (bytes > space) {
            trimmed = true
            break
        }
        rows.addFirst(row)
        space -= bytes
    }
    val payload = if (rows.isEmpty()) prompt else JsonObject(prompt + ("history" to JsonArray(rows)))
    val promptBytes = payload.toString().toByteArray()
    require(promptBytes.size <= PLUS_REQUEST_LIMIT)
    val bytes = if (attachments == null) promptBytes else JsonObject(payload + ("attachments" to attachments)).toString().toByteArray()
    require(bytes.size <= 9_000_000)
    return PlusBody(bytes, trimmed)
}

internal sealed interface PlusEvent {
    data object TooLarge : PlusEvent
    class Text(val value: String) : PlusEvent
    class Done(val truncated: Boolean, val historyTruncated: Boolean, val model: String?) : PlusEvent
}

internal fun plusStream(call: Call, trimmed: Boolean, confirm: suspend () -> Unit): Flow<PlusEvent> = callbackFlow {
    val reader = launch(Dispatchers.IO) {
        try {
            confirm()
            call.execute().use { response ->
                require(response.code == 200 && response.request.url == call.request().url)
                val body = requireNotNull(response.body)
                require(body.contentType()?.let { it.type == "application" && it.subtype == "x-ndjson" } == true)
                val source = body.source()
                var total = 0
                var nonblank = false
                var terminal: PlusEvent? = null
                var budget = 2_000_000
                while (isActive && !source.exhausted()) {
                    val raw = try {
                        source.readUtf8LineStrict(65_536)
                    } catch (end: java.io.EOFException) {
                        if (source.buffer.size > 65_536L) throw end
                        source.readUtf8()
                    }
                    budget -= raw.toByteArray().size + 1
                    require(budget >= 0)
                    if (raw.isBlank()) continue
                    val frame = CompanionJson.parseToJsonElement(raw).jsonObject
                    require(terminal == null)
                    if (total == 0 && frame.size == 1 && frame["error"] == JsonPrimitive("too_large")) {
                        terminal = PlusEvent.TooLarge
                        continue
                    }
                    require("error" !in frame)
                    if (frame["done"] == JsonPrimitive(true)) {
                        fun flag(name: String): Boolean {
                            val value = frame[name] ?: return false
                            require(value == JsonPrimitive(true) || value == JsonPrimitive(false))
                            return value == JsonPrimitive(true)
                        }
                        val truncated = flag("truncated")
                        // Output-limit completions can consume allowance before the first text token.
                        require("text" !in frame && (nonblank || truncated))
                        val model = (frame["model"] as? JsonPrimitive)?.takeIf { it.isString }?.content
                            ?.takeIf { it != PlanModels.AUTO && MobilePlus.validModel(it) }
                        terminal = PlusEvent.Done(truncated, flag("historyTruncated") || trimmed, model)
                    } else {
                        val delta = frame.getValue("text").jsonPrimitive
                        require("done" !in frame && delta.isString && delta.content.isNotEmpty())
                        total += delta.content.length
                        require(total <= 100_000)
                        nonblank = nonblank || delta.content.isNotBlank()
                        send(PlusEvent.Text(delta.content))
                    }
                }
                send(requireNotNull(terminal))
            }
            close()
        } catch (error: Exception) {
            close(error)
        }
    }
    awaitClose {
        call.cancel()
        reader.cancel()
    }
}
