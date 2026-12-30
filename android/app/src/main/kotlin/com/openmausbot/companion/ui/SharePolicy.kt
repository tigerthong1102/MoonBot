// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import com.openmausbot.companion.R
import com.openmausbot.companion.core.APIError
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.CompanionClient
import com.openmausbot.companion.core.CompanionEndpointKind
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.ConnectionAdvice
import com.openmausbot.companion.core.Fleet
import com.openmausbot.companion.core.MessageDestination
import com.openmausbot.companion.core.Room
import com.openmausbot.companion.core.forTask
import java.net.URI

object SharePolicy {
    const val MAXIMUM_ITEMS = 4
    const val MAXIMUM_TEXT_CHARACTERS = 100_000
    const val MAXIMUM_INSTRUCTION_CHARACTERS = 20_000
    const val MAXIMUM_TOTAL_ATTACHMENT_BYTES = 50 * 1_024 * 1_024
    const val MAXIMUM_IMAGE_BYTES = 10 * 1_024 * 1_024
    const val MAXIMUM_FILE_BYTES = CompanionClient.SHARE_FILE_MAX_BYTES
    const val MAXIMUM_URL_BYTES = 8_192

    val IMAGE_MIMES = setOf("image/png", "image/jpeg", "image/gif", "image/webp")
    val DOCUMENT_MIMES = setOf(
        "text/plain", "text/markdown", "text/csv", "text/tab-separated-values",
        "application/json", "application/pdf", "application/rtf", "text/rtf",
        "application/msword",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/vnd.ms-excel",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "application/vnd.ms-powerpoint",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "application/vnd.oasis.opendocument.text",
        "application/vnd.oasis.opendocument.spreadsheet",
        "application/vnd.oasis.opendocument.presentation",
    )

    enum class StreamKind { IMAGE, FILE, URL, TEXT, IGNORE }

    data class ShareComputer(
        val id: String,
        val name: String,
        val routeLabel: ShareText,
    )

    data class ShareDestination(
        val id: String,
        val name: String,
        val subtitle: ShareText,
        val kind: Kind,
        val latestActivity: Double,
        val supportsImages: Boolean,
        val destination: MessageDestination,
    ) {
        enum class Kind { BOT, CHANNEL }
    }

    data class SharePreview(
        val textCount: Int = 0,
        val linkCount: Int = 0,
        val attachmentNames: List<String> = emptyList(),
        val imageCount: Int = 0,
        val ignoredCount: Int = 0,
    ) {
        val isEmpty: Boolean
            get() = textCount == 0 && linkCount == 0 && attachmentNames.isEmpty()
    }

    fun classifyStream(mime: String?, fileName: String?): StreamKind {
        val normalized = mime?.lowercase()?.substringBefore(';')?.trim().orEmpty()
        if (normalized in IMAGE_MIMES || normalized.startsWith("image/")) return StreamKind.IMAGE
        if (normalized in DOCUMENT_MIMES) return StreamKind.FILE
        val inferred = fileName?.substringAfterLast('.', "")?.lowercase()?.let(::mimeForExtension)
        if (inferred in IMAGE_MIMES) return StreamKind.IMAGE
        if (inferred in DOCUMENT_MIMES) return StreamKind.FILE
        if (normalized == "text/x-uri" || normalized == "text/uri-list") return StreamKind.URL
        if (normalized.startsWith("text/")) return StreamKind.TEXT
        return StreamKind.IGNORE
    }

    fun mimeForExtension(extension: String): String? = when (extension.lowercase()) {
        "png" -> "image/png"
        "jpg", "jpeg" -> "image/jpeg"
        "gif" -> "image/gif"
        "webp" -> "image/webp"
        "txt" -> "text/plain"
        "md" -> "text/markdown"
        "csv" -> "text/csv"
        "tsv" -> "text/tab-separated-values"
        "json" -> "application/json"
        "pdf" -> "application/pdf"
        "rtf" -> "application/rtf"
        "doc" -> "application/msword"
        "docx" -> "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        "xls" -> "application/vnd.ms-excel"
        "xlsx" -> "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        "ppt" -> "application/vnd.ms-powerpoint"
        "pptx" -> "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        "odt" -> "application/vnd.oasis.opendocument.text"
        "ods" -> "application/vnd.oasis.opendocument.spreadsheet"
        "odp" -> "application/vnd.oasis.opendocument.presentation"
        else -> null
    }

