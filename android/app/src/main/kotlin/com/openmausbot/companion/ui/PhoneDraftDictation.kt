package com.openmausbot.companion.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.delay
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringResource
import com.openmausbot.companion.R
import com.openmausbot.companion.core.Dictation
import com.openmausbot.companion.dictation.SpeechDictation
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.combine

@Composable
internal fun dictationErrorText(message: String): String = when (message) {
    SpeechDictation.MIC_DENIED_MESSAGE -> stringResource(R.string.ui_voice_mic_access)
    SpeechDictation.NO_RECOGNIZER_MESSAGE -> stringResource(R.string.ui_voice_no_recognizer)
    SpeechDictation.START_FAILED_MESSAGE -> stringResource(R.string.ui_voice_start_failed)
    SpeechDictation.TRANSCRIBE_FAILED_MESSAGE -> stringResource(R.string.ui_voice_transcribe_failed)
    else -> message
}

internal class PhoneDraftDictation(
    private val engine: SpeechDictation,
    private val draft: MutableState<String>,
    private val hasPermission: () -> Boolean,
) {
    private val words = MutableStateFlow("")
    private var base: String? by mutableStateOf(null)
    private var current: (() -> Boolean)? = null
    val active: Boolean get() = base != null
    val starting get() = engine.isStarting
    var error by mutableStateOf<String?>(null)
        private set

    internal val owner get() = draft

    fun denied() {
        if (!active) error = SpeechDictation.MIC_DENIED_MESSAGE
    }

    fun start(allowed: () -> Boolean) {
        if (active || !allowed() || !engine.startIsolated(words)) return
        current = allowed
        base = draft.value
        error = null
        update()
    }

    fun finish() {
        if (active) {
            engine.finishIsolated(words)
            update()
        }
    }

    fun cancel() {
        current = null
        base = null
        engine.cancelIsolated(words)
        words.value = ""
    }

    suspend fun observe() {
        combine(words, engine.isStarting, engine.isListening, engine.error) { _, _, _, _ -> Unit }
            .collect { update() }
    }

    fun update() {
        val captured = base ?: return
        if (current?.invoke() != true) return cancel()
        if (!engine.isStarting.value && !hasPermission()) {
            error = SpeechDictation.MIC_DENIED_MESSAGE
            return cancel()
        }
        if (words.value.isNotEmpty()) draft.value = Dictation.draft(captured, words.value)
        if (!engine.ownsCapture(words)) {
            error = engine.error.value
            cancel()
        }
    }
}

internal class PhoneMicPermission {
    private class Request(val owner: MutableState<String>, val text: String)
    private var request by mutableStateOf<Request?>(null)
    var result by mutableStateOf<Boolean?>(null)
        private set
    val waiting get() = request != null

    fun ask(mic: PhoneDraftDictation, controller: MicPermissionController) {
        if (waiting || mic.active) return
        val next = Request(mic.owner, mic.owner.value)
        request = next
        controller.ensure { if (request === next) result = it }
    }

    fun resume(mic: PhoneDraftDictation, hasPermission: () -> Boolean, allowed: () -> Boolean) {
        val pending = request ?: return
        val granted = result ?: return
        cancel()
        if (pending.owner !== mic.owner || pending.text != mic.owner.value || !allowed()) return
        if (granted && hasPermission()) mic.start(allowed) else mic.denied()
    }

    fun cancel() {
        request = null
        result = null
    }
}

@Composable
internal fun rememberPhoneMicPermission(vararg owners: Any?): PhoneMicPermission {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val permission = remember(lifecycle, *owners) { PhoneMicPermission() }
    DisposableEffect(permission) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) permission.cancel()
        }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            permission.cancel()
        }
    }
    LaunchedEffect(permission, permission.result) {
        if (permission.result != null) {
            delay(3000)
            permission.cancel()
        }
    }
    return permission
}
