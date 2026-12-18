package com.openmausbot.companion.ui

import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.openmausbot.companion.core.Bot
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.selection.toggleable
import androidx.compose.ui.semantics.Role
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.Message
import com.openmausbot.companion.core.Room
import com.openmausbot.companion.core.RoomCouncilMode
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

@Composable
internal fun KenCouncilControls(room: Room, mode: RoomCouncilMode, enabled: Boolean, change: (RoomCouncilMode) -> Unit) {
    key(room.id, room.threadId) {
        var setup by remember { mutableStateOf(false) }
        var enabling by remember { mutableStateOf(false) }
        var menu by remember { mutableStateOf(false) }
        var status by remember { mutableStateOf(false) }
        val task = room.tasks?.find { it.threadId == room.threadId && it.archivedAt == null }
        var twin by remember { mutableStateOf(false) }
        val connection by LocalCompanion.current.session.connection.collectAsState()
        val ordinary = mode == RoomCouncilMode.INDEPENDENT || mode == RoomCouncilMode.CRITIQUE
        val board = room.kenBoardAvailable && room.kenBoardState != null
        FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            BoardToggle("AI Council", if (board) stringResource(R.string.ui_room_ken_board) else "AI Council", mode.hasBoard || (setup && enabling) || ordinary, enabled) {
                if (!it) change(if (mode.hasTwin) RoomCouncilMode.TWIN else RoomCouncilMode.OFF)
                else if (!board) change(RoomCouncilMode.INDEPENDENT)
                else if (room.kenBoardState == "ready") change(if (mode.hasTwin) RoomCouncilMode.COMBINED else RoomCouncilMode.BOARD)
                else { enabling = true; setup = true }
            }
            if (board) {
                BoardToggle("AI Twin", stringResource(R.string.ui_council_twin), mode.hasTwin, enabled) {
                    if (mode.hasBoard) change(if (it) RoomCouncilMode.COMBINED else RoomCouncilMode.BOARD)
                    else change(if (it) RoomCouncilMode.TWIN else RoomCouncilMode.OFF)
                }
                Box {
                    IconButton(onClick = { menu = true }) {
                        Icon(Icons.Filled.Settings, stringResource(R.string.ui_settings), Modifier.size(18.dp),
                            tint = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                        DropdownMenuItem(text = { Text("AI Council") }, onClick = { menu = false; enabling = false; setup = true })
                        if (connection?.isMobileAccount == false) {
                            DropdownMenuItem(text = { Text("AI Twin") }, onClick = { menu = false; twin = true })
                        }
                        if (task != null) DropdownMenuItem(text = { Text(stringResource(R.string.ui_ken_status_title)) },
                            onClick = { menu = false; status = true })
                    }
                }
            } else if (ordinary) {
                FilterChip(mode == RoomCouncilMode.CRITIQUE,
                    { change(if (mode == RoomCouncilMode.CRITIQUE) RoomCouncilMode.INDEPENDENT else RoomCouncilMode.CRITIQUE) },
                    { Text(stringResource(R.string.ui_room_council_critique)) }, enabled = enabled)
            }
        }
        if (mode == RoomCouncilMode.COMBINED) Text(stringResource(R.string.ui_council_share_twin), style = MaterialTheme.typography.bodySmall)
        if (status && task != null) KenTaskStatus(room, task) { status = false }
        if (twin && connection?.isMobileAccount == false) {
            Dialog(onDismissRequest = { twin = false }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
                key(connection?.id) { AiTwinScreen { twin = false } }
            }
        }
        if (setup) AdvisorSetup(room) { saved ->
            setup = false
            if (saved && enabling) change(if (mode.hasTwin) RoomCouncilMode.COMBINED else RoomCouncilMode.BOARD)
        }
    }
}