    fun validWebUrl(value: String): Boolean {
        val uri = runCatching { URI(value.trim()) }.getOrNull() ?: return false
        val scheme = uri.scheme?.lowercase()
        return (scheme == "http" || scheme == "https") &&
            !uri.host.isNullOrEmpty() &&
            value.toByteArray().size <= MAXIMUM_URL_BYTES
    }

    fun tooManyItems(providerCount: Int): Boolean = providerCount > MAXIMUM_ITEMS

    fun instructionValidationMessage(instruction: String): ShareText? =
        if (instruction.length > MAXIMUM_INSTRUCTION_CHARACTERS) {
            ShareText(R.string.share_instruction_limit)
        } else {
            null
        }

    fun imageCompatibilityMessage(preview: SharePreview, destination: ShareDestination?): ShareText? {
        if (preview.imageCount == 0 || destination == null || destination.supportsImages) return null
        return if (destination.kind == ShareDestination.Kind.CHANNEL) {
            ShareText(R.string.share_channel_images)
        } else {
            ShareText(R.string.share_bot_images, listOf(destination.name))
        }
    }

    fun canSend(
        ready: Boolean,
        preview: SharePreview,
        destination: ShareDestination?,
        instruction: String,
    ): Boolean = ready &&
        destination != null &&
        !preview.isEmpty &&
        imageCompatibilityMessage(preview, destination) == null &&
        instructionValidationMessage(instruction) == null

    fun acceptsShare(connection: Connection, preview: SharePreview): Boolean =
        !connection.isMobileAccount || (preview.attachmentNames.isEmpty() && preview.imageCount == 0)

    fun computers(
        connections: List<Connection>,
        selected: Connection?,
        preview: SharePreview = SharePreview(),
    ): List<ShareComputer> =
        connections.mapNotNull { connection ->
            val current = if (connection.id == selected?.id) selected else connection
            if (!acceptsShare(current, preview)) return@mapNotNull null
            ShareComputer(
                id = current.id,
                name = current.name,
                routeLabel = routeLabel(current),
            )
        }

    fun routeLabel(connection: Connection): ShareText {
        val kind = connection.activeEndpoint?.kind ?: return ShareText(R.string.share_automatic)
        return when (kind) {
            CompanionEndpointKind.HOSTED -> ShareText(R.string.share_https)
            CompanionEndpointKind.TAILNET -> ShareText(R.string.share_tailscale)
            CompanionEndpointKind.LAN, CompanionEndpointKind.BONJOUR -> ShareText(R.string.share_local_network)
        }
    }

    fun destinations(fleet: Fleet, imageCapableInstances: Set<String>): List<ShareDestination> {
        val botById = fleet.bots.associateBy(Bot::id)
        val bots = fleet.bots.filter { it.hidden != true }.map { bot ->
            val task = bot.tasks?.firstOrNull { it.threadId == bot.threadId }?.title
            ShareDestination(
                id = "bot:${bot.id}",
                name = bot.name,
                subtitle = task?.let { ShareText(R.string.share_bot_task, listOf(it)) } ?: ShareText(R.string.share_bot),
                kind = ShareDestination.Kind.BOT,
                latestActivity = bot.messages?.maxOfOrNull { it.at } ?: bot.createdAt,
                supportsImages = bot.forTask(bot.threadId)?.modelSelection?.instanceId?.let(imageCapableInstances::contains) == true,
                destination = MessageDestination.Bot(bot.id, bot.threadId),
            )
        }
        val channels = fleet.groups.map { room ->
            val task = room.tasks?.firstOrNull { it.threadId == room.threadId }?.title
            ShareDestination(
                id = "channel:${room.id}",
                name = room.name,
                subtitle = task?.let { ShareText(R.string.share_channel_task, listOf(it)) } ?: ShareText(R.string.share_channel),
                kind = ShareDestination.Kind.CHANNEL,
                latestActivity = room.messages?.maxOfOrNull { it.at } ?: room.createdAt,
                supportsImages = roomSupportsImages(room, botById, imageCapableInstances),
                destination = MessageDestination.Room(room.id, room.threadId),
            )
        }
        return (bots + channels).sortedWith(
            compareByDescending<ShareDestination> { it.latestActivity }.thenBy { it.name.lowercase() },
        )
    }

