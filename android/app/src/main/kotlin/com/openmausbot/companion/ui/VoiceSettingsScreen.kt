// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.ConfigStatus
import com.openmausbot.companion.core.VoiceProvider
import kotlinx.coroutines.launch

object VoiceSettingsRules {
    fun statusText(status: ConfigStatus?): Int? = status?.let {
        if (it.isTTSConfigured) R.string.ui_voice_ready else R.string.ui_voice_not_set_up
    }

    fun usesSystemVoices(status: ConfigStatus?): Boolean = status?.voiceProvider == VoiceProvider.SYSTEM

    fun showsKeyField(status: ConfigStatus?): Boolean = !usesSystemVoices(status)

    fun saveLabel(status: ConfigStatus?): Int =
        if (status?.isTTSConfigured == true) R.string.ui_voice_replace_key else R.string.ui_voice_save_key

    fun canSave(key: String, saving: Boolean): Boolean = !saving && key.isNotBlank()

    fun canRemove(status: ConfigStatus?, saving: Boolean): Boolean = !saving && status?.isTTSConfigured == true
}

@Composable
fun VoiceSettingsScreen(onBack: () -> Unit) {
    val session = LocalCompanion.current.session
    val scope = rememberCoroutineScope()
    val saved = stringResource(R.string.ui_voice_saved)
    val removed = stringResource(R.string.ui_voice_removed)
    var status by remember { mutableStateOf<ConfigStatus?>(null) }
    var key by remember { mutableStateOf("") }
    var saving by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf<String?>(null) }
    var messageIsError by remember { mutableStateOf(false) }

    suspend fun refresh() {
        status = session.configStatus()
    }

    LaunchedEffect(Unit) { refresh() }

    fun run(action: suspend () -> String?, success: String?) {
        scope.launch {
            saving = true
            message = null
            try {
                val error = action()
                if (error != null) {
                    message = error
                    messageIsError = true
                    return@launch
                }
                message = success
                messageIsError = false
                refresh()
            } finally {
                saving = false
            }
        }
    }

    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(onClick = onBack) {
                Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.ui_back))
            }
            Text(stringResource(R.string.ui_voice), fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
        }
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(18.dp),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(stringResource(R.string.ui_voice_header), fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = secondaryTint)
                HorizontalDivider()
                Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(R.string.ui_status), fontSize = 15.sp, color = secondaryTint, modifier = Modifier.weight(1f))
                    val text = VoiceSettingsRules.statusText(status)
                    if (text == null) {
                        CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                    } else {
                        Text(
                            text = stringResource(text),
                            fontSize = 15.sp,
                            color = if (status?.isTTSConfigured == true) Color(0xFF009957) else secondaryTint,
                        )
                    }
                }
                if (VoiceSettingsRules.usesSystemVoices(status)) {
                    Text(stringResource(R.string.ui_voice_system_note), fontSize = 13.sp, color = secondaryTint)
                    ActionRow(text = stringResource(R.string.ui_use_elevenlabs), enabled = !saving) {
                        run({ session.updateVoiceProvider("elevenlabs") }, success = null)
                    }
                }
                Text(stringResource(R.string.ui_voice_header_footer), fontSize = 13.sp, color = secondaryTint)
            }

            if (VoiceSettingsRules.showsKeyField(status)) {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("ELEVENLABS", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = secondaryTint)
                    HorizontalDivider()
                    OutlinedTextField(
                        value = key,
                        onValueChange = { key = it },
                        label = { Text(stringResource(R.string.ui_elevenlabs_api_key)) },
                        singleLine = true,
                        visualTransformation = PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Box(modifier = Modifier.weight(1f)) {
                            ActionRow(
                                text = stringResource(VoiceSettingsRules.saveLabel(status)),
                                enabled = VoiceSettingsRules.canSave(key, saving),
                            ) {
                                val entered = key
                                run(
                                    {
                                        val error = session.updateVoiceKey(entered)
                                        if (error == null) key = ""
                                        error
                                    },
                                    success = saved,
                                )
                            }
                        }
                        if (saving) CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                    }
                    if (VoiceSettingsRules.canRemove(status, saving = false)) {
                        ActionRow(text = stringResource(R.string.ui_remove_key), enabled = !saving, destructive = true) {
                            run({ session.updateVoiceKey("") }, success = removed)
                        }
                    }
                    message?.let {
                        Text(
                            text = it,
                            fontSize = 13.sp,
                            color = if (messageIsError) Color(0xFFFF9800) else Color(0xFF009957),
                        )
                    }
                    Text(stringResource(R.string.ui_voice_key_footer), fontSize = 13.sp, color = secondaryTint)
                }
            } else {
                message?.let { Text(text = it, fontSize = 13.sp, color = Color(0xFFFF9800)) }
            }
        }
    }
}
