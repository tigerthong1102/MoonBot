// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.BasicAlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.DialogProperties
import com.openmausbot.companion.R
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.ThreadFolderMovePolicy
import com.openmausbot.companion.core.ThreadFolderMoveScope
import com.openmausbot.companion.core.BotTask
import com.openmausbot.companion.core.BotThreadGroup
import com.openmausbot.companion.core.Chat
import com.openmausbot.companion.core.ThreadDigest
import com.openmausbot.companion.core.threadDigests
import com.openmausbot.companion.core.ChatTarget
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.forTask
import com.openmausbot.companion.core.isArchived
import com.openmausbot.companion.core.isSnoozed
import com.openmausbot.companion.core.target
import com.openmausbot.companion.core.threadGroups
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TaskSheet(
    chat: Chat,
    onDismiss: () -> Unit,
    onSelectTask: (ChatTarget) -> Unit,
    onDeletedCurrent: () -> Unit = {},
    nowMillis: () -> Long = System::currentTimeMillis,
) {
    val session = LocalCompanion.current.session
    val scope = rememberCoroutineScope()
    val state by session.state.collectAsState()
    val digests = remember(state) { state.threadDigests() }
    val connection by session.connection.collectAsState()
    val status by session.status.collectAsState()
    val epoch by session.clientEpoch.collectAsState()
    val pairedLive by session.pairedReadStreamLive.collectAsState()
    val streamEpoch by session.pairedReadStreamEpoch.collectAsState()

    val current = remember(state, chat) {
        when (chat) {
            is Chat.BotChat -> state.bots.firstOrNull { it.id == chat.id }?.let {
                Chat.BotChat(it.forTask(chat.threadId) ?: it)
            }
            is Chat.RoomChat -> state.rooms.firstOrNull { it.id == chat.id }?.forTask(chat.threadId)?.let(Chat::RoomChat)
        }
    }
    if (current == null) {
        LaunchedEffect(chat.id) { onDismiss() }
        return
    }

    var renaming by remember { mutableStateOf<BotTask?>(null) }
    var title by remember { mutableStateOf("") }
    var pendingDelete by remember { mutableStateOf<BotTask?>(null) }
    var pendingSnooze by remember { mutableStateOf<String?>(null) }
    var saving by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    val updateFailure = stringResource(R.string.ui_update_thread_failure)

    fun failed() {
        error = session.actionError ?: updateFailure
        session.actionError = null
    }

    val moveScope = ThreadFolderMoveScope(connection?.id, epoch, streamEpoch)
    val moveHandler: ((BotTask, String?) -> Unit)? =
        if (current is Chat.BotChat && connection?.isMobileAccount == false && status == Session.Status.Live && pairedLive && connection?.id?.let { session.isCurrentPairedReadScope(it, epoch, streamEpoch) } == true) {
            { task, projectId ->
                if (!saving) {
                    saving = true
                    error = null
                    val botId = current.bot.id
                    scope.launch {
                        val ok = session.moveThreadFolder(task, botId, projectId, moveScope)
                        saving = false
                        if (!ok) failed()
                    }
                }
            }
        } else null

    val (groups, archived) = when (current) {
        is Chat.BotChat -> {
            val all = current.bot.threadGroups(
                includingClosed = true,
                queuedThreadIds = state.queuedThreadIds,
            )
            val folded = all.flatMap { it.tasks }.filter {
                it.pinned != true &&
                    it.isArchived &&
                    !TaskRules.demandsAttention(it, queued = it.threadId in state.queuedThreadIds) &&
                    !TaskRules.isCurrent(it, current)
            }
            val foldedIds = folded.map { it.threadId }.toSet()
            all.mapNotNull { group ->
                group.copy(tasks = group.tasks.filter { it.threadId !in foldedIds })
                    .takeIf { it.tasks.isNotEmpty() }
            } to folded
        }
        is Chat.RoomChat -> listOf(BotThreadGroup(null, TaskRules.tasks(current))) to emptyList()
    }

    val pinHandler: (BotTask) -> Unit = { task ->
        saving = true
        error = null
        scope.launch {
            val ok = pinTask(session, task, current, task.pinned != true)
            saving = false
            if (!ok) failed()
        }
    }

    val archiveHandler: (BotTask) -> Unit = { task ->
        saving = true
        error = null
        scope.launch {
            val stamped = if (task.isArchived) null else System.currentTimeMillis().toDouble()
            val ok = archiveTask(session, task, current, stamped)
            saving = false
            if (!ok) failed()
        }
    }

    val now = rememberSnoozeNow(groups.flatMap { it.tasks })
    val room = (current as? Chat.RoomChat)?.room?.takeUnless { it.dm == true }
    val activeTask = room?.tasks?.find { it.threadId == room.threadId && it.archivedAt == null }
    var showingStatus by remember(room?.id, activeTask?.threadId) { mutableStateOf(false) }

    if (showingStatus && room != null && activeTask != null) {
        KenTaskStatus(room, activeTask) { showingStatus = false }
        return
    }

    BasicAlertDialog(
        onDismissRequest = { if (!saving) onDismiss() },
        properties = DialogProperties(usePlatformDefaultWidth = true),
    ) {
        Surface(
            shape = MaterialTheme.shapes.extraLarge,
            color = MaterialTheme.colorScheme.surface,
            tonalElevation = 6.dp,
        ) {
            Column(modifier = Modifier.padding(vertical = 16.dp)) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 20.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = stringResource(R.string.ui_s_threads, current.name),
                        fontSize = 18.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.weight(1f),
                    )
                    Icon(
                        imageVector = Icons.Filled.Add,
                        contentDescription = stringResource(R.string.ui_new_thread),
                        tint = if (TaskRules.canCreate(current)) {
                            MaterialTheme.colorScheme.onSurface
                        } else {
                            secondaryTint.copy(alpha = 0.4f)
                        },
                        modifier = Modifier
                            .size(48.dp)
                            .clickable(enabled = !saving && TaskRules.canCreate(current)) {
                                saving = true
                                error = null
                                scope.launch {
                                    val created = createTask(session, current, null)
                                    saving = false
                                    if (created == null) failed() else {
                                        onSelectTask(created.target)
                                        onDismiss()
                                    }
                                }
                            }
                            .padding(12.dp),
                    )
                }

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 20.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    ChatAvatar(chat = current, size = 48.dp, state = MausState.IDLE, animated = false)
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(current.name, fontSize = CompanionType.content, fontWeight = FontWeight.SemiBold)
                        Text(TaskRules.subtitle(current), fontSize = CompanionType.content, color = secondaryTint)
                    }
                }
                Text(
                    text = TaskRules.CONTEXT_FOOTER,
                    fontSize = CompanionType.detail,
                    color = secondaryTint,
                    modifier = Modifier.padding(horizontal = 20.dp, vertical = 2.dp),
                )
                error?.let {
                    Text(it, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp))
                }

                LazyColumn(modifier = Modifier.heightIn(max = 360.dp)) {
                    groups.forEach { group ->
                        group.project?.let { project ->
                            item(key = group.id) {
                                Text(
                                    "${project.emoji ?: "📁"} ${project.name}", color = secondaryTint,
                                    modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
                                )
                            }
                        }
                        items(group.tasks, key = { it.threadId }) { task ->
                            TaskRow(
                                task = task,
                                preview = digests[task.threadId],
                                chat = current,
                                enabled = !saving,
                                now = now,
                                queued = task.threadId in state.queuedThreadIds,
                                onSwitch = {
                                    saving = true
                                    error = null
                                    scope.launch {
                                        val selected = switchTask(session, task, current)
                                        saving = false
                                        if (selected == null) failed() else {
                                            onSelectTask(selected.target)
                                            onDismiss()
                                        }
                                    }
                                },
                                onRename = {
                                    title = task.title
                                    error = null
                                    renaming = task
                                },
                                onSnooze = if (current is Chat.BotChat) {
                                    { error = null; pendingSnooze = task.threadId }
                                } else {
                                    null
                                },
                                onDelete = { error = null; pendingDelete = task },
                                onArchive = (current as? Chat.BotChat)?.let { archiveHandler },
                                onPin = pinHandler,
                                onMoveFolder = moveHandler,
                            )
                        }
                    }
                    if (archived.isNotEmpty()) {
                        item(key = "archived") {
                            Text(
                                stringResource(R.string.ui_archived),
                                fontSize = CompanionType.detail,
                                fontWeight = FontWeight.SemiBold,
                                color = secondaryTint,
                                modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
                            )
                        }
                        items(archived, key = { it.threadId }) { task ->
                            TaskRow(
                                task = task,
                                preview = digests[task.threadId],
                                chat = current,
                                enabled = !saving,
                                now = now,
                                queued = task.threadId in state.queuedThreadIds,
                                onSwitch = {
                                    saving = true
                                    error = null
                                    scope.launch {
                                        val selected = switchTask(session, task, current)
                                        saving = false
                                        if (selected == null) failed() else {
                                            onSelectTask(selected.target)
                                            onDismiss()
                                        }
                                    }
                                },
                                onRename = {
                                    title = task.title
                                    error = null
                                    renaming = task
                                },
                                onSnooze = null,
                                onDelete = { error = null; pendingDelete = task },
                                onArchive = (current as? Chat.BotChat)?.let { archiveHandler },
                                onPin = pinHandler,
                                onMoveFolder = moveHandler,
                            )
                        }
                    }
                }

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp),
                    horizontalArrangement = Arrangement.End,
                ) {
                    if (activeTask != null) {
                        TextButton(onClick = { showingStatus = true }, enabled = !saving) {
                            Text(stringResource(R.string.ui_ken_status_title))
                        }
                        Spacer(Modifier.weight(1f))
                    }
                    androidx.compose.material3.IconButton(onClick = onDismiss, enabled = !saving) { CompactGlyph(R.string.ui_done) }
                }
            }
        }
    }

    renaming?.let { task ->
        TaskTitleDialog(
            heading = stringResource(R.string.ui_rename_thread),
            label = stringResource(R.string.ui_thread_title),
            title = title,
            onTitleChange = { title = it },
            confirmText = stringResource(R.string.ui_save),
            confirmEnabled = !saving && TaskDialogRules.renameEnabled(current, title),
            error = error,
            onConfirm = {
                val requested = TaskDialogRules.renameTitle(title)
                saving = true
                error = null
                scope.launch {
                    val renamed = renameTask(session, task, current, requested)
                    saving = false
                    if (renamed) renaming = null else failed()
                }
            },
            onCancel = { if (!saving) { renaming = null; error = null } },
        )
    }
    pendingDelete?.let { task ->
        AlertDialog(
            onDismissRequest = { if (!saving) pendingDelete = null },
            title = { Text(stringResource(R.string.ui_delete, task.localizedTitle())) },
            text = { Text(error ?: stringResource(R.string.ui_this_conversation_will_be_deleted_generated_files_are_kept)) },
            confirmButton = {
                TextButton(enabled = !saving && TaskRules.canDelete(task, current), onClick = {
                    if (!TaskRules.canDelete(task, current)) return@TextButton
                    saving = true
                    error = null
                    scope.launch {
                        val updated = deleteTask(session, task, current)
                        saving = false
                        if (updated == null) failed() else {
                            pendingDelete = null
                            if (task.threadId == chat.threadId) {
                                onDismiss()
                                if (chat is Chat.BotChat) onDeletedCurrent() else onSelectTask(updated.target)
                            }
                        }
                    }
                }) { Text(stringResource(R.string.ui_delete_9), color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(enabled = !saving, onClick = { pendingDelete = null; error = null }) { Text(stringResource(R.string.ui_cancel)) } },
        )
    }

    pendingSnooze?.let { threadId ->
        val task = snoozeTarget((current as? Chat.BotChat)?.bot, threadId) ?: return@let
        val working = TaskRules.isWorking(task)
        AlertDialog(
            onDismissRequest = { if (!saving) pendingSnooze = null },
            title = { Text(stringResource(R.string.ui_snooze, task.localizedTitle())) },
            text = {
                Column {
                    error?.let {
                        Text(it, color = MaterialTheme.colorScheme.error)
                    }
                    if (working) {
                        Text(stringResource(R.string.ui_stop_this_thread_before_snoozing_it), color = secondaryTint)
                    } else {
                        SnoozeRules.presets.forEach { preset ->
                            TextButton(
                                enabled = !saving,
                                onClick = {
                                    val bot = (current as? Chat.BotChat)?.bot ?: return@TextButton
                                    val live = snoozeTarget(bot, threadId) ?: return@TextButton
                                    if (TaskRules.isWorking(live)) return@TextButton
                                    saving = true
                                    error = null
                                    val until = preset.until(nowMillis())
                                    scope.launch {
                                        val snoozed = session.snoozeTask(live, bot, until)
                                        saving = false
                                        if (snoozed) pendingSnooze = null else failed()
                                    }
                                },
                                modifier = Modifier.fillMaxWidth(),
                            ) { Text(preset.label) }
                        }
                        if (task.isSnoozed(now)) {
                            TextButton(
                                enabled = !saving,
                                onClick = {
                                    val bot = (current as? Chat.BotChat)?.bot ?: return@TextButton
                                    val live = snoozeTarget(bot, threadId) ?: return@TextButton
                                    if (TaskRules.isWorking(live)) return@TextButton
                                    saving = true
                                    error = null
                                    scope.launch {
                                        val woken = session.snoozeTask(live, bot, null)
                                        saving = false
                                        if (woken) pendingSnooze = null else failed()
                                    }
                                },
                                modifier = Modifier.fillMaxWidth(),
                            ) { Text(SnoozeRules.STOP_SNOOZING) }
                        }
                    }
                }
            },
            confirmButton = {},
            dismissButton = {
                TextButton(enabled = !saving, onClick = { pendingSnooze = null; error = null }) {
                    Text(stringResource(R.string.ui_cancel))
                }
            },
        )
    }
}

internal fun snoozeTarget(bot: Bot?, threadId: String): BotTask? =
    bot?.tasks.orEmpty().firstOrNull { it.threadId == threadId && it.routineRunId == null }

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TaskRow(
    task: BotTask,
    preview: ThreadDigest?,
    chat: Chat,
    enabled: Boolean,
    now: Long,
    queued: Boolean,
    onSwitch: () -> Unit,
    onRename: () -> Unit,
    onSnooze: (() -> Unit)?,
    onDelete: () -> Unit,
    onArchive: ((BotTask) -> Unit)? = null,
    onPin: (BotTask) -> Unit,
    onMoveFolder: ((BotTask, String?) -> Unit)? = null,
) {
    val current = TaskRules.isCurrent(task, chat)
    val canSwitch = enabled && TaskRules.canSwitch(task, chat)
    val canDelete = enabled && TaskRules.canDelete(task, chat)
    val canArchive = enabled && TaskRules.canArchive(task, chat)

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 8.dp),
    ) {
        BotThreadRow(
            task,
            preview = preview,
            selected = current,
            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)
                .clickable(enabled = canSwitch, onClick = onSwitch),
            now = now,
            queued = queued,
        )
        if (task.shopReadOnly == true) return@Column
        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.End,
        ) {
            val pinned = task.pinned == true
            val pinLabel = stringResource(if (pinned) R.string.ui_unpin_thread else R.string.ui_pin_thread, task.localizedTitle())
            TextButton(
                enabled = enabled,
                onClick = { onPin(task) },
                modifier = Modifier.semantics { contentDescription = pinLabel },
            ) {
                Text(stringResource(if (pinned) R.string.ui_unpin else R.string.ui_pin))
            }
            if (onArchive != null) {
                val archiveLabel = stringResource(
                    if (task.isArchived) R.string.ui_unarchive_thread else R.string.ui_archive_thread,
                    task.localizedTitle(),
                )
                TextButton(
                    enabled = canArchive,
                    onClick = { onArchive(task) },
                    modifier = Modifier.semantics { contentDescription = archiveLabel },
                ) {
                    Text(stringResource(if (task.isArchived) R.string.ui_unarchive else R.string.ui_archive))
                }
            }

            NativeThreadFolderMoveMenu(
                bot = (chat as? Chat.BotChat)?.bot,
                task = task,
                enabled = enabled,
                onMove = onMoveFolder?.let { handler -> { projectId: String? -> handler(task, projectId) } },
            )

            Icon(
                imageVector = Icons.Filled.Edit,
                contentDescription = stringResource(R.string.ui_rename, task.localizedTitle()),
                tint = secondaryTint,
                modifier = Modifier
                    .size(48.dp)
                    .clickable(enabled = enabled && TaskRules.canRename(chat), onClick = onRename)
                    .padding(14.dp),
            )

            if (onSnooze != null) {
                Icon(
                    imageVector = Icons.Filled.Notifications,
                    contentDescription = stringResource(R.string.ui_snooze, task.localizedTitle()),
                    tint = if (enabled && !TaskRules.isWorking(task)) secondaryTint
                    else secondaryTint.copy(alpha = 0.4f),
                    modifier = Modifier
                        .size(48.dp)
                        .clickable(enabled = enabled && !TaskRules.isWorking(task), onClick = onSnooze)
                        .padding(14.dp),
                )
            }

            Icon(
                imageVector = Icons.Filled.Delete,
                contentDescription = stringResource(R.string.ui_delete_14, task.localizedTitle()),
                tint = if (canDelete) MaterialTheme.colorScheme.error else secondaryTint.copy(alpha = 0.4f),
                modifier = Modifier
                    .size(48.dp)
                    .clickable(enabled = canDelete, onClick = onDelete)
                    .padding(14.dp),
            )
        }
    }
}

