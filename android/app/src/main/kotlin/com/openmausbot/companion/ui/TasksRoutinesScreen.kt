// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ExitToApp
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.Chat
import com.openmausbot.companion.core.NotificationTarget
import com.openmausbot.companion.core.Routine
import com.openmausbot.companion.core.RoutineRun
import com.openmausbot.companion.core.RoutineRunAction
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.sameReceipt
import kotlinx.coroutines.launch

@Composable
private fun RoutinesHeader(onBack: () -> Unit, onNewRoutine: (() -> Unit)? = null) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        HeaderBackButton(onBack)
        Text(
            text = stringResource(R.string.ui_threads_routines),
            fontSize = CompanionType.title,
            fontWeight = FontWeight.SemiBold,
            modifier = Modifier.weight(1f),
        )
        if (onNewRoutine != null) {
            ChromeButton(
                icon = Icons.Filled.Add,
                contentDescription = stringResource(R.string.ui_new_routine),
                onClick = onNewRoutine,
                size = 36.dp,
                glyph = 18.dp,
            )
        }
    }
    HorizontalDivider()
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun TasksRoutinesScreen(onBack: () -> Unit, onOpenChat: (Chat) -> Unit) {
    val session = LocalCompanion.current.session
    val connection by session.connection.collectAsState()
    val selected = connection
    if (selected == null) {
        RoutinesHeader(onBack)
        return
    }
    if (selected.serverEnvironmentId?.startsWith("startupbot-mobile:") == true) {
        Column(modifier = Modifier.fillMaxSize()) {
            RoutinesHeader(onBack)
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 24.dp, vertical = 24.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                ManagedAiScheduleButton(session,selected.id)
                BusinessReportButton(previewOnly = true) {}
                Text(stringResource(R.string.mobile_routines_unavailable), style = MaterialTheme.typography.titleLarge)
                Text(stringResource(R.string.mobile_routines_connect_host), style = MaterialTheme.typography.bodyMedium)
            }
        }
        return
    }
    key(selected.id) { HostRoutinesScreen(onBack, onOpenChat) }
}

private data class RoutineReceiptRequest(val run: RoutineRun, val action: RoutineRunAction, val scope: Session.RoutineRunScope)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun HostRoutinesScreen(onBack: () -> Unit, onOpenChat: (Chat) -> Unit) {
    val session = LocalCompanion.current.session
    val state by session.state.collectAsState()
    val scope = rememberCoroutineScope()
    val connectionId = remember { session.connection.value?.id }
    var showingCalendar by remember(connectionId) { mutableStateOf(false) }
    if (showingCalendar) {
        key(connectionId) { RoutineCalendarScreen { showingCalendar = false } }
        return
    }
    val status by session.status.collectAsState()
    val clientEpoch by session.clientEpoch.collectAsState()
    val streamEpoch by session.routineRunStreamEpoch.collectAsState()
    val liveReceiptScope = remember(status, clientEpoch, streamEpoch, connectionId) { session.routineRunScope() }
    val uncertainReceipt = stringResource(R.string.routine_receipt_uncertain)
    var receiptScope by remember { mutableStateOf<Session.RoutineRunScope?>(null) }
    var runConfirmation by remember { mutableStateOf<RoutineReceiptRequest?>(null) }
    var busyReceipt by remember { mutableStateOf<RoutineReceiptRequest?>(null) }
    var reloadRevision by remember { mutableStateOf(0L) }

