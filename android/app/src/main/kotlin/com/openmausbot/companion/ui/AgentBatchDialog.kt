package com.openmausbot.companion.ui

import android.content.SharedPreferences
import android.widget.Toast
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.size
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.openmausbot.companion.R
import com.openmausbot.companion.core.AccountAgentWorkspace
import com.openmausbot.companion.core.AccountWorkspaceScope
import com.openmausbot.companion.core.AgentBatchCommand
import com.openmausbot.companion.storage.KeystoreTokenStore
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal object AgentBatchRequests {
    private fun key(workspace: AccountAgentWorkspace, command: AgentBatchCommand) =
        "agent-batch.${workspace.scope.owner.directoryKey}.${workspace.historyGeneration}." +
            "${command.count}.${command.mascotBody.orEmpty()}.${workspace.account}"

    @Synchronized
    fun reserve(prefs: SharedPreferences, workspace: AccountAgentWorkspace, command: AgentBatchCommand): UUID {
        val name = key(workspace, command)
        prefs.getString(name, null)?.let { return UUID.fromString(it) }
        val id = UUID.randomUUID()
        check(prefs.edit().putString(name, id.toString()).commit())
        return id
    }

    @Synchronized
    fun acknowledge(prefs: SharedPreferences, workspace: AccountAgentWorkspace, command: AgentBatchCommand, id: UUID) {
        val name = key(workspace, command)
        if (prefs.getString(name, null) == id.toString()) check(prefs.edit().remove(name).commit())
    }
}

internal class AgentBatchConfirmation {
    private var identity: AccountWorkspaceIdentity? = null

    suspend fun load(
        owner: AccountWorkspaceScope,
        current: () -> Boolean,
        discover: suspend (AccountWorkspaceScope) -> AccountAgentWorkspace?,
        permitted: (AccountAgentWorkspace) -> Boolean,
        onOwnerChanged: () -> Unit,
    ): AccountAgentWorkspace? {
        if (!current()) return null
        val fresh = discover(owner) ?: return null
        currentCoroutineContext().ensureActive()
        if (!current() || fresh.scope != owner) return null
        if (identity?.matches(fresh) == false) {
            onOwnerChanged()
            return null
        }
        if (identity == null) identity = AccountWorkspaceIdentity(fresh)
        return fresh.takeIf(permitted)
    }
}