    private fun roomSupportsImages(
        room: Room,
        botById: Map<String, Bot>,
        imageCapableInstances: Set<String>,
    ): Boolean = room.memberIds.isNotEmpty() && room.memberIds.all { id ->
        val instance = botById[id]?.modelSelection?.instanceId ?: return@all false
        instance in imageCapableInstances
    }

    fun rememberedSelection(destinations: List<ShareDestination>, rememberedId: String?): String? =
        rememberedId?.takeIf { id -> destinations.any { it.id == id } }
            ?: destinations.firstOrNull()?.id

    fun shouldPreservePreparedDelivery(error: Throwable, alreadyUnconfirmed: Boolean = false): Boolean {
        if (alreadyUnconfirmed) return true
        val api = generateSequence(error) { it.cause }.filterIsInstance<APIError>().firstOrNull()
            ?: return true
        return when (api) {
            is APIError.Transport -> true
            is APIError.Status -> api.code == 408 || api.code == 429 || api.code >= 500
            APIError.BadUrl -> false
        }
    }

    fun isImageSupportUnavailable(error: Throwable): Boolean {
        val api = generateSequence(error) { it.cause }.filterIsInstance<APIError.Status>().firstOrNull()
        return api?.code == 404
    }

    fun destinationKey(connectionId: String): String = "share.last-destination.$connectionId"

    fun friendlyMessage(error: Throwable, computerName: String?, deliveryPending: Boolean = false): ShareText {
        if (error is ShareLoadException) return error.notice
        val api = generateSequence(error) { it.cause }.filterIsInstance<APIError>().firstOrNull()
        if (api?.isUnauthorized == true) return pairingExpired()
        if (api is APIError.Transport) {
            when (api.detail) {
                "Unlock this phone, then try sharing again." -> return ShareText(R.string.share_unlock)
                "This saved connection is no longer available on this phone. Remove it and pair again." ->
                    return ShareText(R.string.share_unavailable)
            }
        }
        if (deliveryPending) return ShareText(R.string.share_unconfirmed)
        if (api != null && isAmbiguousTransport(api)) {
            return if (computerName == null) ShareText(R.string.share_offline_unknown)
            else ShareText(R.string.share_offline, listOf(computerName))
        }
        return generic()
    }

    private fun isAmbiguousTransport(error: APIError): Boolean = when (error) {
        is APIError.Transport -> true
        is APIError.Status -> ConnectionAdvice.shouldRetryPairingOnAnotherRoute(error)
        APIError.BadUrl -> false
    }

    fun notPaired() = ShareText(R.string.share_not_paired)
    fun noDestinations() = ShareText(R.string.share_no_destinations)
    fun imageSupportUnavailable() = ShareText(R.string.share_image_update)
    fun nothingSupported() = ShareText(R.string.share_empty)
    fun tooManyItems() = ShareText(R.string.share_too_many, listOf(MAXIMUM_ITEMS))
    fun tooMuchText() = ShareText(R.string.share_too_much_text)
    fun tooLarge(name: String, limitMb: Int) = ShareText(R.string.share_file_limit, listOf(name, limitMb))
    fun totalLimit() = ShareText(R.string.share_total_limit, listOf(MAXIMUM_TOTAL_ATTACHMENT_BYTES / (1_024 * 1_024)))
    fun unsupportedDocument(name: String) = ShareText(R.string.share_unsupported, listOf(name))
    fun unreadable(name: String) = ShareText(R.string.share_unreadable, listOf(name))
    fun sendTimedOut(deliveryPending: Boolean) =
        ShareText(if (deliveryPending) R.string.share_unconfirmed else R.string.share_upload_timeout)
    fun generic() = ShareText(R.string.share_generic)
    fun pairingExpired() = ShareText(R.string.share_expired)
    fun ignoredCaption(count: Int) = ShareText(R.string.share_ignored_count, listOf(count))

    fun previewCounts(preview: SharePreview): List<ShareText> = buildList {
        if (preview.linkCount > 0) add(ShareText(R.string.share_link_count, listOf(preview.linkCount)))
        if (preview.textCount > 0) add(ShareText(R.string.share_text_count, listOf(preview.textCount)))
    }
}

class ShareLoadException(val notice: ShareText) : Exception()
