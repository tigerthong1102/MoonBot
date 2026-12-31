package com.openmausbot.companion.ui

import androidx.lifecycle.Lifecycle
import com.openmausbot.companion.dictation.VoiceMessage
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

internal class InboxCaption(
    private val scope: CoroutineScope,
    private val active: () -> Boolean,
    private val caption: suspend (ByteArray, String) -> String?,
    private val send: (String, String, String) -> Unit,
) {
    private var owner: String? = null
    private var pending: Job? = null
    val busy get() = owner != null

    fun start(id: String, language: String, encoded: String) {
        if (owner == id) return
        if (!active()) return send(id, "status", "unavailable")
        if (busy) return send(id, "status", "unavailable")
        if (!language.matches(Regex("[a-zA-Z0-9_-]{0,64}"))) return send(id, "status", "failed")
        val pcm = VoiceMessage.decode(encoded) ?: return send(id, "status", "failed")
        owner = id
        val job = scope.launch(start = CoroutineStart.LAZY) {
            val text = try { caption(pcm, language) } catch (_: Exception) {
                currentCoroutineContext().ensureActive()
                null
            }
            currentCoroutineContext().ensureActive()
            if (owner != id) return@launch
            owner = null
            pending = null
            if (!active()) return@launch send(id, "status", "unavailable")
            when {
                text == null -> send(id, "status", "unavailable")
                text.isBlank() -> send(id, "status", "failed")
                else -> send(id, "text", text)
            }
        }
        pending = job
        job.start()
    }

    fun onLifecycle(event: Lifecycle.Event) {
        if (event != Lifecycle.Event.ON_PAUSE && event != Lifecycle.Event.ON_STOP) return
        val id = owner ?: return
        cancel(id)
        send(id, "status", "unavailable")
    }

    fun cancel(id: String? = owner) {
        if (id != owner) return
        owner = null
        pending?.cancel()
        pending = null
    }
}