    var routines by remember { mutableStateOf<List<Routine>>(emptyList()) }
    var runs by remember { mutableStateOf<List<RoutineRun>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var refreshing by remember { mutableStateOf(false) }
    var editor by rememberSaveable(stateSaver = RoutineEditorTarget.Saver) {
        mutableStateOf<RoutineEditorTarget?>(null)
    }
    var deleting by remember { mutableStateOf<Routine?>(null) }

    suspend fun reload() {
        if (connectionId == null || session.connection.value?.id != connectionId) { loading = false; return }
        val origin = session.routineRunScope()
        val epoch = session.clientEpoch.value
        val revision = ++reloadRevision
        loading = true
        val loaded = session.loadRoutines()
        if (session.connection.value?.id != connectionId || session.clientEpoch.value != epoch ||
            session.routineRunScope() != origin || reloadRevision != revision) return
        routines = RoutineRules.sorted(loaded.routines)
        runs = loaded.runs
        receiptScope = origin
        loading = false
    }

    LaunchedEffect(liveReceiptScope) {
        if (receiptScope != liveReceiptScope) {
            receiptScope = null
            runConfirmation = null
            busyReceipt = null
            runs = emptyList()
        }
        reload()
    }

    val canManageReceipts = receiptScope != null && receiptScope == liveReceiptScope && !loading && busyReceipt == null

    fun performReceipt(request: RoutineReceiptRequest) {
        if (loading || busyReceipt != null || receiptScope != request.scope ||
            session.routineRunScope() != request.scope ||
            runs.none { it.sameReceipt(request.run) && request.action.permits(it) }) return
        busyReceipt = request
        scope.launch {
            try {
                val changed = session.changeRoutineRun(request.run, request.action, request.scope)
                if (busyReceipt != request || receiptScope != request.scope || session.routineRunScope() != request.scope) return@launch
                if (changed != null) {
                    runs = runs.map { if (it.sameReceipt(changed)) changed else it }
                    reload()
                } else {
                    receiptScope = null
                    reloadRevision++
                    loading = false
                    if (session.actionError == null || session.actionError == "Could not confirm this action. Refresh and check the source before trying again.") {
                        session.actionError = uncertainReceipt
                    }
                }
            } finally {
                if (busyReceipt == request && session.routineRunScope() == request.scope) busyReceipt = null
            }
        }
    }

    fun requestReceipt(run: RoutineRun, action: RoutineRunAction) {
        val origin = receiptScope ?: return
        if (!canManageReceipts || session.routineRunScope() != origin || !action.permits(run)) return
        val request = RoutineReceiptRequest(run, action, origin)
        if (action == RoutineRunAction.CANCEL) runConfirmation = request else performReceipt(request)
    }

    val visibleRoutines = routines
    val showEmpty = !loading
    val receipts = remember(runs) { RoutineRules.receipts(runs) }

    Column(modifier = Modifier.fillMaxSize()) {
        RoutinesHeader(onBack) { editor = RoutineEditorTarget.new() }

        PullToRefreshBox(
            isRefreshing = refreshing,
            onRefresh = {
                scope.launch {
                    refreshing = true
                    reload()
                    refreshing = false
                }
            },
            modifier = Modifier.fillMaxSize(),
        ) {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(top = 16.dp, bottom = 32.dp),
                verticalArrangement = Arrangement.spacedBy(18.dp),
            ) {
                item(key = "reports") {
                    BusinessReportButton(previewOnly = false) { scope.launch { reload() } }
                }
                item(key = "explainer") {
                    FormSection(header = null, footer = stringResource(R.string.ui_routinerules_header_footer)) {
                        IconNote(
                            text = stringResource(R.string.ui_routinerules_header_task),
                            painter = R.drawable.ic_chat_bubbles,
                            tint = MaterialTheme.colorScheme.onSurface,
                        )
                        IconNote(
                            text = stringResource(R.string.ui_routinerules_header_routine),
                            painter = R.drawable.ic_schedule,
                            tint = MaterialTheme.colorScheme.onSurface,
                        )
                    }
                }

                item(key = "schedule-calendar") {
                    ActionRow(text = stringResource(R.string.routine_calendar_title), painter = R.drawable.ic_schedule, onClick = { showingCalendar = true })
                }

                item(key = "routines-header") {
                    SectionHeading(stringResource(R.string.ui_routines))
                }

                if (visibleRoutines.isEmpty() && showEmpty) {
                    item(key = "routines-empty") {
                        SectionNote(
                            title = stringResource(R.string.ui_routinerules_no_routines_title),
                            description = stringResource(R.string.ui_routinerules_no_routines_description),
                        )
                    }
                }

                items(visibleRoutines, key = { it.id }) { routine ->
                    RoutineRow(
                        routine = routine,
                        bot = state.bot(routine.botId),
                        onEdit = { editor = RoutineEditorTarget.edit(routine) },
                        onRunNow = {
                            scope.launch {
                                session.runRoutine(routine)
                                reload()
                            }
                        },
                        onToggle = {
                            scope.launch {
                                if (!routine.canToggle()) return@launch
                                session.setRoutineEnabled(routine, !routine.enabled)
                                reload()
                            }
                        },
                        onDelete = { deleting = routine },
                    )
                }

                item(key = "receipts-header") {
                    SectionHeading(stringResource(R.string.ui_run_receipts))
                }

                if (receipts.isEmpty() && showEmpty) {
                    item(key = "receipts-empty") {
                        Text(
                            text = stringResource(R.string.ui_routinerules_no_receipts),
                            fontSize = CompanionType.content,
                            color = secondaryTint,
                            modifier = Modifier.padding(horizontal = 20.dp),
                        )
                    }
                }

                items(receipts, key = { it.id }) { run ->
                    RoutineRunRow(
                        run = run,
                        connectionId = connectionId,
                        bot = state.bot(run.botId),
                        canCancel = canManageReceipts && RoutineRunAction.CANCEL.permits(run),
                        canMarkSeen = canManageReceipts && RoutineRunAction.SEEN.permits(run),
                        onCancel = { requestReceipt(run, RoutineRunAction.CANCEL) },
                        onMarkSeen = { requestReceipt(run, RoutineRunAction.SEEN) },
                        onOpenTask = { target ->
                            scope.launch {
                                session.openNotification(target)?.let(onOpenChat)
                            }
                        },
                    )
                }

                item(key = "webhooks") {
                    FormSection(header = stringResource(R.string.ui_webhooks), footer = stringResource(R.string.ui_routinerules_webhooks_footer)) {
                        IconNote(text = stringResource(R.string.ui_routinerules_webhooks_label), icon = Icons.Filled.Lock)
                    }
                }
            }
        }
    }

