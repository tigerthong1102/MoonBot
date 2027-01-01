// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.core

import java.net.URI
import java.util.Base64
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.descriptors.buildClassSerialDescriptor
import kotlinx.serialization.descriptors.element
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonEncoder
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put

/** The one JSON configuration used for every sidecar payload. */
val CompanionJson = Json {
    ignoreUnknownKeys = true
}

@Serializable
data class SkillReferenceFile(val path: String, val content: String)

@Serializable
data class SkillRequestCardData(
    val version: Int,
    val requestId: String,
    val botId: String,
    val threadId: String,
    val stagedId: String,
    val action: String,
    val name: String,
    val gist: String,
    /** Optional so approval cards persisted by older desktop builds still decode. */
    val source: String? = null,
    /** The exact, secret-scrubbed instructions the approval enables. */
    val preview: String? = null,
    val sha256: String? = null,
    val warnings: List<String> = emptyList(),
    val createdAt: Long,
    val references: List<SkillReferenceFile>? = null,
    val referencesSha256: String? = null,
) {
    /**
     * A current client echoes this hash only after it can show the complete proposal. Legacy or
     * malformed cards remain visible but deny-only.
     */
    val reviewedSha256: String?
        get() = sha256?.takeIf { hash ->
            !preview.isNullOrEmpty() && hash.length == 64 && hash.all { character ->
                character in '0'..'9' || character in 'a'..'f' || character in 'A'..'F'
            } && (if (referencesSha256 != null || !references.isNullOrEmpty()) {
                !references.isNullOrEmpty() && referencesSha256?.matches(Regex("[a-fA-F0-9]{64}")) == true &&
                    references.map { it.path }.distinct().size == references.size &&
                    references.all { it.path.startsWith("references/") && !it.path.contains("..") }
            } else true)
        }
}

@Serializable
data class OptionCard(
    val title: String,
    val subtitle: String,
    val options: List<String>,
    val answered: String? = null,
    val dismissed: Boolean? = null,
    val requestId: String? = null,
    val tool: String? = null,
    val held: String? = null,
    val allowKey: String? = null,
    /** Learned skills require a complete, hash-bound review before approval. */
    val skillRequest: SkillRequestCardData? = null,
    /**
     * The model's own questions and options (Claude's `AskUserQuestion`).
     * Present only on a structured ask; every other card leaves it null.
     */
    val questionRequest: QuestionRequestCardData? = null,
    val requestType: String? = null,
    /**
     * What an answered question was answered WITH. `answered` only records the
     * behavior once the harness settles a live ask, so without this a settled
     * question card would read "answer" instead of the reply.
     */
    val answeredText: String? = null,
    val transferSource: String? = null,
    val sourceMessageId: String? = null,
) {
    val isPending: Boolean get() = requestId != null && answered == null && dismissed != true
    val isPermission: Boolean get() = questionRequest == null && requestType != "question" &&
        (requestType == "permission" || (requestType == null && tool != null))

    /**
     * A structured ask draws its own card: the model posed real questions with
     * real options, and a flat row of buttons cannot say which question a tap
     * answered.
     */
    val questions: List<AskQuestion> get() = questionRequest?.questions.orEmpty()

    fun responseBehavior(choice: String): String = responseBehavior(choice, isPermission)

    fun shouldRememberPermission(choice: String): Boolean =
        isPermission && allowKey != null && choice.trim().equals("Always allow", ignoreCase = true)

    companion object {
        fun responseBehavior(choice: String, isPermission: Boolean): String = when {
            !isPermission -> "answer"
            isRefusal(choice) -> "deny"
            else -> "allow"
        }

        fun isRefusal(choice: String): Boolean = choice.trim().lowercase() in
            setOf("deny", "cancel", "dismiss", "skip")
    }
}

@ConsistentCopyVisibility
data class NotificationTarget private constructor(
    val botId: String,
    val threadId: String,
    val connectionId: String,
) {
    fun requiresTaskSwitch(activeThreadId: String): Boolean = threadId != activeThreadId

    companion object {
        fun from(botId: String?, threadId: String?, connectionId: String?): NotificationTarget? {
            if (botId.isNullOrBlank() || threadId.isNullOrBlank() || connectionId.isNullOrBlank()) return null
            return NotificationTarget(botId, threadId, connectionId)
        }

        fun from(payload: Map<String, String>): NotificationTarget? =
            from(payload["botId"], payload["threadId"], payload["connectionId"])
    }
}

@Serializable
data class ToolActivity(
    val name: String,
    val ok: Boolean? = null,
    val spoken: String? = null,
    val setup: Boolean? = null,
    /**
     * The failed turn's Claude Code CLI is too old for the chosen model.
     * The phone offers to run Claude's updater on the computer, or shows
     * the command to run by hand. Older computers omit it.
     */
    val claudeUpdate: Boolean? = null,
)

/**
 * A compaction record: from this message on, rebuilds of the thread's
 * context carry [summary] instead of the earlier messages.
 */
@Serializable
data class Compaction(
    val summary: String,
    val tokensBefore: Int,
) {
    val chipText: String
        get() = "Context compacted · ${"%,d".format(tokensBefore)} tokens summarised"
}

/**
 * The thread an activity chip opened — "Opened thread #Title on Scout" — so
 * the phone can go there. Newer computers only; a chip without one is just a
 * receipt.
 */
@Serializable
data class ThreadRef(
    val botId: String,
    val threadId: String,
    val title: String,
)

@Serializable
data class Sender(
    val botId: String,
    val name: String,
    val color: String,
)

@Serializable
data class Reaction(val emoji: String, val by: String)

@Serializable
data class CommChip(
    val groupId: String,
    val withBotId: String,
    val withName: String,
    val withColor: String,
)

@Serializable
data class DraftBlockCardData(
    val botId: String,
    val title: String? = null,
    val text: String,
    val editedAt: Double? = null,
) {
    val canAdvanceRevision: Boolean get() = (editedAt ?: 0.0) < 9_007_199_254_740_991.0

    fun editable(byDirectBotId: String?, pairedAndLive: Boolean): Boolean =
        canAdvanceRevision && pairedAndLive && byDirectBotId == botId

    companion object {
        const val TEXT_LIMIT = 100_000
        fun accepts(text: String): Boolean = text.length <= TEXT_LIMIT && text.any {
            when (it.code) {
                in 0x09..0x0d, 0x20, 0xa0, 0x1680, in 0x2000..0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff -> false
                else -> true
            }
        }
    }
}

data class DraftBlockEditorIdentity(val connectionId: String?, val generation: Long)

data class DraftBlockRequestScope(val connectionId: String?, val epoch: Long, val streamEpoch: Long? = null) {
    fun authorizes(current: DraftBlockRequestScope): Boolean = connectionId != null && this == current
}

@Serializable
data class DraftBlockSaveReceipt(val ok: Boolean, val draftBlock: DraftBlockCardData? = null) {
    fun matches(botId: String, baseline: Double?): Boolean =
        ok && (draftBlock == null || (draftBlock.botId == botId && draftBlock.validReceipt &&
            requireNotNull(draftBlock.editedAt) > (baseline ?: 0.0)))

