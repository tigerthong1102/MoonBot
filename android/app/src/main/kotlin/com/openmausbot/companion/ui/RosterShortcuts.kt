package com.openmausbot.companion.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Star
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.Chat
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.chat
import com.openmausbot.companion.storage.ThreadShortcuts

@Composable
internal fun RosterShortcuts(onOpen: (Chat) -> Unit) {
    val environment = LocalCompanion.current
    val session = environment.session
    val connection by session.connection.collectAsState()
    val epoch by session.clientEpoch.collectAsState()
    val status by session.status.collectAsState()
    val current = connection
    var showing by remember(current?.id, current?.serverEnvironmentId, current?.localPairingId, epoch) { mutableStateOf(false) }
    ChromeButton(
        painter = painterResource(R.drawable.ic_thread_history),
        onClick = { showing = true },
        enabled = current != null && status != Session.Status.Unauthorized,
        contentDescription = stringResource(R.string.switch_title),
        modifier = Modifier.testTag("roster-shortcuts"),
    )
    if (showing && current != null && status != Session.Status.Unauthorized) {
        key(current.id, current.serverEnvironmentId, current.localPairingId, epoch) {
            val store = remember { environment.chatPreferences.shortcuts(current) }
            val revision = epoch
            ThreadSwitchSheet(store, session, current.id.takeIf { current.isMobileAccount }, close = { showing = false }, openReviewChat = { chat ->
                showing = false
                onOpen(chat)
            }) { entry ->
                val state = session.state.value
                if (session.clientEpoch.value == revision && current.id == session.connection.value?.id &&
                    current.serverEnvironmentId == session.connection.value?.serverEnvironmentId &&
                    current.localPairingId == session.connection.value?.localPairingId &&
                    session.status.value != Session.Status.Unauthorized && store.entries(state).any { it.id == entry.id }) {
                    state.chat(entry.target)?.let {
                        showing = false
                        onOpen(it)
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ThreadSwitchSheet(
    store: ThreadShortcuts,
    session: Session,
    accountId: String?,
    close: () -> Unit,
    openReviewChat: (Chat) -> Unit,
    open: (ThreadShortcuts.Entry) -> Unit,
) {
    val state by session.state.collectAsState()
    val timedTasks = remember(state.bots, state.rooms) { store.timedTasks(state) }
    val now = rememberSnoozeNow(timedTasks)
    val all = remember(state.bots, state.rooms, now) { store.entries(state, now) }
    var saved by remember { mutableStateOf(store.saved) }
    var recent by remember { mutableStateOf(store.recent) }
    var expanded by remember { mutableStateOf(false) }
    var query by remember { mutableStateOf("") }
    val term = query.trim()
    val savedIds = saved.toSet()
    val browsing = expanded || all.none { it.id in savedIds || it.id in recent }
    val matches = if (term.isEmpty()) all else all.filter { it.title.contains(term, true) || it.name.contains(term, true) }
    val byId = matches.associateBy { it.id }
    val favorites = saved.mapNotNull { byId[it] }
    val history = recent.filterNot { it in savedIds }.mapNotNull { byId[it] }
    val visited = if (browsing) history else history.take(if (favorites.isEmpty()) 4 else 2)
    val others = if (browsing) matches.filter { it.id !in savedIds && it.id !in recent }.sortedByDescending { it.created }
        else emptyList()
    ModalBottomSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().imePadding().padding(horizontal = 20.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.switch_title), Modifier.weight(1f).semantics { heading() }, style = MaterialTheme.typography.titleLarge)
                androidx.compose.material3.IconButton(onClick = close) { CompactGlyph(R.string.ui_done) }
            }
            if (accountId != null && !state.planOnly) AccountTranscriptButton(session, accountId)
            ReviewShelf(session, state, openReviewChat)
            if (browsing && (all.size > 6 || query.isNotEmpty())) {
                OutlinedTextField(
                    value = query, onValueChange = { query = it }, singleLine = true,
                    modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp),
                    placeholder = { Text(stringResource(R.string.ui_search_threads)) },
                    leadingIcon = { Icon(Icons.Filled.Search, null) },
                )
            }
            if (matches.isEmpty()) {
                Text(stringResource(if (term.isBlank()) R.string.switch_empty else R.string.switch_no_match), Modifier.padding(vertical = 28.dp))
            }
            LazyColumn(contentPadding = PaddingValues(bottom = 24.dp)) {
                for ((header, rows) in listOf(
                    R.string.switch_recent to visited,
                    R.string.switch_saved to favorites,
                    R.string.ui_threads to others,
                )) {
                    if (rows.isEmpty()) continue
                    item(key = header) {
                        Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                stringResource(header), Modifier.weight(1f).semantics { heading() },
                                color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.labelLarge,
                            )
                            if (header == R.string.switch_recent && term.isEmpty()) {
                                RecentMenu { store.clearRecent(); recent = emptyList() }
                            }
                        }
                    }
                    items(rows, key = { it.id }) { entry ->
                        SwitchRow(entry, entry.id in savedIds, { open(entry) }) {
                            if (header == R.string.ui_threads) expanded = true
                            store.toggle(entry.id)
                            saved = store.saved
                        }
                    }
                }
                if (!browsing && all.size > favorites.size + visited.size) {
                    item {
                        TextButton(onClick = { expanded = true }, modifier = Modifier.fillMaxWidth()) {
                            Icon(Icons.Filled.KeyboardArrowDown, contentDescription = null)
                            Spacer(Modifier.width(8.dp))
                            Text(stringResource(R.string.switch_more))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun RecentMenu(clear: () -> Unit) {
    var showing by remember { mutableStateOf(false) }
    Box {
        IconButton(onClick = { showing = true }, modifier = Modifier.testTag("switch.recent.menu")) {
            Icon(Icons.Filled.MoreVert, contentDescription = stringResource(R.string.ui_more))
        }
        DropdownMenu(expanded = showing, onDismissRequest = { showing = false }) {
            DropdownMenuItem(
                text = { Text(stringResource(R.string.switch_clear)) },
                onClick = { showing = false; clear() },
            )
        }
    }
}

@Composable
private fun SwitchRow(entry: ThreadShortcuts.Entry, saved: Boolean, open: () -> Unit, toggle: () -> Unit) {
    val preview = LocalThreadRows.current[entry.target.threadId]
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Column(
            Modifier.weight(1f).heightIn(min = 52.dp).clickable(role = Role.Button, onClick = open)
                .padding(vertical = 6.dp),
            verticalArrangement = Arrangement.Center,
        ) {
            Text(entry.title, style = MaterialTheme.typography.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis,
                color = listColor(preview?.unread == true), fontWeight = listWeight(preview?.unread == true))
            if (entry.name != entry.title) {
                Text(entry.name, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            ThreadPreview(preview)
        }
        val label = stringResource(if (saved) R.string.switch_remove else R.string.switch_save) + ", " + entry.title
        IconButton(onClick = toggle) {
            if (saved) Icon(Icons.Filled.Star, label, tint = MaterialTheme.colorScheme.primary)
            else Icon(painterResource(R.drawable.ic_shortcut_star), label, tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}
