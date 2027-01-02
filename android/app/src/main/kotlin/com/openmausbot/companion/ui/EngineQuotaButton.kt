package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.collapse
import androidx.compose.ui.semantics.expand
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.R
import com.openmausbot.companion.core.CompanionState
import com.openmausbot.companion.core.DailyTokens
import com.openmausbot.companion.core.EngineQuota
import com.openmausbot.companion.core.Session
import java.math.BigDecimal
import java.text.DateFormat
import java.text.NumberFormat
import java.time.LocalDate
import java.time.ZoneOffset
import java.util.Date
import kotlin.math.roundToInt
import kotlinx.coroutines.*

internal fun usageBotNames(bots: List<Bot>): Map<String, String> {
    val visible = bots.filter { it.hidden != true && it.id.isNotEmpty() && it.id != "private" }
    val qualifiers = directoryBotQualifiers(visible)
    return visible.associate { bot -> "bot:" + bot.id to listOfNotNull(bot.name, qualifiers[bot.id]).joinToString(" · ") }
}

@Composable
internal fun EngineQuotaButton(session: Session, id: String, mobile: Boolean, state: CompanionState) {
    val selections = remember(state.bots) { EngineQuota.visibleSelections(state.bots) }
    if (selections.isEmpty() && state.bots.any { it.hidden != true }) return
    var open by remember { mutableStateOf(false) }
    val limits = stringResource(R.string.quota_title)
    val title = if (mobile) stringResource(R.string.phone_provider_key) + " · " + limits else limits
    if (!mobile) {
        SettingsButton(title) { open = true }
        if (!open) return
    }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val status by session.status.collectAsState()
    var lastForced by remember { mutableIntStateOf(0) }
    var force by remember { mutableIntStateOf(0) }
    var report by remember { mutableStateOf<EngineQuota?>(null) }
    var daily by remember { mutableStateOf<DailyTokens?>(null) }
    var day by remember { mutableStateOf<LocalDate?>(null) }
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    var checking by remember { mutableStateOf(false) }
    LaunchedEffect(lifecycle, force, status) {
        if (status != Session.Status.Live) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            launch {
                while (isActive) { now = System.currentTimeMillis(); delay(1000) }
            }
            try {
                var reload = force > lastForced
                if (reload) lastForced = force
                while (isActive) {
                    checking = true
                    val next = session.engineQuota(id, reload)
                    ensureActive()
                    report = next
                    reload = false
                    if (!mobile) {
                        val today = LocalDate.now(ZoneOffset.UTC)
                        val data = session.dailyTokens(id, today.toString())
                        ensureActive()
                        daily = data
                        day = today
                    }
                    checking = false
                    delay(60_000)
                }
            } finally {
                report = null
                daily = null
                checking = false
            }
        }
    }
    val snapshot = report
    val engines = snapshot?.engines.orEmpty().filter { engine ->
        engine.driver != "claude" && (mobile || selections.any { it.instanceId == engine.engine && engine.covers(it.model) })
    }
    QuotaPresentation(
        title, mobile, checking, dismiss = { open = false }, refresh = { force++ },
        details = {
            val modifier = if (mobile) Modifier.fillMaxWidth() else Modifier.verticalScroll(rememberScrollState())
            Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                val today = daily?.takeIf { !mobile && day == LocalDate.now(ZoneOffset.UTC) }
                val activeCaps = today?.caps?.caps.orEmpty().filter { it.tokensLeft(now) != null }
                activeCaps.forEach { cap ->
                    cap.tokensLeft(now)?.let { count ->
                        val format = NumberFormat.getIntegerInstance()
                        Text("StartupBot · " + stringResource(R.string.ui_workspace) + " · " + stringResource(when (cap.period) {
                            "day" -> R.string.quota_day
                            "month" -> R.string.quota_month
                            else -> R.string.usage_detail_tokens
                        }))
                        QuotaRow(null, 100.0 * count / cap.limit, cap.resetsAt, false,
                            over = if (cap.used > cap.limit) 100.0 * cap.used / cap.limit else null)
                        Text(stringResource(R.string.quota_left) + " · " + format.format(count) + " / " + format.format(cap.limit.toLong()))
                    }
                }
                if (activeCaps.isNotEmpty()) {
                    when (today?.caps?.stops) {
                        "unattended" -> Text(stringResource(R.string.quota_unattended))
                        "everything" -> Text(stringResource(R.string.quota_everything))
                        else -> Unit
                    }
                }
                today?.total?.takeIf { it.hasReportedTokens }?.let { total ->
                    Text("StartupBot · " + stringResource(R.string.quota_all_today))
                    TokenRows(total.input, total.output, total.partial)
                }
                if (engines.isEmpty()) {
                    if (checking) LinearProgressIndicator(Modifier.fillMaxWidth()) else {
                        Text(stringResource(R.string.ui_provider) + " · " + stringResource(R.string.usage_missing))
                    }
                }
                engines.forEach { engine ->
                    Text(listOfNotNull(engine.name, engine.meter).joinToString(" · "), style = MaterialTheme.typography.titleMedium)
                    val value = snapshot?.left(engine, now)
                    if (value == null) Text(stringResource(R.string.usage_missing)) else {
                        if (mobile) Text(stringResource(R.string.quota_daily_api))
                        val showMeter = mobile || selections.any { it.instanceId == engine.engine && engine.meterCovers(it.model) }
                        if (engine.held || engine.windows.isNullOrEmpty()) {
                            QuotaRow(engine.window.takeIf { showMeter }, value, engine.resetsAt, engine.held)
                        }
                        if (showMeter) engine.windows.orEmpty().forEach { row ->
                            snapshot.left(engine, now, row)?.let { QuotaRow(row.window, it, row.resetsAt, false) }
                        }
                        if (mobile) {
                            val cap = engine.cap
                            engine.available?.let { if (cap != null && it in 0..cap) Text(stringResource(R.string.quota_left) + " · " + usdMicros(it) + " / " + usdMicros(cap)) }
                            engine.reserved?.let { if (it > 0) Text(stringResource(R.string.usage_pending) + " · " + usdMicros(it)) }
                            key(engine.engine) { TokenRows(engine.input, engine.output, engine.partial, initiallyExpanded = true) }
                        }
                    }
                }
                today?.bots?.takeIf { it.isNotEmpty() }?.let { bots ->
                    val names = remember(state.bots) { usageBotNames(state.bots) }
                    Text(stringResource(R.string.quota_all_today))
                    bots.forEach { bot ->
                        key(bot.key) { GroupTokens(bot, true, bot.key?.let(names::get)) }
                    }
                }
            }
        },
    )
}

