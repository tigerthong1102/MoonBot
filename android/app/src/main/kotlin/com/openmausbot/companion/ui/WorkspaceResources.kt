package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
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
    TextButton(onClick = { open = true }) { Text("Workspace resources") }
    if (!open) return
    LaunchedEffect(scope, open, selected, vault, selected?.let { id -> state.bots.any { it.id == id } }) {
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
        title = { Text("Workspace resources") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                if (selected != null && session.allowsWorkspaceResources(scope, selected)) {
                    Text("Skills")
                    skills?.skills?.forEach { Text(it.name + if (it.enabled) " • Enabled" else " • Disabled", Modifier.padding(vertical = 4.dp)) }
                    if (skills == null) Text(if (loading) "Loading…" else "Unable to load")
                    Text("Memory")
                    memory?.index?.let { Text("Lines: "+it.lines+" / "+it.maxLines); Text("Bytes: "+it.bytes+" / "+it.maxBytes) }
                    if (memory == null) Text(if (loading) "Loading…" else "Unable to load")
                } else if (vault) {
                    credentials?.let { Text("Saved secrets: "+it.secrets.size); Text("Saved logins: "+it.logins.size) }
                    if (credentials == null) Text(if (loading) "Loading…" else "Unable to load")
                } else {
                    state.bots.forEach { bot -> TextButton(onClick = { selected = bot.id }) { Text(bot.name) } }
                    TextButton(onClick = { vault = true }) { Text("Vault") }
                    Text("Use chat attachments on this device. Manage workspace files on the connected computer.")
                }
            }
        },
        confirmButton = { TextButton(onClick = {
            if (selected != null || vault) { selected = null; vault = false; skills = null; memory = null; credentials = null }
            else open = false
        }) { Text(if (selected != null || vault) "Back" else "Close") } }
    )
}
