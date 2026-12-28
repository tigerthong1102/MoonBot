package com.openmausbot.companion.ui

import com.openmausbot.companion.ProductAnalytics

import android.app.Activity
import android.app.KeyguardManager
import android.view.WindowManager
import androidx.activity.compose.LocalActivity
import androidx.compose.runtime.DisposableEffect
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
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.storage.PhoneTwinSensitiveContent
import com.openmausbot.companion.storage.PhoneTwinChat
import com.openmausbot.companion.core.PhoneTwinOwner
import com.openmausbot.companion.core.PhoneTwinScope

@Composable
internal fun PhoneTwinChatScreen(scope: PhoneTwinScope?, currentScope: () -> PhoneTwinScope?, session: com.openmausbot.companion.core.Session? = null, onBack: () -> Unit) {
    if (scope == null) {
        BackHandler(onBack = onBack)
        Column(Modifier.fillMaxSize().padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            HeaderBackButton(onBack)
            Text(stringResource(R.string.phone_twin_title))
            Text(stringResource(R.string.phone_twin_account_required))
        }
        return
    }
    key(scope) { ScopedPhoneTwinChatScreen(scope, currentScope, session, onBack) }
}

@Composable
private fun ScopedPhoneTwinChatScreen(scope: PhoneTwinScope, currentScope: () -> PhoneTwinScope?, session: com.openmausbot.companion.core.Session?, onBack: () -> Unit) {
    androidx.compose.runtime.LaunchedEffect(Unit) { ProductAnalytics.log(ProductAnalytics.Event.LocalTwin) }
    BackHandler(onBack = onBack)
    val window = LocalActivity.current?.window
    DisposableEffect(window) {
        val flag = WindowManager.LayoutParams.FLAG_SECURE
        val added = window != null && (window.attributes.flags and flag) == 0
        if (added) window?.addFlags(flag)
        onDispose { if (added) window?.clearFlags(flag) }
    }
    val context = LocalContext.current
    var page by remember { mutableStateOf(PhoneTwinChat.Page(emptyList(), false)) }
    var cursors by remember { mutableStateOf(emptyList<Long>()) }
    var chat by remember { mutableStateOf<PhoneTwinChat?>(null) }
    var draft by remember { mutableStateOf("") }
    var replyTo by remember { mutableStateOf<Long?>(null) }
    var prompt by remember { mutableStateOf<String?>(null) }
    var sensitive by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    var retry by remember { mutableStateOf(0) }
    var unlocked by remember { mutableStateOf(false) }
    var unlockFailed by remember { mutableStateOf(false) }
    var paused by remember { mutableStateOf(false) }
    var alive by remember { mutableStateOf(true) }
    var pendingUnlock by remember { mutableStateOf(false) }
    var exportRequested by remember { mutableStateOf(false) }
    var importRequested by remember { mutableStateOf(false) }
    var legacyData by remember { mutableStateOf(false) }
    fun isCurrent() = alive && currentScope() == scope
    fun access() = isCurrent() && unlocked && chat != null
    var memoryRevision by remember { mutableStateOf(0) }
    val memoryPicker=rememberMemoryPicker { isCurrent() }
    DisposableEffect(scope) {
        onDispose { alive = false }
    }
    var pendingExport by remember { mutableStateOf<android.net.Uri?>(null) }
    val exportDocument = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/json")) {
        if (isCurrent() && exportRequested) pendingExport = it
        exportRequested = false
    }
    var pendingFile by remember { mutableStateOf<android.net.Uri?>(null) }
    val document = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) {
        if (isCurrent() && importRequested) pendingFile = it
        importRequested = false
    }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        val authorized = isCurrent() && pendingUnlock
        pendingUnlock = false
        if (authorized) {
            unlocked = it.resultCode == Activity.RESULT_OK
            unlockFailed = !unlocked
        }
    }
    LifecycleResumeEffect(Unit) {
        onPauseOrDispose {
            if (access()) {
                try { chat?.saveDraft(draft, replyTo) } catch (_: Exception) { failed = true }
            }
            unlocked = false
            sensitive = false
            chat?.close()
            chat = null
            page = PhoneTwinChat.Page(emptyList(), false)
            cursors = emptyList()
            draft = ""
            memoryPicker.first.draftState.value = ""
            replyTo = null
            prompt = null
        }
    }
    fun setDraft(body: String, parent: Long?, question: String?) {
        if (!access()) return
        draft = body
        replyTo = parent
        prompt = question
        try { chat?.saveDraft(body, parent); sensitive = false } catch (_: PhoneTwinSensitiveContent) { sensitive = true } catch (_: Exception) { failed = true }
    }
    fun load(pages: List<Long>) {
        if (!access()) return
        val store = chat ?: return
        try {
            paused = store.profile().paused
            page = store.page(pages.lastOrNull())
            cursors = pages
            failed = false
        } catch (_: Exception) { page = PhoneTwinChat.Page(emptyList(), false); failed = true }
    }
    LaunchedEffect(unlocked, retry) {
        if (!unlocked || !isCurrent()) return@LaunchedEffect
        try {
            if (chat == null) {
                val store = PhoneTwinChat(scope.owner.database(context.noBackupFilesDir))
                legacyData = PhoneTwinOwner.hasUnassignedLegacyData(context.noBackupFilesDir)
                chat = store
                val saved = store.draft()
                draft = saved.body
                replyTo = saved.parent
                prompt = saved.prompt
            }
            load(cursors)
        } catch (_: Exception) { failed = true }
    }
    fun update(latest: Boolean = false, change: (PhoneTwinChat) -> Unit): Boolean {
        if (!access()) return false
        val store = chat ?: return false
        return try {
            change(store)
            load(if (latest) emptyList() else cursors)
            true
        } catch (_: PhoneTwinSensitiveContent) { sensitive = true; false }
        catch (_: Exception) { failed = true; false }
    }
    LazyColumn(Modifier.fillMaxSize().padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            HeaderBackButton(onBack)
            Text(stringResource(R.string.phone_twin_title))
            Text(stringResource(R.string.phone_twin_help))
            Text(stringResource(R.string.phone_twin_account_storage))
            if (unlocked && legacyData) Text(stringResource(R.string.phone_twin_unassigned_legacy))
        }
        if (!unlocked) item {
            val title = stringResource(R.string.phone_twin_unlock)
            Button(onClick = {
                if (!isCurrent()) return@Button
                val keyguard = context.getSystemService(KeyguardManager::class.java)
                @Suppress("DEPRECATION")
                val intent = keyguard?.createConfirmDeviceCredentialIntent(title, null)
                if (intent == null) unlockFailed = true else { pendingUnlock = true; launcher.launch(intent) }
            }) { Text(title) }
            if (unlockFailed) Text(stringResource(R.string.phone_twin_credentials))
        }
        if (unlocked && sensitive) item { Text(stringResource(R.string.phone_twin_sensitive)) }
        if (unlocked && failed) item {
            Text(stringResource(R.string.phone_twin_failed))
            TextButton(onClick = { retry++ }) { Text(stringResource(R.string.phone_twin_retry)) }
        }
        if (access()) {
            item { chat?.let { store ->
                Column {
                    PhoneTwinProfile(store, pendingExport, {
                        if (access() && chat === store) { exportRequested = true; exportDocument.launch("startupbot-twin.json") }
                    }, { pendingExport = null }, { load(cursors) }, { access() && chat === store }, deleted = {
                        memoryPicker.first.draftState.value = ""
                        chat = null; store.close(); unlocked = false; draft = ""; prompt = null; replyTo = null; cursors = emptyList()
                        page = PhoneTwinChat.Page(emptyList(), false); pendingExport = null; pendingFile = null
                    }, memoryEditing = memoryPicker.first.draftState.value.isNotEmpty())
                    if (paused) Text(stringResource(R.string.twin_profile_paused))
                }
            } }
            item { chat?.let { store ->
                DeviceMemoryPanel(store,memoryPicker,paused,session,scope,memoryRevision,{access() && chat===store}) { memoryRevision++; load(cursors) }
            } }
            item { chat?.let { store -> PhoneTwinImport(store, pendingFile, {
                if (access() && chat === store) {
                    importRequested = true
                    document.launch(arrayOf("text/*", "text/markdown", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/octet-stream"))
                }
            }, { pendingFile = null }, { load(cursors) }, { access() && chat === store }, paused, memoryEditing = memoryPicker.first.draftState.value.isNotEmpty()) } }
            item {
                if (page.hasOlder) TextButton(onClick = { page.entries.firstOrNull()?.let { load(cursors + it.id) } }) {
                    Text(stringResource(R.string.phone_twin_older))
                }
                if (cursors.isNotEmpty()) TextButton(onClick = { load(cursors.dropLast(1)) }) {
                    Text(stringResource(R.string.phone_twin_newer))
                }
            }
            items(page.entries, key = { it.id }) { entry ->
                Column {
                    entry.prompt?.let { Text(it) }
                    Text(entry.text)
                    if (entry.canAnswer) {
                        TextButton(onClick = { setDraft(draft, entry.id, entry.text) }) { Text(stringResource(R.string.phone_twin_answer)) }
                    }
                    if (entry.candidate) {
                        if (!paused) entry.answer?.let { initial -> PhoneTwinEditAnswer(initial) { value -> update { it.editAnswer(entry.id, value) } } }
                        TextButton(enabled = !paused || entry.approved, onClick = { update { it.approve(entry.id, !entry.approved) } }) {
                            Text(stringResource(if (entry.approved) R.string.phone_twin_withdraw else R.string.phone_twin_approve))
                        }
                    } else entry.recalled?.let { answer ->
                        Text(stringResource(R.string.ai_twin_title))
                        Text(answer)
                    }
                    if (!paused && entry.id==page.entries.lastOrNull()?.id && !entry.candidate && entry.recalled==null && entry.prompt==null) {
                        val rows = remember(page.entries,entry.id,chat,memoryRevision) { runCatching { chat?.memory?.recall("twin",entry.text) }.getOrNull().orEmpty() }
                        for (row in rows) { Text(row.name); Text(row.text) }
                    }
                    TextButton(onClick = { if (update { it.remove(entry.id) } && replyTo == entry.id) setDraft(draft, null, null) }) { Text(stringResource(R.string.phone_twin_delete)) }
                }
            }
            item {
                val target = replyTo
                if (target != null) {
                    Text(prompt ?: stringResource(R.string.phone_twin_deleted_source))
                    TextButton(onClick = { setDraft(draft, null, null) }) { Text(stringResource(R.string.phone_twin_cancel_reply)) }
                }
                OutlinedTextField(draft, { if (it.length <= 2000) setDraft(it, replyTo, prompt) }, visualTransformation = if (sensitive) PasswordVisualTransformation() else VisualTransformation.None, label = { Text(stringResource(R.string.phone_twin_message)) })
                Button(enabled = !paused && !sensitive && draft.isNotBlank() && (target == null || prompt != null), onClick = {
                    if (update(latest = true) { it.send(draft, target) }) { draft = ""; replyTo = null; prompt = null }
                }) { Text(stringResource(R.string.phone_twin_send)) }
            }
        }
    }
}