    editor?.let { target ->
        key(target.stateKey) {
            RoutineEditorSheet(
                target = target,
                onSaved = { scope.launch { reload() } },
                onDismiss = { editor = null },
            )
        }
    }

    runConfirmation?.let { request ->
        AlertDialog(
            onDismissRequest = { runConfirmation = null },
            title = { Text(stringResource(R.string.routine_receipt_cancel_title)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(request.run.routineName)
                    Text(stringResource(R.string.routine_receipt_cancel_message))
                }
            },
            confirmButton = {
                TextButton(onClick = { runConfirmation = null; performReceipt(request) }) {
                    Text(stringResource(R.string.routine_receipt_cancel), color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = { TextButton(onClick = { runConfirmation = null }) { Text(stringResource(R.string.ui_cancel)) } },
        )
    }

    deleting?.let { routine ->
        AlertDialog(
            onDismissRequest = { deleting = null },
            title = { Text(stringResource(R.string.ui_delete, routine.name)) },
            text = { Text(stringResource(R.string.ui_routinerules_delete_message)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        deleting = null
                        scope.launch {
                            if (session.deleteRoutine(routine)) reload()
                        }
                    },
                ) {
                    Text(stringResource(R.string.ui_delete_routine), color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = {
                TextButton(onClick = { deleting = null }) { Text(stringResource(R.string.ui_cancel)) }
            },
        )
    }
}

internal data class RoutineEditorTarget(
    val routineId: String?,
    val enabled: Boolean?,
    val seed: Routine?,
) {
    val stateKey: String get() = "routine-editor:${routineId ?: "new"}"

    companion object {
        fun new(): RoutineEditorTarget =
            RoutineEditorTarget(routineId = null, enabled = null, seed = null)

        fun edit(routine: Routine): RoutineEditorTarget =
            RoutineEditorTarget(routineId = routine.id, enabled = routine.enabled, seed = routine)

        val Saver: Saver<RoutineEditorTarget?, Any> = listSaver(
            save = { target ->
                if (target == null) {
                    emptyList()
                } else {
                    listOf(target.routineId ?: "", target.enabled?.toString() ?: "")
                }
            },
            restore = { saved ->
                if (saved.size < 2) {
                    null
                } else {
                    RoutineEditorTarget(
                        routineId = saved[0].ifEmpty { null },
                        enabled = saved[1].toBooleanStrictOrNull(),
                        seed = null,
                    )
                }
            },
        )
    }
}

@Composable
private fun RoutineRow(
    routine: Routine,
    bot: Bot?,
    onEdit: () -> Unit,
    onRunNow: () -> Unit,
    onToggle: () -> Unit,
    onDelete: () -> Unit,
) {
    val now = remember(routine.id, routine.updatedAt) { System.currentTimeMillis().toDouble() }
    val formatting = RoutineFormatting(LocalContext.current)
    val canToggle = routine.canToggle(now)
    val badge = RoutineRules.pausedBadge(routine, now)
    var menuOpen by remember { mutableStateOf(false) }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = MIN_TOUCH_TARGET)
            .clickable(role = Role.Button, onClick = onEdit)
            .padding(horizontal = 20.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (bot != null) {
            BotAvatar(
                bot = bot,
                size = 42.dp,
                state = if (routine.enabled) MausState.IDLE else MausState.SLEEPING,
                animated = false,
            )
        } else {
            Icon(
                imageVector = Icons.Filled.Warning,
                contentDescription = null,
                tint = secondaryTint,
                modifier = Modifier.size(42.dp).padding(9.dp),
            )
        }

        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(3.dp),
        ) {
            Text(routine.name, fontSize = CompanionType.content, fontWeight = FontWeight.SemiBold)
            Text(
                text = formatting.routineSubtitle(routine, bot?.name),
                fontSize = CompanionType.detail,
                color = secondaryTint,
            )
        }

        badge?.let {
            val paused = it == RoutineRules.PausedBadge.PAUSED
            if (paused) {
                Icon(
                    painter = painterResource(R.drawable.ic_pause_circle),
                    contentDescription = stringResource(R.string.ui_run_paused),
                    tint = attentionTint,
                    modifier = Modifier.size(20.dp),
                )
            } else {
                Icon(
                    imageVector = Icons.Filled.CheckCircle,
                    contentDescription = stringResource(R.string.ui_run_completed),
                    tint = secondaryTint,
                    modifier = Modifier.size(20.dp),
                )
            }
        }

        Box {
            ChromeButton(
                icon = Icons.Filled.MoreVert,
                contentDescription = stringResource(R.string.ui_actions_for, routine.name),
                onClick = { menuOpen = true },
                size = 36.dp,
                glyph = 18.dp,
            )
            DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.ui_run_now)) },
                    onClick = {
                        menuOpen = false
                        onRunNow()
                    },
                )
                if (canToggle) {
                    DropdownMenuItem(
                        text = { Text(if (routine.enabled) stringResource(R.string.ui_pause) else stringResource(R.string.ui_resume)) },
                        onClick = {
                            menuOpen = false
                            onToggle()
                        },
                    )
                }
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.ui_edit)) },
                    onClick = {
                        menuOpen = false
                        onEdit()
                    },
                )
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.ui_delete_9), color = MaterialTheme.colorScheme.error) },
                    onClick = {
                        menuOpen = false
                        onDelete()
                    },
                )
            }
        }
    }
}