    companion object {
        fun decode(fields: JsonObject): DraftBlockSaveReceipt {
            val ok = fields["ok"] as? JsonPrimitive
            if (ok == null || ok.isString || ok.booleanOrNull == null) {
                throw SerializationException("Invalid draft acknowledgement")
            }
            if ("draftBlock" in fields) {
                val block = fields["draftBlock"] as? JsonObject
                val revision = block?.get("editedAt") as? JsonPrimitive
                if (revision == null || revision.isString || revision.content.toDoubleOrNull() == null) {
                    throw SerializationException("Invalid draft revision")
                }
            }
            val result = CompanionJson.decodeFromJsonElement<DraftBlockSaveReceipt>(fields)
            if ("draftBlock" in fields && result.draftBlock?.validReceipt != true) {
                throw SerializationException("Invalid draft receipt")
            }
            return result
        }
    }
}

private val DraftBlockCardData.validReceipt: Boolean
    get() = botId.isNotBlank() && DraftBlockCardData.accepts(text) && editedAt != null &&
        editedAt > 0 && editedAt <= 9_007_199_254_740_991.0 && editedAt % 1.0 == 0.0

private object OptionalDraftCard : KSerializer<DraftBlockCardData?> {
    override val descriptor = DraftBlockCardData.serializer().descriptor
    override fun deserialize(decoder: Decoder): DraftBlockCardData? {
        val input = decoder as JsonDecoder
        val element = input.decodeJsonElement()
        if (element !is JsonObject) return null
        val revision = element["editedAt"]
        if (revision != null && revision != JsonNull && (revision !is JsonPrimitive || revision.isString)) return null
        return try {
            input.json.decodeFromJsonElement<DraftBlockCardData>(element).takeIf {
                it.botId.isNotBlank() && (it.editedAt == null || it.validReceipt)
            }
        }
        catch (_: SerializationException) { null }
    }

    override fun serialize(encoder: Encoder, value: DraftBlockCardData?) {
        val output = encoder as JsonEncoder
        output.encodeJsonElement(output.json.encodeToJsonElement(value))
    }
}

data class DraftBlockEditState(
    val saved: String,
    val text: String = saved,
    val editedAt: Double? = null,
    val awaitingConfirmation: Boolean = false,
    val hasConflict: Boolean = false,
) {
    fun observe(current: String, revision: Double? = null): DraftBlockEditState {
        if (editedAt != null && (revision ?: Double.NEGATIVE_INFINITY) < editedAt) return this
        val conflict = text != saved && text != current && (hasConflict || revision != editedAt || current != saved)
        return copy(saved = current, text = if (text == saved) current else text, editedAt = revision,
            hasConflict = conflict, awaitingConfirmation = awaitingConfirmation && text != current)
    }
    fun beginSave(): DraftBlockEditState = copy(awaitingConfirmation = false)
    fun confirmLegacy(submitted: String): DraftBlockEditState =
        copy(awaitingConfirmation = text == submitted && saved != submitted)
    val canAdvanceRevision: Boolean get() = (editedAt ?: 0.0) < 9_007_199_254_740_991.0
    fun confirm(submitted: String, receipt: DraftBlockCardData): DraftBlockEditState {
        if (!receipt.validReceipt) return this
        val next = if (receipt.editedAt != null && editedAt == receipt.editedAt && saved != receipt.text) this
            else observe(receipt.text, receipt.editedAt)
        return next.copy(text = if (text == submitted) next.saved else next.text, awaitingConfirmation = false,
            hasConflict = text != submitted && next.hasConflict)
    }
    fun cancel(): DraftBlockEditState = copy(text = saved, awaitingConfirmation = false, hasConflict = false)
}

/** Only retain the presence of private routing metadata, never its contents. */
@Serializable
object RoutedLine

@Serializable
data class Message(
    val id: String,
    val role: Role,
    val kind: Kind,
    val at: Double,
    val text: String? = null,
    val card: OptionCard? = null,
    val tool: ToolActivity? = null,
    val threadRef: ThreadRef? = null,
    /** `kind == COMPACTION`: the record itself. */
    val compaction: Compaction? = null,
    val parentId: String? = null,
    val from: Sender? = null,
    val reactions: List<Reaction>? = null,
    val comm: CommChip? = null,
    val hasImage: Boolean? = null,
    val png: String? = null,
    val mime: String? = null,
    /** Agent-generated images on text replies, including late message patches. */
    val attachments: List<MessageImageAttachment>? = null,
    /**
     * A user line the engine took INTO the turn that was already running,
     * rather than one that started a turn of its own.
     */
    val steered: Boolean? = null,
    /**
     * The steer-queue entry this user line drained from. It is how a client
     * showing the held message knows which row to retire when the real line
     * finally lands.
     */
    val queueId: String? = null,
    /** Completed provider turns can fold narration without guessing which reply is final. */
    val turnId: String? = null,
    val turnTerminal: Boolean? = null,
    val computerNeeded: Boolean? = null,
    val kenDecision: String? = null,
    @Serializable(with = OptionalPageReceipt::class)
    val publishedPage: PublishedPagePreview? = null,
    @Serializable(with = OptionalDraftCard::class)
    val draftBlock: DraftBlockCardData? = null,
    val app:PageReviewHint?=null,
    val sendId: String? = null,
    val pointed: List<FilePointedRef>? = null,
    val peerAsk: RoutedLine? = null,
    val peerPost: RoutedLine? = null,
    val inbox: RoutedLine? = null,
    val relay: RoutedLine? = null,
    val reaction: String? = null,
    val aside: Boolean? = null,
    val automated: Boolean? = null,
    val relayed: Boolean? = null,
    val webhookPost: Boolean? = null,
) {
    @Serializable(with = MessageKindSerializer::class)
    enum class Kind { TEXT, OPTIONS, ACTIVITY, SCREEN, DIGEST, COMPACTION, APP, UNKNOWN }

    @Serializable(with = MessageRoleSerializer::class)
    enum class Role { BOT, USER, UNKNOWN }

    /** Alignment only. Never use this projection for actions. */
    val displayRole: Role get() = if (role == Role.USER) Role.USER else Role.BOT
    val validPublicationSource: Boolean get() = role == Role.BOT && (kind == Kind.TEXT || kind == Kind.APP)
}

object MessageKindSerializer : KSerializer<Message.Kind> {
    override val descriptor = PrimitiveSerialDescriptor("Message.Kind", PrimitiveKind.STRING)

    override fun deserialize(decoder: Decoder): Message.Kind = when (decoder.decodeString()) {
        "text" -> Message.Kind.TEXT
        "app" -> Message.Kind.APP
        "options" -> Message.Kind.OPTIONS
        "activity" -> Message.Kind.ACTIVITY
        "screen" -> Message.Kind.SCREEN
        "digest" -> Message.Kind.DIGEST
        "compaction" -> Message.Kind.COMPACTION
        else -> Message.Kind.UNKNOWN
    }

    override fun serialize(encoder: Encoder, value: Message.Kind) {
        encoder.encodeString(value.name.lowercase())
    }
}

