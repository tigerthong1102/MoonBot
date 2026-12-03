package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.openmausbot.companion.R
import com.openmausbot.companion.core.CompanionClient
import com.openmausbot.companion.core.Session
import java.text.DateFormat
import java.time.LocalDate
import java.time.ZoneId
import java.util.Date
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive

private data class ReminderDraft(val title: String, val time: String, val zone: String)

@Composable
internal fun NativeTodayButton(session: Session, connectionId: String) {
    key(session, connectionId) { TodaySheet(session, connectionId) }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TodaySheet(session: Session, connectionId: String) {
    var open by remember { mutableStateOf(false) }
    SettingsButton(stringResource(R.string.today_title)) { open = true }
    if (!open) return
    var snapshot by remember { mutableStateOf<Pair<CompanionClient.TodayActivity, CompanionClient.ReminderList>?>(null) }
    var failed by remember { mutableStateOf(false) }
    var editing by remember { mutableStateOf<CompanionClient.ReminderList?>(null) }
    var removal by remember { mutableStateOf<CompanionClient.ReminderSchedule?>(null) }
    var updating by remember { mutableStateOf<CompanionClient.ReminderSchedule?>(null) }
    val drafts = remember { mutableStateMapOf<Pair<String?, String>, ReminderDraft>() }
    var draftId by remember { mutableStateOf(UUID.randomUUID().toString()) }
    var title by remember { mutableStateOf("") }
    var time by remember { mutableStateOf("09:00") }
    val zone = remember { ZoneId.systemDefault().id }
    var saving by remember { mutableStateOf(false) }
    var review by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(connectionId, lifecycle, saving) {
        if (saving) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (isActive) {
                val zone = ZoneId.systemDefault()
                val since = LocalDate.now(zone).atStartOfDay(zone).toInstant().toEpochMilli()
                snapshot = try { session.mobileToday(connectionId, since) } catch (error: CancellationException) {
                    currentCoroutineContext().ensureActive()
                    null
                }
                failed = snapshot == null
                snapshot?.second?.let { list ->
                    if (editing != null && editing?.account != list.account) {
                        editing = null
                        updating = null
                    }
                    drafts.keys.toList().filter { it.first != list.account || list.reminders.none { row -> row.id == it.second } }
                        .forEach { drafts.remove(it) }
                }
                if (snapshot?.second?.reminders?.any { it.id == draftId } == true) {
                    draftId = UUID.randomUUID().toString()
                    title = ""
                }
                delay(15_000)
            }
        }
    }
    ModalBottomSheet(onDismissRequest = { if (!saving) open = false }) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(20.dp)) {
            Text(stringResource(R.string.today_title), style = MaterialTheme.typography.titleLarge)
            if (review) Text(stringResource(R.string.today_review))
            val current = snapshot
            if (failed) Text(stringResource(R.string.today_failed))
            else if (current == null) CircularProgressIndicator()
            else {
                val (report, list) = current
                val clock = DateFormat.getTimeInstance(DateFormat.SHORT)
                Text(stringResource(R.string.today_replies), style = MaterialTheme.typography.titleMedium)
                if (report.lines.isEmpty()) Text(stringResource(R.string.today_no_replies))
                report.lines.forEach { Text(it.title + " · " + clock.format(Date(it.at))) }
                if (report.moreLines > 0) Text(stringResource(R.string.today_additional, report.moreLines))
                Text(stringResource(R.string.today_receipts), style = MaterialTheme.typography.titleMedium)
                if (report.reminders.isEmpty()) Text(stringResource(R.string.today_no_receipts))
                report.reminders.forEach { Text(it.title + " · " + clock.format(Date(it.recordedAt))) }
                Text(stringResource(R.string.today_schedules), style = MaterialTheme.typography.titleMedium)
                if (list.reminders.isEmpty()) Text(stringResource(R.string.today_no_schedules))
                list.reminders.forEach { reminder ->
                    Text(reminder.title + " · " + reminder.time + " · " + reminder.timeZone)
                    Text(stringResource(R.string.today_next, DateFormat.getDateTimeInstance().format(Date(reminder.nextAt))))
                    if (editing == null && list.canEdit && drafts.containsKey(list.account to reminder.id)) {
                        Text(stringResource(R.string.today_draft))
                    }
                    if (list.account != null && list.canEdit) TextButton(onClick = {
                        val key = list.account to reminder.id
                        drafts.putIfAbsent(key, ReminderDraft(reminder.title, reminder.time, reminder.timeZone))
                        removal = null
                        updating = reminder
                        editing = list
                    }, enabled = !saving) { Text(stringResource(R.string.today_edit, reminder.title)) }
                    if (list.account != null) TextButton(onClick = { removal = reminder; editing = list }, enabled = !saving) {
                        Text(stringResource(R.string.ui_remove, reminder.title))
                    }
                }
                if (list.account != null) TextButton(onClick = { removal = null; editing = list }, enabled = !saving) {
                    Text(stringResource(R.string.today_add))
                }
            }
        }
    }
    val editScope = editing ?: return
    val target = removal
    val original = updating
    val draftKey = editScope.account to (original?.id ?: "")
    val draft = drafts[draftKey]
    if (original != null && draft == null) {
        LaunchedEffect(original.id) { editing = null; updating = null; review = true }
        return
    }
    fun cancel() {
        drafts.remove(draftKey)
        updating = null
        editing = null
    }
    val action = when {
        original != null -> R.string.today_save
        target != null -> R.string.today_remove
        else -> R.string.today_add
    }
    val name = draft?.title ?: title
    val clock = draft?.time ?: time
    val valid = (draft == null || draft.zone.isNotBlank()) && name.isNotBlank() && name.trim().toByteArray().size <= 480 &&
        clock.matches(Regex("(?:[01][0-9]|2[0-3]):[0-5][0-9]"))
    AlertDialog(
        onDismissRequest = { if (!saving) cancel() },
        title = { Text(stringResource(if (original != null) R.string.today_edit_heading else action)) },
        text = {
            if (target != null) Column {
                Text(target.title)
                Text(stringResource(R.string.today_remove_scope))
            }
            else Column(Modifier.verticalScroll(rememberScrollState())) {
                if (original != null) {
                    Text(stringResource(R.string.today_current))
                    Text(original.title + " · " + original.time + " · " + original.timeZone)
                }
                OutlinedTextField(name, { if (draft != null) drafts[draftKey] = (drafts[draftKey] ?: draft).copy(title = it) else title = it }, singleLine = true, enabled = !saving,
                    label = { Text(stringResource(R.string.today_name)) })
                OutlinedTextField(clock, { if (draft != null) drafts[draftKey] = (drafts[draftKey] ?: draft).copy(time = it) else time = it }, singleLine = true, enabled = !saving,
                    label = { Text(stringResource(R.string.today_clock)) })
                if (draft == null) Text(zone)
                else OutlinedTextField(draft.zone, { drafts[draftKey] = (drafts[draftKey] ?: draft).copy(zone = it) },
                    singleLine = true, enabled = !saving, label = { Text(stringResource(R.string.today_zone)) })
            }
        },
        dismissButton = { TextButton(onClick = { cancel() }, enabled = !saving) { Text(stringResource(R.string.ui_cancel)) } },
        confirmButton = {
            TextButton(enabled = !saving && (target != null || valid), onClick = {
                if (!saving) {
                    saving = true
                    scope.launch {
                        try {
                            val result = session.editMobileReminder(connectionId, editScope, original?.id ?: target?.id ?: draftId,
                                if (target == null) name.trim() else null, clock, draft?.zone?.trim() ?: zone, updating = original != null)
                            review = result == null
                            if (result != null && original != null) drafts.remove(draftKey)
                            else if (result != null && target == null) {
                                draftId = UUID.randomUUID().toString()
                                title = ""
                            }
                        } catch (error: CancellationException) {
                            currentCoroutineContext().ensureActive()
                            review = true
                        } finally {
                            snapshot = null
                            editing = null
                            updating = null
                            saving = false
                        }
                    }
                }
            }) { Text(stringResource(action)) }
        },
    )
}
