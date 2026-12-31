package com.openmausbot.companion.ui

import androidx.lifecycle.Lifecycle
import androidx.compose.runtime.saveable.SaverScope
import com.openmausbot.companion.core.AttachmentPolicy
import com.openmausbot.companion.core.PendingMessageAttachment
import com.openmausbot.companion.dictation.DictationAudioFocus
import com.openmausbot.companion.dictation.SpeechDictation
import com.openmausbot.companion.dictation.SpeechEngineFactory
import com.openmausbot.companion.dictation.VoiceMessage
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Base64
import java.util.Locale
import kotlin.coroutines.Continuation
import kotlin.coroutines.resume
import kotlin.coroutines.suspendCoroutine
import org.junit.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield

class VoiceMessageTest {
    @Test
    fun recreationRestoresFinishedReviewWithoutReopeningCaptureOrChangingDestination() {
        val drafts = PairedChatDrafts()
        drafts.bind(1, "mac", 7, emptyMap())
        val target = VoiceDestination("bot", "thread", "mac", null, null, emptyList(), 0, 7, null)
        val files = drafts.holder.attachments("thread")
        val review = VoiceReview(target, 2, "local")
        assertFailsWith<IllegalArgumentException> { files.retain(review) }
        review.samples.value = byteArrayOf(1, 2)
        review.caption.value = "Mở GitHub"
        files.retain(review)
        assertTrue(drafts.holder.hasUnsentContent())
        drafts.bind(1, "mac", 7, emptyMap())
        val recovered = drafts.holder.attachments("thread").resume(target.copy())
        assertTrue(recovered === review)
        assertEquals("Mở GitHub", recovered?.caption?.value)
        assertContentEquals(byteArrayOf(1, 2), recovered?.samples?.value)
        for (other in listOf(target.copy(thread = "elsewhere"), target.copy(connection = "pc"),
            target.copy(revision = 1), target.copy(files = listOf("another")), target.copy(clientEpoch = 8))) {
            files.retain(review)
            assertNull(files.resume(other))
            assertNull(files.resume(target))
        }
        files.retain(review)
        files.discard(VoiceReview(target, 3, "local"))
        assertTrue(files.resume(target) === review)
        files.discard(review)
        assertFalse(drafts.holder.hasUnsentContent())
    }

    @Test
    fun pairedClipSurvivesRotationOnlyForTheSameLiveOwner() {
        val model = PairedChatDrafts()
        model.bind(1, "mac", 7, emptyMap())
        val clip = VoiceMessage.attachment(byteArrayOf(1, 2))
        val draft = model.holder.composer("thread")
        draft.onTypedChange("Typed")
        draft.onDictation("Typed Chào GitHub")
        model.holder.attachments("thread").items.add(clip)
        val saver = ChatComposerDraft.saver("thread", model.holder)
        val saved = requireNotNull(with(saver) { SaverScope { true }.save(draft) })
        assertEquals(listOf("typed:", "Typed"), saved)

        model.bind(1, "mac", 7, emptyMap())
        val restored = ChatComposerDraft.saver("thread", model.holder).restore(saved)
        assertEquals("Typed Chào GitHub", restored?.text)
        assertTrue(model.holder.attachments("thread").items.single() === clip)
        assertTrue(model.holder.attachments("other").items.isEmpty())
        assertFalse(PairedChatDrafts().holder.hasUnsentContent())

        for (change in listOf<() -> Unit>(
            { model.bind(1, "mac", 7, mapOf("thread" to 1L)) },
            { model.bind(1, "pc", 7, mapOf("thread" to 1L)) },
            { model.bind(1, "pc", 8, mapOf("thread" to 1L)) },
            { model.bind(2, "pc", 8, mapOf("thread" to 1L)) },
            { model.leave() },
        )) {
            model.holder.attachments("thread").items.add(clip)
            model.holder.composer("thread").onDictation("private")
            change()
            assertFalse(model.holder.hasUnsentContent())
        }
    }

    @Test
    fun captionsPreserveDraftWhitespace() {
        assertEquals("  Giữ nguyên\nMở GitHub", VoiceMessage.draft("  Giữ nguyên\n", " Mở GitHub "))
        assertEquals("  Bản nháp  ", VoiceMessage.draft("  Bản nháp  ", " "))
        assertEquals("Bản nháp 1", VoiceMessage.draft("Bản nháp", "1"))
        assertEquals("1", VoiceMessage.draft("", "1"))
    }

    @Test
    fun pauseEndsCaptionOnceWithoutSendingLateWords() = runBlocking {
        val sent = mutableListOf<String>()
        val captions = InboxCaption(this, { true }, { _, _ -> kotlinx.coroutines.awaitCancellation() },
            { id, key, value -> sent += "$id/$key/$value" })
        captions.start("A", "vi", encoded)
        yield()
        captions.onLifecycle(Lifecycle.Event.ON_RESUME)
        assertTrue(captions.busy)
        captions.onLifecycle(Lifecycle.Event.ON_PAUSE)
        assertFalse(captions.busy)
        captions.onLifecycle(Lifecycle.Event.ON_STOP)
        yield()
        assertFalse(captions.busy)
        assertEquals(listOf("A/status/unavailable"), sent)
    }

    private val pcm = byteArrayOf(0, 0, -1, 127, 0, -128)
    private val encoded = Base64.getEncoder().encodeToString(pcm)