object MessageRoleSerializer : KSerializer<Message.Role> {
    override val descriptor = PrimitiveSerialDescriptor("Message.Role", PrimitiveKind.STRING)

    override fun deserialize(decoder: Decoder): Message.Role = when (decoder.decodeString()) {
        "user" -> Message.Role.USER
        "bot" -> Message.Role.BOT
        else -> Message.Role.UNKNOWN
    }

    override fun serialize(encoder: Encoder, value: Message.Role) {
        encoder.encodeString(value.name.lowercase())
    }
}

@Serializable
data class ModelSelection(
    val instanceId: String,
    val model: String,
    /**
     * Optional reasoning effort passed through to engines that support it.
     * Older computers omit this field, which means the engine default — and a
     * null here is *omitted* on the wire, never sent as `null`, so an old
     * server's validator does not see a field it does not know.
     */
    val effort: String? = null,
    val variant: String? = null,
)

/**
 * The bot that opened a thread, on itself or on a teammate. Absent — which is
 * every thread from an older computer — means the person opened it.
 */
@Serializable
data class ThreadOpener(
    val botId: String,
    val name: String,
    val delegationId: String? = null,
    val at: Double,
)

/**
 * Bot tasks use botId and at. Room tasks use kind and id, with closedAt on the task.
 * Absent means the thread is open; the computer clears it the moment a new
 * turn starts there, so a reopened thread simply loses the stamp.
 */
@Serializable
data class ThreadCloser(
    val botId: String? = null,
    val name: String,
    val at: Double? = null,
    val kind: String? = null,
    val id: String? = null,
)

/** A folder within one bot, in the order saved on the computer. */
@Serializable
data class BotProject(val id: String, val name: String, val emoji: String? = null)

@Serializable
data class KenBrief(val at: Double, val progress: String, val blocker: String, val next: String)

@Serializable
data class BotTask(
    val threadId: String,
    val title: String,
    val createdAt: Double,
    val modelSelection: ModelSelection? = null,
    val activity: String? = null,
    val busy: Boolean? = null,
    /** A dispatched teammate has not settled; the completed thread waits rather than works. */
    val waitingOnTeammate: Boolean? = null,
    val unread: Boolean? = null,
    val approvalMode: String? = null,
    val autoApprove: Boolean? = null,
    val alwaysAllow: List<String>? = null,
    val projectId: String? = null,
    val openedBy: ThreadOpener? = null,
    val closedBy: ThreadCloser? = null,
    /** The person put this thread away. Present means archived — a stamp of
     * 0 is still archived, because the task API accepts any epoch number. */
    val archivedAt: Double? = null,
    /** Bot-only internal execution. Keep it addressable, but out of thread pickers. */
    val routineRunId: String? = null,
    /** The person pinned this thread above the update-ordered list. */
    val pinned: Boolean? = null,
    /** Newest message time. Absent on older computers; the list uses createdAt. */
    val updatedAt: Double? = null,
    /**
     * Asleep until: 0 is the "until new activity" sentinel and never ticks,
     * while a future epoch-milliseconds timestamp sleeps only until it
     * passes. The server drops expired snoozes from snapshots; the phone
     * still checks the clock, because a live stream never refreshes one.
     */
    val snoozedUntil: Double? = null,
    val mobileTurnId: String? = null,
    val kenBrief: KenBrief? = null,
    val kenPulse: String? = null,
    val working: Boolean? = null,
    val closedAt: Double? = null,
    val shopReadOnly: Boolean? = null,
    val lastReadMessageId: String? = null,
    val heldUnread: String? = null,
    val unreadCount: Int? = null,
    val unreadThroughId: String? = null,
    @SerialName("private") val privateConversation: Boolean? = null,
    val unreadThroughAt: Long? = null,
    val titleMode: String? = null,
)

/** The time the thread list sorts and stamps by. */
val BotTask.listStamp: Double
    get() = updatedAt ?: createdAt

/** The thread list's quiet second line, worded as the desktop words it. */
val BotTask.openedByLabel: String?
    get() = openedBy?.let { "opened by ${it.name}" }

/** A bot or person closed this thread and nothing has happened there since. */
val BotTask.isClosed: Boolean
    get() = closedBy != null || closedAt != null

/** Archived is the presence of the stamp, not its value: archivedAt 0 counts. */
val BotTask.isArchived: Boolean
    get() = archivedAt != null

/** `0` snoozes until new activity; a timestamp snoozes until that instant. */
fun BotTask.isSnoozed(now: Long = System.currentTimeMillis()): Boolean =
    snoozedUntil != null && (snoozedUntil == 0.0 || snoozedUntil > now)


fun BotTask.bylineLabel(now: Long = System.currentTimeMillis()): String? =
    when {
        closedBy != null -> "closed by ${closedBy.name}"
        isArchived -> "Archived"
        isSnoozed(now) -> "Snoozed"
        else -> openedByLabel
    }

@Serializable(with = DraftGrantSerializer::class)
enum class DraftGrant { ABSENT, VIEW, CHAT, EDIT }

object DraftGrantSerializer : KSerializer<DraftGrant> {
    override val descriptor = PrimitiveSerialDescriptor("DraftGrant", PrimitiveKind.STRING)
    override fun deserialize(decoder: Decoder): DraftGrant =
        when ((decoder as JsonDecoder).decodeJsonElement()) {
            JsonPrimitive("chat") -> DraftGrant.CHAT
            JsonPrimitive("edit") -> DraftGrant.EDIT
            else -> DraftGrant.VIEW
        }
    override fun serialize(encoder: Encoder, value: DraftGrant) {
        encoder.encodeString(if (value == DraftGrant.ABSENT) "view" else value.name.lowercase())
    }
}

@Serializable
data class Bot(
    val id: String,
    val threadId: String,
    val name: String,
    val title: String,
    val description: String,
    val notifications: Boolean,
    val color: String,
    val unread: Boolean,
    val modelSelection: ModelSelection,
    val createdAt: Double,
    val avatarUrl: String? = null,
    val avatarCrop: AvatarCrop? = null,
    val busy: Boolean? = null,
    val activity: String? = null,
    /** A dispatched teammate has not settled; the bot waits, it does not work. */
    val waitingOnTeammate: Boolean? = null,
    val pinned: Boolean? = null,
    val hidden: Boolean? = null,
    /** Desktop sidebar section. Missing or blank means the built-in Bots area. */
    val section: String? = null,
    val chiefOfStaff: Boolean? = null,
    val councilRole: String? = null,
    /** ask, auto, full, or custom; null when paired to an older harness. */
    val approvalMode: String? = null,
    val autoApprove: Boolean? = null,
    val alwaysAllow: List<String>? = null,
    val computer: String? = null,
    val cloudBackend: String? = null,
    val speakReplies: Boolean? = null,
    val voice: String? = null,
    val mascotExpression: String? = null,
    /**
     * Which body from the mascot body catalog this bot wears. Absent (an older
     * harness included) means the shipped `cursor` silhouette.
     */
    val mascotBody: String? = null,
    val tasks: List<BotTask>? = null,
    val messages: List<Message>? = null,
    val activeLeafId: String? = null,
    val hasMore: Boolean? = null,
    val projects: List<BotProject>? = null,
    val mainThreadId: String? = null,
    // An absent field supports the original direct-owner host. JsonNull and unknown grants deny writes.
    val yourAccess: DraftGrant = DraftGrant.ABSENT,
) {
    fun permitsDraftEdit(directOwner: Boolean): Boolean =
        yourAccess == DraftGrant.CHAT || yourAccess == DraftGrant.EDIT || (directOwner && yourAccess == DraftGrant.ABSENT)
}

