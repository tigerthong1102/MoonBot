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
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun NativeTodayButton(session: Session, connectionId: String) {
    var open by remember { mutableStateOf(false) }
    SettingsButton(stringResource(R.string.today_title)) { open = true }
    if (!open) return
    var snapshot by remember { mutableStateOf<Pair<CompanionClient.TodayActivity, CompanionClient.ReminderList>?>(null) }
    var failed by remember { mutableStateOf(false) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(connectionId, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (isActive) {
                val zone = ZoneId.systemDefault()
                val since = LocalDate.now(zone).atStartOfDay(zone).toInstant().toEpochMilli()
                snapshot = session.mobileToday(connectionId, since)
                failed = snapshot == null
                delay(15_000)
            }
        }
    }
    ModalBottomSheet(onDismissRequest = { open = false }) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(20.dp)) {
            Text(stringResource(R.string.today_title), style = MaterialTheme.typography.titleLarge)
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
                list.reminders.forEach { Text(it.title + " · " + it.time + " · " + it.timeZone) }
            }
        }
    }
}