@Composable
private fun QuotaPresentation(
    title: String, mobile: Boolean, checking: Boolean, dismiss: () -> Unit, refresh: () -> Unit,
    details: @Composable () -> Unit,
) {
    if (mobile) {
        HorizontalDivider()
        Text(title, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium)
        details()
    } else AlertDialog(
        onDismissRequest = dismiss,
        title = { Text(title) },
        text = details,
        confirmButton = { TextButton(onClick = dismiss) { Text(stringResource(R.string.usage_close)) } },
        dismissButton = { TextButton(enabled = !checking, onClick = refresh) { Text(stringResource(R.string.ai_twin_refresh)) } },
    )
}

private fun usdMicros(value: Long) = "USD " + BigDecimal.valueOf(value, 6).stripTrailingZeros().toPlainString()

@Composable
private fun GroupTokens(row: DailyTokens.Counts, isBot: Boolean, currentName: String? = null) {
    val driver = row.key?.takeIf { !isBot && it.startsWith("model:") }?.removePrefix("model:")?.substringBefore('/')
    val title = listOfNotNull(currentName ?: row.label, driver).joinToString(" · ")
    val children: @Composable () -> Unit = {
        if (isBot) Column(Modifier.padding(start = 12.dp)) {
            row.models.forEach { model -> key(model.key) { GroupTokens(model, false) } }
        }
    }
    if (row.measuredSum == null) {
        Text(title + " · " + stringResource(R.string.usage_missing))
        children()
    } else TokenRows(row.input, row.output, (row.unmeasuredTurns ?: 0) > 0, title, children = children)
}

@Composable
private fun TokenRows(
    input: Long?, output: Long?, partial: Boolean = false, label: String? = null,
    initiallyExpanded: Boolean = false, children: @Composable () -> Unit = {},
) {
    if (input == null || output == null || input < 0 || output < 0 || input > Long.MAX_VALUE - output) return
    val format = NumberFormat.getIntegerInstance()
    val separator = if (partial) " · ≥ " else " · "
    var expanded by remember { mutableStateOf(initiallyExpanded) }
    TextButton(
        onClick = { expanded = !expanded },
        modifier = Modifier.fillMaxWidth().semantics {
            if (expanded) collapse { expanded = false; true }
            else expand { expanded = true; true }
        },
        contentPadding = PaddingValues(horizontal = 0.dp),
    ) {
        Text((label ?: stringResource(R.string.usage_detail_tokens)) + separator + format.format(input + output), Modifier.weight(1f))
        Icon(if (expanded) Icons.Filled.KeyboardArrowUp else Icons.Filled.KeyboardArrowDown, contentDescription = null)
    }
    if (expanded) {
        Text(stringResource(R.string.usage_detail_input) + separator + format.format(input))
        Text(stringResource(R.string.usage_detail_output) + separator + format.format(output))
        children()
    }
}

@Composable
private fun QuotaRow(window: String?, value: Double, at: Long?, held: Boolean, over: Double? = null) {
    val label = when (window) {
        "5-hour" -> stringResource(R.string.provider_diagnostics_five_hour)
        "weekly" -> stringResource(R.string.provider_diagnostics_weekly)
        "monthly" -> stringResource(R.string.quota_window_monthly)
        else -> ""
    }
    val amount = if (held) stringResource(R.string.quota_paused) else stringResource(R.string.quota_left) + " " + EngineQuota.percent(value)
    Text(listOf(label, amount).filter { it.isNotEmpty() }.joinToString(" · "))
    if (!held) LinearProgressIndicator(progress = { value.toFloat() / 100 }, modifier = Modifier.fillMaxWidth())
    if (!held) {
        val left = if (value in 1.0..99.0) value.roundToInt().toDouble() else value
        Text(stringResource(R.string.usage_committed) + " · " + EngineQuota.percent(over ?: (100 - left)), style = MaterialTheme.typography.bodySmall)
    }
    at?.let { Text("↻ " + DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date(it))) }
}
