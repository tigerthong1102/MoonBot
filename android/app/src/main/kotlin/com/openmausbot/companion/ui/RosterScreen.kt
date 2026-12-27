// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Create
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.AccountAgentWorkspace
import com.openmausbot.companion.core.AccountGroupTarget
import com.openmausbot.companion.core.Chat
import com.openmausbot.companion.core.ChatSummary
import com.openmausbot.companion.core.ChatTarget
import com.openmausbot.companion.core.Room
import com.openmausbot.companion.core.SearchHit
import com.openmausbot.companion.core.displayedPublishedPageSnippet
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.chat
import com.openmausbot.companion.core.chatSummaries
import com.openmausbot.companion.core.forTask
import com.openmausbot.companion.core.reviewOverview
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RosterScreen(navigator: CompanionNavigator, initialSearch: Boolean = false, onSearchHandled: () -> Unit = {}) {
    val environment = LocalCompanion.current
    val session = environment.session
    val scope = rememberCoroutineScope()
    val haptics = rememberHaptics()
    val state by session.state.collectAsState()
    val loadingWork by session.loadingWork.collectAsState()
    val connection by session.connection.collectAsState()
    val status by session.status.collectAsState()
    val activityDetail by environment.chatPreferences.activityDetail.collectAsState()
    val clientEpoch by session.clientEpoch.collectAsState()
    val liveEpoch by session.workspaceLiveEpoch.collectAsState()
    val restoreState by session.restoreState.collectAsState()
    val accountScope = remember(connection, status, clientEpoch, liveEpoch, restoreState) { session.accountWorkspaceScope }
    var accountWorkspace by remember(accountScope) { mutableStateOf<AccountAgentWorkspace?>(null) }
    var accountRefresh by remember(accountScope) { mutableStateOf(0) }
    var accountAgentSheet by remember(accountScope) { mutableStateOf(false) }
    var accountGroupSheet by remember(accountScope) { mutableStateOf(false) }
    // A turn itself can cause a new Hello. Retain only its destination and reverify every live scope.
    var openedAccountGroup by remember(connection?.id, clientEpoch) { mutableStateOf<AccountGroupTarget?>(null) }
    var resolvingGroup by remember(accountScope, accountRefresh) { mutableStateOf(accountScope != null) }

    LaunchedEffect(accountScope, accountRefresh) {
        val bound = accountScope ?: return@LaunchedEffect
        val result = session.discoverAccountWorkspace(bound)
        accountWorkspace = result
        resolvingGroup = false
        if (result == null) {
            accountAgentSheet = false
            accountGroupSheet = false
        }
    }
    val discovered = accountWorkspace?.takeIf { session.permitsAccountWorkspace(it) }
    openedAccountGroup?.let { target ->
        val close: () -> Unit = { openedAccountGroup = null; accountRefresh++ }
        val group = discovered?.let(target::resolve)
        if (discovered != null && group != null) {
            key(discovered.scope, discovered.historyGeneration, group.id, group.threadId) {
                AccountGroupChatScreen(discovered, group, onBack = close)
            }
        } else {
            BackHandler(onBack = close)
            Column(Modifier.fillMaxSize()) {
                HeaderBackButton(close)
                if (resolvingGroup) {
                    CircularProgressIndicator()
                } else {
                    Text(stringResource(R.string.ui_something_went_wrong))
                    TextButton(onClick = { accountRefresh++ }, enabled = accountScope != null) {
                        Text(stringResource(R.string.ui_retry))
                    }
                }
            }
        }
        return
    }

    var bar by rememberSaveable(clientEpoch, stateSaver = RosterBarSaver) { mutableStateOf(RosterBar()) }
    LaunchedEffect(initialSearch) {
        if (initialSearch) {
            bar = bar.openSearch()
            onSearchHandled()
        }
    }
    var hits by remember { mutableStateOf<List<SearchHit>>(emptyList()) }
    var searching by remember { mutableStateOf(false) }
    var refreshing by remember { mutableStateOf(false) }
    var showingUpdates by remember { mutableStateOf(false) }
    var showingNewGroup by remember { mutableStateOf(false) }
    var showingNewSection by remember { mutableStateOf(false) }
    var expandedBots by rememberSaveable(stateSaver = StringSetSaver) { mutableStateOf(emptySet<String>()) }
    var collapsedFolders by rememberSaveable(stateSaver = StringSetSaver) { mutableStateOf(emptySet<String>()) }
    var creatingThreads by remember { mutableStateOf(emptySet<String>()) }
    val botLanguage = LocalConfiguration.current.locales[0].toLanguageTag()
    var creatingBot by remember { mutableStateOf(false) }
    var managingThreads by remember { mutableStateOf<Chat?>(null) }

    val query = bar.query.trim()
    val findingBot = query.startsWith("@")

    LaunchedEffect(query, state.clearRevisions) {
        hits = emptyList()
        when (val decision = SearchPolicy.decide(query)) {
            SearchPolicy.Decision.Clear -> {
                searching = false
            }
            is SearchPolicy.Decision.Remote -> {
                searching = true
                delay(SearchPolicy.DEBOUNCE_MILLIS)
                hits = session.search(decision.query)
                searching = false
            }
        }
    }

    val summaries = remember(state, activityDetail) { state.chatSummaries(activityDetail) }
    val untitled = stringResource(R.string.ui_thread_untitled)
    val rows = remember(summaries, query, state.queuedThreadIds, untitled) {
        rosterThreadRows(summaries, query, untitled, state.queuedThreadIds)
    }
    val approvals = remember(state) { state.pendingApprovals }
    val waiting = remember(state, approvals) { RosterLayout.waitingChats(state, approvals) }
    val faces = remember(state, summaries) {
        summaries.associate { it.id to MausState.forChat(it.chat, state) }
    }
    val summariesById = remember(summaries) { summaries.associateBy { it.id } }
    val rooms = state.rooms
    val tiles = remember(state) {
        rooms.associate { it.id to RosterLayout.memberBots(state, it) }
    }
    val updates = remember(state, approvals) { state.updates(approvals) }
    val attention = remember(state) { state.crossBotAttention() }
    var expandWork by remember(connection?.id) { mutableStateOf(false) }
    val overview = remember(attention) {
        reviewOverview(attention) { entry ->
            when {
                entry.task.activity == "waiting-on-you" -> null
                entry.target is ChatTarget.Room -> "room:" + entry.botId
                else -> "bot:" + entry.botId
            }
        }
    }

    val entry: @Composable (ChatSummary, Boolean) -> Unit = { summary, last ->
        Column {
            ChatRow(
                summary = summary,
                face = faces[summary.id] ?: MausState.IDLE,
                waiting = summary.id in waiting,
                last = last,
                onClick = { navigator.open(environment.chatPreferences.restoringThread(summary.chat, connection?.id)) },
            )
            if (!findingBot) (summary.chat as? Chat.BotChat)?.bot?.let { bot ->
                BotThreadTree(
                    bot = bot,
                    queuedThreadIds = state.queuedThreadIds,
                    query = query,
                    expanded = bot.id in expandedBots,
                    collapsedFolders = collapsedFolders,
                    creating = bot.id in creatingThreads,
                    onToggle = {
                        haptics.play(HapticCue.SELECT)
                        expandedBots = if (bot.id in expandedBots) expandedBots - bot.id else expandedBots + bot.id
                    },
                    onToggleFolder = { key ->
                        haptics.play(HapticCue.SELECT)
                        collapsedFolders = if (key in collapsedFolders) collapsedFolders - key else collapsedFolders + key
                    },
                    onCreate = {
                        if (bot.id !in creatingThreads) {
                            creatingThreads = creatingThreads + bot.id
                            scope.launch {
                                try {
                                    val created = session.createTask(bot, title = null)
                                    if (created != null) {
                                        navigator.open(Chat.BotChat(created))
                                    } else if (session.actionError == null) {
                                        session.actionError = "Couldn't create a thread. Check the connection and try again."
                                    }
                                } finally {
                                    creatingThreads = creatingThreads - bot.id
                                }
                            }
                        }
                    },
                    onManage = { managingThreads = Chat.BotChat(bot) },
                    onOpen = navigator::open,
                )
            }
        }
    }

    Box(modifier = Modifier.fillMaxSize()) {
        Column(modifier = Modifier.fillMaxSize()) {
            RosterHeader(
                onOpen = navigator::open,
                subtitle = RosterLayout.headerSubtitle(connection?.name, status, standalone = connection?.isMobileAccount == true),
                onSettings = { navigator.push(Destination.Settings) },
                onSearch = {
                    haptics.play(TactileAction.OPEN_SEARCH)
                    bar = bar.openSearch()
                },
            )
            StatusBanner()

            PullToRefreshBox(
                isRefreshing = refreshing,
                onRefresh = {
                    scope.launch {
                        refreshing = true
                        session.refresh()
                        accountRefresh++
                        refreshing = false
                    }
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f),
            ) {
                val nothingToList =
                    if (query.isEmpty()) rooms.isEmpty() && !RosterLayout.listsAnyBot(summaries) else rows.isEmpty()
                val awaitingWorkspace = query.isEmpty() && nothingToList && status != Session.Status.Live
                if (nothingToList && hits.isEmpty() && !searching && !awaitingWorkspace) {
                    EmptyState(
                        title = if (query.isEmpty()) stringResource(R.string.ui_no_bots_yet) else stringResource(R.string.ui_nothing_matches),
                        description = if (query.isEmpty()) {
                            stringResource(R.string.ui_bots_you_create_on_your_computer_show_up_here)
                        } else {
                            stringResource(R.string.ui_no_thread_matches, query)
                        },
                    )
                }

                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(bottom = BAR_CLEARANCE),
                ) {
                    if (awaitingWorkspace) {
                        if (status == Session.Status.Connecting) {
                            item { CircularProgressIndicator(Modifier.padding(20.dp)) }
                            items(loadingWork) { label -> Text(label, Modifier.padding(horizontal = CompanionSpacing.section, vertical = 6.dp), maxLines = 2) }
                        }
                    } else if (RosterLayout.showsGroups(query)) {
                        if (attention.isNotEmpty()) {
                            item(key = "attention-label") {
                                SectionLabel(stringResource(R.string.ui_needs_attention), Modifier.padding(top = 2.dp, bottom = 4.dp))
                            }
                            items(if (expandWork) attention else overview, key = { "attention-${it.id}" }) { entry ->
                                AttentionRow(entry = entry, onOpen = {
                                    state.chat(entry.target)?.let(navigator::open)
                                })
                            }
                        }
                        if (overview.size < attention.size) item(key = "attention-overflow") {
                            androidx.compose.material3.TextButton(onClick = { expandWork = !expandWork }) {
                                Text(stringResource(R.string.ui_more) + if (expandWork) " ▴" else " ▾")
                            }
                        }
                        state.unsectionedChief?.let { chief ->
                            summariesById[chief.id]?.let { summary ->
                                item(key = "chief-${chief.id}") {
                                    entry(summary, true)
                                }
                            }
                        }
                        val pinned = state.pinnedBots.mapNotNull { summariesById[it.id] }
                        if (pinned.isNotEmpty()) {
                            item(key = "pinned-label") {
                                SectionLabel(stringResource(R.string.ui_pinned), Modifier.padding(top = 2.dp, bottom = 4.dp))
                            }
                            itemsIndexed(pinned, key = { _, summary -> "pinned-${summary.id}" }) { index, summary ->
                                entry(summary, index == pinned.lastIndex)
                            }
                        }
                        if (discovered?.durableGroupTurnState == true && (discovered.groups.isNotEmpty() ||
                                discovered.agents.bots.size >= 2 && discovered.agents.groupStateSupported)) {
                            item(key = "account-groups-header") {
                                Row(Modifier.fillMaxWidth().padding(horizontal = CompanionSpacing.section, vertical = 4.dp),
                                    verticalAlignment = Alignment.CenterVertically) {
                                    Text(stringResource(R.string.ui_groups), style = MaterialTheme.typography.titleSmall,
                                        modifier = Modifier.weight(1f))
                                    if (discovered.agents.bots.size >= 2 && discovered.agents.groupStateSupported) {
                                        TextButton(onClick = { accountGroupSheet = true }) {
                                            Text(stringResource(R.string.ui_new_group))
                                        }
                                    }
                                }
                            }
                            items(discovered.groups, key = { "account-group-${it.id}" }) { group ->
                                Row(Modifier.fillMaxWidth().clickable(role = Role.Button) {
                                    if (session.permitsAccountWorkspace(discovered)) openedAccountGroup = AccountGroupTarget(discovered, group)
                                }.padding(horizontal = CompanionSpacing.section, vertical = 12.dp),
                                    verticalAlignment = Alignment.CenterVertically) {
                                    Column(Modifier.weight(1f)) {
                                        Text(group.name, style = MaterialTheme.typography.titleMedium)
                                        Text(stringResource(R.string.account_group_count, group.memberIds.size),
                                            style = MaterialTheme.typography.bodySmall, color = secondaryTint)
                                    }
                                    Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = secondaryTint)
                                }
                            }
                        }
                        if (connection?.isMobileAccount != true) item(key = "channels") {
                            GroupsStrip(
                                title = stringResource(R.string.ui_groups),
                                rooms = state.unsectionedChannels,
                                members = tiles,
                                onOpen = { navigator.open(Chat.RoomChat(it)) },
                                onCreate = {
                                    haptics.play(TactileAction.START_NEW_GROUP)
                                    showingNewGroup = true
                                },
                            )
                        }
                        if (state.botChats.isNotEmpty()) {
                            item(key = "bot-chats") {
                                GroupsStrip(
                                    title = stringResource(R.string.ui_bot_threads),
                                    rooms = state.botChats,
                                    members = tiles,
                                    onOpen = { navigator.open(Chat.RoomChat(it)) },
                                    onCreate = null,
                                )
                            }
                        }
                        val unsectioned = state.unsectionedBots.mapNotNull { summariesById[it.id] }
                        if (unsectioned.isNotEmpty()) {
                            item(key = "bots-label") {
                                SectionLabel(stringResource(R.string.ui_bots), Modifier.padding(top = CompanionSpacing.section, bottom = CompanionSpacing.tight))
                            }
                            itemsIndexed(unsectioned, key = { _, summary -> "bot-${summary.id}" }) { index, summary ->
                                entry(summary, index == unsectioned.lastIndex)
                            }
                        }
                        state.sidebarSections.forEach { section ->
                            item(key = "section-${section.id}") {
                                SectionLabel(section.name, Modifier.padding(top = CompanionSpacing.section, bottom = CompanionSpacing.tight))
                            }
                            val sectionChiefs = section.chiefs.mapNotNull { summariesById[it.id] }
                            val sectionBots = section.bots.mapNotNull { summariesById[it.id] }
                            itemsIndexed(
                                sectionChiefs,
                                key = { _, summary -> "section-${section.id}-chief-${summary.id}" },
                            ) { index, summary ->
                                entry(
                                    summary,
                                    index == sectionChiefs.lastIndex &&
                                        (section.channels.isNotEmpty() || sectionBots.isEmpty()),
                                )
                            }
                            if (section.channels.isNotEmpty()) {
                                item(key = "section-${section.id}-channels") {
                                    GroupsStrip(
                                        title = stringResource(R.string.ui_groups),
                                        rooms = section.channels,
                                        members = tiles,
                                        onOpen = { navigator.open(Chat.RoomChat(it)) },
                                        onCreate = null,
                                    )
                                }
                            }
                            itemsIndexed(
                                sectionBots,
                                key = { _, summary -> "section-${section.id}-bot-${summary.id}" },
                            ) { index, summary ->
                                entry(summary, index == sectionBots.lastIndex)
                            }
                        }
                    }

                    if (!findingBot && query.isNotEmpty() && (searching || hits.isNotEmpty())) {
                        item(key = "search-header") {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(top = 10.dp, bottom = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                SectionLabel(stringResource(R.string.ui_messages))
                                Spacer(Modifier.weight(1f))
                                if (searching) {
                                    CircularProgressIndicator(
                                        modifier = Modifier
                                            .padding(end = 20.dp)
                                            .size(14.dp),
                                        strokeWidth = 2.dp,
                                    )
                                }
                            }
                        }
                        items(hits, key = { it.id }) { hit ->
                            SearchHitRow(
                                hit = hit,
                                snippet = hit.displayedPublishedPageSnippet(state.messages[hit.threadId]?.firstOrNull { it.id == hit.messageId }),
                                onClick = {
                                    scope.launch {
                                        session.open(hit)?.let {
                                            haptics.play(TactileAction.OPEN_SEARCH_RESULT)
                                            navigator.open(it)
                                        }
                                    }
                                },
                            )
                        }
                    }

                    if (query.isNotEmpty() && rows.isNotEmpty()) {
                        item(key = "chats-label") {
                            SectionLabel(stringResource(if (findingBot) R.string.ui_bots else R.string.ui_threads), Modifier.padding(top = 14.dp, bottom = 4.dp))
                        }
                        itemsIndexed(rows, key = { _, summary -> summary.chat.threadId }) { index, summary ->
                            entry(summary, index == rows.lastIndex)
                        }
                    }
                }
            }
        }

        RosterBottomBar(
            updates = updates,
            bar = bar,
            onBar = { bar = it },
            onOpenUpdates = {
                haptics.play(TactileAction.OPEN_UPDATES)
                showingUpdates = true
            },
            onCreateBot = {
                if (!creatingBot) {
                    creatingBot = true
                    scope.launch {
                        try {
                            session.createBot(botLanguage)?.let {
                                haptics.play(TactileAction.CREATE_BOT_SUCCESS)
                                navigator.open(Chat.BotChat(it))
                            }
                        } finally {
                            creatingBot = false
                        }
                    }
                }
            },
            canCreateBot = !creatingBot,
            standalone = connection?.isMobileAccount == true,
            standaloneAgentCreation = discovered?.agents?.agentCreationSupported == true,
            onCreateAgent = { if (discovered?.agents?.agentCreationSupported == true) accountAgentSheet = true },
            onCreateSection = {
                haptics.play(TactileAction.START_NEW_SECTION)
                showingNewSection = true
            },
            canCreateSection = remember(state) { SectionRules.selectable(state).isNotEmpty() },
            modifier = Modifier.align(Alignment.BottomCenter),
        )
    }

    if (accountAgentSheet && discovered?.agents?.agentCreationSupported == true) {
        AccountAgentCreateSheet(discovered, onCreated = { bot ->
            accountAgentSheet = false
            accountRefresh++
            navigator.open(Chat.BotChat(bot))
        }, onDismiss = { accountAgentSheet = false })
    }

    if (accountGroupSheet && discovered?.durableGroupTurnState == true) {
        AccountGroupCreateSheet(discovered, onCreated = { group ->
            accountGroupSheet = false
            openedAccountGroup = AccountGroupTarget(discovered, group)
            accountRefresh++
        }, onDismiss = { accountGroupSheet = false })
    }

    if (showingUpdates) {
        UpdatesSheet(
            onOpen = { chat ->
                showingUpdates = false
                navigator.open(chat)
            },
            onDismiss = { showingUpdates = false },
        )
    }

    if (showingNewGroup) {
        NewGroupSheet(
            onCreated = { room ->
                showingNewGroup = false
                navigator.open(Chat.RoomChat(room))
            },
            onDismiss = { showingNewGroup = false },
        )
    }

    if (showingNewSection) {
        NewSectionSheet(onDismiss = { showingNewSection = false })
    }

    managingThreads?.let { chat ->
        TaskSheet(
            chat = chat,
            onDismiss = { managingThreads = null },
            onSelectTask = { target ->
                managingThreads = null
                session.state.value.chat(target)?.let(navigator::open)
            },
        )
    }
}

