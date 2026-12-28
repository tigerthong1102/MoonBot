package com.openmausbot.companion.ui

import androidx.compose.ui.Alignment
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import com.openmausbot.companion.R
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.WorkspaceSkills
import com.openmausbot.companion.core.WorkspaceMemoryCapacity
import com.openmausbot.companion.core.WorkspaceVaultIndex

@Composable
internal fun WorkspaceResourcesButton(session: Session) {
    val connection by session.connection.collectAsState()
    val state by session.state.collectAsState()
    val status by session.status.collectAsState()
    val epoch by session.clientEpoch.collectAsState()
    val liveEpoch by session.workspaceLiveEpoch.collectAsState()
    val restoreState by session.restoreState.collectAsState()
    val scope = remember(connection, status, epoch, liveEpoch, restoreState) { session.workspaceResourceScope }
    var open by remember(scope) { mutableStateOf(false) }
    var selected by remember(scope) { mutableStateOf<String?>(null) }
    var vault by remember(scope) { mutableStateOf(false) }
    var skills by remember(scope, selected) { mutableStateOf<WorkspaceSkills?>(null) }
    var memory by remember(scope, selected) { mutableStateOf<WorkspaceMemoryCapacity?>(null) }
    var credentials by remember(scope, vault) { mutableStateOf<WorkspaceVaultIndex?>(null) }
    var loading by remember(scope) { mutableStateOf(false) }
    if (scope == null || !session.allowsWorkspaceResources(scope)) return
    TextButton(onClick = { open = true }) { Text(stringResource(R.string.workspace_resources)) }
    if (!open) return
    LaunchedEffect(scope, open, selected, vault, selected?.let { id -> state.bots.any { it.id == id && it.hidden != true } }) {
        loading = true
        try {
            val botId = selected
            if (botId != null) {
                if (!session.allowsWorkspaceResources(scope, botId)) {
                    skills = null; memory = null; selected = null
                    return@LaunchedEffect
                }
                val nextSkills = session.loadWorkspaceSkills(botId, scope)
                val nextMemory = session.loadWorkspaceMemoryCapacity(botId, scope)
                if (session.allowsWorkspaceResources(scope, botId) && selected == botId && open) {
                    skills = nextSkills
                    memory = nextMemory
                }
            } else if (vault) {
                val next = session.loadWorkspaceVaultIndex(scope)
                if (session.allowsWorkspaceResources(scope) && vault && open) credentials = next
            }
        } finally { loading = false }
    }
    AlertDialog(
        onDismissRequest = { open = false; selected = null; vault = false; skills = null; memory = null; credentials = null },
        title = {
            val label = stringResource(R.string.workspace_resources)
            if (selected != null || vault) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    HeaderBackButton(onBack = { selected = null; vault = false; skills = null; memory = null; credentials = null })
                    Text(label)
                }
            } else DismissibleSheetTitle(label, { open = false })
        },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                if (selected != null && session.allowsWorkspaceResources(scope, selected)) {
                    Text(stringResource(R.string.workspace_resource_skills))
                    if (skills?.skills?.isEmpty() == true) Text(stringResource(R.string.workspace_resource_no_skills))
                    skills?.skills?.forEach { Text(stringResource(R.string.workspace_resource_skill_status, it.name, stringResource(if (it.enabled) R.string.workspace_resource_enabled else R.string.workspace_resource_disabled)), Modifier.padding(vertical = 4.dp)) }
                    if (skills == null) Text(stringResource(if (loading) R.string.workspace_resource_loading else R.string.workspace_resource_unavailable))
                    Text(stringResource(R.string.workspace_resource_memory))
                    memory?.index?.let { Text(stringResource(R.string.workspace_resource_line_count, it.lines, it.maxLines)); Text(stringResource(R.string.workspace_resource_byte_count, it.bytes, it.maxBytes)) }
                    if (memory == null) Text(stringResource(if (loading) R.string.workspace_resource_loading else R.string.workspace_resource_unavailable))
                } else if (vault) {
                    credentials?.let { Text(stringResource(R.string.workspace_resource_secret_count, it.secrets.size)); Text(stringResource(R.string.workspace_resource_login_count, it.logins.size)) }
                    if (credentials == null) Text(stringResource(if (loading) R.string.workspace_resource_loading else R.string.workspace_resource_unavailable))
                } else {
                    state.bots.filter { it.hidden != true }.forEach { bot -> TextButton(onClick = { selected = bot.id }) { Text(bot.name) } }
                    TextButton(onClick = { vault = true }) { Text(stringResource(R.string.workspace_resource_vault)) }
                    Text(stringResource(R.string.workspace_resource_files_help))
                }
            }
        },
        confirmButton = {},
    )
}