@Composable
internal fun NativeThreadFolderMoveMenu(bot: Bot?, task: BotTask, enabled: Boolean, onMove: ((String?) -> Unit)?) {
    if (bot == null || onMove == null || !ThreadFolderMovePolicy.canOffer(bot, task)) return
    var expanded by remember(bot.id, task.threadId) { mutableStateOf(false) }
    Box {
        TextButton(enabled = enabled, onClick = { expanded = true }) {
            Text(stringResource(R.string.thread_folder_move))
        }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            DropdownMenuItem(
                text = { Text(stringResource(R.string.thread_folder_none)) },
                enabled = enabled && task.projectId != null,
                onClick = { expanded = false; onMove(null) },
            )
            bot.projects.orEmpty().forEach { project ->
                DropdownMenuItem(
                    text = { Text(project.name) },
                    enabled = enabled && project.id != task.projectId,
                    onClick = { expanded = false; onMove(project.id) },
                )
            }
        }
    }
}

private suspend fun createTask(session: Session, chat: Chat, title: String?): Chat? =
    when (chat) {
        is Chat.BotChat -> session.createTask(chat.bot, title)?.let(Chat::BotChat)
        is Chat.RoomChat -> session.createTask(chat.room, title)?.let(Chat::RoomChat)
    }

private suspend fun switchTask(session: Session, task: BotTask, chat: Chat): Chat? =
    when (chat) {
        is Chat.BotChat -> session.state.value.bots.firstOrNull { it.id == chat.id }
            ?.forTask(task.threadId)?.let(Chat::BotChat)
        is Chat.RoomChat -> session.switchTask(task, chat.room)?.let(Chat::RoomChat)
    }