/** Project only task-local controls; the original fleet record stays profile-global. */
fun Bot.forTask(requestedThreadId: String): Bot? {
    val task = tasks?.firstOrNull { it.threadId == requestedThreadId }
    if (task == null) return takeIf { threadId == requestedThreadId }
    val selected = threadId == requestedThreadId
    return copy(
        threadId = requestedThreadId,
        modelSelection = task.modelSelection ?: modelSelection,
        busy = task.busy ?: if (selected) busy else false,
        activity = task.activity ?: if (selected) activity else null,
        waitingOnTeammate = task.waitingOnTeammate ?: if (selected) waitingOnTeammate else null,
        unread = task.unread ?: if (selected) unread else false,
        approvalMode = task.approvalMode ?: task.autoApprove?.let { if (it) "auto" else "ask" } ?: approvalMode,
        autoApprove = task.autoApprove ?: autoApprove,
        alwaysAllow = task.alwaysAllow ?: alwaysAllow,
        messages = if (selected) messages else null,
        activeLeafId = if (selected) activeLeafId else null,
        hasMore = if (selected) hasMore else null,
    )
}

@Serializable(with = AvatarCropSerializer::class)
enum class AvatarCrop { MASCOT, CIRCLE, ROUNDED, SQUARE }

object AvatarCropSerializer : KSerializer<AvatarCrop> {
    override val descriptor = PrimitiveSerialDescriptor("AvatarCrop", PrimitiveKind.STRING)

    override fun deserialize(decoder: Decoder): AvatarCrop {
        val raw = decoder.decodeString()
        return AvatarCrop.entries.firstOrNull { it.name.lowercase() == raw }
            ?: AvatarCrop.MASCOT
    }

    override fun serialize(encoder: Encoder, value: AvatarCrop) {
        encoder.encodeString(value.name.lowercase())
    }
}

@Serializable
data class GroupResponder(val kind: String, val botId: String? = null)

@Serializable
data class Room(
    val id: String,
    val threadId: String,
    val name: String,
    val memberIds: List<String>,
    val defaultResponder: GroupResponder,
    val bulletin: String,
    val unread: Boolean,
    val createdAt: Double,
    val dm: Boolean? = null,
    /** Desktop sidebar section. Missing or blank means the built-in Channels area. */
    val section: String? = null,
    val busyBotId: String? = null,
    /** Independent user conversations in this channel. DMs omit this field. */
    val tasks: List<BotTask>? = null,
    val messages: List<Message>? = null,
    val hasMore: Boolean? = null,
    val councilAvailable: Boolean = false,
    val kenBoardAvailable: Boolean = false,
    val kenBoardState: String? = null,
    val kenBoardIds: List<String>? = null,
    val kenBoardTasks: Map<String, String>? = null,
    val description: String? = null,
    val lastReadMessageId: String? = null,
)

@Serializable(with = FleetSerializer::class)
data class Fleet(
    val bots: List<Bot>,
    val groups: List<Room>,
    /**
     * Held sends for every bot thread, the same snapshot the bot.queued
     * frames carry. Older computers omit it; a missing or unreadable field
     * reads as absent, never as an empty queue.
     */
    val botQueuedMessages: Map<String, List<QueuedSend>>? = null,
    val planOnly: Boolean = false,
    val sections: List<String> = emptyList(),
)

internal fun JsonObject.sectionOrderOrNull(): List<String>? {
    val names = this["sections"] as? JsonArray ?: return null
    return names.map {
        if (it !is JsonPrimitive || !it.isString) return null
        it.content
    }
}

object FleetSerializer : KSerializer<Fleet> {
    override val descriptor: SerialDescriptor = buildClassSerialDescriptor("Fleet")

    override fun deserialize(decoder: Decoder): Fleet {
        val input = decoder as? JsonDecoder
            ?: throw SerializationException("Fleet can only be decoded from JSON")
        val objectValue = input.decodeJsonElement().jsonObject

        fun <T> lossyArray(name: String, decode: (kotlinx.serialization.json.JsonElement) -> T): List<T> {
            val element = objectValue[name] ?: return emptyList()
            if (element is JsonNull) return emptyList()
            val array = element as? JsonArray
                ?: throw SerializationException("Fleet.$name must be an array")
            return array.mapNotNull { runCatching { decode(it) }.getOrNull() }
        }

        return Fleet(
            bots = lossyArray("bots") { input.json.decodeFromJsonElement(Bot.serializer(), it) },
            groups = lossyArray("groups") { input.json.decodeFromJsonElement(Room.serializer(), it) },
            sections = objectValue.sectionOrderOrNull().orEmpty(),
            planOnly = objectValue["planOnly"] == JsonPrimitive(true),
            botQueuedMessages = runCatching {
                objectValue["botQueuedMessages"]?.jsonObject?.mapValues { (_, entries) ->
                    entries.jsonArray.mapNotNull { element ->
                        runCatching { element.jsonObject.queuedSendOrNull() }.getOrNull()
                    }
                }
            }.getOrNull(),
        )
    }

    override fun serialize(encoder: Encoder, value: Fleet) {
        val output = encoder as? JsonEncoder
            ?: throw SerializationException("Fleet can only be encoded as JSON")
        output.encodeJsonElement(buildJsonObject {
            put("bots", JsonArray(value.bots.map { output.json.encodeToJsonElement(Bot.serializer(), it) }))
            put("groups", JsonArray(value.groups.map { output.json.encodeToJsonElement(Room.serializer(), it) }))
            if (value.sections.isNotEmpty()) put("sections", output.json.encodeToJsonElement(value.sections))
            if (value.planOnly) put("planOnly", JsonPrimitive(true))
            value.botQueuedMessages?.let { queues ->
                put("botQueuedMessages", buildJsonObject {
                    queues.forEach { (threadId, sends) ->
                        put(threadId, JsonArray(sends.map { it.toJsonObject() }))
                    }
                })
            }
        })
    }
}

@Serializable
data class ThreadPage(val messages: List<Message>, val hasMore: Boolean? = null, val activeLeafId: String? = null)

@Serializable
data class SearchHit(
    val threadId: String,
    val messageId: String,
    val at: Double,
    val role: Message.Role,
    val kind: Message.Kind,
    val snippet: String,
    val matchStart: Int,
    val matchLength: Int,
    val botId: String? = null,
    val groupId: String? = null,
    val name: String,
    val task: String? = null,
    val onActivePath: Boolean,
    val previewSafe: Boolean? = null,
) {
    val id: String get() = "$threadId:$messageId"
}

data class TranscriptExport(val data: ByteArray, val filename: String, val contentType: String)