    @Test
    fun originalPcmBecomesOneBoundedMonoWaveFile() {
        for (sample in listOf(pcm, ByteArray(60 * 32_000))) {
            val file = VoiceMessage.attachment(sample)
            AttachmentPolicy.validate(listOf(file))
            assertEquals(PendingMessageAttachment.Kind.FILE, file.kind)
            assertEquals("audio/wav", file.mime)
            assertTrue(file.name.endsWith(".wav"))
            val wave = ByteBuffer.wrap(file.data).order(ByteOrder.LITTLE_ENDIAN)
            assertEquals("RIFF", String(file.data, 0, 4))
            assertEquals(file.bytes - 8, wave.getInt(4))
            assertEquals("WAVEfmt ", String(file.data, 8, 8))
            assertEquals(16, wave.getInt(16))
            assertEquals(1, wave.getShort(20).toInt())
            assertEquals(1, wave.getShort(22).toInt())
            assertEquals(16_000, wave.getInt(24))
            assertEquals(32_000, wave.getInt(28))
            assertEquals(2, wave.getShort(32).toInt())
            assertEquals(16, wave.getShort(34).toInt())
            assertEquals("data", String(file.data, 36, 4))
            assertEquals(sample.size, wave.getInt(40))
            assertContentEquals(sample, file.data.copyOfRange(44, file.data.size))
        }
        for (size in listOf(0, 1, VoiceMessage.MAX_RECORDING + 2)) {
            assertFailsWith<IllegalArgumentException> { VoiceMessage.attachment(ByteArray(size)) }
        }
    }

    @Test
    fun captionRequiresCompleteSamplesAndCapsDecodedBytes() {
        assertContentEquals(pcm, VoiceMessage.decode(encoded))
        assertEquals(62 * 32_000, VoiceMessage.decode(Base64.getEncoder().encodeToString(ByteArray(62 * 32_000)))?.size)
        for (bad in listOf("", "/w==", "AA?A", "AA\nA", "A".repeat(VoiceMessage.MAX_BASE64), encoded + "AA")) {
            assertNull(VoiceMessage.decode(bad))
        }
    }

    @Test
    fun cancelledCaptionCannotOverwriteReplacementOrHiddenInbox() = runBlocking {
        val callbacks = mutableListOf<Continuation<String?>>()
        val sent = mutableListOf<String>()
        var shown = true
        val captions = InboxCaption(this, { shown }, { data, tag ->
            assertContentEquals(pcm, data)
            assertEquals("vi", tag)
            suspendCoroutine { callbacks += it }
        }, { id, key, value -> sent += "$id/$key/$value" })
        captions.start("A", "vi", encoded)
        yield()
        captions.cancel("wrong")
        captions.start("B", "vi", encoded)
        assertEquals(listOf("B/status/unavailable"), sent)
        captions.cancel("A")
        captions.start("A", "vi", encoded)
        yield()
        callbacks[0].resume("late")
        yield()
        assertTrue(captions.busy)
        callbacks[1].resume("Mở StartupBot")
        yield()
        assertFalse(captions.busy)
        captions.start("C", "vi", encoded)
        yield()
        shown = false
        callbacks[2].resume("hidden")
        yield()
        captions.start("D", "vi", encoded)
        yield()
        assertEquals(3, callbacks.size)
        assertEquals(
            listOf("B/status/unavailable", "A/text/Mở StartupBot", "C/status/unavailable", "D/status/unavailable"),
            sent,
        )
    }

    @Test
    fun invalidOrUnavailableCaptionNeverTriggersSpeechFallback() = runBlocking {
        val sent = mutableListOf<String>()
        var decodes = 0
        val captions = InboxCaption(this, { true }, { _, tag ->
            decodes++
            if (tag == "vi") "" else null
        }, { id, key, value -> sent += "$id/$key/$value" })
        captions.start("A", "vi", "bad")
        captions.start("B", "vi\n", encoded)
        captions.start("C", "vi", encoded)
        yield()
        captions.start("D", "rw", encoded)
        yield()
        assertEquals(2, decodes)
        assertEquals(listOf("A/status/failed", "B/status/failed", "C/status/failed", "D/status/unavailable"), sent)
    }

    @Test
    fun recordingOwnsMicrophoneUntilRecorderHasReleasedIt() {
        var requests = 0
        val dictation = SpeechDictation(
            SpeechEngineFactory { emptyList() }, { false }, { requests++ },
            object : DictationAudioFocus {
                override fun request(onInterrupted: () -> Unit) = true
                override fun abandon() {}
            },
            { listOf("vi") }, { Locale.ENGLISH }, { it() }, { _, _ -> },
        )
        assertEquals("vi", dictation.deviceLanguage())
        val recording = Job()
        assertTrue(dictation.reserveVoiceNote(recording))
        assertFalse(dictation.reserveVoiceNote(Job()))
        dictation.toggle("draft")
        dictation.listenForTurn(250L) { error("unexpected turn") }
        assertFalse(dictation.startIsolated(MutableStateFlow("")))
        assertEquals(0, requests)
        dictation.stop()
        assertTrue(recording.isCancelled)
        assertFalse(dictation.locksComposer())
        dictation.toggle("draft")
        assertEquals(1, requests)
        assertFalse(dictation.reserveVoiceNote(Job()))
        dictation.stop()
        val next = Job()
        assertTrue(dictation.reserveVoiceNote(next))
        next.complete()
        assertFalse(dictation.locksComposer())
    }
}
