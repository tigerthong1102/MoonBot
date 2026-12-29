package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.openmausbot.companion.R
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.Chat
import com.openmausbot.companion.core.ChatSummary
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.SidebarSection
import com.openmausbot.companion.core.displayTitle
import com.openmausbot.companion.core.forTask
import com.openmausbot.companion.core.threadGroups
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AgentWorkspaceSheet(
    session: Session,
    active: Connection,
    connections: List<Connection>,
    sections: List<SidebarSection>,
    summaries: List<ChatSummary>,
    onDismiss: () -> Unit,
    onOpen: (Chat) -> Unit,
    onSwitch: (Connection) -> Unit,
) {
    var chosen by remember(active.id, connections) { mutableStateOf<Connection?>(null) }
    var search by remember(active.id) { mutableStateOf("") }
    var expanded by remember(active.id) { mutableStateOf<String?>(null) }
    val matching = search.trim()
    fun matches(name: String) = name.contains(matching, ignoreCase = true)
    val places = workspaceLabels(connections)
    val alternatives = connections.filter { it.id != active.id && matches(places[it.id] ?: it.name) }
    val qualifiers = remember(summaries) { directoryDisambiguation(summaries) }
    val roomLabels = remember(sections) { NewGroupRules.roomLabels(sections.flatMap { it.channels }) }
    fun owner(bot: Bot) = qualifiers[bot.id]?.let { "${bot.name} · $it" } ?: bot.name
    val departments = remember(sections, qualifiers, matching) {
        sections.mapNotNull { section ->
            val full = matches(section.name)
            val bots = (section.chiefs + section.bots).filter { full || matches(owner(it)) }
            val rooms = section.channels.filter { full || matches(roomLabels.getValue(it.id)) }
            if (bots.isEmpty() && rooms.isEmpty()) null else Triple(section, bots, rooms)
        }
    }
    val projects = remember(summaries, matching) {
        summaries.flatMap { row ->
            val bot = (row.chat as? Chat.BotChat)?.bot
            if (bot == null || bot.hidden == true || bot.projects.isNullOrEmpty()) emptyList()
            else bot.threadGroups(matching = if (matches(owner(bot))) "" else matching)
                .filter { it.project != null && it.tasks.isNotEmpty() }.map { bot to it }
        }
    }
    val target = chosen
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp).imePadding()) {
            DismissibleSheetTitle(stringResource(R.string.ui_workspace), onDismiss)
            if (target != null) {
                if (!target.isMobileAccount) Text(stringResource(R.string.ui_each_computer_is_paired_separately_only_the_selected_computer_is))
                Button(onClick = { onSwitch(target) }) { Text(stringResource(R.string.ui_use, places[target.id] ?: target.name)) }
                TextButton(onClick = onDismiss) { Text(stringResource(R.string.ui_cancel)) }
            } else {
                if (connections.size > 4 || summaries.size > 4 || sections.size + projects.size > 4 || search.isNotEmpty()) {
                    OutlinedTextField(search, { search = it; expanded = null }, Modifier.fillMaxWidth(),
                        label = { Text(stringResource(R.string.ui_search)) }, singleLine = true)
                }
                val showCompanies = active.isMobileAccount && matches(stringResource(R.string.company_index_title))
                LazyColumn(modifier = Modifier.weight(1f, fill = false).testTag("workspace-directory"),
                    contentPadding = PaddingValues(vertical = 8.dp)) {
                    if (showCompanies) item(key = "company") { DirectoryCompanies(session, active.id) }
                    if (alternatives.isNotEmpty()) item(key = "places") {
                        Text(places[active.id] ?: active.name, fontWeight = FontWeight.SemiBold)
                        SavedWorkspaceChoices(alternatives, active.id, confirmSeparately = true, labels = places) { chosen = it }
                    }
                    if (!showCompanies && alternatives.isEmpty() && departments.isEmpty() && projects.isEmpty()) {
                        item(key = "empty") { Text(stringResource(R.string.ui_nothing_matches)) }
                    }
                    departments.forEach { (section, bots, rooms) ->
                        val id = "department:" + section.id
                        item(key = id) {
                            val count = section.chiefs.size + section.bots.size + section.channels.size
                            DirectoryHeading(section.name, count.toString(), expanded == id) {
                                expanded = if (expanded == id) null else id
                            }
                        }
                        if (expanded == id) {
                            items(bots) { bot ->
                                TextButton(onClick = { onOpen(Chat.BotChat(bot)) }, modifier = Modifier.fillMaxWidth()) {
                                    Text(bot.name, Modifier.weight(1f))
                                    Text(qualifiers[bot.id] ?: bot.title, Modifier.weight(1f), color = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                            }
                            items(rooms) { room ->
                                TextButton(onClick = { onOpen(Chat.RoomChat(room)) }) { Text(roomLabels.getValue(room.id)) }
                            }
                        }
                    }
                    projects.forEach { (bot, group) ->
                        val project = group.project ?: return@forEach
                        val id = "project:" + bot.id + ":" + project.id
                        item(key = id) {
                            DirectoryHeading((project.emoji ?: "📁") + " " + project.name, owner(bot), expanded == id) {
                                expanded = if (expanded == id) null else id
                            }
                        }
                        if (expanded == id) items(group.tasks) { task ->
                            bot.forTask(task.threadId)?.let { selected ->
                                TextButton(onClick = { onOpen(Chat.BotChat(selected)) },
                                    modifier = Modifier.testTag("directory-thread." + task.threadId).fillMaxWidth()) {
                                    Text(task.displayTitle(stringResource(R.string.ui_thread_untitled)), Modifier.weight(1f))
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun DirectoryHeading(name: String, detail: String, expanded: Boolean, toggle: () -> Unit) {
    TextButton(onClick = toggle, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) {
        Text(name, Modifier.weight(1f), color = MaterialTheme.colorScheme.onSurface, fontWeight = FontWeight.SemiBold)
        Text(detail, Modifier.widthIn(max = 112.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
        Icon(if (expanded) Icons.Filled.KeyboardArrowUp else Icons.Filled.KeyboardArrowDown,
            stringResource(if (expanded) R.string.ui_expanded else R.string.ui_collapsed))
    }
}

@Composable
private fun DirectoryCompanies(session: Session, id: String) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val phase by lifecycle.currentStateFlow.collectAsState()
    val attempt by session.companyReadScope.collectAsState()
    val status by session.status.collectAsState()
    val live = status == Session.Status.Live && phase == Lifecycle.State.RESUMED
    var result by remember(attempt, live) { mutableStateOf<Session.CompanySummary?>(null) }
    var loading by remember(attempt, live) { mutableStateOf(false) }
    var unavailable by remember(attempt, live) { mutableStateOf(false) }
    val company = result
    if (company != null && live && company.greetedAttempt == attempt) {
        key(company.scopeKey) { CompanySummaryPanel(company, lifecycle, enabled = true, initiallyOpen = true) }
    } else {
        TextButton(enabled = live && !loading, onClick = { loading = true }) {
            Text(stringResource(R.string.company_index_title))
            if (loading) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
        }
        if (unavailable) Text(stringResource(R.string.company_index_unavailable))
    }
    LaunchedEffect(loading, live, attempt) {
        if (!loading || !live) return@LaunchedEffect
        val since = LocalDate.now().atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli()
        val snapshot = try { session.mobileToday(id, since) } catch (cancelled: CancellationException) {
            currentCoroutineContext().ensureActive()
            null
        }
        currentCoroutineContext().ensureActive()
        result = snapshot?.company?.takeIf { it.greetedAttempt == attempt }
        unavailable = result == null
        loading = false
    }
}