@Composable
private fun RoutineRunRow(
    run: RoutineRun,
    connectionId: String?,
    bot: Bot?,
    canCancel: Boolean,
    canMarkSeen: Boolean,
    onCancel: () -> Unit,
    onMarkSeen: () -> Unit,
    onOpenTask: (NotificationTarget) -> Unit,
) {
    var expanded by remember(run.id) { mutableStateOf(false) }
    val formatting = RoutineFormatting(LocalContext.current)
    val status = RoutineRules.runStatus(run.status)
    val tint = runStatusTint(status)

    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = MIN_TOUCH_TARGET)
                .clickable(role = Role.Button) { expanded = !expanded }
                .padding(horizontal = 20.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            RunStatusIcon(status = status, tint = tint)
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Text(run.routineName, fontSize = CompanionType.content)
                Text(
                    text = formatting.runSubtitle(run, bot?.name),
                    fontSize = CompanionType.detail,
                    color = secondaryTint,
                )
                Text(
                    text = formatting.runStatusLabel(run.status),
                    fontSize = CompanionType.detail,
                    color = tint,
                )
            }
            Icon(
                imageVector = if (expanded) {
                    Icons.Filled.KeyboardArrowUp
                } else {
                    Icons.Filled.KeyboardArrowDown
                },
                contentDescription = null,
                tint = secondaryTint,
                modifier = Modifier.size(20.dp),
            )
        }

        AnimatedVisibility(visible = expanded) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 52.dp, end = 20.dp, bottom = 10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                run.output?.takeIf { it.isNotEmpty() }?.let {
                    SelectionContainer { Text(it, fontSize = CompanionType.content) }
                }
                run.error?.takeIf { it.isNotEmpty() }?.let {
                    SelectionContainer {
                        Text(it, fontSize = CompanionType.content, color = MaterialTheme.colorScheme.error)
                    }
                }
                if (run.status == "waiting") {
                    Text(
                        text = stringResource(R.string.ui_routinerules_waiting_on_you),
                        fontSize = CompanionType.content,
                        color = attentionTint,
                    )
                }
                if (canCancel) ActionRow(text = stringResource(R.string.routine_receipt_cancel), icon = Icons.Filled.Clear, destructive = true, onClick = onCancel)
                if (canMarkSeen) ActionRow(text = stringResource(R.string.routine_receipt_seen), icon = Icons.Filled.CheckCircle, onClick = onMarkSeen)
                NotificationTarget.from(run.botId, run.threadId, connectionId)?.let { target ->
                    ActionRow(
                        text = stringResource(R.string.ui_open_thread),
                        icon = Icons.AutoMirrored.Filled.ExitToApp,
                        onClick = { onOpenTask(target) },
                    )
                }
            }
        }
    }
}

