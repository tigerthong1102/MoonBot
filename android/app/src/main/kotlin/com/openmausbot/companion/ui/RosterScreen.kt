// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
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
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.stateDescription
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
import androidx.compose.ui.text.style.TextAlign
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
import com.openmausbot.companion.core.threadDigests
import com.openmausbot.companion.core.rosterUnread
import com.openmausbot.companion.core.roomPreview
import com.openmausbot.companion.core.allowsSearchPreview
import com.openmausbot.companion.core.allowsSearchTarget
import com.openmausbot.companion.core.ThreadDigest
import com.openmausbot.companion.core.forTask
import com.openmausbot.companion.core.reviewOverview
import com.openmausbot.companion.core.target
import com.openmausbot.companion.core.threadGroups
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RosterScreen(navigator: CompanionNavigator, initialSearch: Boolean = false, onSearchHandled: () -> Unit = {},
                 agentsTab: Boolean = false) {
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
    // A previous greeting cannot authorize a new destination.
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
    var results by remember(connection?.id, clientEpoch, liveEpoch) { mutableStateOf<List<SearchHit>>(emptyList()) }
    val hits = remember(results, state) { results.filter(state::allowsSearchTarget) }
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

    val standalone = connection?.isMobileAccount == true
    val createOwner = connection?.id
    val createEpoch = clientEpoch
    val createGreeting = liveEpoch
    val showCreateMenu = status == Session.Status.Live && createOwner != null
    val canOrganize = !standalone && remember(state) { SectionRules.selectable(state).isNotEmpty() }
    val canCreateGroup = !standalone || (discovered?.durableGroupTurnState == true &&
        discovered.agents.groupStateSupported && discovered.agents.bots.size >= 2)
    val inlineGroup = canCreateGroup && !showCreateMenu
    fun canStillCreate() = createOwner != null && session.connection.value?.id == createOwner &&
        session.clientEpoch.value == createEpoch && session.workspaceLiveEpoch.value == createGreeting &&
        session.status.value == Session.Status.Live && (session.connection.value?.isMobileAccount == standalone) &&
        (!standalone || discovered != null && session.permitsAccountWorkspace(discovered))

    val query = bar.query.trim()
    val findingBot = query.startsWith("@")

    LaunchedEffect(query, state.clearRevisions, connection?.id, clientEpoch, liveEpoch) {
        results = emptyList()
        when (val decision = SearchPolicy.decide(query)) {
            SearchPolicy.Decision.Clear -> {
                searching = false
            }
            is SearchPolicy.Decision.Remote -> {
                searching = true
                delay(SearchPolicy.DEBOUNCE_MILLIS)
                results = session.search(decision.query)
                searching = false
            }
        }
    }

    val digests = remember(state, connection?.id, clientEpoch) { state.threadDigests() }
    val summaries = remember(state, activityDetail, connection?.id, clientEpoch) {
        state.chatSummaries(activityDetail).map { summary ->
            val shown = environment.chatPreferences.restoringThread(summary.chat, connection?.id)
            summary.copy(chat = shown, preview = digests[shown.threadId]?.text.orEmpty())
        }
    }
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
    val attention = remember(state, summaries) {
        val visible = summaries.mapTo(mutableSetOf()) { it.chat.target }
        state.crossBotAttention().filterNot { it.duplicatesUnreadBot(visible) }
    }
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

    val entry: @Composable (ChatSummary) -> Unit = { summary ->
        Column {
            val agent = (summary.chat as? Chat.BotChat)?.bot
            val groups = agent?.takeIf { query.isBlank() }?.threadGroups(queuedThreadIds = state.queuedThreadIds).orEmpty()
            val shownBelow = agent?.tasks != null && agent.id in expandedBots && groups.any { group ->
                group.tasks.any { it.threadId == summary.chat.threadId } &&
                    (group.project == null || "${agent.id}:${group.project?.id}" !in collapsedFolders)
            }
            val inline = agent != null && !findingBot &&
                groups.singleOrNull()?.tasks?.singleOrNull()?.threadId == summary.chat.threadId
            fun toggle(id: String) {
                haptics.play(HapticCue.SELECT)
                expandedBots = if (id in expandedBots) expandedBots - id else expandedBots + id
            }
            fun newThread(bot: Bot) {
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
            }
            ChatRow(
                summary = summary,
                previewBelow = shownBelow,
                toggleSingle = if (inline) ({ toggle(summary.chat.id) }) else null,
                threadActions = if (inline && agent.id in expandedBots) ({
                    ThreadActions(agent, agent.id in creatingThreads, { newThread(agent) }, { managingThreads = summary.chat })
                }) else null,
                collapsed = summary.chat is Chat.RoomChat || findingBot ||
                    (query.isBlank() && summary.chat.id !in expandedBots),
                face = faces[summary.id] ?: MausState.IDLE,
                waiting = summary.id in waiting,
                onClick = { navigator.open(summary.chat) },
            )
            if (!findingBot && (!inline || (agent.tasks != null && agent.id in expandedBots))) agent?.let { bot ->
                BotThreadTree(
                    bot = bot,
                    queuedThreadIds = state.queuedThreadIds,
                    query = query,
                    expanded = bot.id in expandedBots,
                    collapsedFolders = collapsedFolders,
                    creating = bot.id in creatingThreads,
                    onToggle = { toggle(bot.id) },
                    onToggleFolder = { key ->
                        haptics.play(HapticCue.SELECT)
                        collapsedFolders = if (key in collapsedFolders) collapsedFolders - key else collapsedFolders + key
                    },
                    inlineControls = inline,
                    onCreate = { newThread(bot) },
                    onManage = { managingThreads = summary.chat },
                    onOpen = navigator::open,
                )
            }
        }
    }

    CompositionLocalProvider(LocalThreadRows provides digests) {
      Column(modifier = Modifier.fillMaxSize()) {
            RosterHeader(
                heading = if (agentsTab) "AI Agents" else stringResource(R.string.ui_threads),
                onOpen = navigator::openRecent,
                create = {
                    key(createOwner, createEpoch, createGreeting, discovered?.historyGeneration) {
                        if (showCreateMenu || canOrganize) AgentCreateMenu(
                            standalone = standalone,
                            canCreateGroup = showCreateMenu && canCreateGroup,
                            canCreateBot = showCreateMenu && !creatingBot && (!standalone || discovered?.agents?.agentCreationSupported == true),
                            onSection = if (!canOrganize) null else ({
                                haptics.play(TactileAction.START_NEW_SECTION)
                                showingNewSection = true
                            }),
                            onGroup = {
                                if (canStillCreate()) {
                                    haptics.play(TactileAction.START_NEW_GROUP)
                                    if (standalone) accountGroupSheet = true else showingNewGroup = true
                                }
                            },
                            onBot = {
                                if (canStillCreate() && !creatingBot) {
                                    if (standalone) accountAgentSheet = true else {
                                        creatingBot = true
                                        scope.launch {
                                            try {
                                                if (canStillCreate()) session.createBot(botLanguage)?.let {
                                                    if (canStillCreate()) {
                                                        haptics.play(TactileAction.CREATE_BOT_SUCCESS)
                                                        navigator.open(Chat.BotChat(it))
                                                    }
                                                }
                                            } finally { creatingBot = false }
                                        }
                                    }
                                }
                            },
                        )
                    }
                },
                subtitle = RosterLayout.headerSubtitle(connection?.name, status, standalone = standalone,
                    connected = stringResource(R.string.ui_connected)),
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
                    contentPadding = PaddingValues(bottom = CompanionSpacing.small),
                ) {
                    if (awaitingWorkspace) {
                        if (status == Session.Status.Connecting) {
                            item { CircularProgressIndicator(Modifier.padding(20.dp)) }
                            items(loadingWork) { label -> Text(label, Modifier.padding(horizontal = CompanionSpacing.section, vertical = 6.dp), maxLines = 2) }
                        }
                    } else if (RosterLayout.showsGroups(query)) {
                        if (attention.isNotEmpty()) {
                            item(key = "attention-label") {
                                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                                    SectionLabel(stringResource(R.string.ui_needs_attention),
                                        Modifier.weight(1f).padding(top = 2.dp, bottom = 4.dp))
                                    if (overview.size < attention.size) {
                                        TextButton(onClick = { expandWork = !expandWork },
                                            modifier = Modifier.padding(end = CompanionSpacing.small)) {
                                            Text(stringResource(R.string.ui_more) + if (expandWork) " ▴" else " ▾")
                                        }
                                    }
                                }
                            }
                            items(if (expandWork) attention else overview, key = { "attention-${it.id}" }) { entry ->
                                AttentionRow(entry = entry, onOpen = {
                                    state.chat(entry.target)?.let(navigator::openRecent)
                                })
                            }
                        }
                        state.unsectionedChief?.let { chief ->
                            summariesById[chief.id]?.let { summary ->
                                item(key = "chief-${chief.id}") {
                                    entry(summary)
                                }
                            }
                        }
                        val pinned = state.pinnedBots.mapNotNull { summariesById[it.id] }
                        if (pinned.isNotEmpty()) {
                            item(key = "pinned-label") {
                                SectionLabel(stringResource(R.string.ui_pinned), Modifier.padding(top = 2.dp, bottom = 4.dp))
                            }
                            items(pinned, key = { summary -> "pinned-${summary.id}" }) { summary ->
                                entry(summary)
                            }
                        }
                        if (discovered?.durableGroupTurnState == true && (discovered.groups.isNotEmpty() || inlineGroup)) {
                            item(key = "account-groups-header") {
                                Row(Modifier.fillMaxWidth().padding(horizontal = CompanionSpacing.section, vertical = 4.dp),
                                    verticalAlignment = Alignment.CenterVertically) {
                                    if (discovered.groups.isNotEmpty()) Text(stringResource(R.string.ui_groups), style = MaterialTheme.typography.titleSmall,
                                        modifier = Modifier.weight(1f))
                                    if (inlineGroup) {
                                        TextButton(onClick = { accountGroupSheet = true }) {
                                            Text(stringResource(R.string.ui_new_group))
                                        }
                                    }
                                }
                            }
                            items(discovered.groups, key = { "account-group-${it.id}" }) { group ->
                                Row(Modifier.fillMaxWidth().clickable(role = Role.Button) {
                                    if (session.permitsAccountWorkspace(discovered)) openedAccountGroup = AccountGroupTarget(discovered, group)
                                }.padding(horizontal = CompanionSpacing.section, vertical = 8.dp),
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
                        if (!standalone && (state.unsectionedChannels.isNotEmpty() || inlineGroup)) item(key = "channels") {
                            GroupsStrip(
                                title = stringResource(R.string.ui_groups),
                                rooms = state.unsectionedChannels,
                                members = tiles,
                                onOpen = { navigator.open(Chat.RoomChat(it)) },
                                onCreate = if (inlineGroup) ({
                                    haptics.play(TactileAction.START_NEW_GROUP)
                                    showingNewGroup = true
                                }) else null,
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
                                SectionLabel(stringResource(R.string.ui_bots), Modifier.padding(top = CompanionSpacing.small, bottom = 2.dp))
                            }
                            items(unsectioned, key = { summary -> "bot-${summary.id}" }) { summary ->
                                entry(summary)
                            }
                        }
                        state.sidebarSections.forEach { section ->
                            val sectionChiefs = section.chiefs.mapNotNull { summariesById[it.id] }
                            val sectionBots = section.bots.mapNotNull { summariesById[it.id] }
                            if (sectionChiefs.isEmpty() && sectionBots.isEmpty() && section.channels.isEmpty()) return@forEach
                            item(key = "section-${section.id}") {
                                SectionLabel(section.name, Modifier.padding(top = CompanionSpacing.small, bottom = 2.dp))
                            }
                            items(
                                sectionChiefs,
                                key = { summary -> "section-${section.id}-chief-${summary.id}" },
                            ) { summary ->
                                entry(summary)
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
                            items(
                                sectionBots,
                                key = { summary -> "section-${section.id}-bot-${summary.id}" },
                            ) { summary ->
                                entry(summary)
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
                                snippet = if (state.allowsSearchPreview(hit))
                                    hit.displayedPublishedPageSnippet(state.messages[hit.threadId]?.firstOrNull { it.id == hit.messageId })
                                else "",
                                onClick = {
                                    scope.launch {
                                        if (!session.state.value.allowsSearchTarget(hit)) return@launch
                                        session.open(hit)?.let {
                                            if (!session.state.value.allowsSearchTarget(hit)) return@launch
                                            haptics.play(TactileAction.OPEN_SEARCH_RESULT)
                                            navigator.openRecent(it)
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
                        items(rows, key = { summary -> summary.chat.threadId }) { summary ->
                            entry(summary)
                        }
                    }
                }
            }
        if (bar.searchOpen || updates.isNotEmpty()) RosterBottomBar(
            updates = updates,
            bar = bar,
            onBar = { bar = it },
            onOpenUpdates = {
                haptics.play(TactileAction.OPEN_UPDATES)
                showingUpdates = true
            },
        )
      }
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
                navigator.openRecent(chat)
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

private val RosterBarSaver = listSaver<RosterBar, Any>(
    save = { listOf(it.searchOpen, it.query) },
    restore = { RosterBar(searchOpen = it[0] as Boolean, query = it[1] as String) },
)

private val StringSetSaver = listSaver<Set<String>, String>(
    save = { it.toList() },
    restore = { it.toSet() },
)

@Composable
internal fun AgentCreateMenu(
    standalone: Boolean, canCreateGroup: Boolean, canCreateBot: Boolean,
    onGroup: () -> Unit, onBot: () -> Unit,
    onSection: (() -> Unit)? = null,
) {
    val organize = onSection.takeUnless { standalone }
    if (!canCreateGroup && !canCreateBot && organize == null) return
    var expanded by remember(standalone, canCreateGroup, canCreateBot, organize != null) { mutableStateOf(false) }
    Box {
        ChromeButton(icon = Icons.Filled.Add, contentDescription = stringResource(R.string.ui_create),
            onClick = { expanded = true })
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false },
            modifier = Modifier.widthIn(min = 220.dp)) {
            if (canCreateGroup) DropdownMenuItem(
                text = { Text(stringResource(R.string.ui_new_group), Modifier.fillMaxWidth()) },
                onClick = { expanded = false; onGroup() },
            )
            if (canCreateBot) DropdownMenuItem(
                text = { Text(stringResource(if (standalone) R.string.account_agent_new else R.string.ui_new_bot), Modifier.fillMaxWidth()) },
                onClick = { expanded = false; onBot() },
            )
            if (organize != null) DropdownMenuItem(
                text = { Text(stringResource(R.string.ui_organize_bots), Modifier.fillMaxWidth()) },
                onClick = { expanded = false; organize() },
            )
        }
    }
}

@Composable
private fun RosterHeader(heading: String, onOpen: (Chat) -> Unit, subtitle: String?, onSettings: () -> Unit, onSearch: () -> Unit,
                         create: @Composable () -> Unit) {
    val session = LocalCompanion.current.session
    val activeConnection by session.connection.collectAsState()
    val extraButtons = (if (activeConnection?.isMobileAccount == true) 1 else 0) +
        (if (personalInboxOrigin(stringResource(R.string.startupbot_inbox_origin)) != null) 1 else 0)
    val roomForTitle = LocalConfiguration.current.screenWidthDp - 10 - (4 + extraButtons) * MIN_TOUCH_TARGET.value
    val compact = roomForTitle < 113 * LocalDensity.current.fontScale
    val title = @Composable { modifier: Modifier ->
        Column(modifier, horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(heading, fontSize = CompanionType.title, fontWeight = FontWeight.SemiBold)
            if (subtitle != null) Text(subtitle, fontSize = CompanionType.detail, color = secondaryTint,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = CompanionSpacing.tight, vertical = CompanionSpacing.tight),
        horizontalArrangement = Arrangement.Start,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        activeConnection?.takeIf { it.isMobileAccount }?.let { PersonalUpdates(session, it.id) }
        RosterShortcuts(onOpen)

        if (compact) Spacer(Modifier.weight(1f)) else title(Modifier.weight(1f))

        PersonalInboxButton(compact = true)
        create()
        ChromeButton(icon = Icons.Filled.Search, contentDescription = stringResource(R.string.ui_search), onClick = onSearch)
        ChromeButton(
            icon = Icons.Filled.Settings,
            contentDescription = stringResource(R.string.ui_settings),
            onClick = onSettings,
        )
    }
    if (compact) title(Modifier.fillMaxWidth().padding(bottom = CompanionSpacing.tight))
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
    val only = rooms.singleOrNull()
    if (only != null && onCreate == null && LocalThreadRows.current[only.threadId]?.text.isNullOrBlank()) {
        Row(Modifier.fillMaxWidth().padding(vertical = CompanionSpacing.tight),
            verticalAlignment = Alignment.CenterVertically) {
            SectionLabel(title, Modifier.widthIn(max = (LocalConfiguration.current.screenWidthDp / 3).dp))
            GroupTile(only, members[only.id].orEmpty(), compact = true) { onOpen(only) }
        }
        return
    }
    Column(
        modifier = Modifier.padding(top = 2.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        if (rooms.isNotEmpty()) SectionLabel(title)
        LazyRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            contentPadding = PaddingValues(horizontal = CompanionSpacing.section),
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
private fun GroupTile(room: Room, members: List<Bot>, compact: Boolean = false, onClick: () -> Unit) {
    val preview = LocalThreadRows.current.roomPreview(room)
    GroupTileFrame(
        label = room.name,
        compact = compact,
        labelColor = listColor(preview.unread),
        preview = preview,
        onClick = onClick,
    ) {
        Box(
            Modifier
                .size(if (compact) 40.dp else 64.dp)
                .background(secondaryTint.copy(alpha = 0.14f), CircleShape),
        )
        members.getOrNull(0)?.let {
            BotAvatar(
                bot = it,
                size = if (compact) 24.dp else 34.dp,
                state = MausState.HAPPY,
                animated = false,
                modifier = Modifier.offset(x = if (compact) (-6).dp else (-9).dp, y = (-5).dp),
            )
        }
        members.getOrNull(1)?.let {
            Box(
                modifier = Modifier
                    .offset(x = if (compact) 7.dp else 11.dp, y = if (compact) 6.dp else 9.dp)
                    .background(MaterialTheme.colorScheme.surface, CircleShape)
                    .padding(2.dp),
            ) {
                BotAvatar(bot = it, size = if (compact) 21.dp else 30.dp, state = MausState.HAPPY, animated = false)
            }
        }
    }
}

@Composable
private fun NewGroupTile(onClick: () -> Unit) {
    val outline = secondaryTint.copy(alpha = 0.6f)
    GroupTileFrame(
        label = stringResource(R.string.ui_new_group),
        labelColor = secondaryTint,
        onClick = onClick,
        wrapLabel = true,
    ) {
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
    wrapLabel: Boolean = false,
    compact: Boolean = false,
    preview: ThreadDigest? = null,
    content: @Composable BoxScope.() -> Unit,
) {
    if (compact) {
        Row(Modifier.padding(end = CompanionSpacing.section)
            .clip(RoundedCornerShape(CompanionSpacing.row))
            .clickable(role = Role.Button, onClick = onClick)
            .heightIn(min = MIN_TOUCH_TARGET)
            .unreadState(preview?.unread == true),
            horizontalArrangement = Arrangement.spacedBy(CompanionSpacing.small),
            verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(40.dp), contentAlignment = Alignment.Center, content = content)
            Text(label, Modifier.weight(1f, fill = false), fontSize = CompanionType.content,
                fontWeight = listWeight(preview?.unread == true), color = labelColor,
                maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (preview?.unread == true) UnreadCount(preview.count)
        }
        return
    }
    Column(
        modifier = (when {
            wrapLabel -> Modifier.widthIn(min = 76.dp, max = 144.dp)
            !preview?.text.isNullOrBlank() -> Modifier.width(204.dp)
            else -> Modifier.width(76.dp)
        })
            .clip(RoundedCornerShape(18.dp))
            .clickable(role = Role.Button, onClick = onClick)
            .padding(vertical = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Box(modifier = Modifier.size(64.dp), contentAlignment = Alignment.Center, content = content)
        Text(
            text = label,
            fontSize = CompanionType.detail,
            fontWeight = listWeight(preview?.unread == true),
            color = labelColor,
            textAlign = TextAlign.Center,
            maxLines = if (wrapLabel) Int.MAX_VALUE else 1,
            overflow = if (wrapLabel) TextOverflow.Clip else TextOverflow.Ellipsis,
        )
        ThreadPreview(preview)
    }
}

@Composable
private fun ChatRow(
    summary: ChatSummary,
    previewBelow: Boolean,
    toggleSingle: (() -> Unit)?,
    threadActions: (@Composable () -> Unit)?,
    collapsed: Boolean,
    face: MausState,
    waiting: Boolean,
    onClick: () -> Unit,
) {
    val chat = summary.chat
    val rows = LocalThreadRows.current
    val row = if (previewBelow) null else rows[chat.threadId]
    val count = if (previewBelow) 0 else rows.rosterUnread(chat, collapsed)
    val unread = count != 0
    val titleSpace = LocalConfiguration.current.screenWidthDp - 16 - CompanionSpacing.section.value - 42 -
        CompanionSpacing.row.value - (if (toggleSingle == null) 16 else MIN_TOUCH_TARGET.value.toInt())
    val narrowActions = threadActions != null && titleSpace - 2 * MIN_TOUCH_TARGET.value < 90 * LocalDensity.current.fontScale
    val inlineStamp = row != null && titleSpace > 247 * LocalDensity.current.fontScale &&
        chat.name.length + chat.subtitle.length <= 14 && (count ?: 0) < 1000
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onClick)
            .unreadState(unread)
            .padding(start = CompanionSpacing.section),
        verticalAlignment = Alignment.Top,
    ) {
        Row(
            modifier = Modifier
                .weight(1f)
                .padding(end = if (narrowActions) 4.dp else 16.dp),
            horizontalArrangement = Arrangement.spacedBy(CompanionSpacing.row),
            verticalAlignment = Alignment.Top,
        ) {
            ChatAvatar(
                chat = chat,
                size = 42.dp,
                state = face,
                modifier = Modifier.padding(top = 5.dp),
            )

            Column(
                modifier = Modifier.weight(1f).padding(top = if (toggleSingle == null) 6.dp else 0.dp, bottom = 4.dp),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(0.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    FlowRow(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        val line = if (narrowActions) Modifier.fillMaxWidth() else Modifier.align(Alignment.CenterVertically)
                        Text(
                            text = chat.name,
                            fontSize = CompanionType.title,
                            fontWeight = listWeight(unread),
                            color = listColor(unread),
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                            modifier = line,
                        )
                        if (chat.subtitle.isNotEmpty()) {
                            Text(
                                text = chat.subtitle,
                                fontSize = CompanionType.detail,
                                color = secondaryTint,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                                modifier = line,
                            )
                        }
                    }
                    if (inlineStamp) ThreadStamp(row, count)
                    if (toggleSingle != null) {
                        val description = stringResource(R.string.ui_s_threads, chat.name)
                        val disclosure = stringResource(if (collapsed) R.string.ui_collapsed else R.string.ui_expanded)
                        Row(Modifier.size(MIN_TOUCH_TARGET).testTag("threads-toggle.${chat.id}")
                            .semantics(mergeDescendants = true) {
                                contentDescription = description
                                stateDescription = "$disclosure · 1"
                            }
                            .clickable(role = Role.Button, onClick = toggleSingle),
                            horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
                            Icon(if (collapsed) Icons.AutoMirrored.Filled.KeyboardArrowRight else Icons.Filled.KeyboardArrowDown,
                                null, Modifier.size(22.dp), tint = secondaryTint)
                        }
                        threadActions?.invoke()
                    } else Icon(
                        imageVector = Icons.AutoMirrored.Filled.KeyboardArrowRight,
                        contentDescription = null,
                        tint = secondaryTint.copy(alpha = 0.5f),
                        modifier = Modifier.size(16.dp),
                    )
                }

                if (row != null || chat.busy) Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.Top,
                ) {
                    Box(Modifier.weight(1f)) {
                        if (inlineStamp) ThreadExcerpt(row) else ThreadPreview(row, count)
                    }
                    if (chat.busy) {
                        CircularProgressIndicator(
                            modifier = Modifier
                                .padding(top = 3.dp)
                                .size(12.dp),
                            strokeWidth = 2.dp,
                            color = secondaryTint,
                        )
                    }
                }

                if (waiting) {
                    Row(
                        modifier = Modifier.padding(vertical = 2.dp),
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = stringResource(R.string.ui_waiting_on_you),
                            fontSize = CompanionType.detail,
                            fontWeight = listWeight(unread),
                            color = listColor(unread),
                        )
                    }
                }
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
        }
    }
}

private val BAR_HEIGHT = 52.dp

@Composable
private fun SearchHitRow(hit: SearchHit, snippet: String, onClick: () -> Unit) {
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
                Column(Modifier.weight(1f)) {
                    Text(hit.name, fontSize = CompanionType.content, color = secondaryTint,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                    hit.task?.takeIf { it.isNotEmpty() }?.let {
                        Text(it, fontSize = CompanionType.detail, color = secondaryTint,
                            maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                Text(
                    text = if (hit.at.isFinite() && hit.at > 0) deviceClock(hit.at.toLong()) else "",
                    fontSize = CompanionType.detail,
                    color = secondaryTint,
                )
            }
            if (snippet.isNotEmpty()) Text(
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
        Session.Status.Connecting -> stringResource(R.string.ui_connecting) to secondaryTint
        is Session.Status.Offline -> current.message to Color(MausPalette.argb("orange"))
        Session.Status.Unauthorized -> {
            val connection by session.connection.collectAsState()
            stringResource(if (connection?.isMobileAccount == true) R.string.mobile_sign_in_again
                else R.string.settings_unpaired_on_the_computer) to MaterialTheme.colorScheme.error
        }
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
