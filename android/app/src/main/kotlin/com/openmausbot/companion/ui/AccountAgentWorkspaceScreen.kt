package com.openmausbot.companion.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AccountAgentCreateSheet(workspace: AccountAgentWorkspace, onCreated: (Bot) -> Unit, onDismiss: () -> Unit) {
    val session = LocalCompanion.current.session
    val scope = rememberCoroutineScope()
    var name by remember(workspace.scope, workspace.historyGeneration) { mutableStateOf("") }
    var attempt by remember(workspace.scope, workspace.historyGeneration) { mutableStateOf<AccountCreateAgent?>(null) }
    var running by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(stringResource(R.string.account_agent_new), style = MaterialTheme.typography.titleLarge)
            OutlinedTextField(name, { name = it }, enabled = attempt == null && !running,
                label = { Text(stringResource(R.string.account_agent_name)) }, singleLine = true, modifier = Modifier.fillMaxWidth())
            if (failed) Text(stringResource(R.string.account_operation_retry), color = MaterialTheme.colorScheme.error)
            Button(enabled = !running && AccountAgentRules.name(name) != null && session.permitsAccountWorkspace(workspace), onClick = {
                val validName = AccountAgentRules.name(name) ?: return@Button
                val input = attempt ?: AccountCreateAgent(validName).also { attempt = it }
                running = true
                scope.launch {
                    try {
                        val bot = session.createAccountAgent(workspace, input)
                        if (bot != null && session.permitsAccountWorkspace(workspace)) onCreated(bot) else failed = true
                    } finally { running = false }
                }
            }, modifier = Modifier.fillMaxWidth()) { Text(stringResource(if (failed) R.string.ui_retry else R.string.ui_create)) }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AccountGroupCreateSheet(workspace: AccountAgentWorkspace, onCreated: (AccountGroup) -> Unit, onDismiss: () -> Unit) {
    val session = LocalCompanion.current.session
    val scope = rememberCoroutineScope()
    val bots = workspace.agents.bots
    var name by remember(workspace.scope, workspace.historyGeneration) { mutableStateOf("") }
    var members by remember(workspace.scope, workspace.historyGeneration) { mutableStateOf(emptyList<String>()) }
    var responder by remember(workspace.scope, workspace.historyGeneration) { mutableStateOf<String?>(null) }
    var attempt by remember(workspace.scope, workspace.historyGeneration) { mutableStateOf<AccountCreateGroup?>(null) }
    var running by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(Modifier.padding(horizontal = 20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(stringResource(R.string.ui_new_group), style = MaterialTheme.typography.titleLarge)
            OutlinedTextField(name, { name = it }, enabled = attempt == null && !running,
                label = { Text(stringResource(R.string.account_group_name)) }, singleLine = true, modifier = Modifier.fillMaxWidth())
            Text(stringResource(R.string.account_group_member_help), style = MaterialTheme.typography.bodySmall)
            LazyColumn(Modifier.heightIn(max = 260.dp)) {
                items(bots, key = { it.id }) { bot ->
                    BotPickRow(bot, bot.id in members) {
                        if (attempt == null && !running) {
                            members = if (bot.id in members) members - bot.id else if (members.size < 12) members + bot.id else members
                            if (responder !in members) responder = members.firstOrNull()
                        }
                    }
                }
            }
            Text(stringResource(R.string.account_group_default_responder), style = MaterialTheme.typography.titleSmall)
            androidx.compose.foundation.lazy.LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                items(bots.filter { it.id in members }, key = { it.id }) { bot ->
                    FilterChip(selected = responder == bot.id, enabled = attempt == null && !running,
                        onClick = { responder = bot.id }, label = { Text(bot.name) })
                }
            }
            if (failed) Text(stringResource(R.string.account_operation_retry), color = MaterialTheme.colorScheme.error)
            Button(enabled = !running && AccountAgentRules.name(name) != null &&
                AccountAgentRules.members(members) && responder in members && session.permitsAccountWorkspace(workspace),
                onClick = {
                    val validName = AccountAgentRules.name(name) ?: return@Button
                    val chosen = responder ?: return@Button
                    val input = attempt ?: AccountCreateGroup(validName, members.toList(), chosen).also { attempt = it }
                    running = true
                    scope.launch {
                        try {
                            val group = session.createAccountGroup(workspace, input)
                            if (group != null && session.permitsAccountWorkspace(workspace)) onCreated(group) else failed = true
                        } finally { running = false }
                    }
                }, modifier = Modifier.fillMaxWidth()) { Text(stringResource(if (failed) R.string.ui_retry else R.string.ui_create)) }
            Spacer(Modifier.size(12.dp))
        }
    }
}