private suspend fun renameTask(
    session: Session,
    task: BotTask,
    chat: Chat,
    title: String,
): Boolean =
    when (chat) {
        is Chat.BotChat -> session.renameTask(task, chat.bot, title)
        is Chat.RoomChat -> session.renameTask(task, chat.room, title)
    }

private suspend fun deleteTask(session: Session, task: BotTask, chat: Chat): Chat? =
    when (chat) {
        is Chat.BotChat -> session.deleteTask(task, chat.bot)?.let(Chat::BotChat)
        is Chat.RoomChat -> session.deleteTask(task, chat.room)?.let(Chat::RoomChat)
    }

private suspend fun pinTask(session: Session, task: BotTask, chat: Chat, pinned: Boolean): Boolean =
    session.pinTask(task, chat, pinned)

private suspend fun archiveTask(session: Session, task: BotTask, chat: Chat, archivedAt: Double?): Boolean =
    when (chat) {
        is Chat.BotChat -> session.archiveTask(task, chat.bot, archivedAt)
        is Chat.RoomChat -> false
    }

@Composable
private fun TaskTitleDialog(
    heading: String,
    label: String,
    title: String,
    onTitleChange: (String) -> Unit,
    confirmText: String,
    confirmEnabled: Boolean,
    error: String? = null,
    onConfirm: () -> Unit,
    onCancel: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onCancel,
        title = { Text(heading) },
        text = {
            Column {
                error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                OutlinedTextField(
                value = title,
                onValueChange = onTitleChange,
                label = { Text(label) },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
                )
            }
        },
        confirmButton = {
            TextButton(onClick = onConfirm, enabled = confirmEnabled) { Text(confirmText) }
        },
        dismissButton = { TextButton(onClick = onCancel) { Text(stringResource(R.string.ui_cancel)) } },
    )
}
