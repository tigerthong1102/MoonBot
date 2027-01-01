package com.openmausbot.companion.ui

import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedTextField
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.openmausbot.companion.core.Bot
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.ui.draw.scale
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
private fun boardUsage(seats: Int?) = stringResource(R.string.ui_room_ken_board, seats?.let { (it * 2 - 1).coerceAtLeast(0).toString() } ?: "5–7")

@Composable
internal fun KenCouncilControls(room: Room, mode: RoomCouncilMode, enabled: Boolean, change: (RoomCouncilMode) -> Unit) {
    key(room.id, room.threadId) {
        var setup by remember { mutableStateOf(false) }
        var enabling by remember { mutableStateOf(false) }
        var menu by remember { mutableStateOf(false) }
        var twin by remember { mutableStateOf(false) }
        val connection by LocalCompanion.current.session.connection.collectAsState()
        val ordinary = mode == RoomCouncilMode.INDEPENDENT || mode == RoomCouncilMode.CRITIQUE
        val board = room.kenBoardAvailable && room.kenBoardState != null
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            BoardToggle("AI Council", if (board) boardUsage(room.kenBoardIds?.size) else "AI Council", mode.hasBoard || (setup && enabling) || ordinary, enabled) {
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
                        Icon(Icons.Filled.Settings, stringResource(R.string.ui_settings), Modifier.size(19.dp),
                            tint = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                        DropdownMenuItem(text = { Text("AI Council", style = MaterialTheme.typography.bodyMedium) }, onClick = { menu = false; enabling = false; setup = true })
                        if (connection?.isMobileAccount == false) {
                            DropdownMenuItem(text = { Text("AI Twin", style = MaterialTheme.typography.bodyMedium) }, onClick = { menu = false; twin = true })
                        }
                    }
                }
                if (mode.hasBoard && (room.kenBoardIds?.size ?: 0) > 4) {
                    Text(boardUsage(room.kenBoardIds?.size), style = MaterialTheme.typography.bodySmall)
                }
            } else if (ordinary) {
                FilterChip(mode == RoomCouncilMode.CRITIQUE,
                    { change(if (mode == RoomCouncilMode.CRITIQUE) RoomCouncilMode.INDEPENDENT else RoomCouncilMode.CRITIQUE) },
                    { Text(stringResource(R.string.ui_room_council_critique)) }, enabled = enabled)
            }
        }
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
        Text(label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Switch(checked = selected, onCheckedChange = null, enabled = enabled, modifier = Modifier.scale(0.82f))
    }
}