@Composable
private fun RunStatusIcon(status: RoutineRules.RunStatus, tint: Color) {
    val size = Modifier.size(20.dp)
    when (status) {
        RoutineRules.RunStatus.RUNNING -> Icon(
            imageVector = Icons.Filled.PlayArrow,
            contentDescription = null,
            tint = tint,
            modifier = size,
        )
        RoutineRules.RunStatus.COMPLETED -> Icon(
            imageVector = Icons.Filled.CheckCircle,
            contentDescription = null,
            tint = tint,
            modifier = size,
        )
        RoutineRules.RunStatus.WAITING -> Icon(
            painter = painterResource(R.drawable.ic_pan_tool),
            contentDescription = null,
            tint = tint,
            modifier = size,
        )
        RoutineRules.RunStatus.FAILED -> Icon(
            imageVector = Icons.Filled.Warning,
            contentDescription = null,
            tint = tint,
            modifier = size,
        )
        RoutineRules.RunStatus.CANCELLED -> Icon(
            imageVector = Icons.Filled.Clear,
            contentDescription = null,
            tint = tint,
            modifier = size,
        )
        RoutineRules.RunStatus.PENDING -> Icon(
            painter = painterResource(R.drawable.ic_schedule),
            contentDescription = null,
            tint = tint,
            modifier = size,
        )
    }
}

@Composable
private fun runStatusTint(status: RoutineRules.RunStatus): Color = when (status) {
    RoutineRules.RunStatus.COMPLETED -> MaterialTheme.colorScheme.primary
    RoutineRules.RunStatus.WAITING -> attentionTint
    RoutineRules.RunStatus.FAILED -> MaterialTheme.colorScheme.error
    else -> secondaryTint
}

internal val attentionTint: Color = Color(MausPalette.argb("orange"))

@Composable
internal fun SectionHeading(text: String) {
    Column(
        modifier = Modifier.padding(horizontal = 20.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text(
            text = text.uppercase(),
            fontSize = CompanionType.detail,
            fontWeight = FontWeight.SemiBold,
            color = secondaryTint,
        )
        HorizontalDivider()
    }
}

@Composable
private fun SectionNote(title: String, description: String) {
    Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text(title, fontSize = CompanionType.content, fontWeight = FontWeight.SemiBold)
        Text(description, fontSize = CompanionType.detail, color = secondaryTint)
    }
}
