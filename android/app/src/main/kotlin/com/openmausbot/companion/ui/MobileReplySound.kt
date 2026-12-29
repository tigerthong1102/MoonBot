package com.openmausbot.companion.ui

import android.app.NotificationManager
import android.content.Context
import android.media.AudioManager
import android.media.Ringtone
import android.media.RingtoneManager
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.notifications.NotificationMapping

@Composable
internal fun MobileReplySound() {
    val environment = LocalCompanion.current
    val session = environment.session
    val enabled by environment.chatPreferences.messageSound.collectAsState()
    if (!enabled) return
    val owner = LocalLifecycleOwner.current.lifecycle
    val context = LocalContext.current.applicationContext
    LaunchedEffect(owner, session) {
        owner.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            val since = System.currentTimeMillis()
            var tone: Ringtone? = null
            try {
                session.mobileReplies.collect { signal ->
                    if (!signal.arrivedSince(since) || !environment.chatPreferences.messageSound.value ||
                        session.clientEpoch.value != signal.epoch || session.workspaceLiveEpoch.value != signal.greeting ||
                        session.status.value != Session.Status.Live || session.connection.value?.isMobileAccount != true ||
                        owner.currentState != Lifecycle.State.RESUMED) return@collect
                    runCatching {
                        if (tone?.isPlaying != true) tone = replyTone(context)?.also { it.play() }
                    }
                }
            } finally {
                runCatching { tone?.stop() }
            }
        }
    }
}

internal fun soundPermitted(mode: Int, volume: Int, filter: Int) =
    mode == AudioManager.RINGER_MODE_NORMAL && volume > 0 && filter == NotificationManager.INTERRUPTION_FILTER_ALL

private fun replyTone(context: Context): Ringtone? {
    val audio = context.getSystemService(AudioManager::class.java) ?: return null
    val manager = context.getSystemService(NotificationManager::class.java) ?: return null
    if (!manager.areNotificationsEnabled() || !soundPermitted(audio.ringerMode,
        audio.getStreamVolume(AudioManager.STREAM_NOTIFICATION), manager.currentInterruptionFilter)) return null
    val channel = manager.getNotificationChannel(NotificationMapping.CHANNEL_DONE) ?: return null
    if (channel.importance < NotificationManager.IMPORTANCE_DEFAULT) return null
    val uri = channel.sound ?: return null
    return RingtoneManager.getRingtone(context, uri)
}
