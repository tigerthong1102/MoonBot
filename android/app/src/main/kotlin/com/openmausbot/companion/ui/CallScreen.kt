// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.openmausbot.companion.R
import com.openmausbot.companion.audio.CallSpeaker
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.Chat
import com.openmausbot.companion.core.Message
import com.openmausbot.companion.core.MobileChatSharing
import com.openmausbot.companion.core.Session
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

internal class CallLifetime(
    private val lifecycle: Lifecycle,
    private val dismiss: () -> Unit,
    private val stop: () -> Unit,
) : LifecycleEventObserver {
    private var finished = false
    val active: Boolean get() = !finished && lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)

    override fun onStateChanged(source: LifecycleOwner, event: Lifecycle.Event) {
        if (!finished && (event == Lifecycle.Event.ON_STOP || event == Lifecycle.Event.ON_DESTROY)) {
            finish()
            dismiss()
        }
    }

    fun finish() {
        if (finished) return
        finished = true
        stop()
    }
}

@Composable
internal fun CallScreen(bot: Bot, approval: MobileChatSharing.Choice, originEpoch: Long, onDismiss: () -> Unit) {
    val environment = LocalCompanion.current
    val session = environment.session
    val microphone = environment.dictation
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val speaker = remember { CallSpeaker(context) }
    val state by session.state.collectAsState()
    val connection by session.connection.collectAsState()
    val sharing by session.mobileSharing.choice.collectAsState()
    val status by session.status.collectAsState()
    val epoch by session.clientEpoch.collectAsState()
    fun authorized(id: String?, clientEpoch: Long, live: Session.Status, choice: MobileChatSharing.Choice?) =
        id == approval.connectionId && clientEpoch == originEpoch && live == Session.Status.Live &&
            choice === approval && approval.allowed
    val current = CallRules.botForCall(state, bot)
    if (current == null || !authorized(connection?.id, epoch, status, sharing)) {
        LaunchedEffect(Unit) {
            microphone.stop()
            speaker.stop()
            onDismiss()
        }
        return
    }
    val messages = remember(state, current.threadId) { state.visibleTranscript(current.threadId) }
    val transcript by microphone.transcript.collectAsState()
    val microphoneError by microphone.error.collectAsState()
    val speaking by speaker.isSpeaking.collectAsState()

    var phase by remember { mutableStateOf(CallPhase.LISTENING) }
    var note by remember { mutableStateOf<String?>(null) }
    val spokenIds = remember { mutableSetOf<String>() }
    val announcedRequests = remember { mutableSetOf<String>() }
    var started by remember { mutableStateOf(false) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val dismiss by rememberUpdatedState(onDismiss)
    val lifetime = remember(lifecycle) {
        CallLifetime(lifecycle, { dismiss() }) {
            microphone.stop()
            speaker.stop()
        }
    }
    var sayGeneration by remember { mutableStateOf(0) }

    fun activeCallBot(): Bot? = if (lifetime.active && authorized(
            session.connection.value?.id, session.clientEpoch.value, session.status.value, session.mobileSharing.choice.value,
        )) CallRules.botForCall(session.state.value, bot) else null

    fun listen() {
        if (activeCallBot() == null) return
        phase = CallPhase.LISTENING
        note = null
        microphone.listenForTurn(CallRules.ENDPOINT_GAP_MILLIS) { heard ->
            if (activeCallBot() == null) return@listenForTurn
            val said = heard.trim()
            if (said.isEmpty()) {
                listen()
            } else {
                phase = CallPhase.SENDING
                scope.launch {
                    val destination = activeCallBot() ?: return@launch
                    val sent = session.send(
                        said, emptyList(), Chat.BotChat(destination), originConnectionId = approval.connectionId,
                        composerApproval = approval,
                    )
                    if (!sent && phase == CallPhase.SENDING) {
                        val live = activeCallBot()
                        when (CallRules.failedSendAction(live != null, live?.busy == true, speaker.isSpeaking.value)) {
                            CallAction.Listen -> listen()
                            CallAction.StopListeningAndWork -> { microphone.stop(); phase = CallPhase.WORKING }
                            else -> Unit
                        }
                    }
                }
            }
        }
    }

    suspend fun say(text: String): CallSpeechResult {
        if (activeCallBot() == null) return CallSpeechResult.OBSOLETE
        sayGeneration += 1
        val mine = sayGeneration
        fun isCurrent() = sayGeneration == mine && activeCallBot() != null
        phase = CallPhase.SPEAKING
        microphone.stop()
        return try {
            val prepared = session.prepareSpeech(text, current.voice)
            if (!isCurrent()) return CallSpeechResult.OBSOLETE
            if (!prepared.ready) {
                note = CallRules.noVoiceNote(current.name)
                return CallSpeechResult.CURRENT
            }
            val clips = ArrayList<ByteArray>(prepared.utterances.size)
            for (utterance in prepared.utterances) {
                if (sayGeneration != mine || activeCallBot() == null) return CallSpeechResult.OBSOLETE
                clips += session.speak(utterance, current.voice)
            }
            if (sayGeneration != mine || activeCallBot() == null) return CallSpeechResult.OBSOLETE
            CallRules.playSpeech(::isCurrent) { speaker.speak(clips) }
        } catch (error: CancellationException) {
            throw error
        } catch (error: Throwable) {
            if (!isCurrent()) return CallSpeechResult.OBSOLETE
            note = error.message ?: "Couldn't speak that."
            CallSpeechResult.CURRENT
        }
    }

    fun finishSpeech(result: CallSpeechResult) {
        if (phase != CallPhase.SPEAKING) return
        val active = activeCallBot() ?: return
        when (CallRules.speechFinishedAction(result, active.busy == true)) {
            CallAction.Listen -> listen()
            CallAction.StopListeningAndWork -> { microphone.stop(); phase = CallPhase.WORKING }
            else -> Unit
        }
    }

    fun sayThenListen(text: String) {
        scope.launch { finishSpeech(say(text)) }
    }

    LaunchedEffect(Unit) {
        if (started) return@LaunchedEffect
        started = true
        spokenIds += messages.map { it.id }
        if (current.busy == true) phase = CallPhase.WORKING else listen()
    }

    LaunchedEffect(messages, current.busy, speaking) {
        if (!started) return@LaunchedEffect
        val fresh = messages.filter { it.id !in spokenIds }
        spokenIds += fresh.map { it.id }
        val pendingCard = messages.lastOrNull { it.card?.isPending == true }
        when (val action = CallRules.react(
            name = current.name,
            fresh = fresh,
            pendingCard = pendingCard,
            announced = announcedRequests,
            phase = phase,
            busy = current.busy == true,
            speakerSpeaking = speaking,
        )) {
            is CallAction.Announce -> {
                pendingCard?.card?.requestId?.let { announcedRequests += it }
                sayThenListen(action.text)
            }
            is CallAction.SayReply -> sayThenListen(action.text)
            is CallAction.SayChip -> scope.launch { finishSpeech(say(action.text)) }
            CallAction.StopListeningAndWork -> {
                microphone.stop()
                phase = CallPhase.WORKING
            }
            CallAction.Listen -> listen()
            CallAction.None -> Unit
        }
    }

    LaunchedEffect(microphoneError) { microphoneError?.let { note = it } }

    fun hangUp() {
        lifetime.finish()
        sayGeneration += 1
        onDismiss()
    }

    fun interrupt() {
        if (phase != CallPhase.SPEAKING) return
        sayGeneration += 1
        speaker.stop()
        listen()
    }

    DisposableEffect(lifetime) {
        lifecycle.addObserver(lifetime)
        onDispose {
            lifecycle.removeObserver(lifetime)
            lifetime.finish()
        }
    }

    Dialog(
        onDismissRequest = ::hangUp,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        BackHandler { hangUp() }
        val tint = Color(MausPalette.argb(current.color))
        val pulse = rememberInfiniteTransition(label = "speaking")
        val breathe by pulse.animateFloat(
            initialValue = 1f,
            targetValue = 1.06f,
            animationSpec = infiniteRepeatable(tween(600), RepeatMode.Reverse),
            label = "breathe",
        )
        val (leftIcon, leftLabel, leftEnabled) = Triple(R.drawable.ic_pan_tool, "Interrupt and speak", phase == CallPhase.SPEAKING)
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(MaterialTheme.colorScheme.surface)
                .background(tint.copy(alpha = 0.18f))
                .systemBarsPadding(),
        ) {
            Column(
                modifier = Modifier.fillMaxSize(),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(24.dp),
            ) {
                Spacer(Modifier.weight(1f))
                BotAvatar(
                    bot = current,
                    size = 160.dp,
                    state = if (phase == CallPhase.SPEAKING) MausState.HAPPY else MausState.forChat(Chat.BotChat(current), messages.lastOrNull()),
                    contentDescription = stringResource(R.string.ui_avatar_96, current.name),
                    modifier = Modifier.graphicsLayer {
                        val scale = if (phase == CallPhase.SPEAKING) breathe else 1f
                        scaleX = scale
                        scaleY = scale
                    },
                )
                Text(text = current.name, fontSize = 28.sp, fontWeight = FontWeight.SemiBold)
                Text(text = CallRules.phaseText(phase, current.name), fontSize = 17.sp, color = secondaryTint)
                if (transcript.isNotEmpty() && phase == CallPhase.LISTENING) {
                    Text(
                        text = transcript,
                        fontSize = 17.sp,
                        textAlign = TextAlign.Center,
                        maxLines = 4,
                        modifier = Modifier.padding(horizontal = 28.dp),
                    )
                }
                note?.let {
                    Text(
                        text = dictationErrorText(it),
                        fontSize = 14.sp,
                        color = MaterialTheme.colorScheme.error,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.padding(horizontal = 28.dp),
                    )
                }
                Spacer(Modifier.weight(1f))
                Row(
                    horizontalArrangement = Arrangement.spacedBy(40.dp),
                    modifier = Modifier.padding(bottom = 36.dp),
                ) {
                    TouchTarget(
                        onClick = ::interrupt,
                        enabled = leftEnabled,
                        size = 68.dp,
                        contentDescription = leftLabel,
                        modifier = Modifier.graphicsLayer { alpha = if (leftEnabled) 1f else 0.35f },
                    ) {
                        Box(
                            modifier = Modifier
                                .size(68.dp)
                                .background(secondaryTint.copy(alpha = 0.18f), CircleShape),
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(
                                painter = painterResource(leftIcon),
                                contentDescription = null,
                                modifier = Modifier.size(26.dp),
                            )
                        }
                    }
                    TouchTarget(onClick = ::hangUp, size = 68.dp, contentDescription = stringResource(R.string.ui_end_call)) {
                        Box(
                            modifier = Modifier
                                .size(68.dp)
                                .background(Color(0xFFD94B52), CircleShape),
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(
                                painter = painterResource(R.drawable.ic_call_end),
                                contentDescription = null,
                                tint = Color.White,
                                modifier = Modifier.size(28.dp),
                            )
                        }
                    }
                }
            }
        }
    }
}
