package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import com.openmausbot.companion.R
import com.openmausbot.companion.storage.ChatPreferences

@Composable
internal fun MessageAlertSettings(preferences: ChatPreferences, onSoundChanged: () -> Unit) {
    val dot by preferences.messageDot.collectAsState()
    val sound by preferences.messageSound.collectAsState()
    MessageAlertSwitch(stringResource(R.string.startupbot_message_dot), dot, preferences::setMessageDot)
    MessageAlertSwitch(stringResource(R.string.startupbot_message_sound), sound) {
        preferences.setMessageSound(it)
        onSoundChanged()
    }
}

@Composable
private fun MessageAlertSwitch(label: String, enabled: Boolean, change: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = MIN_TOUCH_TARGET).toggleable(enabled, role = Role.Switch, onValueChange = change),
        verticalAlignment = Alignment.CenterVertically) {
        Text(label, Modifier.weight(1f))
        Switch(checked = enabled, onCheckedChange = null)
    }
}