/** Standalone managed member-only groups are not legacy Rooms; never use a legacy send/header or council route. */
@Composable
internal fun AccountGroupChatScreen(workspace: AccountAgentWorkspace, initial: AccountGroup, onBack: () -> Unit) {
    val session = LocalCompanion.current.session
    val scope = rememberCoroutineScope()
    val list = rememberLazyListState()
    var page by remember(workspace.scope, workspace.historyGeneration, initial.threadId) { mutableStateOf<AccountGroupPage?>(null) }
    var earlier by remember(workspace.scope, workspace.historyGeneration, initial.threadId) { mutableStateOf(emptyList<Message>()) }
    var hasEarlier by remember { mutableStateOf(false) }
    var draft by remember(workspace.scope, workspace.historyGeneration, initial.threadId) { mutableStateOf("") }
    var responder by remember(workspace.scope, workspace.historyGeneration, initial.threadId) { mutableStateOf(initial.defaultResponder.botId.orEmpty()) }
    var attempt by remember(workspace.scope, workspace.historyGeneration, initial.threadId) { mutableStateOf<AccountGroupSend?>(null) }
    var sending by remember { mutableStateOf(false) }
    var stopping by remember { mutableStateOf(false) }
    var loadingEarlier by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    var loaded by remember { mutableStateOf(false) }
    var refreshTick by remember { mutableStateOf(0) }
    var showPrivacy by remember(workspace.scope, workspace.historyGeneration, initial.threadId, draft, responder) { mutableStateOf(false) }
    val sharing by session.mobileSharing.choice.collectAsState()

    BackHandler(onBack = onBack)
    LaunchedEffect(workspace.scope, workspace.historyGeneration, initial.threadId, refreshTick) {
        while (session.permitsAccountWorkspace(workspace)) {
            val fresh = session.loadAccountGroup(workspace, initial)
            loaded = true
            if (!session.permitsAccountWorkspace(workspace)) break
            if (fresh == null) {
                // Never show old content after an unavailable or changed history scope.
                page = null
                earlier = emptyList()
                hasEarlier = false
            } else {
                page = fresh
                if (earlier.isEmpty()) hasEarlier = fresh.hasMore
                if (responder !in fresh.group.memberIds) responder = fresh.group.defaultResponder.botId.orEmpty()
                val pending = attempt
                if (pending != null && pending.admitted(fresh)) {
                    draft = ""
                    failed = false
                    if (!fresh.group.busy) attempt = null
                }
            }
            delay(if (page?.group?.busy == true || attempt != null || sending) 2_000 else 10_000)
        }
    }

    val current = page
    val messages = if (current == null) emptyList() else (earlier + current.messages).distinctBy { it.id }
    LaunchedEffect(messages.lastOrNull()?.id) {
        if (messages.isNotEmpty() && !loadingEarlier && earlier.isEmpty()) list.animateScrollToItem(messages.size)
    }

    fun submit(allowAndSend: Boolean = false) {
        val loadedPage = page ?: return
        if (!session.permitsAccountWorkspace(workspace) || sending || loadedPage.group.busy) return
        val input = attempt ?: AccountGroupSend(initial.id, initial.threadId, draft.trim(), responder)
        if (!AccountAgentRules.text(input.text) || input.responderId !in loadedPage.group.memberIds) return
        val choice = sharing ?: return
        if (choice.connectionId != workspace.scope.connectionId || choice !== session.mobileSharing.choice.value) return
        if (!choice.allowed) {
            if (!allowAndSend) { showPrivacy = true; return }
            if (!session.mobileSharing.set(choice, true)) return
        }
        attempt = input
        sending = true
        failed = false
        refreshTick++
        scope.launch {
            try {
                val ok = session.sendAccountGroup(workspace, initial, input)
                if (session.permitsAccountWorkspace(workspace)) failed = !ok
            } finally { sending = false; refreshTick++ }
        }
    }

    Column(Modifier.fillMaxSize().padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            HeaderBackButton(onBack)
            Column(Modifier.weight(1f).padding(horizontal = 8.dp)) {
                Text(initial.name, style = MaterialTheme.typography.titleLarge)
                Text(stringResource(R.string.account_group_managed), style = MaterialTheme.typography.bodySmall)
            }
        }
        if (!session.permitsAccountWorkspace(workspace) || (loaded && current == null)) {
            Text(stringResource(R.string.account_group_unavailable), color = MaterialTheme.colorScheme.error)
            TextButton(onClick = onBack) { Text(stringResource(R.string.ui_back)) }
        } else if (current == null) {
            CircularProgressIndicator(Modifier.align(Alignment.CenterHorizontally))
        } else {
            LazyColumn(state = list, modifier = Modifier.weight(1f).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                item(key = "earlier") {
                    if (hasEarlier && messages.isNotEmpty()) TextButton(enabled = !loadingEarlier, onClick = {
                        val before = messages.first().id
                        loadingEarlier = true
                        scope.launch {
                            try {
                                val older = session.loadAccountGroup(workspace, initial, before)
                                if (older != null && session.permitsAccountWorkspace(workspace) && page != null) {
                                    earlier = (older.messages + earlier).distinctBy { it.id }
                                    hasEarlier = older.hasMore
                                }
                            } finally { loadingEarlier = false }
                        }
                    }) { Text(stringResource(R.string.account_group_earlier)) }
                }
                items(messages, key = { it.id }) { message ->
                    val user = message.role == Message.Role.USER
                    Column(Modifier.fillMaxWidth(), horizontalAlignment = if (user) Alignment.End else Alignment.Start) {
                        Text(if (user) stringResource(R.string.account_group_you)
                            else message.from?.name ?: stringResource(R.string.account_group_unknown_sender),
                            style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        message.text?.let { text ->
                            Text(text, Modifier.background(if (user) MaterialTheme.colorScheme.primaryContainer
                                else MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(12.dp)).padding(12.dp),
                                color = if (user) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
            }
            if (current.group.busy) {
                val name = workspace.agents.bots.firstOrNull { it.id == current.group.busyBotId }?.name
                Text(name?.let { stringResource(R.string.account_group_working, it) }
                    ?: stringResource(R.string.account_group_busy), style = MaterialTheme.typography.bodySmall)
            }
            val pending = attempt
            if (pending != null && pending.canStop(current)) {
                TextButton(enabled = !stopping, onClick = {
                    stopping = true
                    scope.launch {
                        try { failed = !session.interruptAccountGroup(workspace, initial, pending) }
                        finally { stopping = false; refreshTick++ }
                    }
                }) { Text(stringResource(R.string.account_group_stop)) }
            }
            Text(stringResource(R.string.account_group_responder), style = MaterialTheme.typography.labelMedium)
            androidx.compose.foundation.lazy.LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                items(current.group.memberIds, key = { it }) { id ->
                    val name = workspace.agents.bots.firstOrNull { it.id == id }?.name
                        ?: stringResource(R.string.account_group_unknown_sender)
                    FilterChip(selected = responder == id, enabled = pending == null && !sending && !current.group.busy,
                        onClick = { responder = id }, label = { Text(name) })
                }
            }
            if (failed) Text(stringResource(R.string.account_operation_retry), color = MaterialTheme.colorScheme.error)
            Row(Modifier.fillMaxWidth().padding(bottom = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(draft, { if (it.toByteArray(Charsets.UTF_8).size <= 8192) draft = it },
                    enabled = pending == null && !sending, label = { Text(stringResource(R.string.account_group_message)) },
                    modifier = Modifier.weight(1f), maxLines = 4)
                Button(enabled = !sending && !current.group.busy && (pending != null || AccountAgentRules.text(draft.trim())),
                    onClick = { submit() }) { Text(stringResource(if (pending != null) R.string.ui_retry else R.string.ui_send)) }
            }
        }
    }
    if (showPrivacy && session.permitsAccountWorkspace(workspace)) PrivacyDialog(fromComposer = true,
        allowAndSend = { if (showPrivacy) { showPrivacy = false; submit(allowAndSend = true) } },
        close = { showPrivacy = false })
}