@Composable
private fun AdvisorSetup(room: Room, finish: (Boolean) -> Unit) {
    val session = LocalCompanion.current.session
    val state by session.state.collectAsState()
    val scope = rememberCoroutineScope()
    val original = remember { room }
    val owner = remember { session.connection.value?.id }
    val epoch = remember { session.clientEpoch.value }
    val stream by session.pairedReadStreamEpoch.collectAsState()
    val live by session.pairedReadStreamLive.collectAsState()
    val language = LocalConfiguration.current.locales[0].toLanguageTag()
    val connection by session.connection.collectAsState()
    fun current() = session.connection.value?.id == owner && session.clientEpoch.value == epoch
    val canEditDefault = connection?.canAdministerComputer == true && current()
    fun canCreate(greeting: Long = stream) = current() && original.kenBoardTasks != null && owner != null && session.connection.value?.canAdministerComputer == true &&
        session.isCurrentPairedReadScope(owner, epoch, greeting)
    var creating by remember(stream, live) { mutableStateOf(false) }
    var newTask by remember(stream, live) { mutableStateOf("") }
    var added by remember { mutableStateOf(emptySet<String>()) }
    var tasks by remember { mutableStateOf(original.kenBoardTasks.orEmpty()) }
    val roster = state.bots.filter { it.hidden != true }
    val initial = roster.filter {
        it.councilRole != null || it.id in original.kenBoardIds.orEmpty()
    }
    val qualifiers = directoryBotQualifiers(state.bots)
    val leaders = initial.filter { it.councilRole == "Ken" }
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
        for (bot in initial.filter { it.id in original.memberIds } + initial) {
            val role = bot.councilRole ?: continue
            if (role != "Ken" && role != "Advisor" && used.size < 2 &&
                independent(role, bot.modelSelection.model, key) && used.add(role)) add.add(bot.id)
        }
        mutableStateOf(original.kenBoardIds?.intersect(original.memberIds.toSet()) ?: add.toSet())
    }
    val options = roster.filter { it.councilRole != null || it.id in picked || it.id in added || it.id in original.kenBoardIds.orEmpty() }
    var editing by remember { mutableStateOf<Bot?>(null) }
    editing?.takeIf { canEditDefault }?.let { bot ->
        AgentProfileSheet(bot, modelOnly = true, councilDefault = true, onDismiss = { editing = null }, onOpenOverview = { editing = null })
        return
    }
    var pending by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    val members = picked
    val leader = chair(members)
    val key = leader?.modelSelection?.model?.let(::modelKey)
    fun seat(bot: Bot) = if (bot.councilRole == "Ken") "Ken" else modelKey(bot.modelSelection.model).ifBlank { bot.councilRole.orEmpty() }
    val roles = options.filter { it.councilRole != null && it.id in members && independent(it.councilRole, it.modelSelection.model, key) }
        .map(::seat).toSet()
    val unchanged = current() && original.memberIds == room.memberIds && original.kenBoardIds == room.kenBoardIds && original.kenBoardTasks == room.kenBoardTasks
    val enough = unchanged && leader != null && roles.size >= 3 && roles.size == picked.size
    if (creating && canEditDefault) {
        AlertDialog(
            onDismissRequest = { creating = false },
            title = { Text(stringResource(R.string.ui_new_bot)) },
            text = {
                OutlinedTextField(value = newTask, onValueChange = { if (it.length <= 500) newTask = it },
                    singleLine = true, label = { Text(stringResource(R.string.ui_what_should_the_agent_do)) })
            },
            dismissButton = { TextButton(onClick = { creating = false; newTask = "" }) { Text(stringResource(R.string.ui_cancel)) } },
            confirmButton = {
                TextButton(enabled = live && canCreate() && unchanged && !pending, onClick = {
                    if (pending || !canCreate()) return@TextButton
                    val greeting = stream
                    creating = false
                    pending = true
                    failed = false
                    scope.launch {
                        try {
                            if (!canCreate(greeting)) return@launch
                            val bot = session.createBot(language, councilAdvisor = true)
                            ensureActive()
                            if (bot == null || !canCreate(greeting)) failed = true else {
                                tasks = tasks + (bot.id to newTask)
                                newTask = ""
                                added = added + bot.id
                                picked = picked + bot.id
                                editing = bot
                            }
                        } finally { pending = false }
                    }
                }) { Text(stringResource(R.string.ui_create)) }
            },
        )
        return
    }
    AlertDialog(
        onDismissRequest = { if (!pending) finish(false) },
        title = {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(stringResource(R.string.ui_room_council))
                    if (enough) Text(boardUsage(picked.size), style = MaterialTheme.typography.bodySmall)
                }
                if (canEditDefault) IconButton(modifier = Modifier.testTag("council-add"),
                    enabled = !pending && live && unchanged && canCreate(), onClick = { creating = true }) {
                    Icon(Icons.Filled.Add, stringResource(R.string.ui_new_bot))
                }
            }
        },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(stringResource(R.string.ui_council_setup))
                (picked - options.map { it.id }.toSet()).forEach { id ->
                    TextButton(enabled = !pending, onClick = { picked = picked - id }) {
                        Text(stringResource(R.string.ui_remove, stringResource(R.string.ui_agent)))
                    }
                }
                options.forEach { bot ->
                    val checked = bot.id in picked
                    val memberName = listOfNotNull(bot.name, qualifiers[bot.id]).joinToString(" · ")
                    val model = bot.modelSelection.model.trim().ifEmpty { stringResource(R.string.reading_default) }
                    val invalid = bot.councilRole == null || !independent(bot.councilRole, bot.modelSelection.model, key) ||
                        options.any { it.id != bot.id && it.id in picked && seat(it) == seat(bot) }
                    HorizontalDivider()
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Row(
                            Modifier.weight(1f).heightIn(min = 48.dp).toggleable(
                                value = checked, enabled = !pending && unchanged && (checked || !invalid), role = Role.Checkbox,
                                onValueChange = { picked = if (it) picked + bot.id else picked - bot.id; failed = false },
                            ), verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Checkbox(checked, null, enabled = !pending && unchanged && (checked || !invalid))
                            Column(Modifier.weight(1f)) {
                                Text(memberName, fontSize = CompanionType.content)
                                Text(model, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                            if (checked && invalid) Icon(Icons.Filled.Warning, stringResource(R.string.ui_council_missing),
                                Modifier.size(18.dp), tint = MaterialTheme.colorScheme.error)
                        }
                        if (canEditDefault) IconButton(enabled = !pending, onClick = { editing = bot }) {
                            Icon(Icons.Filled.Settings, stringResource(R.string.ui_open_chat_settings, memberName), Modifier.size(18.dp))
                        }
                    }
                    if (original.kenBoardTasks != null && checked && bot.councilRole != "Ken") {
                        val label = stringResource(R.string.ui_what_should_the_agent_do)
                        OutlinedTextField(
                            value = tasks[bot.id].orEmpty(),
                            onValueChange = { if (it.length <= 500) { tasks = tasks + (bot.id to it); failed = false } },
                            label = { Text(label) },
                            singleLine = true, enabled = !pending && unchanged,
                            modifier = Modifier.testTag("council-task-" + bot.id).semantics { contentDescription = "$memberName · $label" },
                        )
                    }
                }
                if (!enough) Text(stringResource(R.string.ui_council_missing))
                if (failed || !unchanged) Text(stringResource(R.string.ui_try_again), color = MaterialTheme.colorScheme.error)
            }
        },
        confirmButton = {
            TextButton(enabled = enough && !pending, onClick = {
                pending = true
                scope.launch {
                    val duties = tasks.filter { (id, task) -> id in picked && id != leader?.id && task.isNotBlank() }.mapValues { it.value.trim() }
                    val advisors = options.filter { it.id in picked }
                    val ids = advisors.map { it.id }
                    val result = if (current()) session.addAdvisors(original, advisors, duties) else null
                    ensureActive()
                    pending = false
                    if (result?.kenBoardState == "ready" && result.kenBoardIds == ids && result.kenBoardTasks.orEmpty() == duties) finish(true) else failed = true
                }
            }) { Text(stringResource(R.string.ui_save)) }
        },
        dismissButton = { TextButton(enabled = !pending, onClick = { finish(false) }) { Text(stringResource(R.string.ui_cancel)) } },
    )
}

@Composable
internal fun KenTaskStatus(room: Room, task: com.openmausbot.companion.core.BotTask, close: () -> Unit) {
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
            confirmButton = { androidx.compose.material3.IconButton(onClick = { source = false }) { CompactGlyph(R.string.ui_ken_status_close) } },
            text = { SelectionContainer { MarkdownText(body, modifier = Modifier.verticalScroll(rememberScrollState()), preserveLineBreaks = true, openLink = {}) } },
        )
        return
    }
    fun date(at: Double) = java.text.DateFormat.getDateTimeInstance().format(java.util.Date(at.toLong()))
    AlertDialog(
        onDismissRequest = close,
        title = { Text(stringResource(R.string.ui_ken_status_title)) },
        confirmButton = { androidx.compose.material3.IconButton(onClick = close) { CompactGlyph(R.string.ui_ken_status_close) } },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(room.name, fontSize = CompanionType.content)
                Text(task.title, style = MaterialTheme.typography.titleMedium, fontSize = CompanionType.content)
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