private val BAR_CLEARANCE = 96.dp

private val RosterBarSaver = listSaver<RosterBar, Any>(
    save = { listOf(it.searchOpen, it.query) },
    restore = { RosterBar(searchOpen = it[0] as Boolean, query = it[1] as String) },
)

private val StringSetSaver = listSaver<Set<String>, String>(
    save = { it.toList() },
    restore = { it.toSet() },
)

@Composable
private fun RosterHeader(onOpen: (Chat) -> Unit, subtitle: String?, onSettings: () -> Unit, onSearch: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = CompanionSpacing.row, end = CompanionSpacing.row, top = CompanionSpacing.tight, bottom = CompanionSpacing.row),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val session = LocalCompanion.current.session
        val activeConnection by session.connection.collectAsState()
        activeConnection?.takeIf { it.isMobileAccount }?.let { PersonalUpdates(session, it.id) }
        RosterShortcuts(onOpen)

        Column(
            modifier = Modifier.weight(1f),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(stringResource(R.string.ui_threads), fontSize = CompanionType.title, fontWeight = FontWeight.SemiBold)
            if (subtitle != null) {
                Text(
                    text = subtitle,
                    fontSize = CompanionType.detail,
                    color = secondaryTint,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }

        PersonalInboxButton(compact = true)
        ChromeButton(icon = Icons.Filled.Search, contentDescription = stringResource(R.string.ui_search), onClick = onSearch)
        ChromeButton(
            icon = Icons.Filled.Settings,
            contentDescription = stringResource(R.string.ui_settings),
            onClick = onSettings,
        )
    }
}

