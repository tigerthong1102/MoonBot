// Modified for StartupBot.
package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.openmausbot.companion.R
import com.openmausbot.companion.core.InstalledSkillsScope
import com.openmausbot.companion.core.InstalledSkillsSummary
import com.openmausbot.companion.core.Session

@Composable
internal fun InstalledSkillsSheet(session: Session, scope: InstalledSkillsScope, onDismiss: () -> Unit) {
    val state by session.state.collectAsState()
    val connection by session.connection.collectAsState()
    val live by session.pairedReadStreamLive.collectAsState()
    val streamEpoch by session.pairedReadStreamEpoch.collectAsState()
    val epoch by session.clientEpoch.collectAsState()
    val status by session.status.collectAsState()
    var scopeLost by remember(scope) { mutableStateOf(false) }
    val current = !scopeLost && connection?.id == scope.connectionId && live && streamEpoch == scope.streamEpoch &&
        epoch == scope.clientEpoch && status == Session.Status.Live && state.bot(scope.botId)?.let { it.hidden != true } == true && session.installedSkillsIsCurrent(scope)
    var result by remember(scope) { mutableStateOf<InstalledSkillsSummary?>(null) }
    var loading by remember(scope) { mutableStateOf(true) }
    var failed by remember(scope) { mutableStateOf(false) }
    var refresh by remember(scope) { mutableIntStateOf(0) }
    LaunchedEffect(current, refresh) {
        if (!current) {
            scopeLost = true; result = null; loading = false; failed = false
            return@LaunchedEffect
        }
        result = null; failed = false; loading = true
        val loaded = session.loadInstalledSkills(scope)
        if (session.installedSkillsIsCurrent(scope)) {
            result = loaded
            failed = loaded == null
        }
        loading = false
    }
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize()) {
            Column(Modifier.fillMaxSize().systemBarsPadding().padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(stringResource(R.string.installed_skills_title), modifier = Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
                    androidx.compose.material3.IconButton(onClick = onDismiss) { CompactGlyph(R.string.ui_done) }
                }
                Text(stringResource(R.string.installed_skills_scope), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                val summary = result
                when {
                    !current -> Text(stringResource(R.string.installed_skills_changed))
                    loading -> CircularProgressIndicator()
                    failed -> {
                        Text(stringResource(R.string.installed_skills_unavailable))
                        Button(onClick = { refresh++ }) { Text(stringResource(R.string.installed_skills_retry)) }
                    }
                    summary != null -> {
                        if (summary.skills.isEmpty()) Text(stringResource(R.string.installed_skills_empty))
                        else LazyColumn(Modifier.weight(1f).fillMaxWidth()) {
                            items(summary.skills, key = { it.name }) { skill ->
                                Row(Modifier.fillMaxWidth().padding(vertical = 12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    SelectionContainer(Modifier.weight(1f)) { Text(skill.name) }
                                    Text(stringResource(if (skill.enabled) R.string.installed_skills_enabled else R.string.installed_skills_disabled),
                                        color = if (skill.enabled) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                                HorizontalDivider()
                            }
                        }
                        if (summary.truncated) Text(stringResource(R.string.installed_skills_truncated), style = MaterialTheme.typography.bodySmall)
                        TextButton(onClick = { refresh++ }) { Text(stringResource(R.string.installed_skills_refresh)) }
                    }
                }
            }
        }
    }
}
