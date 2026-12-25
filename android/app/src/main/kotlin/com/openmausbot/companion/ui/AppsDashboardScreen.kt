package com.openmausbot.companion.ui

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.openmausbot.companion.R
import com.openmausbot.companion.core.DashboardPublishedSites
import com.openmausbot.companion.core.DashboardSavedApps
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.mayReadAppsDashboard
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope

@Composable
internal fun AppsDashboardScreen(connectionId: String, onBack: () -> Unit) {
    val session = LocalCompanion.current.session
    val context = LocalContext.current
    val connection by session.connection.collectAsState()
    val status by session.status.collectAsState()
    val epoch by session.clientEpoch.collectAsState()
    val streamEpoch by session.pairedReadStreamEpoch.collectAsState()
    val streamLive by session.pairedReadStreamLive.collectAsState()
    var active by remember { mutableStateOf(false) }
    var refresh by remember { mutableStateOf(0) }
    val allowed = mayReadAppsDashboard(connection) && connection?.id == connectionId && status == Session.Status.Live &&
        streamLive && session.hasActivePairedReadSession
    val key = DashboardLoadKey(epoch, streamEpoch, refresh, active && allowed)
    var loadedKey by remember { mutableStateOf<DashboardLoadKey?>(null) }
    var saved by remember { mutableStateOf<DashboardSavedApps?>(null) }
    var sites by remember { mutableStateOf<DashboardPublishedSites?>(null) }
    var openFailed by remember { mutableStateOf(false) }

    BackHandler(onBack = onBack)
    LifecycleResumeEffect(Unit) {
        active = true
        onPauseOrDispose { active = false }
    }
    LaunchedEffect(key) {
        loadedKey = null
        saved = null
        sites = null
        openFailed = false
        if (!key.active) return@LaunchedEffect
        coroutineScope {
            val local = async { session.dashboardSavedApps() }
            val published = async { session.dashboardPublishedSites() }
            val localResult = local.await()
            val publishedResult = published.await()
            if (!mayReadAppsDashboard(session.connection.value) ||
                session.connection.value?.id != connectionId ||
                session.clientEpoch.value != key.epoch ||
                session.pairedReadStreamEpoch.value != key.streamEpoch ||
                !session.hasActivePairedReadSession) return@coroutineScope
            saved = localResult
            sites = publishedResult
            loadedKey = key
        }
    }

    Column(modifier = Modifier.fillMaxSize()) {
        Row(modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            HeaderBackButton(onBack)
            Text(
                stringResource(R.string.apps_dashboard_title),
                style = MaterialTheme.typography.titleLarge,
                modifier = Modifier.weight(1f),
            )
            TextButton(onClick = { refresh++ }, enabled = allowed) { Text(stringResource(R.string.apps_dashboard_refresh)) }
        }
        HorizontalDivider()
        Column(
            modifier = Modifier.fillMaxWidth().weight(1f).verticalScroll(rememberScrollState()).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            when {
                !allowed -> Text(stringResource(R.string.apps_dashboard_error))
                loadedKey != key || !key.active -> CircularProgressIndicator(modifier = Modifier.align(Alignment.CenterHorizontally))
                else -> {
                    DashboardHeading(stringResource(R.string.apps_dashboard_saved))
                    val localApps = saved?.apps?.distinctBy { it.id }
                    when {
                        localApps == null -> Text(stringResource(R.string.apps_dashboard_error))
                        localApps.isEmpty() -> Text(stringResource(R.string.apps_dashboard_empty_local))
                        else -> localApps.forEach { app ->
                            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Text(if (app.name.isEmpty()) stringResource(R.string.apps_dashboard_saved_item) else app.name, style = MaterialTheme.typography.titleMedium)
                                app.bot?.name?.takeIf { it.isNotEmpty() }?.let {
                                    Text(it, style = MaterialTheme.typography.bodySmall)
                                }
                                app.manifest.description?.takeIf { it.isNotEmpty() }?.let { Text(it) }
                            }
                            HorizontalDivider()
                        }
                    }
                    Text(stringResource(R.string.apps_dashboard_use_on_computer), style = MaterialTheme.typography.bodySmall)
                    DashboardHeading(stringResource(R.string.apps_dashboard_published))
                    val published = sites?.apps?.distinctBy { it.id }
                    when {
                        published == null -> Text(stringResource(R.string.apps_dashboard_error))
                        published.isEmpty() -> Text(stringResource(R.string.apps_dashboard_empty_sites))
                        else -> published.forEach { site ->
                            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Text(if (site.title.isEmpty()) stringResource(R.string.apps_dashboard_published_item) else site.title, style = MaterialTheme.typography.titleMedium)
                                if (site.bot.name.isNotEmpty()) Text(site.bot.name, style = MaterialTheme.typography.bodySmall)
                                val url = site.safeOpenUrl
                                if (url == null) {
                                    val explanation = when (site.status) {
                                        "taken_down" -> R.string.apps_dashboard_taken_down
                                        "not_live" -> R.string.apps_dashboard_not_live
                                        else -> R.string.apps_dashboard_open_on_computer
                                    }
                                    Text(stringResource(explanation), style = MaterialTheme.typography.bodySmall)
                                } else {
                                    TextButton(onClick = {
                                        if (!active || refresh != key.refresh || loadedKey != key ||
                                            sites?.apps?.any { it.id == site.id && it.safeOpenUrl == url } != true ||
                                            session.clientEpoch.value != key.epoch ||
                                            session.pairedReadStreamEpoch.value != key.streamEpoch ||
                                            !session.hasActivePairedReadSession ||
                                            session.connection.value?.id != connectionId ||
                                            !mayReadAppsDashboard(session.connection.value)) return@TextButton
                                        openFailed = false
                                        try {
                                            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url.toString())))
                                        } catch (_: ActivityNotFoundException) {
                                            openFailed = true
                                        } catch (_: SecurityException) {
                                            openFailed = true
                                        }
                                    }) { Text(stringResource(R.string.apps_dashboard_open_website)) }
                                }
                            }
                            HorizontalDivider()
                        }
                    }
                    if (openFailed) Text(stringResource(R.string.apps_dashboard_open_on_computer))
                }
            }
        }
    }
}

private data class DashboardLoadKey(val epoch: Long, val streamEpoch: Long, val refresh: Int, val active: Boolean)

@Composable
private fun DashboardHeading(title: String) {
    Text(title, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.primary)
}
