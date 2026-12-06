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

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun NativeTodayButton(session: Session, connectionId: String) {
    var open by remember { mutableStateOf(false) }
    SettingsButton(stringResource(R.string.today_title)) { open = true }
    if (!open) return
    var snapshot by remember { mutableStateOf<Session.TodaySnapshot?>(null) }
    var failed by remember { mutableStateOf(false) }
    var editing by remember { mutableStateOf<CompanionClient.ReminderList?>(null) }
    var removal by remember(connectionId) { mutableStateOf<Removal?>(null) }
    var draft by remember { mutableStateOf(DailyReminderDraft(mobileScheduleTimeZone(ZoneId.systemDefault().id))) }
    val (zone, title, time) = draft
    var saving by remember { mutableStateOf(false) }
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
                snapshot = null
                saving = false
            }
        }
    }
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
                val original = removal?.snapshot?.list
                if (original != null && (snapshot?.list?.account != original.account || snapshot?.list?.revision != original.revision)) removal = null
                failed = snapshot == null
                currentCoroutineContext().ensureActive()
                if (!saving) snapshot?.list?.reminders?.firstOrNull { it.id == draft.id }?.let {
                    draft = draft.acknowledge(it.id, it.title, it.time, it.timeZone)
                }
                delay(15_000)
            }
        }
    }
    ModalBottomSheet(sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), onDismissRequest = { if (!saving) { removal = null; open = false } }) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(20.dp)) {
            Text(stringResource(R.string.today_title), style = MaterialTheme.typography.titleLarge)
            if (review) Text(stringResource(R.string.today_review))
            val current = snapshot
            if (failed) Text(stringResource(R.string.today_failed))
            else if (current == null) CircularProgressIndicator()
            else {
                val report = current.report
                val list = current.list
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
                if (list.account != null) TextButton(onClick = { editing = list }, enabled = !saving && removal == null) {
                    Text(stringResource(R.string.today_add))
                }
            }
        }
    }
    val editScope = editing ?: return
    val valid = title.isNotBlank() && title.trim().toByteArray().size <= 480 &&
        time.matches(Regex("(?:[01][0-9]|2[0-3]):[0-5][0-9]"))
    AlertDialog(
        onDismissRequest = { if (!saving) editing = null },
        title = { Text(stringResource(R.string.today_add)) },
        text = {
            Column {
                OutlinedTextField(title, { draft = draft.copy(title = it) }, singleLine = true, enabled = !saving,
                    label = { Text(stringResource(R.string.today_name)) })
                OutlinedTextField(time, { draft = draft.copy(time = it) }, singleLine = true, enabled = !saving,
                    label = { Text(stringResource(R.string.today_clock)) })
                Text(zone)
            }
        },
        dismissButton = { TextButton(onClick = { editing = null }, enabled = !saving) { Text(stringResource(R.string.ui_cancel)) } },
        confirmButton = {
            TextButton(enabled = !saving && valid, onClick = {
                if (!saving) {
                    val submitted = draft
                    saving = true
                    scope.launch {
                        try {
                            val result = session.editMobileReminder(connectionId, editScope, submitted.id,
                                submitted.title.trim(), submitted.time, submitted.zone)
                            review = result == null
                            if (result != null) {
                                draft = draft.acknowledge(submitted.id, submitted.title, submitted.time, submitted.zone)
                            }
                        } catch (error: CancellationException) {
                            currentCoroutineContext().ensureActive()
                            review = true
                        } finally {
                            snapshot = null
                            editing = null
                            saving = false
                        }
                    }
                }
            }) { Text(stringResource(R.string.today_add)) }
        },
    )
}