@Composable
private fun SectionLabel(text: String, modifier: Modifier = Modifier) {
    Text(
        text = RosterLayout.sectionLabel(text),
        fontSize = CompanionType.detail,
        fontWeight = FontWeight.SemiBold,
        letterSpacing = 0.4.sp,
        color = secondaryTint,
        modifier = modifier.padding(horizontal = CompanionSpacing.section),
    )
}

@Composable
private fun GroupsStrip(
    title: String,
    rooms: List<Room>,
    members: Map<String, List<Bot>>,
    onOpen: (Room) -> Unit,
    onCreate: (() -> Unit)?,
) {
    Column(
        modifier = Modifier.padding(top = 2.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        SectionLabel(title)
        LazyRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            contentPadding = PaddingValues(horizontal = 16.dp),
        ) {
            items(rooms, key = { it.id }) { room ->
                GroupTile(
                    room = room,
                    members = members[room.id].orEmpty(),
                    onClick = { onOpen(room) },
                )
            }
            if (onCreate != null) {
                item(key = "new-group") { NewGroupTile(onClick = onCreate) }
            }
        }
    }
}

@Composable
private fun GroupTile(room: Room, members: List<Bot>, onClick: () -> Unit) {
    GroupTileFrame(
        label = room.name,
        labelColor = MaterialTheme.colorScheme.onSurface,
        onClick = onClick,
    ) {
        Box(
            Modifier
                .size(64.dp)
                .background(secondaryTint.copy(alpha = 0.14f), CircleShape),
        )
        members.getOrNull(0)?.let {
            BotAvatar(
                bot = it,
                size = 34.dp,
                state = MausState.HAPPY,
                animated = false,
                modifier = Modifier.offset(x = (-9).dp, y = (-6).dp),
            )
        }
        members.getOrNull(1)?.let {
            Box(
                modifier = Modifier
                    .offset(x = 11.dp, y = 9.dp)
                    .background(MaterialTheme.colorScheme.surface, CircleShape)
                    .padding(2.dp),
            ) {
                BotAvatar(bot = it, size = 30.dp, state = MausState.HAPPY, animated = false)
            }
        }
        if (room.unread) {
            Box(
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .padding(3.dp)
                    .size(14.dp)
                    .background(MaterialTheme.colorScheme.surface, CircleShape)
                    .padding(2.dp)
                    .background(BubbleColor.mine, CircleShape),
            )
        }
    }
}

