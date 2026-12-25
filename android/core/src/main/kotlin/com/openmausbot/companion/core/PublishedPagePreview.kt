package com.openmausbot.companion.core

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.buildClassSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.*

/** A paired receipt, not a publishing credential. Private links never enter the retained model. */
@Serializable(with = PublishedPagePreviewCodec::class)
@ConsistentCopyVisibility
data class PublishedPagePreview internal constructor(
    val state: State,
    val title: String,
    val ownerOnly: Boolean,
    val publicUrl: String?,
) {
    enum class State { LIVE, UNCERTAIN, UNPUBLISHED, LIMIT, UNAVAILABLE }
}

object PublishedPagePreviewCodec : KSerializer<PublishedPagePreview> {
    override val descriptor = buildClassSerialDescriptor("PublishedPagePreview")
    private val pageId = Regex("[a-z0-9]{20,63}")

    override fun deserialize(decoder: Decoder): PublishedPagePreview {
        val fields = (decoder as JsonDecoder).decodeJsonElement() as? JsonObject
        fun text(name: String) = (fields?.get(name) as? JsonPrimitive)?.takeIf { it.isString }?.content
        val title = text("title").orEmpty().trim().take(256).takeUnless {
            it.contains("://") || containsOwnerPageAddress(it)
        }.orEmpty()
        val visibility = if (fields?.containsKey("visibility") == true) text("visibility") else "public"
        val ownerOnly = visibility == "owner"
        val uncertain = if (fields?.containsKey("uncertain") == true) {
            (fields["uncertain"] as? JsonPrimitive)?.takeUnless { it.isString }?.booleanOrNull
        } else false
        var url: String? = null
        val state = when (text("state")) {
            "unpublished" -> PublishedPagePreview.State.UNPUBLISHED
            "limit" -> PublishedPagePreview.State.LIMIT
            "live" -> when {
                uncertain == true -> PublishedPagePreview.State.UNCERTAIN
                uncertain == false && ownerOnly -> PublishedPagePreview.State.LIVE
                uncertain == false && visibility == "public" -> {
                    val id = text("pageId")
                    if (id != null && pageId.matches(id)) {
                        val origin = "https://$id.mausbot.page"
                        val candidate = text("url")
                        if (candidate == origin || candidate == "$origin/") url = "$origin/"
                    }
                    if (url == null) PublishedPagePreview.State.UNAVAILABLE else PublishedPagePreview.State.LIVE
                }
                else -> PublishedPagePreview.State.UNAVAILABLE
            }
            else -> PublishedPagePreview.State.UNAVAILABLE
        }
        return PublishedPagePreview(state, title, ownerOnly, url)
    }

    override fun serialize(encoder: Encoder, value: PublishedPagePreview) {
        (encoder as JsonEncoder).encodeJsonElement(buildJsonObject {
            put("state", if (value.state == PublishedPagePreview.State.UNCERTAIN) "live" else value.state.name.lowercase())
            put("title", value.title)
            if (value.ownerOnly) put("visibility", "owner")
            if (value.state == PublishedPagePreview.State.UNCERTAIN) put("uncertain", true)
            value.publicUrl?.let { url ->
                put("pageId", url.removePrefix("https://").substringBefore('.'))
                put("url", url)
            }
        })
    }
}

/** A saved pairing alone never authorizes a link. Call when rendering *and* at the moment of the tap. */
fun Session.livePublishedPageUrl(receipt: PublishedPagePreview, threadId: String, messageId: String, connectionId: String?, epoch: Long, streamEpoch: Long): String? {
    val active = connection.value ?: return null
    if (!hasActivePairedReadSession || active.isMobileAccount || active.id != connectionId || clientEpoch.value != epoch || pairedReadStreamEpoch.value != streamEpoch) return null
    val current = state.value.messages[threadId]?.firstOrNull { it.id == messageId } ?: return null
    return receipt.publicUrl.takeIf { current.role == Message.Role.BOT && current.publishedPage == receipt }
}

/** Older harnesses have only a raw snippet. Preserve ordinary search on those versions. */
fun SearchHit.displayedPublishedPageSnippet(knownMessage: Message?): String {
    if (knownMessage != null && knownMessage.id == messageId) knownMessage.publishedPage?.let { return it.title }
    return if (containsOwnerPageAddress(snippet)) "" else snippet
}


private fun containsOwnerPageAddress(text: String): Boolean = listOf("/api/published-pages/", "/api/owner-page-files/", "omb_page_code=").any {
    text.contains(it, ignoreCase = true)
}