@Composable
private fun BoardToggle(label: String, hint: String, selected: Boolean, enabled: Boolean, onChange: (Boolean) -> Unit) {
    Row(
        Modifier.heightIn(min = 48.dp).semantics { contentDescription = "$label. $hint" }.toggleable(value = selected, enabled = enabled, role = Role.Switch, onValueChange = onChange),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text(label, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Switch(checked = selected, onCheckedChange = null, enabled = enabled)
    }
}

@Composable
private fun AdvisorSetup(room: Room, finish: (Boolean) -> Unit) {
    val session = LocalCompanion.current.session
    val state by session.state.collectAsState()
    val scope = rememberCoroutineScope()
    val original = remember { room }
    val options = state.bots.filter { it.hidden != true && it.councilRole != null }
    val leaders = options.filter { it.councilRole == "Ken" }
    fun chair(ids: Collection<String>) = leaders.filter { it.id in ids }.let { current ->
        current.singleOrNull() ?: current.find { original.defaultResponder.kind == "member" && it.id == original.defaultResponder.botId }
    }
    fun modelKey(model: String) = model.trim().substringAfterLast('/').lowercase()
    fun independent(role: String?, model: String, key: String?) =
        role == "Ken" || key.isNullOrBlank() || modelKey(model) != key

    var picked by remember {
        val add = mutableSetOf<String>()
        (chair(original.memberIds) ?: leaders.singleOrNull())?.let { add.add(it.id) }
        val key = chair(add)?.modelSelection?.model?.let(::modelKey)
        val used = mutableSetOf<String>()
        for (bot in options.filter { it.id in original.memberIds } + options) {
            val role = bot.councilRole ?: continue
            if (role != "Ken" && (bot.id in original.memberIds || used.size < 2) &&
                independent(role, bot.modelSelection.model, key) && used.add(role)) add.add(bot.id)
        }
        val saved = original.kenBoardIds?.filter { it in original.memberIds && options.any { bot -> bot.id == it } }
        mutableStateOf(saved?.toSet() ?: add.toSet())
    }
    var editing by remember { mutableStateOf<Bot?>(null) }
    editing?.let { bot ->
        AgentProfileSheet(bot, modelOnly = true, onDismiss = { editing = null }, onOpenOverview = { editing = null })
        return
    }
    var pending by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    val members = picked
    val leader = chair(members)
    val key = leader?.modelSelection?.model?.let(::modelKey)
    fun seat(bot: Bot) = if (bot.councilRole == "Ken") "Ken" else modelKey(bot.modelSelection.model).ifBlank { bot.councilRole.orEmpty() }
    val roles = options.filter { it.id in members && independent(it.councilRole, it.modelSelection.model, key) }
        .map(::seat).toSet()
    val enough = leader != null && roles.size in 3..4 && roles.size == picked.size && original.memberIds == room.memberIds && original.kenBoardIds == room.kenBoardIds
    AlertDialog(
        onDismissRequest = { if (!pending) finish(false) },
        title = { Text(stringResource(R.string.ui_room_council)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(stringResource(R.string.ui_council_setup))
                Text(stringResource(R.string.ui_room_ken_board), style = MaterialTheme.typography.bodySmall)
                options.forEach { bot ->
                    val checked = bot.id in picked
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(checked, { picked = if (it) picked + bot.id else picked - bot.id },
                            enabled = !pending && (checked || (picked.size < 4 && seat(bot) !in roles && independent(bot.councilRole, bot.modelSelection.model, key))))
                        Text(listOfNotNull(bot.name, bot.councilRole, bot.modelSelection.model.takeIf { it.isNotBlank() }).joinToString(" · "), Modifier.weight(1f))
                        IconButton(enabled = !pending, onClick = { editing = bot }) {
                            Icon(Icons.Filled.Settings, stringResource(R.string.ui_model), Modifier.size(18.dp))
                        }
                    }
                }
                if (!enough || failed) Text(stringResource(R.string.ui_council_missing))
            }
        },
        confirmButton = {
            TextButton(enabled = enough && !pending, onClick = {
                pending = true
                scope.launch {
                    val result = session.addAdvisors(original, options.map { it.id }.filter { it in picked })
                    ensureActive()
                    pending = false
                    if (result?.kenBoardState == "ready") finish(true) else failed = true
                }
            }) { Text(stringResource(R.string.ui_save)) }
        },
        dismissButton = { TextButton(enabled = !pending, onClick = { finish(false) }) { Text(stringResource(R.string.ui_cancel)) } },
    )
}

