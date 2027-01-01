package com.openmausbot.companion.ui

import androidx.activity.compose.BackHandler
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.compose.foundation.background
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.selection.toggleable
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
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.*
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

internal class AccountWorkspaceIdentity(workspace: AccountAgentWorkspace) {
    private val scope = workspace.scope
    private val account = workspace.account
    private val generation = workspace.historyGeneration

    fun matches(next: AccountAgentWorkspace) =
        next.scope.connectionId == scope.connectionId && next.scope.owner == scope.owner &&
            next.scope.clientEpoch == scope.clientEpoch && next.account == account && next.historyGeneration == generation
}

internal class AccountCreationDraft(workspace: AccountAgentWorkspace) {
    private val identity = AccountWorkspaceIdentity(workspace)
    var agentName = ""
    var groupName = ""
    var memberIds = emptyList<String>()
    var responderId: String? = null
    var adding = false
    var awaitingAgent: String? = null
    val edited get() = agentName.isNotBlank() || groupName.isNotBlank() || memberIds.isNotEmpty()

    fun matches(next: AccountAgentWorkspace) = identity.matches(next)

    fun visibleMembers(bots: List<Bot>): List<String> {
        val allowed = bots.filter { it.hidden != true }.mapTo(mutableSetOf()) { it.id }
        return memberIds.filter { it in allowed }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AccountAgentCreateSheet(
    workspace: AccountAgentWorkspace,
    onCreated: (Bot) -> Unit,
    draft: AccountCreationDraft? = null,
    onDismiss: () -> Unit,
) {
    val session = LocalCompanion.current.session
    val scope = rememberCoroutineScope()
    val retained = remember(workspace.scope, workspace.historyGeneration) { session.retainedAccountAgent(workspace) }
    val saved = draft?.takeIf { it.matches(workspace) }
    var name by remember(workspace.scope, workspace.historyGeneration) { mutableStateOf(retained?.name ?: saved?.agentName.orEmpty()) }
    var attempt by remember(workspace.scope, workspace.historyGeneration) { mutableStateOf(retained) }
    var running by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(retained != null) }
    EditableSheet(running, attempt == null && name.isNotBlank(), onDismiss) { close ->
        Column(Modifier.imePadding().verticalScroll(rememberScrollState()).padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            DismissibleSheetTitle(stringResource(R.string.account_agent_new), close, enabled = !running)
            OutlinedTextField(name, { name = it; saved?.agentName = it }, enabled = attempt == null && !running,
                label = { Text(stringResource(R.string.account_agent_name)) }, singleLine = true, modifier = Modifier.fillMaxWidth())
            if (failed) Text(stringResource(if (attempt != null) R.string.account_operation_retry else R.string.ui_something_went_wrong), color = MaterialTheme.colorScheme.error)
            Button(enabled = !running && AccountAgentRules.name(name) != null && session.permitsAccountWorkspace(workspace), onClick = {
                val validName = AccountAgentRules.name(name) ?: return@Button
                val input = session.beginAccountAgent(workspace,validName) ?: return@Button
                attempt = input
                running = true
                scope.launch {
                    try {
                        val bot = session.createAccountAgent(workspace, input)
                        if (bot != null && session.permitsAccountWorkspace(workspace)) onCreated(bot) else failed = true
                    } finally {
                        if (session.permitsAccountWorkspace(workspace)) attempt = session.retainedAccountAgent(workspace)
                        running = false
                    }
                }
            }, modifier = Modifier.fillMaxWidth()) { Text(stringResource(if (attempt != null) R.string.ui_retry else R.string.ui_create)) }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AccountGroupCreateSheet(
    workspace: AccountAgentWorkspace,
    onCreated: (AccountGroup) -> Unit,
    onWorkspaceChanged: (AccountAgentWorkspace) -> Unit = {},
    draft: AccountCreationDraft? = null,
    onDismiss: () -> Unit,
) {
    val session = LocalCompanion.current.session
    val scope = rememberCoroutineScope()
    val bots = remember(workspace.agents.bots) { workspace.agents.bots.filter { it.hidden != true } }
    val labels = remember(bots) { NewGroupRules.agentLabels(bots) }
    val retained = remember(workspace.scope, workspace.historyGeneration) { session.retainedAccountGroup(workspace) }
    val saved = draft?.takeIf { it.matches(workspace) }
    var name by remember(workspace.scope, workspace.historyGeneration) { mutableStateOf(retained?.name ?: saved?.groupName.orEmpty()) }
    var members by remember(workspace.scope, workspace.historyGeneration) {
        mutableStateOf(retained?.memberIds ?: saved?.visibleMembers(bots).orEmpty())
    }
    var responder by remember(workspace.scope, workspace.historyGeneration) {
        mutableStateOf(retained?.responderId ?: saved?.responderId?.takeIf { it in members } ?: members.firstOrNull())
    }
    var attempt by remember(workspace.scope, workspace.historyGeneration) { mutableStateOf(retained) }
    var running by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(retained != null) }
    var adding by remember { mutableStateOf(saved?.adding == true && workspace.agents.agentCreationSupported && retained == null) }
    var awaitingAgent by remember { mutableStateOf(saved?.awaitingAgent?.takeUnless { id -> bots.any { it.id == id } }) }
    var refreshFailed by remember { mutableStateOf(awaitingAgent != null) }
    fun updateMembers(next: List<String>, preferred: String? = responder) {
        members = next
        responder = preferred?.takeIf { it in next } ?: next.firstOrNull()
        saved?.memberIds = members
        saved?.responderId = responder
    }
    SideEffect {
        saved?.memberIds = members
        saved?.responderId = responder
        saved?.adding = adding
        saved?.awaitingAgent = awaitingAgent
    }
    fun refreshAgents() {
        if (running || !session.permitsAccountWorkspace(workspace)) return
        running = true
        refreshFailed = false
        scope.launch {
            try {
                val next = session.discoverAccountWorkspace(workspace.scope)
                if (!session.permitsAccountWorkspace(workspace)) return@launch
                if (next == null) {
                    refreshFailed = true
                    return@launch
                }
                if (next.account != workspace.account || next.historyGeneration != workspace.historyGeneration) {
                    onDismiss()
                    onWorkspaceChanged(next)
                    return@launch
                }
                if (!NewGroupRules.accountFormAvailable(next)) {
                    refreshFailed = true
                    onWorkspaceChanged(next)
                    return@launch
                }
                val current = next.agents.bots.filter { it.hidden != true }.mapTo(mutableSetOf()) { it.id }
                updateMembers(members.filter { it in current })
                if (awaitingAgent?.let { it in current } == true) awaitingAgent = null
                refreshFailed = awaitingAgent != null
                onWorkspaceChanged(next)
            } finally {
                running = false
            }
        }
    }
    if (adding && workspace.agents.agentCreationSupported && session.permitsAccountWorkspace(workspace)) {
        AccountAgentCreateSheet(workspace, draft = saved, onCreated = { added ->
            adding = false
            saved?.agentName = ""
            saved?.adding = false
            saved?.awaitingAgent = added.id
            awaitingAgent = added.id
            refreshAgents()
        }, onDismiss = { adding = false; saved?.agentName = ""; saved?.adding = false })
        return
    }
    fun canSubmit() = !running && !refreshFailed && NewGroupRules.accountFormAvailable(workspace) &&
        session.permitsAccountWorkspace(workspace) && AccountAgentRules.name(name) != null &&
        AccountAgentRules.members(members) && responder in members &&
        (attempt != null || members.all { id -> bots.any { it.id == id } })
    EditableSheet(running, attempt == null && (name.isNotBlank() || members.isNotEmpty()), onDismiss) { close ->
        LazyColumn(Modifier.fillMaxWidth().imePadding().padding(horizontal = 20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            item {
                DismissibleSheetTitle(stringResource(R.string.ui_new_group), close, enabled = !running)
                OutlinedTextField(name, { name = it; saved?.groupName = it }, enabled = attempt == null && !running,
                    label = { Text(stringResource(R.string.account_group_name)) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Text(stringResource(R.string.account_group_member_help), style = MaterialTheme.typography.bodySmall)
                if (attempt == null && (bots.size < 2 || refreshFailed)) {
                    if (refreshFailed) Text(stringResource(R.string.ui_something_went_wrong), color = MaterialTheme.colorScheme.error)
                    if (!refreshFailed && workspace.agents.agentCreationSupported) {
                        TextButton(onClick = { if (session.permitsAccountWorkspace(workspace)) adding = true },
                            enabled = !running && session.permitsAccountWorkspace(workspace)) {
                            Text(stringResource(R.string.account_agent_new))
                        }
                    } else {
                        TextButton(onClick = { refreshAgents() }, enabled = !running && session.permitsAccountWorkspace(workspace)) {
                            Text(stringResource(if (refreshFailed) R.string.ui_retry else R.string.ui_refresh))
                        }
                    }
                }
            }
            items(bots, key = { it.id }) { bot ->
                BotPickRow(bot, bot.id in members, label = labels.getValue(bot.id), enabled = attempt == null && !running) {
                    if (attempt == null && !running) {
                        updateMembers(if (bot.id in members) members - bot.id else members + bot.id)
                    }
                }
            }
            item {
                Text(stringResource(R.string.account_group_default_responder), style = MaterialTheme.typography.titleSmall)
                androidx.compose.foundation.lazy.LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(bots.filter { it.id in members }, key = { it.id }) { bot ->
                        FilterChip(selected = responder == bot.id, enabled = attempt == null && !running,
                            modifier = Modifier.testTag("group-responder.${bot.id}"),
                            onClick = { updateMembers(members, bot.id) }, label = { Text(labels.getValue(bot.id)) })
                    }
                }
                if (failed) Text(stringResource(if (attempt != null) R.string.account_operation_retry else R.string.ui_something_went_wrong), color = MaterialTheme.colorScheme.error)
                Button(enabled = canSubmit(),
                    onClick = {
                        if (!canSubmit()) return@Button
                        val validName = AccountAgentRules.name(name) ?: return@Button
                        val chosen = responder ?: return@Button
                        val input = session.beginAccountGroup(workspace,validName,members,chosen) ?: return@Button
                        attempt = input
                        running = true
                        scope.launch {
                            try {
                                val group = session.createAccountGroup(workspace, input)
                                if (group != null && session.permitsAccountWorkspace(workspace)) onCreated(group) else failed = true
                            } finally {
                                if (session.permitsAccountWorkspace(workspace)) attempt = session.retainedAccountGroup(workspace)
                                running = false
                            }
                        }
                    }, modifier = Modifier.fillMaxWidth()) { Text(stringResource(if (attempt != null) R.string.ui_retry else R.string.ui_create)) }
                Spacer(Modifier.size(12.dp))
            }
        }
    }
}

private data class GroupPrivacyPrompt(
    val capture: AccountGroupConsentCapture,
    val input: AccountGroupSend?,
    val presentation: Long,
)

internal class AccountGroupAgentLabels(bots: List<Bot>) {
    val byId = NewGroupRules.agentLabels(bots)
    private val names = bots.associate { it.id to it.name }

    fun sender(message: AccountGroupMessage, group: AccountGroup): String? {
        val recorded = AccountAgentRules.senderName(message, group) ?: return null
        val id = message.from?.botId ?: return null
        if (message.role != Message.Role.BOT || !AccountAgentRules.id(id) || names[id] != recorded) return recorded
        return byId[id] ?: recorded
    }
}

@Composable
internal fun AccountGroupChatScreen(workspace: AccountAgentWorkspace, initial: AccountGroup, onBack: () -> Unit) {
    val session = LocalCompanion.current.session
    val labels = remember(workspace.agents.bots) { AccountGroupAgentLabels(workspace.agents.bots) }
    val groupLabels = remember(workspace) { NewGroupRules.accountGroupLabels(NewGroupRules.openableGroups(workspace)) }
    fun verifiedLabel(page: AccountGroupPage?, permitted: Boolean): String? {
        val name = AccountAgentRules.verifiedGroupTitle(page, initial, permitted) ?: return null
        return groupLabels[initial.id]?.takeIf { name == initial.name } ?: name
    }
    val scope = rememberCoroutineScope()
    val list = rememberLazyListState()
    var page by remember(workspace.scope, workspace.historyGeneration, initial.threadId) { mutableStateOf<AccountGroupPage?>(null) }
    var earlier by remember(workspace.scope, workspace.historyGeneration, initial.threadId) { mutableStateOf(emptyList<AccountGroupMessage>()) }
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
    var privacyPrompt by remember(workspace.scope, workspace.historyGeneration, initial.threadId) { mutableStateOf<GroupPrivacyPrompt?>(null) }
    var consentChanged by remember(workspace.scope, workspace.historyGeneration, initial.threadId) { mutableStateOf(false) }
    val presentationGate = remember(workspace.scope, workspace.historyGeneration, initial.threadId) { AccountGroupPresentationGate() }
    var presentation by remember(presentationGate) { mutableStateOf<Long?>(null) }
    var sendJob by remember(presentationGate) { mutableStateOf<Job?>(null) }
    var stopJob by remember(presentationGate) { mutableStateOf<Job?>(null) }
    var earlierJob by remember(presentationGate) { mutableStateOf<Job?>(null) }

    fun canPublish(captured: Long?): Boolean =
        presentationGate.permits(captured) && session.permitsAccountWorkspace(workspace)

    LifecycleResumeEffect(presentationGate) {
        page = null
        earlier = emptyList()
        hasEarlier = false
        loaded = false
        presentation = presentationGate.begin()
        onPauseOrDispose {
            presentationGate.end()
            presentation = null
            page = null
            earlier = emptyList()
            hasEarlier = false
            loaded = false
            privacyPrompt = null
            sendJob?.cancel()
            stopJob?.cancel()
            earlierJob?.cancel()
            sendJob = null
            stopJob = null
            earlierJob = null
            sending = false
            stopping = false
            loadingEarlier = false
            // A pending send does not authorize access to the previous conversation.
        }
    }

    BackHandler(onBack = onBack)
    LaunchedEffect(workspace.scope, workspace.historyGeneration, initial.threadId, refreshTick, presentation) {
        val captured = presentation ?: return@LaunchedEffect
        val readNonce = refreshTick
        while (canPublish(captured) && refreshTick == readNonce) {
            val fresh = session.loadAccountGroup(workspace, initial)
            if (!canPublish(captured) || refreshTick != readNonce) break
            loaded = true
            if (fresh == null) {
                // Never show old content after an unavailable or changed history scope.
                page = null
                earlier = emptyList()
                hasEarlier = false
            } else {
                val retained = session.observeAccountGroup(workspace,fresh)
                if (retained == null) {
                    page = null
                    earlier = emptyList()
                    hasEarlier = false
                } else {
                    page = fresh
                    if (earlier.isEmpty()) hasEarlier = fresh.hasMore
                    val previous = attempt
                    draft = if (retained.attempt?.admitted(fresh) == true) "" else retained.draft
                    responder = retained.responder
                    attempt = retained.attempt
                    if (retained.admitted || previous?.admitted(fresh) == true) failed = false
                }
            }
            delay(if (page?.group?.busy == true || attempt != null || sending) 2_000 else 10_000)
        }
    }

    val presented = presentation
    val current = page?.takeIf { canPublish(presented) }
    val messages = if (current == null) emptyList() else (earlier + current.messages).distinctBy { it.id }
    LaunchedEffect(messages.lastOrNull()?.id) {
        if (messages.isNotEmpty() && !loadingEarlier && earlier.isEmpty()) list.animateScrollToItem(messages.size)
    }

    suspend fun dispatch(input: AccountGroupSend, captured: AccountGroupConsentCapture, nonce: Long) {
        if (!canPublish(nonce) || page?.matches(initial) != true ||
            session.retainedAccountGroupChat(workspace,initial)?.sendCandidate != input) return
        val ok = session.sendAccountGroup(workspace, initial, input, captured)
        if (canPublish(nonce)) {
            failed = !ok
            attempt = session.retainedAccountGroupChat(workspace,initial)?.attempt
        }
    }

    fun submit() {
        val loadedPage = page ?: return
        val nonce = presented ?: return
        if (!canPublish(nonce) || sending || privacyPrompt != null || loadedPage.group.busy ||
            attempt?.awaitingLedger(loadedPage) == true) return
        val text = attempt?.text ?: draft.trim()
        val selected = attempt?.responderId ?: responder
        if (!AccountAgentRules.text(text) || selected !in loadedPage.group.memberIds) return
        val input = session.beginAccountGroupSend(workspace,loadedPage.group,text,selected) ?: return
        sending = true
        failed = false
        consentChanged = false
        refreshTick++
        sendJob = scope.launch {
            try {
                val captured = session.captureAccountGroupConsent(workspace, initial)
                if (!canPublish(nonce) || page?.matches(initial) != true ||
                    session.retainedAccountGroupChat(workspace,initial)?.sendCandidate != input) return@launch
                when {
                    captured == null -> failed = true
                    captured.readyToSend -> dispatch(input,captured,nonce)
                    else -> privacyPrompt = GroupPrivacyPrompt(captured,input,nonce)
                }
            } finally {
                if (canPublish(nonce)) { sending = false; refreshTick++ }
            }
        }
    }

    fun openGroupPrivacy() {
        val nonce = presented ?: return
        if (!canPublish(nonce) || page?.matches(initial) != true || sending || privacyPrompt != null) return
        sending = true
        consentChanged = false
        sendJob = scope.launch {
            try {
                val captured = session.captureAccountGroupConsent(workspace, initial)
                if (canPublish(nonce) && page?.matches(initial) == true) {
                    if (captured == null) failed = true
                    else privacyPrompt = GroupPrivacyPrompt(captured,null,nonce)
                }
            } finally { if (canPublish(nonce)) sending = false }
        }
    }

    fun decidePrivacy(prompt: GroupPrivacyPrompt, accepted: Boolean) {
        val nonce = prompt.presentation
        if (privacyPrompt !== prompt || !canPublish(nonce) || page?.matches(initial) != true || sending) return
        privacyPrompt = null
        sending = true
        consentChanged = false
        failed = false
        sendJob = scope.launch {
            try {
                when (val decision = session.decideAccountGroupConsent(workspace, initial, prompt.capture, accepted)) {
                    is AccountGroupConsentDecision.Applied -> {
                        // Management approval alone cannot authorize a send.
                        if (accepted && prompt.input != null && canPublish(nonce))
                            dispatch(prompt.input,decision.capture,nonce)
                    }
                    is AccountGroupConsentDecision.Changed -> if (canPublish(nonce)) consentChanged = true
                    AccountGroupConsentDecision.Unavailable -> if (canPublish(nonce)) failed = true
                }
            } finally { if (canPublish(nonce)) { sending = false; refreshTick++ } }
        }
    }

    Column(Modifier.fillMaxSize().padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            HeaderBackButton(onBack)
            Column(Modifier.weight(1f).padding(horizontal = 8.dp)) {
                val verifiedTitle = verifiedLabel(current, canPublish(presented))
                Text(verifiedTitle ?: stringResource(R.string.ui_groups), style = MaterialTheme.typography.titleLarge)
                if (verifiedTitle != null) Text(stringResource(R.string.account_group_managed), style = MaterialTheme.typography.bodySmall)
            }
            if (current != null) TextButton(enabled = !sending && privacyPrompt == null,
                onClick = { openGroupPrivacy() }) { Text(stringResource(R.string.startupbot_privacy_title)) }
        }
        if (!session.permitsAccountWorkspace(workspace) || (loaded && current == null)) {
            Text(stringResource(R.string.account_group_unavailable), color = MaterialTheme.colorScheme.error)
        } else if (current == null) {
            CircularProgressIndicator(Modifier.align(Alignment.CenterHorizontally))
        } else {
            LazyColumn(state = list, modifier = Modifier.weight(1f).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                item(key = "earlier") {
                    if (hasEarlier && messages.isNotEmpty()) TextButton(enabled = !loadingEarlier, onClick = {
                        if (!canPublish(presented)) return@TextButton
                        val before = messages.first().id
                        val readNonce = refreshTick
                        loadingEarlier = true
                        earlierJob = scope.launch {
                            try {
                                if (!canPublish(presented)) return@launch
                                val older = session.loadAccountGroup(workspace, initial, before)
                                if (older != null && canPublish(presented) && refreshTick == readNonce && page != null) {
                                    earlier = (older.messages + earlier).distinctBy { it.id }
                                    hasEarlier = older.hasMore
                                }
                            } finally { if (canPublish(presented)) loadingEarlier = false }
                        }
                    }) { Text(stringResource(R.string.account_group_earlier)) }
                }
                items(messages, key = { it.id }) { message ->
                    val user = message.role == Message.Role.USER
                    Column(Modifier.fillMaxWidth(), horizontalAlignment = if (user) Alignment.End else Alignment.Start) {
                        Text(if (user) stringResource(R.string.account_group_you)
                            else labels.sender(message, current.group) ?: stringResource(R.string.account_group_unknown_sender),
                            style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        message.text?.let { text ->
                            Text(text, Modifier.background(if (user) MaterialTheme.colorScheme.primaryContainer
                                else MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(12.dp)).padding(12.dp),
                                color = if (user) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
            }
            val pending = attempt
            val waitingForLedger = pending?.awaitingLedger(current) == true
            if (current.group.busy || pending?.ledgerRunning(current) == true) {
                val name = current.group.busyBotId?.let { labels.byId[it] }
                Text(name?.let { stringResource(R.string.account_group_working, it) }
                    ?: stringResource(R.string.account_group_busy), style = MaterialTheme.typography.bodySmall)
            }
            if (pending != null && pending.canStop(current)) {
                TextButton(enabled = !stopping, onClick = {
                    if (!canPublish(presented)) return@TextButton
                    stopping = true
                    refreshTick++
                    stopJob = scope.launch {
                        try {
                            if (!canPublish(presented)) return@launch
                            val ok = session.interruptAccountGroup(workspace, initial, pending)
                            if (canPublish(presented)) failed = !ok
                        } finally {
                            if (canPublish(presented)) { stopping = false; refreshTick++ }
                        }
                    }
                }) { Text(stringResource(R.string.account_group_stop)) }
            }
            Text(stringResource(R.string.account_group_responder), style = MaterialTheme.typography.labelMedium)
            androidx.compose.foundation.lazy.LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                items(current.group.memberIds, key = { it }) { id ->
                    val name = labels.byId[id] ?: stringResource(R.string.account_group_unknown_sender)
                    FilterChip(selected = responder == id, enabled = pending == null && !sending && privacyPrompt == null && !current.group.busy,
                        modifier = Modifier.testTag("group-responder.$id"),
                        onClick = {
                            if (canPublish(presented)) session.editAccountGroupDraft(workspace,current.group,draft,id)?.let { responder = it.responder; failed = false; consentChanged = false }
                        }, label = { Text(name) })
                }
            }
            if (consentChanged)
                Text(stringResource(R.string.account_group_consent_changed), color = MaterialTheme.colorScheme.error)
            else if (!waitingForLedger && (failed || (pending != null && !current.group.busy && !sending && privacyPrompt == null)))
                Text(stringResource(if (pending != null) R.string.account_operation_retry else R.string.ui_something_went_wrong), color = MaterialTheme.colorScheme.error)
            else if (waitingForLedger && !current.group.busy && !pending.ledgerRunning(current))
                Text(stringResource(R.string.ui_something_went_wrong), color = MaterialTheme.colorScheme.error)
            Row(Modifier.fillMaxWidth().padding(bottom = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(draft, {
                    if (canPublish(presented)) session.editAccountGroupDraft(workspace,current.group,it,responder)?.let { saved -> draft = saved.draft; failed = false; consentChanged = false }
                },
                    enabled = pending == null && !sending && privacyPrompt == null, label = { Text(stringResource(R.string.account_group_message)) },
                    modifier = Modifier.weight(1f), maxLines = 4)
                if (!waitingForLedger) Button(enabled = !sending && privacyPrompt == null && !current.group.busy && (pending != null || AccountAgentRules.text(draft.trim())),
                    onClick = { submit() }) { Text(stringResource(if (pending != null) R.string.ui_retry else R.string.ui_send)) }
            }
        }
    }
    privacyPrompt?.takeIf { canPublish(it.presentation) && page?.matches(initial) == true }?.let { prompt ->
        AlertDialog(
            onDismissRequest = { if (privacyPrompt === prompt) privacyPrompt = null },
            title = { Text(verifiedLabel(page, canPublish(prompt.presentation))
                ?: stringResource(R.string.startupbot_privacy_title)) },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(stringResource(R.string.account_group_consent_disclosure))
                    Text(stringResource(if (prompt.capture.state.accepted) R.string.account_group_consent_state_on else R.string.account_group_consent_state_off), style = MaterialTheme.typography.labelLarge)
                    Text(stringResource(R.string.startupbot_chat_disclosure))
                    Row(Modifier.fillMaxWidth().toggleable(
                        value = prompt.capture.generalSharingAllowed,
                        enabled = !sending,
                        role = androidx.compose.ui.semantics.Role.Switch,
                        onValueChange = { enabled ->
                            // Group consent cannot authorize ordinary account sharing.
                            if (privacyPrompt === prompt && canPublish(prompt.presentation)) {
                                val changed = session.changeGeneralSharingForGroup(workspace, initial, prompt.capture, enabled)
                                privacyPrompt = changed?.let { prompt.copy(capture=it) }
                                if (changed == null) failed = true
                            }
                        },
                    ), verticalAlignment = Alignment.CenterVertically) {
                        Text(stringResource(R.string.startupbot_sharing), modifier = Modifier.weight(1f))
                        androidx.compose.material3.Switch(checked = prompt.capture.generalSharingAllowed, onCheckedChange = null)
                    }
                    Text(stringResource(R.string.account_group_consent_future))
                }
            },
            confirmButton = {
                TextButton(enabled = !sending && prompt.capture.generalSharingAllowed, onClick = { decidePrivacy(prompt,true) }) {
                    Text(stringResource(if (prompt.input != null) R.string.startupbot_allow_and_send else R.string.account_group_consent_allow))
                }
            },
            dismissButton = {
                androidx.compose.foundation.layout.FlowRow {
                    TextButton(onClick = { if (privacyPrompt === prompt) privacyPrompt = null }) {
                        Text(stringResource(R.string.ui_cancel))
                    }
                    if (prompt.capture.state.accepted) TextButton(enabled = !sending, onClick = { decidePrivacy(prompt,false) }) {
                        Text(stringResource(R.string.account_group_consent_revoke))
                    }
                }
            },
        )
    }
}