@Composable
private fun NewGroupTile(onClick: () -> Unit) {
    val outline = secondaryTint.copy(alpha = 0.6f)
    GroupTileFrame(label = stringResource(R.string.ui_new_group), labelColor = secondaryTint, onClick = onClick) {
        Spacer(
            modifier = Modifier
                .size(64.dp)
                .drawWithCache {
                    val width = 1.5.dp.toPx()
                    val dash = 4.dp.toPx()
                    val style = Stroke(
                        width = width,
                        pathEffect = PathEffect.dashPathEffect(floatArrayOf(dash, dash), 0f),
                    )
                    val radius = size.minDimension / 2f - width / 2f
                    onDrawBehind { drawCircle(color = outline, radius = radius, style = style) }
                },
        )
        Icon(
            imageVector = Icons.Filled.Add,
            contentDescription = null,
            tint = secondaryTint,
            modifier = Modifier.size(24.dp),
        )
    }
}

@Composable
private fun GroupTileFrame(
    label: String,
    labelColor: Color,
    onClick: () -> Unit,
    content: @Composable BoxScope.() -> Unit,
) {
    Column(
        modifier = Modifier
            .width(76.dp)
            .clip(RoundedCornerShape(18.dp))
            .clickable(role = Role.Button, onClick = onClick)
            .padding(vertical = 6.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(7.dp),
    ) {
        Box(modifier = Modifier.size(64.dp), contentAlignment = Alignment.Center, content = content)
        Text(
            text = label,
            fontSize = CompanionType.detail,
            fontWeight = FontWeight.Medium,
            color = labelColor,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun ChatRow(
    summary: ChatSummary,
    face: MausState,
    waiting: Boolean,
    last: Boolean,
    onClick: () -> Unit,
) {
    val chat = summary.chat
    val now = remember(summary.lastActivity) { System.currentTimeMillis() }
    val accent = remember(chat.color) { Color(MausPalette.argb(chat.color)) }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onClick)
            .padding(start = 6.dp),
        verticalAlignment = Alignment.Top,
    ) {
        Box(
            modifier = Modifier
                .width(22.dp)
                .align(Alignment.CenterVertically),
            contentAlignment = Alignment.Center,
        ) {
            if (chat.unread && !chat.busy) {
                Box(Modifier.size(10.dp).background(accent, CircleShape))
            }
        }

        Row(
            modifier = Modifier
                .weight(1f)
                .padding(end = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(CompanionSpacing.row),
            verticalAlignment = Alignment.Top,
        ) {
            ChatAvatar(
                chat = chat,
                size = 52.dp,
                state = face,
                modifier = Modifier.padding(top = 12.dp),
            )

            Box(modifier = Modifier.weight(1f)) {
                Column(
                    modifier = Modifier.padding(vertical = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Row(
                            modifier = Modifier.weight(1f),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = chat.name,
                                fontSize = CompanionType.title,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f, fill = false),
                            )
                            if (chat.subtitle.isNotEmpty()) {
                                Text(
                                    text = chat.subtitle,
                                    fontSize = CompanionType.detail,
                                    color = secondaryTint,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier
                                        .weight(1f, fill = false)
                                        .background(
                                            secondaryTint.copy(alpha = 0.15f),
                                            CircleShape,
                                        )
                                        .padding(horizontal = 8.dp, vertical = 3.dp),
                                )
                            }
                        }
                        Text(
                            text = RelativeStamp.list(
                                summary.lastActivity,
                                now,
                                locale = LocalConfiguration.current.locales[0],
                            ),
                            fontSize = CompanionType.detail,
                            color = secondaryTint,
                            maxLines = 1,
                        )
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.KeyboardArrowRight,
                            contentDescription = null,
                            tint = secondaryTint.copy(alpha = 0.5f),
                            modifier = Modifier.size(16.dp),
                        )
                    }

                    Row(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.Top,
                    ) {
                        Text(
                            text = summary.preview.ifEmpty { " " },
                            fontSize = CompanionType.content,
                            color = secondaryTint,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        if (chat.busy) {
                            CircularProgressIndicator(
                                modifier = Modifier
                                    .padding(top = 3.dp)
                                    .size(12.dp),
                                strokeWidth = 2.dp,
                            )
                        }
                    }

                    if (waiting) {
                        Row(
                            modifier = Modifier
                                .padding(top = 4.dp)
                                .background(accent, CircleShape)
                                .padding(horizontal = 9.dp, vertical = 4.dp),
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(
                                imageVector = Icons.Filled.Notifications,
                                contentDescription = null,
                                tint = Color.White,
                                modifier = Modifier.size(12.dp),
                            )
                            Text(
                                text = stringResource(R.string.ui_waiting_on_you),
                                fontSize = CompanionType.detail,
                                fontWeight = FontWeight.SemiBold,
                                color = Color.White,
                            )
                        }
                    }
                }

                if (!last) HorizontalDivider(modifier = Modifier.align(Alignment.BottomStart))
            }
        }
    }
}

@Composable
private fun RosterBottomBar(
    updates: List<ChatUpdate>,
    bar: RosterBar,
    onBar: (RosterBar) -> Unit,
    onOpenUpdates: () -> Unit,
    onCreateBot: () -> Unit,
    canCreateBot: Boolean,
    standalone: Boolean,
    standaloneAgentCreation: Boolean,
    onCreateAgent: () -> Unit,
    onCreateSection: () -> Unit,
    canCreateSection: Boolean,
    modifier: Modifier = Modifier,
) {
    val focus = remember { FocusRequester() }
    val focusManager = LocalFocusManager.current
    LaunchedEffect(bar.searchOpen) {
        if (bar.searchOpen) focus.requestFocus() else focusManager.clearFocus()
    }

    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (bar.searchOpen) {
            Row(
                modifier = Modifier
                    .weight(1f)
                    .chromeCapsule()
                    .height(BAR_HEIGHT)
                    .padding(horizontal = 16.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(
                    imageVector = Icons.Filled.Search,
                    contentDescription = null,
                    tint = secondaryTint,
                    modifier = Modifier.size(18.dp),
                )
                Box(modifier = Modifier.weight(1f)) {
                    if (bar.query.isEmpty()) {
                        Text(stringResource(R.string.ui_search_hint), fontSize = CompanionType.title, color = secondaryTint)
                    }
                    BasicTextField(
                        value = bar.query,
                        onValueChange = { onBar(bar.typed(it)) },
                        singleLine = true,
                        textStyle = LocalTextStyle.current.copy(
                            fontSize = CompanionType.title,
                            color = MaterialTheme.colorScheme.onSurface,
                        ),
                        cursorBrush = SolidColor(MaterialTheme.colorScheme.onSurface),
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                        modifier = Modifier
                            .fillMaxWidth()
                            .focusRequester(focus),
                    )
                }
                if (bar.query.isNotEmpty()) {
                    TouchTarget(onClick = { onBar(bar.clearQuery()) }, size = 24.dp) {
                        Icon(
                            imageVector = Icons.Filled.Close,
                            contentDescription = stringResource(R.string.ui_clear_search),
                            tint = secondaryTint,
                            modifier = Modifier.size(20.dp),
                        )
                    }
                }
            }

            Box(
                modifier = Modifier
                    .chromeCapsule()
                    .clip(CircleShape)
                    .height(BAR_HEIGHT)
                    .clickable(role = Role.Button, onClick = { onBar(bar.cancelSearch()) })
                    .padding(horizontal = 16.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(stringResource(R.string.ui_cancel), fontSize = CompanionType.title)
            }
        } else {
            if (updates.isNotEmpty()) {
                UpdatesBar(updates = updates, onOpen = onOpenUpdates, modifier = Modifier.weight(1f))
            } else {
                Spacer(Modifier.weight(1f))
            }
            if (!standalone) ChromeButton(
                icon = Icons.Filled.Add,
                contentDescription = stringResource(R.string.ui_organize_bots_into_a_section),
                onClick = onCreateSection,
                enabled = canCreateSection,
                size = MIN_TOUCH_TARGET,
            )
            if (standaloneAgentCreation) {
                var showCreateMenu by remember { mutableStateOf(false) }
                Box {
                    ChromeButton(
                        icon = Icons.Filled.Create,
                        contentDescription = stringResource(R.string.ui_create),
                        onClick = { showCreateMenu = true },
                        enabled = canCreateBot,
                        size = MIN_TOUCH_TARGET,
                    )
                    DropdownMenu(expanded = showCreateMenu, onDismissRequest = { showCreateMenu = false }) {
                        DropdownMenuItem(text = { Text(stringResource(R.string.ui_new_thread)) },
                            onClick = { showCreateMenu = false; onCreateBot() })
                        DropdownMenuItem(text = { Text(stringResource(R.string.account_agent_new)) },
                            onClick = { showCreateMenu = false; onCreateAgent() })
                    }
                }
            } else ChromeButton(
                icon = Icons.Filled.Create,
                contentDescription = stringResource(if (standalone) R.string.ui_new_thread else R.string.ui_new_bot),
                onClick = onCreateBot,
                enabled = canCreateBot,
                size = MIN_TOUCH_TARGET,
            )
        }
    }
}

private val BAR_HEIGHT = 52.dp

@Composable
private fun SearchHitRow(hit: SearchHit, snippet: String, onClick: () -> Unit) {
    val now = remember(hit.id) { System.currentTimeMillis() }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(CompanionSpacing.row),
        verticalAlignment = Alignment.Top,
    ) {
        Icon(
            painter = if (SearchHitRole.isFromUser(hit.role)) {
                rememberVectorPainter(Icons.Filled.Person)
            } else {
                painterResource(R.drawable.ic_startupbot_status)
            },
            contentDescription = SearchHitRole.contentDescription(hit.role, hit.name),
            tint = secondaryTint,
            modifier = Modifier
                .size(26.dp)
                .background(secondaryTint.copy(alpha = 0.13f), CircleShape)
                .padding(5.dp),
        )

        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(hit.name, fontSize = CompanionType.content, fontWeight = FontWeight.SemiBold)
                hit.task?.takeIf { it.isNotEmpty() }?.let {
                    Text(it, fontSize = CompanionType.detail, color = secondaryTint)
                }
                Spacer(Modifier.weight(1f))
                Text(
                    text = RelativeStamp.list(hit.at, now, locale = LocalConfiguration.current.locales[0]),
                    fontSize = CompanionType.detail,
                    color = secondaryTint,
                )
            }
            Text(
                text = snippet,
                fontSize = CompanionType.content,
                color = secondaryTint,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
fun StatusBanner() {
    val session = LocalCompanion.current.session
    val status by session.status.collectAsState()
    val banner: Pair<String, Color>? = when (val current = status) {
        Session.Status.Live, Session.Status.Unpaired -> null
        Session.Status.Connecting -> "Connecting…" to secondaryTint
        is Session.Status.Offline -> current.message to Color(MausPalette.argb("orange"))
        Session.Status.Unauthorized ->
            "This phone was unpaired on the computer." to MaterialTheme.colorScheme.error
    }
    val (text, tint) = banner ?: return
    Text(
        text = text,
        fontSize = CompanionType.detail,
        color = tint,
        modifier = Modifier
            .padding(horizontal = 16.dp, vertical = 4.dp)
            .background(secondaryTint.copy(alpha = 0.12f), CircleShape)
            .padding(horizontal = 12.dp, vertical = 6.dp),
    )
}