@Serializable
data class PairedDevice(
    val id: String,
    val name: String,
    val createdAt: Double,
    val lastSeenAt: Double,
)

@Serializable(with = PairResponseSerializer::class)
data class PairResponse(
    val token: String,
    val device: PairedDevice,
    val serverName: String,
    val hosts: List<String>? = null,
    val endpoints: List<CompanionEndpoint>? = null,
)

/**
 * Pairing has already minted the durable token by the time this body arrives. Endpoint metadata
 * is therefore lossy per element: a future kind or malformed advisory route cannot discard the
 * usable token and legacy host fields beside it.
 */
object PairResponseSerializer : KSerializer<PairResponse> {
    override val descriptor: SerialDescriptor = JsonObject.serializer().descriptor

    override fun deserialize(decoder: Decoder): PairResponse {
        val input = decoder as? JsonDecoder
            ?: throw SerializationException("PairResponse must be decoded from JSON")
        val value = input.decodeJsonElement() as? JsonObject
            ?: throw SerializationException("PairResponse must be a JSON object")
        val json = input.json
        val token = json.decodeFromJsonElement<String>(
            value["token"] ?: throw SerializationException("PairResponse.token is required"),
        )
        val device = json.decodeFromJsonElement<PairedDevice>(
            value["device"] ?: throw SerializationException("PairResponse.device is required"),
        )
        val serverName = json.decodeFromJsonElement<String>(
            value["serverName"] ?: throw SerializationException("PairResponse.serverName is required"),
        )
        val hosts = value["hosts"]?.takeUnless { it is JsonNull }?.let {
            json.decodeFromJsonElement<List<String>>(it)
        }
        val endpoints = when (val element = value["endpoints"]) {
            null -> null
            is JsonArray -> element.mapNotNull { candidate ->
                runCatching { json.decodeFromJsonElement<CompanionEndpoint>(candidate) }.getOrNull()
            }
            // Malformed advisory route metadata cannot discard an existing credential.
            else -> emptyList()
        }
        return PairResponse(token, device, serverName, hosts, endpoints)
    }

    override fun serialize(encoder: Encoder, value: PairResponse) {
        val output = encoder as? JsonEncoder
            ?: throw SerializationException("PairResponse must be encoded as JSON")
        output.encodeJsonElement(buildJsonObject {
            put("token", value.token)
            put("device", output.json.encodeToJsonElement(value.device))
            put("serverName", value.serverName)
            value.hosts?.let { put("hosts", output.json.encodeToJsonElement(it)) }
            value.endpoints?.let { put("endpoints", output.json.encodeToJsonElement(it)) }
        })
    }
}

/** Non-secret connection snapshot returned by GET /api/companion/endpoints. */
@Serializable(with = CompanionConnectionMetadataSerializer::class)
data class CompanionConnectionMetadata(
    val serverName: String,
    val hosts: List<String>? = null,
    val endpoints: List<CompanionEndpoint>,
)

/**
 * Refresh metadata also drops malformed individual routes, but unlike PairResponse it is a
 * replacement snapshot. With no usable route the whole response is rejected so callers retain
 * their last known-good connection.
 */
object CompanionConnectionMetadataSerializer : KSerializer<CompanionConnectionMetadata> {
    override val descriptor: SerialDescriptor = JsonObject.serializer().descriptor

    override fun deserialize(decoder: Decoder): CompanionConnectionMetadata {
        val input = decoder as? JsonDecoder
            ?: throw SerializationException("Companion connection metadata must be JSON")
        val value = input.decodeJsonElement() as? JsonObject
            ?: throw SerializationException("Companion connection metadata must be a JSON object")
        val json = input.json
        val serverName = json.decodeFromJsonElement<String>(
            value["serverName"]
                ?: throw SerializationException("Companion connection metadata needs serverName"),
        )
        val hosts = value["hosts"]?.takeUnless { it is JsonNull }?.let {
            json.decodeFromJsonElement<List<String>>(it)
        }
        val decoded = (value["endpoints"] as? JsonArray).orEmpty().mapNotNull { element ->
            runCatching { json.decodeFromJsonElement<CompanionEndpoint>(element) }.getOrNull()
        }
        val endpoints = decoded.withIndex()
            .sortedWith(compareBy<IndexedValue<CompanionEndpoint>> { it.value.priority }.thenBy { it.index })
            .map { it.value }
            .distinctBy { it.url }
            .take(8)
        if (endpoints.isEmpty()) {
            throw SerializationException(
                "Companion endpoint metadata must contain at least one valid route.",
            )
        }
        return CompanionConnectionMetadata(serverName, hosts, endpoints)
    }

    override fun serialize(encoder: Encoder, value: CompanionConnectionMetadata) {
        val output = encoder as? JsonEncoder
            ?: throw SerializationException("Companion connection metadata must be JSON")
        output.encodeJsonElement(buildJsonObject {
            put("serverName", value.serverName)
            value.hosts?.let { put("hosts", output.json.encodeToJsonElement(it)) }
            put("endpoints", output.json.encodeToJsonElement(value.endpoints))
        })
    }
}

@Serializable(with = CloudDesktopSessionSerializer::class)
data class CloudDesktopSession(val url: URI)

object CloudDesktopSessionSerializer : KSerializer<CloudDesktopSession> {
    @Serializable
    private data class Wire(@SerialName("joinUrl") val joinUrl: String)

    override val descriptor: SerialDescriptor = Wire.serializer().descriptor

    override fun deserialize(decoder: Decoder): CloudDesktopSession {
        val raw = Wire.serializer().deserialize(decoder).joinUrl
        val parsed = runCatching { URI(raw) }.getOrNull()
        if (parsed == null || !parsed.scheme.equals("https", ignoreCase = true) || parsed.host.isNullOrEmpty()) {
            throw SerializationException("Cloud desktop URL must be HTTPS with a host")
        }
        return CloudDesktopSession(parsed)
    }

    override fun serialize(encoder: Encoder, value: CloudDesktopSession) {
        Wire.serializer().serialize(encoder, Wire(value.url.toASCIIString()))
    }
}

@Serializable
data class ProviderSnapshot(
    val state: String,
    val reason: String? = null,
    val authenticated: Boolean? = null,
    val version: String? = null,
    val billing: String? = null,
    val chatgptPlan: Boolean? = null,
    val freeFallback: Boolean? = null,
    val unverified: Boolean = false,
) {
    val isAvailable: Boolean get() = state == "available"
}

@Serializable
data class ModelVariant(val id: String, val label: String)

@Serializable
data class ModelTokenRates(
    val inputUsdPerMillion: Double? = null, val outputUsdPerMillion: Double? = null,
    val maxInputUsdPerMillion: Double? = null, val maxOutputUsdPerMillion: Double? = null,
    val expiresAt: Long? = null, val maxContextExclusive: Long? = null, val estimated: Boolean = false,
)

@Serializable
data class ModelOption(
    val id: String, val label: String,
    val effortLevels: List<String>? = null, val variants: List<ModelVariant>? = null,
    val orgBlocked: Boolean = false, val unavailableInChat: Boolean = false, val needsCliUpdate: String? = null,
    val tokenRates: ModelTokenRates? = null,
    val custom: Boolean? = null,
) {
    val canChat: Boolean get() = !orgBlocked && !unavailableInChat && needsCliUpdate == null
}

