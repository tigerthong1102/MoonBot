package com.openmausbot.companion.ui

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.RoutineCalendarEntry
import com.openmausbot.companion.core.RoutineCalendarPeriod
import com.openmausbot.companion.core.RoutineCalendarRange
import com.openmausbot.companion.core.RoutineCalendarSnapshot
import com.openmausbot.companion.core.Session
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/** Both data and transient indicators are specific to the displayed period and greeted scope. */
internal data class RoutineCalendarReadKey(val scope: Session.RoutineRunScope?, val range: RoutineCalendarRange?) {
    fun matches(other: RoutineCalendarReadKey?): Boolean = scope != null && range != null && this == other
}

@Composable
internal fun RoutineCalendarScreen(onBack: () -> Unit) {
    val session = LocalCompanion.current.session
    val connection by session.connection.collectAsState()
    val connectionId = remember { connection?.id }
    val status by session.status.collectAsState()
    val clientEpoch by session.clientEpoch.collectAsState()
    val streamEpoch by session.routineRunStreamEpoch.collectAsState()
    val liveScope = remember(status, clientEpoch, streamEpoch, connection) { session.routineRunScope()?.takeIf { it.connectionId == connectionId } }
    val zone = remember { ZoneId.systemDefault() }
    var anchor by remember { mutableStateOf(LocalDate.now(zone)) }
    var week by remember { mutableStateOf(true) }
    val period = remember(anchor, week, zone) { RoutineCalendarPeriod.covering(anchor, week, zone) }
    val range = period?.range
    var snapshot by remember { mutableStateOf<RoutineCalendarSnapshot?>(null) }
    var loadedKey by remember { mutableStateOf<RoutineCalendarReadKey?>(null) }
    var loadingKey by remember { mutableStateOf<RoutineCalendarReadKey?>(null) }
    var failedKey by remember { mutableStateOf<RoutineCalendarReadKey?>(null) }
    val readKey = RoutineCalendarReadKey(liveScope, range)
    val loading = readKey.matches(loadingKey)
    val failed = readKey.matches(failedKey)
    var revision by remember { mutableStateOf(0L) }
    var refresh by remember { mutableStateOf(0L) }
    val currentRange by rememberUpdatedState(range)
    val currentScope by rememberUpdatedState(liveScope)
    val context = LocalContext.current
    val locale = LocalConfiguration.current.locales[0]
    val date = remember(locale, zone) { DateTimeFormatter.ofLocalizedDate(FormatStyle.FULL).withLocale(locale).withZone(zone) }
    val shortDate = remember(locale, zone) { DateTimeFormatter.ofPattern("EEE d", locale).withZone(zone) }
    val clock = remember(locale, zone) { DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale).withZone(zone) }
    val snapshotDate = remember(locale, zone) { DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT).withLocale(locale).withZone(zone) }
    val formatting = remember(context) { RoutineFormatting(context) }
    fun instant(at: Long) = Instant.ofEpochMilli(at)
    fun move(direction: Int) { period?.moving(direction)?.let { anchor = instant(it.range.from).atZone(zone).toLocalDate() } }
    val visible = snapshot?.takeIf { readKey.matches(loadedKey) && it.range == range }
    LaunchedEffect(liveScope, range, refresh) {
        currentCoroutineContext().ensureActive()
        if (currentScope != liveScope || currentRange != range) return@LaunchedEffect
        val request = ++revision
        snapshot = null; loadedKey = null; failedKey = null; loadingKey = null
        val bound = liveScope ?: return@LaunchedEffect
        val window = range ?: return@LaunchedEffect
        loadingKey = readKey
        try {
            val result = session.loadRoutineCalendar(window, bound)
            if (request != revision || session.routineRunScope() != bound || currentRange != window) return@LaunchedEffect
            snapshot = result; loadedKey = if (result == null) null else readKey; failedKey = if (result == null) readKey else null
        } catch (cancelled: CancellationException) { throw cancelled }
        finally { if (request == revision) loadingKey = null }
    }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
            HeaderBackButton(onBack); Text(stringResource(R.string.routine_calendar_title), fontSize = CompanionType.title, fontWeight = FontWeight.SemiBold)
        }
        HorizontalDivider()
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip(selected = week, onClick = { week = true }, label = { Text(stringResource(R.string.routine_calendar_week)) })
                FilterChip(selected = !week, onClick = { week = false }, label = { Text(stringResource(R.string.routine_calendar_day)) })
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                TextButton(enabled = period?.moving(-1) != null, onClick = { move(-1) }) { Text(stringResource(R.string.routine_calendar_previous)) }
                TextButton(onClick = { anchor = LocalDate.now(zone) }) { Text(stringResource(R.string.routine_calendar_today)) }
                TextButton(enabled = period?.moving(1) != null, onClick = { move(1) }) { Text(stringResource(R.string.routine_calendar_next)) }
            }
            period?.let { page ->
                Text(if (week) "${date.format(instant(page.range.from))} – ${date.format(instant(page.days.last().from))}" else date.format(instant(page.range.from)), fontWeight = FontWeight.SemiBold)
                if (week) Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    page.days.forEach { day ->
                        OutlinedButton(onClick = { anchor = instant(day.from).atZone(zone).toLocalDate(); week = false }, modifier = Modifier.heightIn(min = 48.dp)) {
                            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                Text(shortDate.format(instant(day.from)))
                                visible?.let { Text(it.entriesOn(day).size.toString()) }
                            }
                        }
                    }
                }
            }
            Text(stringResource(R.string.routine_calendar_timezone), fontWeight = FontWeight.Medium)
            Text(zone.id, color = secondaryTint)
            Text(stringResource(R.string.routine_calendar_explanation), color = secondaryTint)
            OutlinedButton(enabled = !loading && liveScope != null && range != null, onClick = { refresh++ }) { Text(stringResource(R.string.routine_calendar_refresh)) }
            if (loading) CircularProgressIndicator(Modifier.size(24.dp))
            if (liveScope == null || failed || range == null) Text(stringResource(R.string.routine_calendar_unavailable), color = secondaryTint)
            visible?.let { result ->
                Text(stringResource(R.string.routine_calendar_snapshot), color = secondaryTint)
                Text(snapshotDate.format(instant(result.capturedAt)))
                if (result.truncated) Text(stringResource(R.string.routine_calendar_truncated), color = secondaryTint)
                period?.days?.forEach { day ->
                    HorizontalDivider()
                    Text(date.format(instant(day.from)), fontWeight = FontWeight.SemiBold)
                    val entries = result.entriesOn(day)
                    if (entries.isEmpty()) Text(stringResource(R.string.routine_calendar_empty), color = secondaryTint)
                    entries.forEach { entry ->
                        Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.Top) {
                            Column(Modifier.widthIn(min = 72.dp)) {
                                Text(clock.format(instant(entry.at)), fontWeight = FontWeight.Medium)
                                val offset = zone.rules.getOffset(instant(entry.at)).id
                                Text(if (offset == "Z") "UTC+00:00" else "UTC$offset", fontSize = CompanionType.detail, color = secondaryTint)
                            }
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Text(entry.title)
                                Text(stringResource(if (entry.kind == RoutineCalendarEntry.Kind.NEXT) R.string.routine_calendar_reported_next else if (entry.manual) R.string.routine_calendar_manual else R.string.routine_calendar_receipt), color = secondaryTint)
                                entry.status?.let { runStatus ->
                                    Text(when (runStatus) {
                                        RoutineCalendarEntry.Status.QUEUED -> stringResource(R.string.routine_calendar_queued)
                                        RoutineCalendarEntry.Status.UNKNOWN -> stringResource(R.string.routine_calendar_unknown)
                                        else -> formatting.runStatusLabel(runStatus.name.lowercase())
                                    }, fontSize = CompanionType.detail)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
