package com.openmausbot.companion.ui

import android.text.format.Formatter
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.openmausbot.companion.R
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.WorkspaceInventoryPath
import com.openmausbot.companion.core.WorkspaceSharedFiles
import com.openmausbot.companion.core.WorkspaceTeamFile
import com.openmausbot.companion.core.WorkspaceTeamFiles
import com.openmausbot.companion.core.mayReadTeamFileInventory
import com.openmausbot.companion.core.mayReadWorkspaceInventory

private sealed interface InventorySelection { data class Bot(val id: String) : InventorySelection; data class Team(val path: String) : InventorySelection }
private data class InventoryLoadKey(val clientEpoch: Long, val streamEpoch: Long, val refresh: Int, val selection: InventorySelection?, val active: Boolean)

@Composable internal fun WorkspaceInventoryScreen(connectionId: String, onBack: () -> Unit) {
    val session = LocalCompanion.current.session
    val context = LocalContext.current
    val connection by session.connection.collectAsState()
    val state by session.state.collectAsState()
    val status by session.status.collectAsState()
    val epoch by session.clientEpoch.collectAsState()
    val streamEpoch by session.pairedReadStreamEpoch.collectAsState()
    val streamLive by session.pairedReadStreamLive.collectAsState()
    var foreground by remember { mutableStateOf(false) }
    var refresh by remember(connectionId, epoch, streamEpoch) { mutableStateOf(0) }
    var selection by remember(connectionId, epoch, streamEpoch) { mutableStateOf<InventorySelection?>(null) }
    var shared by remember(connectionId, epoch, streamEpoch) { mutableStateOf<WorkspaceSharedFiles?>(null) }
    var folder by remember(connectionId, epoch, streamEpoch) { mutableStateOf<WorkspaceTeamFiles?>(null) }
    var loaded by remember(connectionId, epoch, streamEpoch) { mutableStateOf<InventoryLoadKey?>(null) }
    val authorized = connection?.id == connectionId && mayReadWorkspaceInventory(connection) && status == Session.Status.Live && streamLive && session.isCurrentPairedReadScope(connectionId, epoch, streamEpoch)
    val key = InventoryLoadKey(epoch, streamEpoch, refresh, selection, foreground && authorized)
    val bots = state.bots.filter { it.hidden != true }
    fun stillActive(): Boolean = foreground && session.connection.value?.id == connectionId && mayReadWorkspaceInventory(session.connection.value) && session.isCurrentPairedReadScope(connectionId, key.clientEpoch, key.streamEpoch) && refresh == key.refresh && selection == key.selection
    fun valid(target: InventorySelection): Boolean = when (target) {
        is InventorySelection.Bot -> session.state.value.bots.any { it.id == target.id && it.hidden != true }
        is InventorySelection.Team -> mayReadTeamFileInventory(session.connection.value)
    }
    fun back() {
        when (val target = selection) {
            is InventorySelection.Team -> selection = target.path.takeIf { it.isNotEmpty() }?.substringBeforeLast('/', "")?.let { InventorySelection.Team(it) }
            is InventorySelection.Bot -> selection = null
            null -> onBack()
        }
    }
    BackHandler(onBack = { back() })
    LifecycleResumeEffect(Unit) { foreground = true; onPauseOrDispose { foreground = false } }
    LaunchedEffect(key) {
        loaded = null; shared = null; folder = null
        val requested = key.selection ?: return@LaunchedEffect
        if (!key.active || !stillActive() || !valid(requested)) return@LaunchedEffect
        when (requested) {
            is InventorySelection.Bot -> {
                val result = session.workspaceSharedFiles(requested.id, connectionId, key.clientEpoch, key.streamEpoch)
                if (!stillActive() || !valid(requested)) return@LaunchedEffect
                shared = result
            }
            is InventorySelection.Team -> {
                val result = session.workspaceTeamFiles(requested.path, connectionId, key.clientEpoch, key.streamEpoch)
                if (!stillActive() || !valid(requested)) return@LaunchedEffect
                folder = result
            }
        }
        loaded = key
    }
    Column(modifier = Modifier.fillMaxSize()) {
        Row(modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            HeaderBackButton({ back() })
            Text(stringResource(R.string.workspace_inventory_title), style = MaterialTheme.typography.titleLarge, modifier = Modifier.weight(1f))
            TextButton(onClick = { refresh++ }, enabled = authorized && selection != null) { Text(stringResource(R.string.workspace_inventory_refresh)) }
        }
        HorizontalDivider()
        Column(modifier = Modifier.fillMaxWidth().weight(1f).verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            val target = selection
            when {
                !key.active -> Text(stringResource(R.string.workspace_inventory_error))
                target == null -> {
                    InventoryHeading(stringResource(R.string.workspace_inventory_shared))
                    if (bots.isEmpty()) Text(stringResource(R.string.workspace_inventory_no_bots))
                    bots.forEach { bot -> TextButton(onClick = { val chosen = InventorySelection.Bot(bot.id); if (stillActive() && valid(chosen)) selection = chosen }) {
                        Text(if (WorkspaceInventoryPath.safeName(bot.name)) bot.name else stringResource(R.string.workspace_inventory_bot))
                    } }
                    Text(stringResource(R.string.workspace_inventory_shared_hint), style = MaterialTheme.typography.bodySmall)
                    if (mayReadTeamFileInventory(connection)) {
                        HorizontalDivider()
                        TextButton(onClick = { if (stillActive() && mayReadTeamFileInventory(session.connection.value)) selection = InventorySelection.Team("") }) { Text(stringResource(R.string.workspace_inventory_team)) }
                        Text(stringResource(R.string.workspace_inventory_team_hint), style = MaterialTheme.typography.bodySmall)
                    }
                }
                !valid(target) -> Text(stringResource(R.string.workspace_inventory_error))
                loaded != key -> CircularProgressIndicator(modifier = Modifier.align(Alignment.CenterHorizontally))
                target is InventorySelection.Bot -> {
                    InventoryHeading(bots.firstOrNull { it.id == target.id }?.name?.takeIf(WorkspaceInventoryPath::safeName) ?: stringResource(R.string.workspace_inventory_shared))
                    val result = shared
                    when {
                        result == null -> Text(stringResource(R.string.workspace_inventory_error))
                        result.files.isEmpty() -> Text(stringResource(R.string.workspace_inventory_empty_shared))
                        else -> result.files.forEach { file -> Text(file.name ?: stringResource(R.string.workspace_inventory_file)); HorizontalDivider() }
                    }
                    if (result?.limited == true) Text(stringResource(R.string.workspace_inventory_limited), style = MaterialTheme.typography.bodySmall)
                    Text(stringResource(R.string.workspace_inventory_shared_hint), style = MaterialTheme.typography.bodySmall)
                    Text(stringResource(R.string.workspace_inventory_computer_hint), style = MaterialTheme.typography.bodySmall)
                }
                target is InventorySelection.Team -> {
                    InventoryHeading(target.path.substringAfterLast('/').takeIf { it.isNotEmpty() } ?: stringResource(R.string.workspace_inventory_team))
                    val result = folder
                    when {
                        result == null -> Text(stringResource(R.string.workspace_inventory_error))
                        result.entries.isEmpty() -> Text(stringResource(R.string.workspace_inventory_empty_folder))
                        else -> result.entries.forEach { entry ->
                            if (entry.kind == WorkspaceTeamFile.Kind.Folder) {
                                TextButton(onClick = {
                                    if (stillActive() && loaded == key && folder?.entries?.any { it.relativePath == entry.relativePath && it.kind == WorkspaceTeamFile.Kind.Folder } == true && mayReadTeamFileInventory(session.connection.value)) selection = InventorySelection.Team(entry.relativePath)
                                }) { Text(entry.name) }
                            } else Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                Text(entry.name); Text(Formatter.formatFileSize(context, entry.size), style = MaterialTheme.typography.bodySmall)
                            }
                            HorizontalDivider()
                        }
                    }
                    if (result?.limited == true) Text(stringResource(R.string.workspace_inventory_limited), style = MaterialTheme.typography.bodySmall)
                    Text(stringResource(R.string.workspace_inventory_team_hint), style = MaterialTheme.typography.bodySmall)
                    Text(stringResource(R.string.workspace_inventory_computer_hint), style = MaterialTheme.typography.bodySmall)
                }
            }
        }
    }
}
@Composable private fun InventoryHeading(title: String) { Text(title, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.primary) }