@Serializable
data class ModelCatalog(
    @SerialName("default") val defaultModel: String,
    val options: List<ModelOption>,
    val otherModels: List<ModelOption> = emptyList(),
)

@Serializable
data class Instance(
    val instanceId: String,
    val driverKind: String,
    val displayName: String? = null,
    val snapshot: ProviderSnapshot,
    val models: ModelCatalog,
    /** Older computers omit capabilities; omission is intentionally not permission. */
    val capabilities: InstanceCapabilities? = null,
    val access: String? = null,
    val url: String? = null,
    val customHeaders: JsonElement? = null, val managed: JsonElement? = null, val policy: JsonElement? = null,
    val trialCredit: String? = null, val claudeBedrock: JsonElement? = null, val managedModels: JsonElement? = null,
    val placeholderKey: Boolean = false, val modelsUnconfirmed: Boolean = false,
    val codexEndpoint: JsonElement? = null, val claudeEndpoint: JsonElement? = null,
    val readOnly: Boolean? = null,
) {
    val id: String get() = instanceId
}

/**
 * The small, phone-safe part of an engine's capabilities. Missing capabilities
 * or effort levels mean the engine offers no reasoning control.
 */
@Serializable
data class InstanceCapabilities(
    val images: Boolean? = null,
    val effortLevels: List<String>? = null,
    /**
     * The engine can take a message into a turn that is already running.
     * Engines without it hold mid-turn sends until the turn settles, which is
     * a different promise and deserves different words in the composer.
     */
    val queueing: Boolean? = null,
    val modelVariants: Boolean = false,
)

@Serializable
data class InstanceList(val instances: List<Instance>)

/**
 * A reply split into utterances the computer can voice, and whether it can
 * voice them at all — `POST /api/tts/prepare`.
 */
@Serializable
data class PreparedSpeech(val ready: Boolean, val utterances: List<String>)

/** The synthesis-provider wire value; missing or unknown values select ElevenLabs. */
enum class VoiceProvider(val wire: String) {
    ELEVENLABS("elevenlabs"),
    FISH("fish"),
    SYSTEM("system"),
    CHATTERBOX("chatterbox");

    companion object {
        fun fromWire(value: String?): VoiceProvider = entries.firstOrNull { it.wire == value } ?: ELEVENLABS
    }
}

@Serializable
data class ConfigFlag(
    val configured: Boolean,
    val apiKeyConfigured: Boolean? = null,
    val ready: Boolean? = null,
    val voice: String? = null,

    val provider: String? = null,
)

@Serializable
data class Profile(val name: String, val email: String)

@Serializable
data class ConfigStatus(
    val composio: ConfigFlag? = null,
    val box: ConfigFlag? = null,
    val tts: ConfigFlag? = null,
    val imageGen: ConfigFlag? = null,
    val profile: Profile? = null,
) {
    /** Provider-neutral synthesis availability; credential values are never included. */
    val isTTSConfigured: Boolean
        get() = tts?.configured == true || tts?.apiKeyConfigured == true

    val hasWorkspaceDefaultVoice: Boolean
        get() = !tts?.voice.isNullOrBlank()

    fun canSpeak(agentVoice: String?): Boolean =
        isTTSConfigured && (!agentVoice.isNullOrBlank() || hasWorkspaceDefaultVoice)

    /** Only a recognized exact provider value selects that engine; unknown values select ElevenLabs. */
    val voiceProvider: VoiceProvider
        get() = VoiceProvider.fromWire(tts?.provider)
}

object ConnectedAppsRules {
    const val MAX_ACCOUNT_ALIAS_LENGTH = 64
    const val MAX_ACCOUNTS_PER_CONNECTOR = 5
    const val PRIMARY_ACCOUNT_LABEL = "Primary account"

    private val toolkit = Regex("[A-Za-z0-9_-]{1,128}")
    private val accountID = Regex("[A-Za-z0-9][A-Za-z0-9_-]{0,127}")
    private val pendingStates = setOf("PENDING", "INITIALIZING", "INITIATED")

    private fun pending(status: String?): Boolean = status != null && status.trim().uppercase() in pendingStates

    internal fun changing(service: ConnectorStatus): Boolean =
        service.pending == true || pending(service.status) || service.accounts.orEmpty().any { pending(it.status) }

    internal fun validDisconnectTarget(slug: String, account: ConnectorAccount): Boolean =
        toolkit.matches(slug) && accountID.matches(account.id) && account.status.isNotBlank() && !pending(account.status)

    val firstAccountAlias: String? = null

    fun additionalAccountAlias(input: String): String? =
        trimmedAlias(input)?.take(MAX_ACCOUNT_ALIAS_LENGTH)

    fun canAddAnotherAccount(accounts: List<ConnectorAccount>): Boolean =
        accounts.size < MAX_ACCOUNTS_PER_CONNECTOR

    internal fun trimmedAlias(input: String?): String? =
        input?.trim { it.isWhitespace() }?.takeIf { it.isNotEmpty() }
}

@Serializable
data class ConnectorCard(
    val slug: String,
    val label: String,
    val blurb: String,
    val logo: String? = null,
    val domain: String? = null,
    val categories: List<String>? = null,
) {
    val id: String get() = slug
}

@Serializable
data class ConnectorAccount(
    val id: String,
    val alias: String? = null,
    val status: String,
) {
    val displayName: String
        get() = ConnectedAppsRules.trimmedAlias(alias) ?: ConnectedAppsRules.PRIMARY_ACCOUNT_LABEL

    val isActive: Boolean
        get() = status.trim { it.isWhitespace() }.uppercase() == "ACTIVE"
}

@Serializable
data class ConnectorStatus(
    val connected: Boolean,
    val pending: Boolean? = null,
    val status: String? = null,
    val accounts: List<ConnectorAccount>? = null,
    val own: Boolean? = null,
)

@Serializable
data class ConnectorCatalog(
    val configured: Boolean,
    val mode: String? = null,
    val source: String? = null,
    val cards: List<ConnectorCard>,
)

@Serializable
data class ConnectorStatuses(
    val configured: Boolean,
    val services: Map<String, ConnectorStatus>,

    val credentialStore: String? = null,
    val inventoryComplete: Boolean? = null,
    val accountDisconnectScope: String? = null,
    val ownApps: Boolean? = null,
) {
    /** A personal app on older hosts could revoke the entire service even on the account route. */
    private fun supportsDisconnect(slug: String, account: ConnectorAccount): Boolean =
        configured && credentialStore == "ok" && inventoryComplete == true &&
            accountDisconnectScope == "account-v1" && ownApps != true && services.values.none { it.own == true } &&
            ConnectedAppsRules.validDisconnectTarget(slug, account)

    fun permitsDisconnect(slug: String, account: ConnectorAccount): Boolean {
        if (!supportsDisconnect(slug, account)) return false
        val service = services[slug] ?: return false
        if (ConnectedAppsRules.changing(service) || service.accounts?.singleOrNull { it.id == account.id } != account) return false
        return services.none { (other, state) -> other != slug && state.accounts?.any { it.id == account.id } == true }
    }

    /** A receipt alone cannot confirm that the account is gone from a still-authoritative inventory. */
    fun confirmsDisconnect(slug: String, account: ConnectorAccount): Boolean {
        if (!supportsDisconnect(slug, account) ||
            services.values.any { service -> service.accounts?.any { it.id == account.id } == true }) return false
        val service = services[slug] ?: return true
        val rows = service.accounts ?: return false
        return !ConnectedAppsRules.changing(service) && service.connected == rows.any { it.isActive }
    }

    /** `credentialStore: "unavailable"` means the connected-account inventory is unknown, even if `services` is empty. */
    val isAuthoritative: Boolean
        get() = credentialStore != "unavailable"
}

