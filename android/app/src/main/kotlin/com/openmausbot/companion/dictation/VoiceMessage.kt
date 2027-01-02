package com.openmausbot.companion.dictation

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.SystemClock
import com.openmausbot.companion.core.PendingMessageAttachment
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Base64
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.job
import kotlinx.coroutines.withContext

internal object VoiceMessage {
    const val RATE = 16_000
    const val BYTES_PER_SECOND = RATE * 2
    const val MAX_RECORDING = 60 * BYTES_PER_SECOND
    const val MAX_CAPTION = 62 * BYTES_PER_SECOND
    const val MAX_BASE64 = ((MAX_CAPTION + 2) / 3) * 4

    fun draft(original: String, caption: String): String {
        val words = caption.trim()
        if (words.isEmpty()) return original
        return original + (if (original.lastOrNull()?.isWhitespace() == false) " " else "") + words
    }

    fun decode(encoded: String): ByteArray? {
        if (encoded.length !in 4..MAX_BASE64 || encoded.length % 4 != 0) return null
        val data = try { Base64.getDecoder().decode(encoded) } catch (_: IllegalArgumentException) { return null }
        return data.takeIf { it.size in 2..MAX_CAPTION && it.size % 2 == 0 }
    }

    fun attachment(pcm: ByteArray): PendingMessageAttachment {
        require(pcm.size in 2..MAX_RECORDING && pcm.size % 2 == 0)
        val wav = ByteBuffer.allocate(44 + pcm.size).order(ByteOrder.LITTLE_ENDIAN)
            .put("RIFF".toByteArray()).putInt(36 + pcm.size).put("WAVEfmt ".toByteArray())
            .putInt(16).putShort(1).putShort(1).putInt(RATE).putInt(BYTES_PER_SECOND)
            .putShort(2).putShort(16).put("data".toByteArray()).putInt(pcm.size).put(pcm)
        return PendingMessageAttachment(
            data = wav.array(), name = "Voice-${System.currentTimeMillis()}.wav",
            mime = "audio/wav", kind = PendingMessageAttachment.Kind.FILE,
        )
    }

    @SuppressLint("MissingPermission")
    suspend fun record(context: Context, finish: AtomicBoolean, onReady: () -> Unit): ByteArray {
        val focus = DictationAudioFocusGate(context.applicationContext)
        val recording = currentCoroutineContext().job
        try {
            check(focus.request { recording.cancel() })
            return withContext(Dispatchers.IO) {
                val channel = AudioFormat.CHANNEL_IN_MONO
                val encoding = AudioFormat.ENCODING_PCM_16BIT
                val size = AudioRecord.getMinBufferSize(RATE, channel, encoding)
                check(size > 0)
                val data = ByteArray(MAX_RECORDING)
                val mic = AudioRecord(MediaRecorder.AudioSource.MIC, RATE, channel, encoding, maxOf(size, 16384))
                try {
                    ensureActive()
                    mic.startRecording()
                    check(mic.recordingState == AudioRecord.RECORDSTATE_RECORDING)
                    val end = SystemClock.elapsedRealtime() + 60_000
                    withContext(Dispatchers.Main.immediate) { onReady() }
                    var offset = 0
                    while (!finish.get() && offset < data.size && SystemClock.elapsedRealtime() < end) {
                        ensureActive()
                        val count = mic.read(data, offset, minOf(4096, data.size - offset), AudioRecord.READ_NON_BLOCKING)
                        check(count >= 0 && count % 2 == 0)
                        if (count == 0) delay(12) else offset += count
                    }
                    check(offset > 0)
                    data.copyOf(offset)
                } finally {
                    runCatching { mic.stop() }
                    mic.release()
                }
            }
        } finally {
            focus.abandon()
        }
    }
}
