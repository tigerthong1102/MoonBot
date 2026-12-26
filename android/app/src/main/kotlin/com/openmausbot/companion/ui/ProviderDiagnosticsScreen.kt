package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.ProviderDiagnostic
import com.openmausbot.companion.core.ProviderDiagnostics
import com.openmausbot.companion.core.Session
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.text.DateFormat
import java.text.NumberFormat
import java.util.Date

@Composable
internal fun ProviderDiagnosticsScreen(onBack: () -> Unit) {
    val session = LocalCompanion.current.session
    val scope = rememberCoroutineScope()
    val connection by session.connection.collectAsState()
    val connectionId = remember { connection?.id }
    val status by session.status.collectAsState()
    val clientEpoch by session.clientEpoch.collectAsState()
    val streamEpoch by session.routineRunStreamEpoch.collectAsState()
    val liveScope = remember(status, clientEpoch, streamEpoch, connection) { session.providerDiagnosticScope()?.takeIf { it.connectionId == connectionId } }
    var snapshot by remember { mutableStateOf<ProviderDiagnostics?>(null) }
    var loadedScope by remember { mutableStateOf<Session.RoutineRunScope?>(null) }
    var loading by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    var revision by remember { mutableStateOf(0L) }
    var job by remember { mutableStateOf<Job?>(null) }
    var now by remember { mutableStateOf(System.currentTimeMillis().toDouble()) }
    val locale = LocalConfiguration.current.locales[0]
    val date = remember(locale) { DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT, locale) }
    val percent = remember(locale) { NumberFormat.getPercentInstance(locale).apply { maximumFractionDigits = 1 } }
    LaunchedEffect(liveScope) {
        job?.cancel(); job = null; revision++; snapshot = null; loadedScope = null; failed = false; loading = false
    }
    // Only local display time changes here: no polling of provider or host.
    LaunchedEffect(Unit) { while (true) { delay(60_000); now = System.currentTimeMillis().toDouble() } }
    fun read() {
        val bound = liveScope ?: return
        if (loading || session.providerDiagnosticScope() != bound) return
        val request = ++revision; snapshot = null; loadedScope = null; failed = false; loading = true
        job = scope.launch {
            try {
                val result = session.loadProviderDiagnostics(bound)
                if (request != revision || session.providerDiagnosticScope() != bound) return@launch
                snapshot = result; loadedScope = if (result == null) null else bound
                failed = result == null; now = System.currentTimeMillis().toDouble()
            } catch (_: CancellationException) { /* no stale result */ }
            finally { if (request == revision) { loading = false; job = null } }
        }
    }
    fun stale(at: Double?) = at != null && (now - at > 15 * 60_000 || now - at < -60_000)
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
            HeaderBackButton(onBack); Text(stringResource(R.string.provider_diagnostics_title), fontSize = CompanionType.title, fontWeight = FontWeight.SemiBold)
        }
        HorizontalDivider()
        Column(Modifier.verticalScroll(rememberScrollState()).padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(stringResource(R.string.provider_diagnostics_explanation))
            Button(enabled = liveScope != null && !loading, onClick = { read() }) {
                if (loading) CircularProgressIndicator(Modifier.size(20.dp)) else Text(stringResource(R.string.provider_diagnostics_read))
            }
            if (failed || liveScope == null) Text(stringResource(R.string.provider_diagnostics_failed), color = secondaryTint)
            snapshot?.takeIf { loadedScope != null && loadedScope == liveScope }?.let { result ->
                ProviderDiagnosticDate(stringResource(R.string.provider_diagnostics_snapshot), date.format(Date(result.cachedAt.toLong())))
                if (result.providers.isEmpty()) Text(stringResource(R.string.provider_diagnostics_empty))
                if (result.truncated) Text(stringResource(R.string.provider_diagnostics_truncated), color = secondaryTint)
                result.providers.forEach { row ->
                    HorizontalDivider()
                    val label = if (row.provider == "Other") stringResource(R.string.provider_diagnostics_other_provider) else row.provider
                    Text("$label · ${row.ordinal}", fontWeight = FontWeight.SemiBold)
                    val health = if (stale(row.healthAt)) ProviderDiagnostic.Health.STALE else row.healthState
                    Text(stringResource(when (health) {
                        ProviderDiagnostic.Health.AVAILABLE -> R.string.provider_diagnostics_available
                        ProviderDiagnostic.Health.UNAVAILABLE -> R.string.provider_diagnostics_unavailable
                        ProviderDiagnostic.Health.STALE -> R.string.provider_diagnostics_health_stale
                        ProviderDiagnostic.Health.UNKNOWN -> R.string.provider_diagnostics_health_unknown
                    }))
                    row.healthAt?.let { ProviderDiagnosticDate(stringResource(R.string.provider_diagnostics_recorded), date.format(Date(it.toLong()))) }
                    if (row.usageState == ProviderDiagnostic.Usage.STALE || (row.usageState == ProviderDiagnostic.Usage.RECORDED &&
                            (stale(row.usageAt) || row.windows.any { (it.resetsAt ?: Double.POSITIVE_INFINITY) <= now }))) {
                        Text(stringResource(R.string.provider_diagnostics_usage_stale))
                    } else if (row.usageState == ProviderDiagnostic.Usage.RECORDED) {
                        row.windows.forEach { window ->
                            Text(stringResource(when (window.window) {
                                ProviderDiagnostic.Window.Kind.FIVE_HOUR -> R.string.provider_diagnostics_five_hour
                                ProviderDiagnostic.Window.Kind.WEEKLY -> R.string.provider_diagnostics_weekly
                                ProviderDiagnostic.Window.Kind.OTHER -> R.string.provider_diagnostics_other_window
                            }), fontWeight = FontWeight.Medium)
                            Text("${stringResource(R.string.provider_diagnostics_used)}: ${percent.format(window.usedPercent / 100)}")
                            window.resetsAt?.let { ProviderDiagnosticDate(stringResource(R.string.provider_diagnostics_reset), date.format(Date(it.toLong()))) }
                                ?: Text(stringResource(R.string.provider_diagnostics_reset_unknown), color = secondaryTint)
                        }
                    } else Text(stringResource(R.string.provider_diagnostics_usage_unknown))
                    row.usageAt?.let { ProviderDiagnosticDate(stringResource(R.string.provider_diagnostics_recorded), date.format(Date(it.toLong()))) }
                }
            }
        }
    }
}
@Composable private fun ProviderDiagnosticDate(label: String, value: String) {
    Column { Text(label, color = secondaryTint, fontSize = CompanionType.detail); Text(value) }
}
