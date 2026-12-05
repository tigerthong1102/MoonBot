package com.openmausbot.companion.ui

import android.app.Activity
import android.app.KeyguardManager
import android.view.WindowManager
import androidx.activity.compose.LocalActivity
import androidx.compose.runtime.DisposableEffect
import android.util.AtomicFile
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.PhoneTwinChat
import java.io.File
import java.io.FileNotFoundException
import kotlinx.serialization.json.Json

@Composable
internal fun PhoneTwinChatScreen(onBack: () -> Unit) {
    BackHandler(onBack = onBack)
    val window = LocalActivity.current?.window
    DisposableEffect(window) {
        val flag = WindowManager.LayoutParams.FLAG_SECURE
        val added = window != null && (window.attributes.flags and flag) == 0
        if (added) window?.addFlags(flag)
        onDispose { if (added) window?.clearFlags(flag) }
    }
    val context = LocalContext.current
    val storage = remember(context) { AtomicFile(File(context.noBackupFilesDir, "phone-twin-chat.json")) }
    var chat by remember { mutableStateOf<PhoneTwinChat?>(null) }
    var draft by remember { mutableStateOf("") }
    var replyTo by remember { mutableStateOf<String?>(null) }
    var failed by remember { mutableStateOf(false) }
    var retry by remember { mutableStateOf(0) }
    var unlocked by remember { mutableStateOf(false) }
    var unlockFailed by remember { mutableStateOf(false) }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        unlocked = it.resultCode == Activity.RESULT_OK
        unlockFailed = !unlocked
    }
    LifecycleResumeEffect(Unit) {
        onPauseOrDispose {
            unlocked = false
            chat = null
            draft = ""
            replyTo = null
        }
    }
    LaunchedEffect(unlocked, retry) {
        if (!unlocked) return@LaunchedEffect
        try {
            chat = try { Json.decodeFromString<PhoneTwinChat>(storage.readFully().decodeToString()) }
                catch (error: FileNotFoundException) { if (storage.baseFile.exists()) throw error else PhoneTwinChat() }
            failed = false
        } catch (_: Exception) { failed = true; chat = null }
    }
    fun update(next: PhoneTwinChat): Boolean {
        return try {
            val bytes = Json.encodeToString(next).encodeToByteArray()
            val stream = storage.startWrite()
            try { stream.write(bytes); storage.finishWrite(stream) }
            catch (error: Exception) { storage.failWrite(stream); throw error }
            chat = next
            failed = false
            true
        } catch (_: Exception) { failed = true; false }
    }
    LazyColumn(Modifier.fillMaxSize().padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            HeaderBackButton(onBack)
            Text(stringResource(R.string.phone_twin_title))
            Text(stringResource(R.string.phone_twin_help))
        }
        if (!unlocked) item {
            val title = stringResource(R.string.phone_twin_unlock)
            Button(onClick = {
                val keyguard = context.getSystemService(KeyguardManager::class.java)
                @Suppress("DEPRECATION")
                val intent = keyguard?.createConfirmDeviceCredentialIntent(title, null)
                if (intent == null) unlockFailed = true else launcher.launch(intent)
            }) { Text(title) }
            if (unlockFailed) Text(stringResource(R.string.phone_twin_credentials))
        }
        if (unlocked && failed) item {
            Text(stringResource(R.string.phone_twin_failed))
            TextButton(onClick = { retry++ }) { Text(stringResource(R.string.phone_twin_retry)) }
        }
        if (unlocked) chat?.let { current ->
            items(current.entries, key = { it.id }) { entry ->
                Column {
                    entry.replyTo?.let { id -> current.entries.firstOrNull { it.id == id }?.let { Text(it.text) } }
                    Text(entry.text)
                    if (entry.isQuestion) {
                        TextButton(onClick = { replyTo = entry.id }) { Text(stringResource(R.string.phone_twin_answer)) }
                    }
                    if (current.lesson(entry) != null) {
                        TextButton(onClick = { update(current.approve(entry.id, !entry.approved)) }) {
                            Text(stringResource(if (entry.approved) R.string.phone_twin_withdraw else R.string.phone_twin_approve))
                        }
                    } else current.reply(entry)?.let { answer ->
                        Text(stringResource(R.string.ai_twin_title))
                        Text(answer)
                    }
                    TextButton(onClick = { update(current.remove(entry.id)) }) { Text(stringResource(R.string.phone_twin_delete)) }
                }
            }
            item {
                if (current.entries.size >= 100) Text(stringResource(R.string.phone_twin_full))
                val target = current.entries.firstOrNull { it.id == replyTo }
                if (target != null) {
                    Text(target.text)
                    TextButton(onClick = { replyTo = null }) { Text(stringResource(R.string.phone_twin_cancel_reply)) }
                }
                OutlinedTextField(draft, { if (it.length <= 2000) draft = it }, label = { Text(stringResource(R.string.phone_twin_message)) })
                Button(enabled = draft.isNotBlank() && current.entries.size < 100, onClick = {
                    current.send(draft, target?.id)?.let { if (update(it)) { draft = ""; replyTo = null } }
                }) { Text(stringResource(R.string.phone_twin_send)) }
            }
        }
    }
}