@Composable
internal fun AgentBatchDialog(
    draft: String,
    chiefId: String,
    presented: () -> Boolean,
    onCreated: () -> Unit,
    onDismiss: () -> Unit,
) {
    val context = LocalContext.current.applicationContext
    val session = LocalCompanion.current.session
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val scope = rememberCoroutineScope()
    val current by rememberUpdatedState(presented)
    val connection by session.connection.collectAsState()
    val clientEpoch by session.clientEpoch.collectAsState()
    val liveEpoch by session.workspaceLiveEpoch.collectAsState()
    val status by session.status.collectAsState()
    val restore by session.restoreState.collectAsState()
    val state by session.state.collectAsState()
    val origin = remember(session) { session.connection.value?.id to session.clientEpoch.value }
    var refresh by remember { mutableIntStateOf(0) }
    val owner = remember(session, connection, clientEpoch, liveEpoch, status, restore, refresh) { session.accountWorkspaceScope }
    val eligible = !state.planOnly && state.bots.homeChief()?.id == chiefId
    val confirmation = remember(session, draft, chiefId) { AgentBatchConfirmation() }
    var command by remember(draft) { mutableStateOf<AgentBatchCommand?>(null) }
    var workspace by remember(owner, draft, chiefId, eligible, refresh) { mutableStateOf<AccountAgentWorkspace?>(null) }
    var loading by remember(owner, draft, chiefId, eligible, refresh) { mutableStateOf(true) }
    var sending by remember { mutableStateOf(false) }
    var unconfirmed by remember { mutableStateOf(false) }
    var active by remember { mutableStateOf(true) }
    fun visible() = active && scope.isActive && lifecycle.currentState == Lifecycle.State.RESUMED &&
        session.connection.value?.id == origin.first && session.clientEpoch.value == origin.second && current()
    fun dismiss() {
        active = false
        onDismiss()
    }
    DisposableEffect(lifecycle) {
        val observer = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_PAUSE) dismiss() }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    LaunchedEffect(owner, draft, chiefId, eligible, refresh) {
        if (command == null) command = withContext(Dispatchers.Default) {
            AgentBatchCommand.parse(draft) { AnimalCatalog.dictionary(context).exactCommandIcon(it) }
        }
        if (command != null && owner != null && eligible) {
            workspace = confirmation.load(
                owner, current = { visible() && session.accountWorkspaceScope == owner },
                discover = session::discoverAccountWorkspace,
                permitted = { session.permitsAgentBatch(it, chiefId) },
                onOwnerChanged = ::dismiss,
            )
        }
        loading = false
    }
    val batch = command
    val bound = workspace?.takeIf { it.scope == owner && eligible && session.permitsAgentBatch(it, chiefId) }
    val title = if (batch == null) stringResource(R.string.ui_create) else stringResource(R.string.account_group_count, batch.count)
    AlertDialog(
        onDismissRequest = { if (!sending) dismiss() },
        title = { Text(title) },
        text = {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                when {
                    loading || sending -> CircularProgressIndicator()
                    batch == null -> Text("2–100 " + AI_AGENTS_TITLE)
                    bound == null -> Text(stringResource(R.string.ui_something_went_wrong))
                    else -> {
                        val animals = AnimalCatalog.dictionary(context)
                        val language = animals.language(LocalConfiguration.current.locales[0])
                        val icon = batch.mascotBody?.let { animals.icons[it] }
                        if (icon != null) {
                            AnimalArt(icon.id, null, Modifier.size(64.dp))
                            Text(animals.label(icon, language))
                        } else Text(animals.text(language, "random"))
                        if (unconfirmed) Text(stringResource(R.string.account_operation_retry), color = MaterialTheme.colorScheme.error)
                    }
                }
            }
        },
        confirmButton = { key(owner, refresh) {
            if (batch != null && bound == null && owner != null && eligible && !loading && !sending) {
                TextButton(onClick = { if (visible()) refresh++ }) { Text(stringResource(R.string.ui_retry)) }
            }
            if (batch != null && bound != null && !loading && !sending) TextButton(onClick = {
                if (sending || !visible() || !session.permitsAgentBatch(bound, chiefId)) return@TextButton
                sending = true
                scope.launch {
                    try {
                        val (prefs, id) = withContext(Dispatchers.IO) {
                            val storage = KeystoreTokenStore.openPrefs(context)
                            storage to AgentBatchRequests.reserve(storage, bound, batch)
                        }
                        if (session.createAccountAgentBatch(bound, chiefId, batch, id, ::visible) && visible() &&
                            session.permitsAgentBatch(bound, chiefId)) {
                            onCreated()
                            dismiss()
                            session.refreshAccountAgents(bound)
                            Toast.makeText(context, context.getString(R.string.ui_done) + " · " + title, Toast.LENGTH_SHORT).show()
                            withContext(NonCancellable + Dispatchers.IO) {
                                AgentBatchRequests.acknowledge(prefs, bound, batch, id)
                            }
                        } else unconfirmed = true
                    } catch (cancel: CancellationException) {
                        throw cancel
                    } catch (_: Exception) {
                        unconfirmed = true
                    } finally {
                        sending = false
                    }
                }
            }) { Text(stringResource(if (unconfirmed) R.string.ui_try_again else R.string.ui_create)) }
        } },
        dismissButton = { TextButton(onClick = ::dismiss, enabled = !sending) { Text(stringResource(R.string.ui_cancel)) } },
    )
}
