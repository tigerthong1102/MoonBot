// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.lifecycle.ViewModel
import com.openmausbot.companion.core.PendingMessageAttachment
import com.openmausbot.companion.core.DraftProvenance
import com.openmausbot.companion.core.MobileChatSharing
import com.openmausbot.companion.core.ModelSelection
import com.openmausbot.companion.core.VolatileDraft

internal data class VoiceDestination(
    val chat: String, val thread: String, val connection: String?, val cleared: Long?,
    val model: ModelSelection?, val files: List<String>, val revision: Long,
    val clientEpoch: Long, val sharing: MobileChatSharing.Choice?,
)

internal class VoiceReview(val destination: VoiceDestination, val epoch: Long, val recipient: String?) {
    val samples = mutableStateOf<ByteArray?>(null)
    val caption = mutableStateOf<String?>(null)
}

/** Retain volatile attachments across Activity recreation only within one pairing. */
class PairedChatDrafts : ViewModel() {
    private data class Owner(val generation: Int, val connection: String?, val epoch: Long)

    private var owner: Owner? = null
    private var revisions = emptyMap<String, Long>()
    var holder = ChatDraftHolder()
        private set

    fun bind(generation: Int, connection: String?, epoch: Long, cleared: Map<String, Long>) {
        val active = Owner(generation, connection, epoch)
        if (owner != active) {
            holder = ChatDraftHolder()
            owner = active
        } else if (revisions != cleared) {
            for (thread in revisions.keys + cleared.keys) {
                if (revisions[thread] != cleared[thread]) holder.clear(thread)
            }
        }
        revisions = cleared
    }

    fun leave() {
        owner = null
        holder = ChatDraftHolder()
        revisions = emptyMap()
    }

    override fun onCleared() = leave()
}

class ChatDraftHolder {
    class Attachments {
        // Only a finished clip can survive recreation. Never retain a recorder or a permission request.
        private var preview: VoiceReview? = null

        internal fun retain(review: VoiceReview) {
            require(review.samples.value != null)
            preview = review
        }

        internal fun resume(destination: VoiceDestination): VoiceReview? {
            if (preview?.destination != destination) preview = null
            return preview
        }

        internal fun discard(review: VoiceReview) {
            if (preview === review) preview = null
        }

        internal val reviewing get() = preview != null
        val items = mutableStateListOf<PendingMessageAttachment>()
        val preparing = mutableStateOf(false)
        val sending = mutableStateOf(false)
        val error = mutableStateOf<String?>(null)
    }

    private val owners = mutableMapOf<String, MutableSet<String>>()
    private val attachments = mutableMapOf<String, Attachments>()
    private val composers = mutableMapOf<String, ChatComposerDraft>()

    fun composer(conversationId: String, initialSaveable: String = ""): ChatComposerDraft =
        composers.getOrPut(conversationId) { ChatComposerDraft(conversationId, this, initialSaveable) }

    fun register(ownerId: String, conversationId: String) {
        owners.getOrPut(ownerId) { mutableSetOf() }.add(conversationId)
    }

    fun attachments(conversationId: String): Attachments =
        attachments.getOrPut(conversationId) { Attachments() }

    fun clearOwner(ownerId: String) {
        owners.remove(ownerId)?.forEach(::clear)
    }

    data class Entry(
        val text: String,
        val typedSnapshot: String,
        val contaminated: Boolean,
    ) {
        val volatile: VolatileDraft
            get() = VolatileDraft(text = text, contaminated = contaminated)

        val provenance: DraftProvenance
            get() = DraftProvenance(typedSnapshot = typedSnapshot, contaminated = contaminated)
    }

    private val entries = mutableMapOf<String, Entry>()

    internal fun hasUnsentContent(): Boolean =
        composers.values.any { it.text.isNotEmpty() } || entries.values.any { it.text.isNotEmpty() } ||
            attachments.values.any { it.reviewing || it.items.isNotEmpty() || it.preparing.value || it.sending.value }

    fun get(chatId: String): Entry? = entries[chatId]

    fun put(chatId: String, text: String, provenance: DraftProvenance) {
        if (text.isEmpty() && provenance.typedSnapshot.isEmpty() && !provenance.contaminated) {
            entries.remove(chatId)
            return
        }
        entries[chatId] = Entry(
            text = text,
            typedSnapshot = provenance.typedSnapshot,
            contaminated = provenance.contaminated,
        )
    }

    fun clear(chatId: String) {
        entries.remove(chatId)
        attachments.remove(chatId)
        composers.remove(chatId)
    }
}
