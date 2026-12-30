package com.openmausbot.companion.ui

import android.app.TimePickerDialog
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import com.openmausbot.companion.R
import com.openmausbot.companion.core.BusinessReportDraft
import com.openmausbot.companion.core.BusinessReportOffer
import com.openmausbot.companion.core.canReceiveBusinessReport
import com.openmausbot.companion.core.businessReportLanguage
import java.text.NumberFormat
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Currency
import java.util.Locale
import kotlinx.coroutines.launch
import org.json.JSONObject

private class ReportText(val locale: Locale, private val values: JSONObject) {
    operator fun invoke(key: String, vararg args: Pair<String, String>): String {
        val result = args.fold(values.getString(key)) { text, (name, value) ->
            text.replace("{$name}", if (name == "id" || name == "time") "\u2066$value\u2069" else value)
        }
        return if (locale.language == "en") result.replace("1 days", "1 day") else result
    }
}

@Composable
internal fun BusinessReportButton(previewOnly: Boolean, onSaved: () -> Unit) {
    val locale = LocalConfiguration.current.locales[0]
    val context = LocalContext.current
    val epoch by LocalCompanion.current.session.clientEpoch.collectAsState()
    val text = remember(locale) {
        val code = businessReportLanguage(locale)
        fun load(id: String) = context.assets.open("business-reports/$id.json").bufferedReader().use { JSONObject(it.readText()).getJSONObject("desktop") }
        ReportText(locale, runCatching { load(code) }.getOrElse { load("en") })
    }
    key(epoch, locale, previewOnly) {
        var open by remember { mutableStateOf(false) }
        TextButton(onClick = { open = true }) { Text(text("blueprint.catalog")) }
        if (open) ReportDialog(text, epoch, previewOnly, { open = false }, onSaved)
    }
}

@Composable
private fun ReportChoice(label: String, value: String, items: List<Pair<String, String>>, enabled: Boolean, select: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Column {
        Text(label, style = MaterialTheme.typography.labelMedium)
        OutlinedButton({ open = true }, enabled = enabled, modifier = Modifier.fillMaxWidth()) {
            Text(items.firstOrNull { it.first == value }?.second.orEmpty())
        }
        DropdownMenu(expanded = open && enabled, onDismissRequest = { open = false }) {
            items.forEach { (id, title) ->
                DropdownMenuItem(text = { Text(title) }, onClick = { open = false; if (enabled) select(id) })
            }
        }
    }
}