@Serializable(with = BotProfilePatchSerializer::class)
data class BotProfilePatch(
    val name: String? = null,
    val title: String? = null,
    val description: String? = null,
    val notifications: Boolean? = null,
    val avatarUrl: AvatarURL? = null,
    val avatarCrop: AvatarCrop? = null,
    val voice: String? = null,
    val speakReplies: Boolean? = null,
    val mascotBody: String? = null,
) {
    sealed interface AvatarURL {
        data class Set(val path: String) : AvatarURL
        data object Clear : AvatarURL
    }
}

object BotProfilePatchSerializer : KSerializer<BotProfilePatch> {
    private val fieldNames = setOf(
        "name",
        "title",
        "description",
        "notifications",
        "avatarUrl",
        "avatarCrop",
        "mascotBody",
        "voice",
        "speakReplies",
    )

    override val descriptor = buildClassSerialDescriptor("BotProfilePatch") {
        element<String>("name", isOptional = true)
        element<String>("title", isOptional = true)
        element<String>("description", isOptional = true)
        element<Boolean>("notifications", isOptional = true)
        element<JsonElement>("avatarUrl", isOptional = true)
        element<String>("avatarCrop", isOptional = true)
        element<String>("mascotBody", isOptional = true)
        element<String>("voice", isOptional = true)
        element<Boolean>("speakReplies", isOptional = true)
    }

    override fun serialize(encoder: Encoder, value: BotProfilePatch) {
        val output = encoder as? JsonEncoder
            ?: throw SerializationException("BotProfilePatch can only be encoded as JSON")
        output.encodeJsonElement(buildJsonObject {
            value.name?.let { put("name", it) }
            value.title?.let { put("title", it) }
            value.description?.let { put("description", it) }
            value.notifications?.let { put("notifications", it) }
            when (val avatarUrl = value.avatarUrl) {
                is BotProfilePatch.AvatarURL.Set -> put("avatarUrl", avatarUrl.path)
                BotProfilePatch.AvatarURL.Clear -> put("avatarUrl", JsonNull)
                null -> Unit
            }
            value.avatarCrop?.let { put("avatarCrop", it.name.lowercase()) }
            value.mascotBody?.let { put("mascotBody", it) }
            value.voice?.let { put("voice", it) }
            value.speakReplies?.let { put("speakReplies", it) }
        })
    }

    override fun deserialize(decoder: Decoder): BotProfilePatch {
        val input = decoder as? JsonDecoder
            ?: throw SerializationException("BotProfilePatch can only be decoded from JSON")
        val value = input.decodeJsonElement().jsonObject
        val unknown = value.keys - fieldNames
        if (unknown.isNotEmpty()) {
            throw SerializationException("Unsupported profile field: ${unknown.first()}")
        }

        fun string(name: String): String? {
            val element = value[name] ?: return null
            if (element is JsonNull) throw SerializationException("$name must be a string")
            val primitive = element as? JsonPrimitive
                ?: throw SerializationException("$name must be a string")
            if (!primitive.isString) throw SerializationException("$name must be a string")
            return primitive.content
        }

        fun boolean(name: String): Boolean? {
            val element = value[name] ?: return null
            val primitive = element as? JsonPrimitive
                ?: throw SerializationException("$name must be true or false")
            return primitive.booleanOrNull
                ?: throw SerializationException("$name must be true or false")
        }

        val avatarUrl = when (val element = value["avatarUrl"]) {
            null -> null
            JsonNull -> BotProfilePatch.AvatarURL.Clear
            else -> BotProfilePatch.AvatarURL.Set(string("avatarUrl")!!)
        }
        val crop = string("avatarCrop")?.let { raw ->
            AvatarCrop.entries.firstOrNull { it.name.lowercase() == raw }
                ?: AvatarCrop.MASCOT
        }
        return BotProfilePatch(
            name = string("name"),
            title = string("title"),
            description = string("description"),
            notifications = boolean("notifications"),
            avatarUrl = avatarUrl,
            avatarCrop = crop,
            mascotBody = string("mascotBody"),
            voice = string("voice"),
            speakReplies = boolean("speakReplies"),
        )
    }
}

@Serializable
data class Voice(
    val id: String,
    val label: String,
    val description: String? = null,
)

@Serializable
data class RoutineSchedule(
    val type: Kind,
    val at: Double? = null,
    val time: String? = null,
    val weekdays: List<Int>? = null,
    val everyMinutes: Int? = null,
    val anchorAt: Long? = null,
    val expression: String? = null,
    val timeZone: String? = null,
) {
    @Serializable(with = RoutineScheduleKindSerializer::class)
    enum class Kind { ONCE, DAILY, INTERVAL, UNKNOWN }

    companion object {
        fun once(atMillis: Double): RoutineSchedule = RoutineSchedule(Kind.ONCE, at = atMillis)

        fun daily(time: String, weekdays: List<Int>): RoutineSchedule =
            RoutineSchedule(Kind.DAILY, time = time, weekdays = weekdays)

        fun interval(everyMinutes: Int, anchorAtMillis: Long): RoutineSchedule =
            RoutineSchedule(
                Kind.INTERVAL,
                everyMinutes = everyMinutes,
                anchorAt = anchorAtMillis,
            )
    }
}

object RoutineScheduleKindSerializer : KSerializer<RoutineSchedule.Kind> {
    override val descriptor = PrimitiveSerialDescriptor("RoutineSchedule.Kind", PrimitiveKind.STRING)

    override fun deserialize(decoder: Decoder): RoutineSchedule.Kind = when (decoder.decodeString()) {
        "once" -> RoutineSchedule.Kind.ONCE
        "daily" -> RoutineSchedule.Kind.DAILY
        "interval" -> RoutineSchedule.Kind.INTERVAL
        else -> RoutineSchedule.Kind.UNKNOWN
    }

    override fun serialize(encoder: Encoder, value: RoutineSchedule.Kind) {
        encoder.encodeString(value.name.lowercase())
    }
}