@Composable
private fun KenTaskStatus(room: Room, task: com.openmausbot.companion.core.BotTask, close: () -> Unit) {
    val phase = when {
        task.closedAt != null -> R.string.ui_ken_status_closed
        task.activity == "waiting-on-you" -> R.string.ui_ken_status_waiting
        task.working == true -> R.string.ui_ken_status_working
        !task.kenBrief?.blocker.isNullOrEmpty() -> R.string.ui_ken_status_blocked
        task.kenPulse == "issue" -> R.string.ui_ken_status_issue
        task.kenPulse == "reply" -> R.string.ui_ken_status_reply
        else -> R.string.ui_ken_status_open
    }
    val state by LocalCompanion.current.session.state.collectAsState()
    val report = state.visibleTranscript(task.threadId).lastOrNull {
        it.role == Message.Role.BOT && it.kind == Message.Kind.TEXT && it.kenDecision != null &&
            it.at > (task.kenBrief?.at ?: 0.0) && it.text != null
    }
    var source by remember(report?.id) { mutableStateOf(false) }
    val body = report?.text.orEmpty()
    if (source && body.isNotBlank()) {
        AlertDialog(
            onDismissRequest = { source = false },
            title = { Text(stringResource(R.string.ui_ken_status_source)) },
            confirmButton = { TextButton(onClick = { source = false }) { Text(stringResource(R.string.ui_ken_status_close)) } },
            text = { SelectionContainer { MarkdownText(body, modifier = Modifier.verticalScroll(rememberScrollState()), openLink = {}) } },
        )
        return
    }
    fun date(at: Double) = java.text.DateFormat.getDateTimeInstance().format(java.util.Date(at.toLong()))
    AlertDialog(
        onDismissRequest = close,
        title = { Text(stringResource(R.string.ui_ken_status_title)) },
        confirmButton = { TextButton(onClick = close) { Text(stringResource(R.string.ui_ken_status_close)) } },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(room.name, style = MaterialTheme.typography.labelMedium)
                Text(task.title, style = MaterialTheme.typography.titleMedium)
                room.description?.takeIf { it.isNotBlank() }?.let { Text(it) }
                Text(stringResource(phase), style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary)
                if (report != null && body.isNotBlank()) {
                    androidx.compose.material3.HorizontalDivider()
                    Text("Ken · " + date(report.at), style = MaterialTheme.typography.labelLarge)
                    body.lineSequence().filter { it.isNotBlank() }.drop(if (report.kenDecision == "solo") 0 else 1).take(3).toList().forEach {
                        MarkdownText(it, openLink = {})
                    }
                    TextButton(onClick = { source = true }) { Text(stringResource(R.string.ui_ken_status_source)) }
                }
                androidx.compose.material3.HorizontalDivider()
                Text(stringResource(R.string.ui_ken_status_notes), style = MaterialTheme.typography.titleSmall)
                task.kenBrief?.let {
                    Text(stringResource(R.string.ui_ken_status_updated) + " · " + date(it.at),
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                listOf(
                    R.string.ui_ken_status_progress to task.kenBrief?.progress,
                    R.string.ui_ken_status_blocker to task.kenBrief?.blocker,
                    R.string.ui_ken_status_next to task.kenBrief?.next,
                ).forEach { (heading, value) ->
                    Text(stringResource(heading), style = MaterialTheme.typography.labelLarge)
                    Text(value?.takeIf { it.isNotBlank() } ?: "—")
                }
            }
        },
    )
}
