package com.openmausbot.companion.ui

import android.os.SystemClock
import android.view.ViewTreeObserver
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.openmausbot.companion.R
import com.openmausbot.companion.audio.AudioFocusGate
import com.openmausbot.companion.audio.MediaPlayerPreviewEngine
import com.openmausbot.companion.audio.VoicePreviewController
import com.openmausbot.companion.core.AttachmentPolicyException
import com.openmausbot.companion.core.PendingMessageAttachment
import com.openmausbot.companion.dictation.TinySpeechEngine
import com.openmausbot.companion.dictation.VoiceMessage
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull

@Composable
internal fun VoiceMessageDialog(
    review: VoiceReview,
    onRecorded: () -> Unit,
    connected: Boolean,
    current: () -> Boolean,
    captureCurrent: () -> Boolean,
    dismiss: () -> Unit,
    attach: (PendingMessageAttachment, String) -> Unit,
) {
    Dialog(onDismissRequest = dismiss) {
        val environment = LocalCompanion.current
        val lifecycle = LocalLifecycleOwner.current.lifecycle
        val view = LocalView.current
        val context = view.context.applicationContext
        val owner by rememberUpdatedState(current)
        val captureOwner by rememberUpdatedState(captureCurrent)
        val scope = rememberCoroutineScope()
        fun focused() = scope.isActive && view.isShown && view.hasWindowFocus()
        fun ready() = focused() && owner()
        fun canCapture() = focused() && captureOwner()
        val finish = remember { AtomicBoolean() }
        val player = remember { VoicePreviewController({ MediaPlayerPreviewEngine() }, AudioFocusGate(context)) }
        val playing by player.playing.collectAsState()
        var capture by remember { mutableStateOf<Job?>(null) }
        var permission by remember { mutableStateOf(review.samples.value == null) }
        var recording by remember { mutableStateOf(false) }
        var preparing by remember { mutableStateOf(false) }
        var captionTask by remember { mutableStateOf<Job?>(null) }
        var seconds by remember { mutableStateOf(0) }
        var pcm by review.samples
        var text by review.caption
        var problem by remember { mutableStateOf<Int?>(null) }
        val file = remember(pcm) { pcm?.let(VoiceMessage::attachment) }

        fun close() {
            player.stop()
            capture?.cancel()
            scope.cancel()
            dismiss()
        }

        fun pause() {
            if (pcm == null) return close()
            player.stop()
            captionTask?.cancel()
            preparing = false
        }

        DisposableEffect(view, lifecycle) {
            val focus = ViewTreeObserver.OnWindowFocusChangeListener { focused ->
                if (!focused && !permission) pause()
            }
            val observer = LifecycleEventObserver { _, event ->
                if (event == Lifecycle.Event.ON_STOP || event == Lifecycle.Event.ON_PAUSE && !permission) {
                    pause()
                }
            }
            view.viewTreeObserver.addOnWindowFocusChangeListener(focus)
            lifecycle.addObserver(observer)
            onDispose {
                lifecycle.removeObserver(observer)
                if (view.viewTreeObserver.isAlive) view.viewTreeObserver.removeOnWindowFocusChangeListener(focus)
                player.stop()
            }
        }
        LaunchedEffect(player) {
            player.playbackErrors.collect { problem = R.string.ui_preview_file_failure }
        }
        LaunchedEffect(connected) {
            if (!connected && pcm != null) {
                captionTask?.cancel()
                preparing = false
            }
        }
        LaunchedEffect(recording) {
            if (!recording) return@LaunchedEffect
            val start = SystemClock.elapsedRealtime()
            while (canCapture() && environment.permissions.recordAudioGranted()) {
                seconds = ((SystemClock.elapsedRealtime() - start) / 1000).toInt().coerceAtMost(60)
                delay(100)
            }
            if (pcm == null) close()
        }
        LaunchedEffect(view) {
            val saved = pcm
            if (saved != null) {
                seconds = (saved.size + VoiceMessage.BYTES_PER_SECOND - 1) / VoiceMessage.BYTES_PER_SECOND
                return@LaunchedEffect
            }
            capture = coroutineContext.job
            suspend fun awaitFocus() = withTimeoutOrNull(3000) {
                while (!view.hasWindowFocus() || lifecycle.currentState != Lifecycle.State.RESUMED) delay(50)
                canCapture()
            } == true
            try {
                if (!awaitFocus() || !environment.dictation.reserveVoiceNote(coroutineContext.job)) {
                    dismiss()
                    return@LaunchedEffect
                }
                val granted = suspendCancellableCoroutine<Boolean> { reply ->
                    environment.mic.ensure { if (reply.isActive) reply.resume(it) }
                }
                if (!awaitFocus()) {
                    dismiss()
                    return@LaunchedEffect
                }
                permission = false
                if (!granted || !environment.permissions.recordAudioGranted()) {
                    problem = R.string.ui_voice_mic_access
                    return@LaunchedEffect
                }
                environment.voiceNotes.pause()
                environment.voicePreview.stop()
                val audio = VoiceMessage.record(context, finish) {
                    if (!canCapture()) throw CancellationException()
                    recording = true
                }
                ensureActive()
                if (canCapture() && environment.permissions.recordAudioGranted()) {
                    seconds = (audio.size + VoiceMessage.BYTES_PER_SECOND - 1) / VoiceMessage.BYTES_PER_SECOND
                    pcm = audio
                    onRecorded()
                } else dismiss()
            } catch (e: CancellationException) {
                dismiss()
                throw e
            } catch (_: SecurityException) {
                problem = R.string.ui_voice_mic_access
            } catch (_: Exception) {
                problem = R.string.ui_voice_start_failed
            } finally {
                capture = null
                permission = false
                recording = false
            }
        }

        Surface(shape = MaterialTheme.shapes.extraLarge) {
            Column(
                Modifier.fillMaxWidth().imePadding().verticalScroll(rememberScrollState()).padding(21.dp),
                verticalArrangement = Arrangement.spacedBy(13.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(stringResource(R.string.ui_voice) + " · WAV", fontSize = CompanionType.title)
                val time = "${seconds / 60}:" + (seconds % 60).toString().padStart(2, '0')
                if (capture != null && !recording || preparing) CircularProgressIndicator()
                if (recording) {
                    Text("●  $time / 1:00", color = MaterialTheme.colorScheme.error, fontSize = CompanionType.title)
                    Button(onClick = { finish.set(true) }, modifier = Modifier.heightIn(min = 48.dp)) {
                        Text(stringResource(R.string.ui_done))
                    }
                }
                if (file != null) {
                    if (!connected) Text(stringResource(R.string.ui_connecting))
                    TextButton(onClick = {
                        if (playing) player.stop()
                        else if (focused() && player.play(file.data) != null) problem = R.string.ui_preview_file_failure
                    }, modifier = Modifier.heightIn(min = 48.dp)) {
                        Text(stringResource(if (playing) R.string.ui_done else R.string.ui_play_voice) + " · $time")
                    }
                    if (text != null) {
                        OutlinedTextField(
                            value = text.orEmpty(), onValueChange = { text = it }, maxLines = 5,
                            label = { Text(stringResource(R.string.twin_import_transcript)) },
                        )
                    } else if (connected && TinySpeechEngine.enabled(context) && !preparing) {
                        TextButton(onClick = {
                            val original = pcm ?: return@TextButton
                            if (!ready() || preparing) return@TextButton
                            preparing = true
                            problem = null
                            captionTask = scope.launch {
                                val words = TinySpeechEngine.caption(context, original, environment.dictation.deviceLanguage())
                                ensureActive()
                                preparing = false
                                if (!ready() || original !== pcm) return@launch
                                if (words.isNullOrBlank()) problem = R.string.ui_voice_transcribe_failed
                                else text = words
                            }
                        }, modifier = Modifier.heightIn(min = 48.dp)) {
                            Text(stringResource(R.string.twin_import_transcript) + " · TinyASR")
                        }
                    }
                }
                problem?.let { Text(stringResource(it), color = MaterialTheme.colorScheme.error) }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) {
                    TextButton(onClick = ::close, modifier = Modifier.heightIn(min = 48.dp)) {
                        Text(stringResource(R.string.ui_cancel))
                    }
                    if (file != null) Button(onClick = {
                        if (!ready() || preparing) return@Button
                        try {
                            attach(file, text.orEmpty())
                        } catch (_: AttachmentPolicyException) {
                            problem = R.string.ui_attach_failure
                        }
                    }, enabled = connected && !preparing, modifier = Modifier.heightIn(min = 48.dp)) {
                        Text(stringResource(R.string.ui_add))
                    }
                }
            }
        }
    }
}