@Serializable
data class Routine(
    val id: String,
    val name: String,
    val prompt: String,
    val botId: String,
    val runOn: String,
    val enabled: Boolean,
    val schedule: RoutineSchedule,
    /** Legacy calendar/display length retained for older desktop compatibility. */
    val durationMinutes: Int,
    /** Optional execution guard. Missing means the routine has no time limit. */
    val timeoutMinutes: Int? = null,
    val nextRunAt: Double? = null,
    val createdAt: Double,
    val updatedAt: Double,
) {
    val runLocation: RoutineRunLocation
        get() = RoutineRunLocation.entries.firstOrNull { it.wireValue == runOn }
            ?: RoutineRunLocation.MAUS

    fun canToggle(atMillis: Double = System.currentTimeMillis().toDouble()): Boolean = when (schedule.type) {
        RoutineSchedule.Kind.DAILY -> true
        RoutineSchedule.Kind.INTERVAL ->
            (schedule.everyMinutes ?: 0) in 5..1_440 && schedule.anchorAt != null
        RoutineSchedule.Kind.ONCE -> (schedule.at ?: Double.NEGATIVE_INFINITY) > atMillis
        RoutineSchedule.Kind.UNKNOWN -> false
    }
}

@Serializable
data class RoutineRun(
    val id: String,
    val routineId: String,
    val routineName: String,
    val prompt: String? = null,
    /** Legacy calendar/display length snapshot. */
    val durationMinutes: Int? = null,
    /** Optional execution-guard snapshot. */
    val timeoutMinutes: Int? = null,
    val botId: String,
    val runOn: String,
    val scheduledFor: Double,
    val status: String,
    val manual: Boolean,
    val triggerSource: String? = null,
    val threadId: String? = null,
    val startedAt: Double? = null,
    val finishedAt: Double? = null,
    val output: String? = null,
    val error: String? = null,
    val createdAt: Double,
    val seenAt: Double? = null,
)

enum class RoutineRunAction(val wire: String) {
    CANCEL("cancel"), SEEN("seen");

    fun permits(run: RoutineRun): Boolean = when (this) {
        CANCEL -> run.status in listOf("queued", "running", "waiting")
        SEEN -> run.status in listOf("failed", "missed") && (run.seenAt ?: 0.0) == 0.0
    }

    fun acknowledged(run: RoutineRun): Boolean = when (this) {
        CANCEL -> run.status == "cancelled"
        SEEN -> (run.seenAt ?: 0.0) > 0.0
    }
}

fun RoutineRun.sameReceipt(other: RoutineRun): Boolean =
    id == other.id && routineId == other.routineId && botId == other.botId &&
        scheduledFor == other.scheduledFor && createdAt == other.createdAt

@Serializable
data class RoutineInput(
    val name: String,
    val prompt: String,
    val botId: String,
    val runOn: String = "maus",
    val enabled: Boolean? = null,
    val schedule: RoutineSchedule,
    /** Still required by older paired desktops; it is not the execution timeout. */
    val durationMinutes: Int = 30,
    /** A value replaces the stored limit; null leaves it unchanged on PATCH. */
    val timeoutMinutes: Int? = null,
    /** Interpreted by CompanionClient as an explicit JSON null. */
    @kotlinx.serialization.Transient val clearTimeout: Boolean = false,
)

@Serializable
enum class RoutineRunLocation(val wireValue: String) {
    @SerialName("maus")
    MAUS("maus"),

    @SerialName("cloud")
    CLOUD("cloud"),
}

data class RoutineRunAvailability(
    val cloudConfigured: Boolean,
    val cloudInstanceAvailable: Boolean,
) {
    constructor(config: ConfigStatus?, instances: List<Instance>) : this(
        cloudConfigured = config?.box?.configured == true,
        cloudInstanceAvailable = instances.any {
            it.driverKind == "boxAgent" && it.snapshot.isAvailable
        },
    )

    val cloudReady: Boolean get() = cloudConfigured && cloudInstanceAvailable

    fun canSelect(location: RoutineRunLocation, preserving: RoutineRunLocation): Boolean =
        location == RoutineRunLocation.MAUS || cloudReady || preserving == RoutineRunLocation.CLOUD
}

@Serializable
data class APIErrorBody(val error: String, val verification: String? = null)

data class ScreenFrame(val png: String, val mime: String) {
    val data: ByteArray?
        get() = try {
            Base64.getDecoder().decode(png)
        } catch (_: IllegalArgumentException) {
            null
        }
}

@Serializable
data class CreatedBot(val bot: Bot)

@Serializable
data class CreatedRoom(val group: Room)

@Serializable
internal data class SearchResponse(val hits: List<SearchHit>)

@Serializable
internal data class MessageResponse(val message: Message)

@Serializable
internal data class EditResponse(val message: Message? = null)

@Serializable
internal data class ActiveBranchResponse(val activeLeafId: String)

@Serializable
internal data class BotResponse(val bot: Bot)

@Serializable
internal data class ThreadFolderMoveReceipt(val task: Task, val bot: BotRef, val folderMove: Move? = null) {
    @Serializable data class Move(val botId: String, val threadId: String, val projectId: String?)
    @Serializable data class Task(val threadId: String, val projectId: String? = null)
    @Serializable data class BotRef(val id: String)
}

@Serializable
internal data class RoomResponse(val group: Room)

/** The narrow sidebar organizer route returns just the affected bots. */
@Serializable
internal data class SidebarSectionResponse(val section: String, val bots: List<Bot>)

@Serializable
internal data class VoiceListResponse(val voices: List<Voice>, val error: String? = null)

@Serializable
internal data class AttachmentResponse(val path: String, val mime: String, val bytes: Int)

@Serializable
internal data class FileUploadResponse(val path: String, val name: String, val mime: String, val bytes: Int)

@Serializable
internal data class GeneratedAvatarResponse(val avatarUrl: String, val bot: Bot)

@Serializable
internal data class ClaudeUpdateResponse(val version: String)

@Serializable
data class RoutinesResponse(val routines: List<Routine>, val runs: List<RoutineRun>)

@Serializable
internal data class RoutineResponse(val routine: Routine)

@Serializable
internal data class RoutineRunResponse(val run: RoutineRun)

@Serializable
internal data class ConnectorAuthorizationResponse(val url: String)

@Serializable
data class BotOverviewWho(val name: String, val title: String, val blurb: String, val soulLead: String)

@Serializable
data class BotOverviewRecent(val at: Double, val summary: String)

@Serializable
data class BotOverview(
    val who: BotOverviewWho,
    val does: List<String> = emptyList(),
    val reaches: List<String> = emptyList(),
    val wont: List<String> = emptyList(),
    val recent: List<BotOverviewRecent> = emptyList(),
)

/** Native server sessions returned by POST /api/auth/pair. */
@Serializable
data class ServerPairResponse(
    val token: String,
    val session: ServerSession,
    val environment: ServerEnvironment,
)

@Serializable
data class ServerSession(val id: String, val label: String, val scopes: List<String>)

@Serializable
data class ServerEnvironment(val environmentId: String, val label: String)

/** Unknown attachment kinds remain decodable and are not rendered. */
@Serializable
data class MessageImageAttachment(
    val kind: String,
    val path: String? = null,
    val mime: String? = null,
    /** `kind == "audio"`: the server's duration estimate, used until the player loads metadata. */
    val durationMs: Double? = null,
)
