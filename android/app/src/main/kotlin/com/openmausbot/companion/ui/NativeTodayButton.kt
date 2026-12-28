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
import androidx.lifecycle.LifecycleEventObserver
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

internal fun mobileScheduleTimeZone(zone: String): String = if (zone == "GMT") "UTC" else zone

internal data class DailyReminderDraft(
    val zone: String,
    val title: String = "",
    val time: String = "09:00",
    val id: String = UUID.randomUUID().toString(),
) {
    fun acknowledge(id: String, title: String, time: String, zone: String): DailyReminderDraft {
        if (this.id != id) return this
        val unchanged = this.title.trim() == title.trim() && this.time == time && this.zone == zone
        return copy(id = UUID.randomUUID().toString(), title = if (unchanged) "" else this.title)
    }
}

private class Removal(val snapshot: Session.TodaySnapshot, val id: String)
private data class ReminderDraft(val title: String, val time: String, val zone: String)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun NativeTodayButton(session: Session, connectionId: String) {
    val epoch by session.clientEpoch.collectAsState()
    key(session, connectionId, epoch) { TodaySheet(session, connectionId) }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TodaySheet(session: Session, connectionId: String) {
    var open by remember { mutableStateOf(false) }
    SettingsButton(stringResource(R.string.today_title)) { open = true }
    if (!open) return
    var snapshot by remember { mutableStateOf<Session.TodaySnapshot?>(null) }
    var failed by remember { mutableStateOf(false) }
    var editing by remember { mutableStateOf<Session.TodaySnapshot?>(null) }
    var removal by remember(connectionId) { mutableStateOf<Removal?>(null) }
    var updating by remember { mutableStateOf<CompanionClient.ReminderSchedule?>(null) }
    val drafts = remember { mutableStateMapOf<Pair<String?, String>, ReminderDraft>() }
    var draft by remember { mutableStateOf(DailyReminderDraft(mobileScheduleTimeZone(ZoneId.systemDefault().id))) }
    val (zone, title, time) = draft
    var saving by remember { mutableStateOf(false) }
    var refreshGeneration by remember { mutableIntStateOf(0) }
    fun finishSave() {
        // A quick response can switch saving on and off between two frames.
        snapshot = null
        saving = false
        refreshGeneration++
    }
    var review by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_PAUSE) removal = null
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    LaunchedEffect(removal) {
        val pending = removal ?: return@LaunchedEffect
        delay(10_000)
        val list = snapshot?.list
        if (removal !== pending || !open || saving || lifecycle.currentState != Lifecycle.State.RESUMED ||
            list == null || list.account != pending.snapshot.list.account || list.revision != pending.snapshot.list.revision) return@LaunchedEffect
        removal = null
        saving = true
        scope.launch {
            try {
                if (open && lifecycle.currentState == Lifecycle.State.RESUMED) review = !pending.snapshot.remove(pending.id)
            } catch (error: CancellationException) {
                currentCoroutineContext().ensureActive()
                review = true
            } finally {
                finishSave()
            }
        }
    }
    val generation = refreshGeneration
    LaunchedEffect(connectionId, lifecycle, saving, generation) {
        if (saving) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (isActive) {
                val zone = ZoneId.systemDefault()
                val since = LocalDate.now(zone).atStartOfDay(zone).toInstant().toEpochMilli()
                val latest = try { session.mobileToday(connectionId, since) } catch (error: CancellationException) {
                    currentCoroutineContext().ensureActive()
                    null
                }
                currentCoroutineContext().ensureActive()
                // Discard a poll that started before the latest write finished.
                if (saving || generation != refreshGeneration) return@repeatOnLifecycle
                snapshot = latest
                val original = removal?.snapshot?.list
                if (original != null && (snapshot?.list?.account != original.account || snapshot?.list?.revision != original.revision)) removal = null
                failed = snapshot == null
                snapshot?.list?.let { list ->
                    if (editing != null && editing?.list?.account != list.account) { editing = null; updating = null }
                    drafts.keys.toList().filter { it.first != list.account || list.reminders.none { row -> row.id == it.second } }
                        .forEach { drafts.remove(it) }
                    if (updating != null && list.reminders.none { it.id == updating?.id }) { editing = null; updating = null; review = true }
                }
                if (!saving) snapshot?.list?.reminders?.firstOrNull { it.id == draft.id }?.let {
                    draft = draft.acknowledge(it.id, it.title, it.time, it.timeZone)
                }
                delay(15_000)
            }
        }
    }
    fun closeSheet() {
        if (!saving) { removal = null; open = false }
    }
    val sheetState = rememberModalBottomSheetState(
        skipPartiallyExpanded = true,
        confirmValueChange = { it != SheetValue.Hidden || !saving },
    )
    ModalBottomSheet(sheetState = sheetState, onDismissRequest = ::closeSheet) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(20.dp)) {
            DismissibleSheetTitle(stringResource(R.string.today_title), ::closeSheet, enabled = !saving)
            if (review) Text(stringResource(R.string.today_review))
            val current = snapshot
            if (failed) Text(stringResource(R.string.today_failed))
            else if (current == null) CircularProgressIndicator()
            else {
                val report = current.report
                val list = current.list
                val status by session.status.collectAsState()
                val companyAttempt by session.companyReadScope.collectAsState()
                val company = current.company
                if (company != null && company.greetedAttempt == companyAttempt && status == Session.Status.Live) {
                    key(company.scopeKey) { CompanySummaryPanel(company, lifecycle, enabled = !saving && removal == null) }
                }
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
                    if (editing == null && list.canEdit && drafts.containsKey(list.account to reminder.id)) Text(stringResource(R.string.today_draft))
                    if (list.account != null && list.canEdit) TextButton(onClick = {
                        val key = list.account to reminder.id
                        drafts.putIfAbsent(key, ReminderDraft(reminder.title, reminder.time, reminder.timeZone))
                        updating = reminder
                        editing = current
                    }, enabled = !saving && removal == null) { Text(stringResource(R.string.today_edit, reminder.title)) }
                    if (list.account != null) {
                        Text(stringResource(R.string.today_remove_scope))
                        if (removal?.id == reminder.id) {
                            TextButton(onClick = { removal = null }) { Text(stringResource(R.string.today_undo)) }
                        } else {
                            TextButton(onClick = { if (!saving && removal == null) removal = Removal(current, reminder.id) },
                                enabled = !saving && removal == null) {
                                Text(stringResource(R.string.ui_remove, reminder.title))
                            }
                        }
                    }
                }
                if (list.account != null) TextButton(onClick = { updating = null; editing = current }, enabled = !saving && removal == null) {
                    Text(stringResource(R.string.today_add))
                }
            }
        }
    }
    val editScope = editing ?: return
    val selected = updating
    val draftKey = editScope.list.account to (selected?.id ?: "")
    val change = drafts[draftKey]
    val name = change?.title ?: title
    val clock = change?.time ?: time
    val changeZone = change?.zone ?: zone
    val valid = name.isNotBlank() && name.trim().toByteArray().size <= 480 && changeZone.isNotBlank() &&
        clock.matches(Regex("(?:[01][0-9]|2[0-3]):[0-5][0-9]"))
    AlertDialog(
        onDismissRequest = { if (!saving) editing = null },
        title = { Text(stringResource(if (selected == null) R.string.today_add else R.string.today_edit_heading)) },
        text = {
            Column {
                OutlinedTextField(name, { if (change == null) draft = draft.copy(title = it) else drafts[draftKey] = (drafts[draftKey] ?: change).copy(title = it) }, singleLine = true, enabled = !saving,
                    label = { Text(stringResource(R.string.today_name)) })
                OutlinedTextField(clock, { if (change == null) draft = draft.copy(time = it) else drafts[draftKey] = (drafts[draftKey] ?: change).copy(time = it) }, singleLine = true, enabled = !saving,
                    label = { Text(stringResource(R.string.today_clock)) })
                if (change == null) Text(zone) else OutlinedTextField(changeZone,
                    { drafts[draftKey] = (drafts[draftKey] ?: change).copy(zone = it) }, singleLine = true, enabled = !saving,
                    label = { Text(stringResource(R.string.today_zone)) })
            }
        },
        dismissButton = { TextButton(onClick = { if (selected != null) drafts.remove(draftKey); updating = null; editing = null }, enabled = !saving) { Text(stringResource(R.string.ui_cancel)) } },
        confirmButton = {
            TextButton(enabled = !saving && valid, onClick = {
                if (!saving) {
                    val submitted = draft
                    saving = true
                    scope.launch {
                        try {
                            val result = editScope.editMobileReminder(selected?.id ?: submitted.id,
                                name.trim(), clock, changeZone.trim(), updating = selected != null)
                            review = result == null
                            if (result != null) {
                                if (selected == null) draft = draft.acknowledge(submitted.id, submitted.title, submitted.time, submitted.zone)
                                else drafts.remove(draftKey)
                            }
                        } catch (error: CancellationException) {
                            currentCoroutineContext().ensureActive()
                            review = true
                        } finally {
                            updating = null
                            editing = null
                            finishSave()
                        }
                    }
                }
            }) { Text(stringResource(if (selected == null) R.string.today_add else R.string.today_save)) }
        },
    )
}