@Composable
private fun ReportDialog(text: ReportText, epoch: Long, previewOnly: Boolean, close: () -> Unit, onSaved: () -> Unit) {
    val session = LocalCompanion.current.session
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val state by session.state.collectAsState()
    val bots = state.bots.filter { it.hidden != true }
    var botId by remember { mutableStateOf("") }
    var offers by remember(botId) { mutableStateOf(emptyList<BusinessReportOffer>()) }
    var choice by remember(botId) { mutableStateOf<BusinessReportOffer?>(null) }
    var thread by remember(botId) { mutableStateOf("") }
    var template by remember { mutableStateOf("receivables") }
    var source by remember { mutableStateOf("Gmail") }
    var days by remember { mutableStateOf(7) }
    var time by remember { mutableStateOf(LocalTime.of(8, 0)) }
    var week by remember { mutableStateOf("1-5") }
    var zoneId by remember { mutableStateOf(ZoneId.systemDefault().id) }
    val zone = remember(zoneId) {
        if (zoneId == "UTC" || "/" in zoneId) runCatching { ZoneId.of(zoneId) }.getOrNull() else null
    }
    var demo by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    val bot = bots.firstOrNull { it.id == botId }
    val tasks = bot?.tasks.orEmpty().filter { it.canReceiveBusinessReport }
    val offer = choice?.takeIf { it in offers && !previewOnly && bot != null && it.template == template && it.source == source }
    val prompt = text("blueprint.prompt.$template", "source" to source, "days" to days.toString())
    LaunchedEffect(botId) {
        if (!previewOnly && bot != null) offers = session.reportOffers(botId, epoch)
    }

    Dialog(onDismissRequest = { if (!saving) close() }) {
        Card {
            Column(
                Modifier.verticalScroll(rememberScrollState()).padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text(text("blueprint.catalog"), style = MaterialTheme.typography.titleLarge)
                if (!previewOnly) {
                    ReportChoice(stringResource(R.string.ui_agent), botId,
                        listOf("" to stringResource(R.string.ui_choose_an_agent)) + bots.map { it.id to it.name }, !saving) {
                        botId = it
                        failed = false
                    }
                    if (offers.isNotEmpty()) Text(text("apps.suggested.picked"))
                    offers.forEach { item ->
                        TextButton(onClick = {
                            choice = item
                            template = item.template
                            source = item.source
                            demo = false
                            failed = false
                        }, enabled = !saving) { Text(text("blueprint." + item.template) + " · " + item.source) }
                    }
                }
                ReportChoice(text("blueprint.report"), template, listOf("receivables", "invoices", "meetings")
                    .map { it to text("blueprint.$it") }, !saving) {
                    template = it
                    source = if (it == "meetings") "Google Calendar" else "Gmail"
                    demo = false
                }
                val sources = if (template == "meetings") listOf("Google Calendar") else listOf("Gmail", "Outlook")
                ReportChoice(text("blueprint.source"), source, sources.map { it to it }, !saving) { source = it }
                ReportChoice(text("blueprint.window"), days.toString(),
                    listOf("1", "7", "30").map { it to text("blueprint.days", "days" to it) }, !saving) { days = it.toInt() }
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    ReportChoice(text("blueprint.repeat"), week, listOf("*" to text("routines.repeat.daily"),
                        "1-5" to text("routines.repeat.weekdays"), "0,6" to text("widget.days.weekends")), !saving) { week = it }
                    OutlinedButton(onClick = {
                        TimePickerDialog(context, { _, h, m -> if (!saving) time = LocalTime.of(h, m) },
                            time.hour, time.minute, true).show()
                    }, enabled = !saving) { Text(text("blueprint.time") + " · " + time.toString()) }
                    OutlinedTextField(value = zoneId, onValueChange = { zoneId = it }, singleLine = true,
                        label = { Text(text("routines.cron.timeZone")) }, enabled = !saving, isError = zone == null)
                    if (zone == null) Text(text("blueprint.invalid"))
                    if (!previewOnly && bot != null) {
                        ReportChoice(text("routines.results.label"), thread,
                            listOf("" to text("routines.results.previous")) + tasks.map { it.threadId to it.title }, !saving) { thread = it }
                        if (thread.isEmpty()) Text(text("routines.results.previousHelp"))
                    }
                    Text(text("routines.cron.pausedPreview"))
                    if (zone != null) {
                        val now = ZonedDateTime.now(zone)
                        val format = DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT).withLocale(text.locale)
                        (0L..14L).map { now.toLocalDate().plusDays(it).atTime(time).atZone(zone) }
                            .filter { it > now && (week == "*" || (it.dayOfWeek.value >= 6) == (week == "0,6")) }
                            .take(3).forEach { Text(it.format(format)) }
                    }
                    Text(text("routines.cron.clockChanges"))
                }
                TextButton(onClick = { demo = true }, enabled = !saving) { Text(text("blueprint.try")) }
                if (demo) Text(text("blueprint.demo"), style = MaterialTheme.typography.titleMedium)
                if (demo || offer != null) SelectionContainer { Text(prompt) }
                if (demo) samples(text, template, days).forEach { Text(it) }
                if (failed) Text(text("settings.profile.saveError"), color = MaterialTheme.colorScheme.error)
                if (offer != null && zone != null) {
                    val available = thread.isEmpty() || tasks.any { it.threadId == thread }
                    if (!available) Text(text("routines.results.unavailable"))
                    Button(enabled = !saving && available, onClick = {
                        if (!saving && session.clientEpoch.value == epoch) {
                            val draft = BusinessReportDraft(offer, botId, text("blueprint.$template"), prompt, days,
                                time.hour, time.minute, week, zone.id, thread.takeIf { it.isNotEmpty() })
                            saving = true
                            scope.launch {
                                if (session.saveReport(draft, epoch)) { onSaved(); close() } else failed = true
                                saving = false
                            }
                        }
                    }) { Text(text("blueprint.install")) }
                }
                TextButton(onClick = close, enabled = !saving) { Text(text("automations.newBox.back")) }
            }
        }
    }
}

private fun samples(text: ReportText, template: String, days: Int): List<String> = buildList {
    if (template == "meetings") {
        add(text("blueprint.demoMeeting", "day" to "1", "time" to "09:00", "id" to "CAL-001"))
        if (days > 4) add(text("blueprint.demoMeeting", "day" to "5", "time" to "14:30", "id" to "CAL-002"))
    } else {
        val money = NumberFormat.getCurrencyInstance(text.locale).apply {
            currency = Currency.getInstance("VND")
            minimumFractionDigits = 0
            maximumFractionDigits = 0
        }
        val balance = template == "receivables"
        fun row(id: String, amount: Int) = text(if (balance) "blueprint.demoBalance" else "blueprint.demoInvoice",
            "id" to id, "amount" to money.format(amount))
        add(row("DEMO-001", if (balance) 1_500_000 else 2_000_000))
        if (days > 4 && !balance) add(row("DEMO-002", 900_000))
        if (days > 12) add(row("DEMO-003", 700_000))
    }
}
