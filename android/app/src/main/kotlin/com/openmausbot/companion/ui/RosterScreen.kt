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
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.AddCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.AlertDialog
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
import androidx.compose.runtime.DisposableEffect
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
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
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
import com.openmausbot.companion.core.Connection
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
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RosterScreen(navigator: CompanionNavigator, initialSearch: Boolean = false, onSearchHandled: () -> Unit = {},
                 agentsTab: Boolean = false, home: (@Composable (@Composable () -> Unit) -> Unit)? = null,
                 planActions: (@Composable () -> Unit)? = null,
                 hasHomeDraft: () -> Boolean = { false },
                 currentTab: () -> Boolean = { true }) {
    val environment = LocalCompanion.current
    val session = environment.session
    val scope = rememberCoroutineScope()
    val haptics = rememberHaptics()
    val state by session.state.collectAsState()
    val loadingWork by session.loadingWork.collectAsState()
    val connection by session.connection.collectAsState()
    val connections by session.connections.collectAsState()
    val status by session.status.collectAsState()
    val activityDetail by environment.chatPreferences.activityDetail.collectAsState()
    val clientEpoch by session.clientEpoch.collectAsState()
    val liveEpoch by session.workspaceLiveEpoch.collectAsState()
    val restoreState by session.restoreState.collectAsState()
    val accountScope = remember(connection, status, clientEpoch, liveEpoch, restoreState) { session.accountWorkspaceScope }
    var accountWorkspace by remember(accountScope) { mutableStateOf<AccountAgentWorkspace?>(null) }
    var accountRefresh by remember(accountScope) { mutableStateOf(0) }
    var accountAgentSheet by remember(connection?.id, clientEpoch) { mutableStateOf(false) }
    var accountGroupSheet by remember(connection?.id, clientEpoch) { mutableStateOf(false) }
    // A previous greeting cannot authorize a new destination.
    var openedAccountGroup by remember(connection?.id, clientEpoch) { mutableStateOf<AccountGroupTarget?>(null) }
    var resolvingGroup by remember(accountScope, accountRefresh) { mutableStateOf(accountScope != null) }

    LaunchedEffect(accountScope, accountRefresh) {
        val bound = accountScope ?: return@LaunchedEffect
        val result = session.discoverAccountWorkspace(bound)
        accountWorkspace = result
        resolvingGroup = false
    }
    val discovered = accountWorkspace?.takeIf { session.permitsAccountWorkspace(it) }
    val twinScope = remember(connection, status, clientEpoch, restoreState) { session.phoneTwinScope }
    var showingAgentTwin by remember(connection?.id, clientEpoch, twinScope) { mutableStateOf(false) }
    if (showingAgentTwin && connection != null && (status == Session.Status.Live || twinScope != null)) {
        if (connection?.isMobileAccount == true) {
            PhoneTwinChatScreen(twinScope, { session.phoneTwinScope }, session) { showingAgentTwin = false }
        } else {
            AiTwinScreen { showingAgentTwin = false }
        }
        return
    }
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

    var bar by rememberSaveable(connection?.id, clientEpoch, stateSaver = RosterBarSaver) { mutableStateOf(RosterBar()) }
    var openingHit by remember { mutableStateOf<Job?>(null) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val searchBar = bar
    val revisions = state.clearRevisions
    DisposableEffect(lifecycle, searchBar, connection?.id, clientEpoch, liveEpoch, revisions) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_PAUSE) openingHit?.cancel()
        }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            openingHit?.cancel()
        }
    }
    LaunchedEffect(initialSearch) {
        if (initialSearch) {
            bar = bar.openSearch()
            onSearchHandled()
        }
    }
    var results by remember(searchBar, revisions, connection?.id, clientEpoch, liveEpoch) { mutableStateOf<List<SearchHit>>(emptyList()) }
    val hits = remember(results, state) { results.filter(state::allowsSearchTarget) }
    var searching by remember { mutableStateOf(false) }
    var refreshing by remember { mutableStateOf(false) }
    var showingUpdates by remember { mutableStateOf(false) }
    var showingNewGroup by remember(connection?.id, clientEpoch) { mutableStateOf(false) }
    var choosingCouncil by remember(connection?.id, clientEpoch, liveEpoch) { mutableStateOf(false) }
    var showingNewSection by remember { mutableStateOf(false) }
    var expandedBots by rememberSaveable(connection?.id, stateSaver = StringSetSaver) { mutableStateOf(emptySet<String>()) }
    var collapsedFolders by rememberSaveable(connection?.id, stateSaver = StringSetSaver) { mutableStateOf(emptySet<String>()) }
    var collapsedSections by rememberSaveable(connection?.id, stateSaver = StringSetSaver) { mutableStateOf(emptySet<String>()) }
    val sections = remember(state) { state.sidebarSections }
    val hasProjectThreads = remember(state.bots) {
        state.bots.any { bot ->
            bot.hidden != true && !bot.projects.isNullOrEmpty() && bot.threadGroups().any { it.project != null && it.tasks.isNotEmpty() }
        }
    }
    val placeLabels = workspaceLabels(connections)
    val workspaceName = connection?.let { placeLabels[it.id] ?: it.name }
    val rosterFocus = LocalFocusManager.current
    val activeWorkspace = connection?.takeIf { active ->
        agentsTab && (connections.any { it.id != active.id } || sections.isNotEmpty() || hasProjectThreads)
    }
    var showingWorkspaces by remember(activeWorkspace?.id, clientEpoch) { mutableStateOf(false) }
    var creatingThreads by remember { mutableStateOf(emptySet<String>()) }
    val botLanguage = LocalConfiguration.current.locales[0].toLanguageTag()
    var creatingBot by remember { mutableStateOf(false) }
    var managingThreads by remember { mutableStateOf<Chat?>(null) }

    val standalone = connection?.isMobileAccount == true
    val createOwner = connection?.id
    val createEpoch = clientEpoch
    val createGreeting = liveEpoch
    val showCreateMenu = status == Session.Status.Live && createOwner != null
    val pairedAdmin = connection?.canAdministerComputer == true
    val canOrganize = showCreateMenu && pairedAdmin && remember(state) { SectionRules.selectable(state).isNotEmpty() }
    val canCreateGroup = !standalone || NewGroupRules.accountFormAvailable(discovered)
    val canCheckGroups = standalone && accountScope != null && !state.planOnly && discovered?.agents?.groupStateSupported != false
    val offersAgents = agentsTab || home != null
    val councilRooms = if (offersAgents && showCreateMenu && !standalone) NewGroupRules.councilRooms(state.rooms) else emptyList()
    fun currentWorkspace() = createOwner != null && session.connection.value?.id == createOwner &&
        session.clientEpoch.value == createEpoch && session.workspaceLiveEpoch.value == createGreeting &&
        session.status.value == Session.Status.Live && (session.connection.value?.isMobileAccount == standalone)
    fun canStillCreate() = currentWorkspace() &&
        (!standalone || discovered != null && session.permitsAccountWorkspace(discovered))

    val createActions: @Composable () -> Unit = {
        key(createOwner, createEpoch, createGreeting, discovered?.historyGeneration) {
            if (showCreateMenu || (offersAgents && twinScope != null)) AgentCreateMenu(
                standalone = standalone,
                onOpen = {
                    if (home != null) environment.dictation.stop()
                    rosterFocus.clearFocus()
                },
                canCreateGroup = showCreateMenu && (canCreateGroup || canCheckGroups),
                canCreateBot = showCreateMenu && !creatingBot && (pairedAdmin || discovered?.agents?.agentCreationSupported == true),
                onTwin = if (!offersAgents || (if (standalone) twinScope == null else !showCreateMenu)) null else ({
                    if ((standalone && twinScope != null && session.phoneTwinScope == twinScope) || (!standalone && currentWorkspace())) {
                        openingHit?.cancel()
                        showingAgentTwin = true
                    }
                }),
                onCouncil = if (councilRooms.isEmpty()) null else ({
                    if (currentWorkspace()) {
                        openingHit?.cancel()
                        choosingCouncil = true
                    }
                }),
                onSection = if (!canOrganize) null else ({
                    if (currentWorkspace() && session.connection.value?.canAdministerComputer == true) {
                        haptics.play(TactileAction.START_NEW_SECTION)
                        showingNewSection = true
                    }
                }),
                onGroup = {
                    if (currentWorkspace() && (canStillCreate() || canCheckGroups && session.accountWorkspaceScope == accountScope)) {
                        openingHit?.cancel()
                        haptics.play(TactileAction.START_NEW_GROUP)
                        if (standalone) accountGroupSheet = true else showingNewGroup = true
                    }
                },
                onBot = {
                    if (canStillCreate() && !creatingBot && (standalone || session.connection.value?.canAdministerComputer == true)) {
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
    }

    if (home != null) {
        home(createActions)
    } else {
        val query = bar.query.trim()
        val findingBot = query.startsWith("@")
        val accountGroups = remember(discovered) { NewGroupRules.openableGroups(discovered) }
        val groupLabels = remember(accountGroups) { NewGroupRules.accountGroupLabels(accountGroups) }
        val matchingGroups = remember(accountGroups, query) { NewGroupRules.accountMatches(accountGroups, groupLabels, query) }
        fun LazyListScope.accountRows() {
            if (matchingGroups.isEmpty() || discovered == null) return
            item(key = "account-groups-header") { SectionLabel(stringResource(R.string.ui_groups)) }
            items(matchingGroups, key = { "account-group-${it.id}" }) { group ->
                Row(Modifier.fillMaxWidth().clickable(role = Role.Button) {
                    if (currentTab() && session.permitsAccountWorkspace(discovered) && accountWorkspace === discovered) {
                        openingHit?.cancel()
                        openedAccountGroup = AccountGroupTarget(discovered, group)
                    }
                }.padding(horizontal = CompanionSpacing.section, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(groupLabels.getValue(group.id), style = MaterialTheme.typography.titleMedium)
                        Text(stringResource(R.string.account_group_count, group.memberIds.size),
                            style = MaterialTheme.typography.bodySmall, color = secondaryTint)
                    }
                    Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = secondaryTint)
                }
            }
        }

        LaunchedEffect(searchBar, revisions, connection?.id, clientEpoch, liveEpoch) {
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
            rosterDirectoryRows(summaries, query, untitled, state.queuedThreadIds)
        }
        val directoryLabels = remember(summaries) { directoryDisambiguation(summaries) }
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
                    directoryLabel = directoryLabels[summary.id].takeIf { agent != null },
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
                    heading = if (agentsTab) AI_AGENTS_TITLE else stringResource(R.string.ui_threads),
                    onOpen = navigator::openRecent,
                    create = createActions,
                    subtitle = RosterLayout.headerSubtitle(workspaceName, status, standalone = standalone,
                        connected = stringResource(R.string.ui_connected)) ?: workspaceName?.takeIf { activeWorkspace != null && connections.size > 1 },
                    onWorkspace = if (activeWorkspace == null) null else ({
                        openingHit?.cancel()
                        rosterFocus.clearFocus()
                        showingWorkspaces = true
                    }),
                    onSettings = { navigator.push(Destination.Settings) },
                    onSearch = {
                        haptics.play(TactileAction.OPEN_SEARCH)
                        bar = bar.openSearch()
                    },
                )
                StatusBanner()
                if (agentsTab) planActions?.invoke()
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
                    val nothingToList = matchingGroups.isEmpty() &&
                        (if (query.isEmpty()) rooms.isEmpty() && !RosterLayout.listsAnyBot(summaries) else rows.isEmpty())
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
                        state = key(connection?.id, query) { rememberLazyListState() },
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
                            val pairedGroups = !standalone && state.unsectionedChannels.isNotEmpty()
                            accountRows()
                            if (pairedGroups) item(key = "channels") {
                                GroupsStrip(
                                    title = stringResource(R.string.ui_groups),
                                    rooms = state.unsectionedChannels,
                                    members = tiles,
                                    onOpen = { navigator.open(Chat.RoomChat(it)) },
                                )
                            }
                            if (state.botChats.isNotEmpty()) {
                                item(key = "bot-chats") {
                                    GroupsStrip(
                                        title = stringResource(R.string.ui_bot_threads),
                                        rooms = state.botChats,
                                        members = tiles,
                                        onOpen = { navigator.open(Chat.RoomChat(it)) },
                                    )
                                }
                            }
                            val unsectioned = state.unsectionedBots.mapNotNull { summariesById[it.id] }
                            if (unsectioned.isNotEmpty()) {
                                val followsGroups = matchingGroups.isNotEmpty() || pairedGroups || state.botChats.isNotEmpty()
                                if (!agentsTab || (pinned.isNotEmpty() && !followsGroups)) item(key = "agents-label") {
                                    if (agentsTab) SectionLabel(stringResource(R.string.ui_other), Modifier.padding(top = CompanionSpacing.small))
                                    else AgentHeading()
                                } else if (followsGroups) item(key = "agents-gap") {
                                    Spacer(Modifier.heightIn(min = CompanionSpacing.small))
                                }
                                items(unsectioned, key = { summary -> "bot-${summary.id}" }) { summary ->
                                    entry(summary)
                                }
                            }
                            sections.forEach { section ->
                                val sectionChiefs = section.chiefs.mapNotNull { summariesById[it.id] }
                                val sectionBots = section.bots.mapNotNull { summariesById[it.id] }
                                val count = sectionChiefs.size + sectionBots.size + section.channels.size
                                if (count == 0) return@forEach
                                val collapsed = section.id in collapsedSections
                                item(key = "section-${section.id}") {
                                    DepartmentHeading(section.name, count, collapsed) {
                                        haptics.play(HapticCue.SELECT)
                                        collapsedSections = if (section.id in collapsedSections) collapsedSections - section.id
                                            else collapsedSections + section.id
                                    }
                                }
                                if (collapsed) return@forEach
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

                        if (query.isNotEmpty()) accountRows()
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
                                        val stack = navigator.stack
                                        fun presented() = !showingWorkspaces && currentTab() && navigator.current == Destination.Roster &&
                                            navigator.stack === stack && lifecycle.currentState == Lifecycle.State.RESUMED &&
                                            bar == searchBar && bar.searchOpen && session.connection.value?.id == createOwner &&
                                            session.clientEpoch.value == createEpoch && session.workspaceLiveEpoch.value == createGreeting &&
                                            session.state.value.clearRevisions == revisions && session.state.value.allowsSearchTarget(hit) &&
                                            openedAccountGroup == null && !accountAgentSheet && !accountGroupSheet &&
                                            !showingNewGroup && !choosingCouncil && !showingNewSection && !showingUpdates && managingThreads == null
                                        if (!presented()) return@SearchHitRow
                                        openingHit?.cancel()
                                        openingHit = scope.launch {
                                            session.open(hit, ::presented)?.let {
                                                if (!isActive || !presented()) {
                                                    session.consumeFocus(hit.messageId)
                                                    return@launch
                                                }
                                                haptics.play(TactileAction.OPEN_SEARCH_RESULT)
                                                navigator.openRecent(it)
                                            }
                                        }
                                    },
                                )
                            }
                        }

                        if (query.isNotEmpty() && rows.isNotEmpty()) {
                            if (!findingBot || !agentsTab) item(key = "chats-label") {
                                if (findingBot) AgentHeading()
                                else SectionLabel(stringResource(R.string.ui_threads), Modifier.padding(top = 14.dp, bottom = 4.dp))
                            }
                            items(rows, key = { summary -> summary.conversationId }) { summary ->
                                entry(summary)
                            }
                        }
                    }
                }
            if (bar.searchOpen || updates.isNotEmpty()) RosterBottomBar(
                updates = updates,
                bar = bar,
                onBar = {
                    if (it != bar) openingHit?.cancel()
                    bar = it
                },
                onOpenUpdates = {
                    haptics.play(TactileAction.OPEN_UPDATES)
                    showingUpdates = true
                },
            )
          }
        }

        if (showingWorkspaces && activeWorkspace != null) {
            AgentWorkspaceSheet(activeWorkspace, connections, sections, summaries, hasHomeDraft = hasHomeDraft,
                onDismiss = { showingWorkspaces = false },
                onOpen = { chat ->
                    if (showingWorkspaces && currentTab() && navigator.current == Destination.Roster &&
                        lifecycle.currentState == Lifecycle.State.RESUMED && session.clientEpoch.value == createEpoch &&
                        session.connection.value?.id == activeWorkspace.id && session.state.value === state) {
                        showingWorkspaces = false
                        openingHit?.cancel()
                        navigator.open(chat)
                    }
                }) { target ->
                if (showingWorkspaces && currentTab() && navigator.current == Destination.Roster &&
                    lifecycle.currentState == Lifecycle.State.RESUMED && session.clientEpoch.value == createEpoch &&
                    session.connection.value?.id == activeWorkspace.id && session.connections.value.any { it == target }) {
                    showingWorkspaces = false
                    openingHit?.cancel()
                    haptics.play(TactileAction.SWITCH_COMPUTER)
                    session.switchComputer(target.id)
                }
            }
        }
    }

    if ((accountAgentSheet || accountGroupSheet) && standalone) {
        var stored by remember(connection?.id, clientEpoch, accountAgentSheet) {
            mutableStateOf(discovered?.let(::AccountCreationDraft))
        }
        val draft = stored
        val close: () -> Unit = {
            accountAgentSheet = false
            accountGroupSheet = false
        }
        if (discovered != null && draft == null) {
            LaunchedEffect(discovered) { stored = AccountCreationDraft(discovered) }
        } else if (discovered != null && draft != null && !draft.matches(discovered)) {
            LaunchedEffect(discovered) { close() }
        } else if (accountAgentSheet && discovered?.agents?.agentCreationSupported == true && draft != null) {
            key(discovered.scope) {
                AccountAgentCreateSheet(discovered, draft = draft, onCreated = { bot ->
                    close()
                    accountRefresh++
                    navigator.open(Chat.BotChat(bot))
                }, onDismiss = close)
            }
        } else if (accountGroupSheet && canCreateGroup && discovered != null && draft != null) {
            key(discovered.scope, discovered.account, discovered.historyGeneration) {
                AccountGroupCreateSheet(discovered, draft = draft, onCreated = { group ->
                    close()
                    openedAccountGroup = AccountGroupTarget(discovered, group)
                    accountRefresh++
                }, onWorkspaceChanged = { next ->
                    if (session.permitsAccountWorkspace(next)) accountWorkspace = next
                }, onDismiss = close)
            }
        } else {
            var discarding by remember { mutableStateOf(false) }
            val requestClose: () -> Unit = { if (draft?.edited == true) discarding = true else close() }
            AlertDialog(
                onDismissRequest = requestClose,
                title = { Text(stringResource(if (accountAgentSheet) R.string.account_agent_new else R.string.ui_new_group)) },
                text = {
                    if (status != Session.Status.Live) StatusBanner()
                    else if (resolvingGroup) CircularProgressIndicator()
                    else Text(stringResource(R.string.ui_something_went_wrong))
                },
                dismissButton = { TextButton(onClick = requestClose) { Text(stringResource(R.string.ui_cancel)) } },
                confirmButton = {
                    TextButton(enabled = accountScope != null && !resolvingGroup, onClick = {
                        if (currentWorkspace() && session.accountWorkspaceScope == accountScope) accountRefresh++
                    }) { Text(stringResource(R.string.ui_retry)) }
                },
            )
            if (discarding) DiscardEditsDialog(onCancel = { discarding = false }, onDiscard = close)
        }
    }

    if (choosingCouncil) {
        if (councilRooms.isEmpty()) LaunchedEffect(Unit) { choosingCouncil = false }
        else CouncilRoomPicker(councilRooms, onDismiss = { choosingCouncil = false }) { target ->
            choosingCouncil = false
            if (currentWorkspace() && !standalone && currentTab() && navigator.current == Destination.Roster) {
                NewGroupRules.councilRooms(session.state.value.rooms).singleOrNull {
                    it.id == target.id && it.threadId == target.threadId
                }?.let { navigator.open(Chat.RoomChat(it)) }
            }
        }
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

    if (showingNewGroup && !standalone) {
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

internal fun rosterDirectoryRows(
    summaries: List<ChatSummary>,
    query: String,
    untitled: String,
    queuedThreadIds: Set<String> = emptySet(),
): List<ChatSummary> {
    val term = query.trim()
    val matches = rosterThreadRows(summaries, term, untitled, queuedThreadIds)
    if (term.isEmpty()) return matches
    if (term.startsWith("@")) return matches.distinctBy { it.id }
    val matchingChats = matches.mapTo(mutableSetOf()) { it.chat.target }
    return summaries.filter { summary ->
        summary.chat.target in matchingChats || when (val chat = summary.chat) {
            is Chat.BotChat -> SearchPolicy.matches(summary, "@$term") || chat.bot.section?.contains(term, ignoreCase = true) == true
            is Chat.RoomChat -> chat.room.section?.contains(term, ignoreCase = true) == true
        }
    }
}

internal fun directoryDisambiguation(rows: List<ChatSummary>): Map<String, String> =
    directoryBotQualifiers(rows.mapNotNull { (it.chat as? Chat.BotChat)?.bot })

internal fun directoryBotQualifiers(bots: List<Bot>): Map<String, String> = buildMap {
    val agents = bots.filter { it.hidden != true }.distinctBy { it.id }
    agents.groupBy { it.name.trim().lowercase() }.values.forEach { sameName ->
        if (sameName.size < 2) return@forEach
        sameName.sortedBy { it.id }.forEachIndexed { index, agent ->
            val labels = listOfNotNull(agent.section, agent.title).map { it.trim() }
                .filter { it.isNotEmpty() && it != agent.name }.distinct()
            put(agent.id, (listOf("#${index + 1}") + labels).joinToString(" · "))
        }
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
    onTwin: (() -> Unit)? = null,
    onCouncil: (() -> Unit)? = null,
    onOpen: () -> Unit = {},
) {
    val organize = onSection.takeUnless { standalone }
    if (!canCreateGroup && !canCreateBot && organize == null && onTwin == null && onCouncil == null) return
    val menuWidth = (80.dp + 120.dp * LocalDensity.current.fontScale).coerceIn(192.dp, 260.dp)
    var expanded by remember(standalone, canCreateGroup, canCreateBot, organize != null) { mutableStateOf(false) }
    Box {
        ChromeButton(icon = Icons.Filled.Add, contentDescription = stringResource(R.string.ui_create),
            onClick = { onOpen(); expanded = true })
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false },
            modifier = Modifier.width(menuWidth)) {
            @Composable
            fun action(label: Int, icon: @Composable () -> Unit, select: () -> Unit) {
                DropdownMenuItem(
                    modifier = Modifier.heightIn(min = MIN_TOUCH_TARGET),
                    text = { Text(stringResource(label), Modifier.fillMaxWidth(), style = MaterialTheme.typography.bodyMedium) },
                    leadingIcon = icon,
                    contentPadding = PaddingValues(horizontal = 14.dp),
                    onClick = { expanded = false; select() },
                )
            }
            if (canCreateGroup) action(R.string.ui_new_group, {
                Icon(painterResource(R.drawable.ic_chat_bubbles), null, Modifier.size(18.dp))
            }, onGroup)
            if (canCreateBot) action(R.string.account_agent_new, {
                Icon(Icons.Filled.Person, null, Modifier.size(18.dp))
            }, onBot)
            if (organize != null) action(R.string.ui_organize_bots, {
                Icon(Icons.Filled.AddCircle, null, Modifier.size(18.dp))
            }, organize)
            if (onTwin != null) action(R.string.ai_twin_title, {
                Icon(painterResource(R.drawable.ic_sparkles), null, Modifier.size(18.dp))
            }, onTwin)
            if (onCouncil != null) action(R.string.ui_room_council, {
                Icon(painterResource(R.drawable.ic_hub), null, Modifier.size(18.dp))
            }, onCouncil)
        }
    }
}

@Composable
internal fun RosterActions(create: @Composable () -> Unit, onSearch: () -> Unit, onSettings: () -> Unit) {
    create()
    ChromeButton(icon = Icons.Filled.Search, contentDescription = stringResource(R.string.ui_search), onClick = onSearch)
    ChromeButton(
        icon = Icons.Filled.Settings,
        contentDescription = stringResource(R.string.ui_settings),
        onClick = onSettings,
    )
}

@Composable
private fun RosterHeader(heading: String, onOpen: (Chat) -> Unit, subtitle: String?, onWorkspace: (() -> Unit)?,
                         onSettings: () -> Unit, onSearch: () -> Unit,
                         create: @Composable () -> Unit) {
    val session = LocalCompanion.current.session
    val activeConnection by session.connection.collectAsState()
    val extraButtons = (if (activeConnection?.isMobileAccount == true) 1 else 0) +
        (if (personalInboxOrigin(stringResource(R.string.startupbot_inbox_origin)) != null) 1 else 0)
    val roomForTitle = LocalConfiguration.current.screenWidthDp - 10 - (4 + extraButtons) * MIN_TOUCH_TARGET.value
    val compact = roomForTitle < 113 * LocalDensity.current.fontScale + (if (onWorkspace != null) 24 else 0)
    val title = @Composable { modifier: Modifier ->
        val action = if (onWorkspace == null) modifier else modifier.heightIn(min = MIN_TOUCH_TARGET)
            .clickable(role = Role.Button, onClickLabel = stringResource(R.string.ui_workspace), onClick = onWorkspace)
        Column(action, horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(2.dp, Alignment.CenterVertically)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(heading, modifier = Modifier.semantics { heading() }, fontSize = CompanionType.title, fontWeight = FontWeight.SemiBold)
                if (onWorkspace != null) Icon(Icons.Filled.KeyboardArrowDown, null, Modifier.size(22.dp))
            }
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
        RosterActions(create, onSearch, onSettings)
    }
    if (compact) title(Modifier.fillMaxWidth().padding(bottom = CompanionSpacing.tight))
}

internal const val AI_AGENTS_TITLE = "AI Agents"

@Composable
private fun DepartmentHeading(name: String, count: Int, collapsed: Boolean, onClick: () -> Unit) {
    val disclosure = stringResource(if (collapsed) R.string.ui_collapsed else R.string.ui_expanded)
    Row(
        modifier = Modifier.fillMaxWidth().heightIn(min = MIN_TOUCH_TARGET)
            .semantics(mergeDescendants = true) {
                heading()
                stateDescription = disclosure
            }
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = CompanionSpacing.section, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(if (collapsed) Icons.AutoMirrored.Filled.KeyboardArrowRight else Icons.Filled.KeyboardArrowDown,
            null, Modifier.size(22.dp), tint = secondaryTint)
        Text(name, Modifier.weight(1f), fontSize = CompanionType.detail, fontWeight = FontWeight.SemiBold)
        Text(count.toString(), fontSize = CompanionType.detail, color = secondaryTint)
    }
}

@Composable
private fun AgentHeading() {
    Text(AI_AGENTS_TITLE, fontSize = CompanionType.detail, fontWeight = FontWeight.SemiBold, color = secondaryTint,
        modifier = Modifier.padding(horizontal = CompanionSpacing.section, vertical = CompanionSpacing.small).semantics { heading() })
}

@Composable
private fun SectionLabel(text: String, modifier: Modifier = Modifier) {
    Text(
        text = RosterLayout.sectionLabel(text),
        fontSize = CompanionType.detail,
        fontWeight = FontWeight.SemiBold,
        letterSpacing = 0.4.sp,
        color = secondaryTint,
        modifier = modifier.padding(horizontal = CompanionSpacing.section).semantics { heading() },
    )
}

@Composable
private fun GroupsStrip(
    title: String,
    rooms: List<Room>,
    members: Map<String, List<Bot>>,
    onOpen: (Room) -> Unit,
) {
    val only = rooms.singleOrNull()
    if (only != null && LocalThreadRows.current[only.threadId]?.text.isNullOrBlank()) {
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
private fun GroupTileFrame(
    label: String,
    labelColor: Color,
    onClick: () -> Unit,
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
            !preview?.text.isNullOrBlank() -> Modifier.width(204.dp)
            else -> Modifier.width(96.dp * LocalDensity.current.fontScale.coerceIn(1f, 2f))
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
            fontSize = CompanionType.content,
            fontWeight = listWeight(preview?.unread == true),
            color = labelColor,
            textAlign = TextAlign.Center,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
        ThreadPreview(preview)
    }
}

@Composable
private fun ChatRow(
    summary: ChatSummary,
    directoryLabel: String?,
    previewBelow: Boolean,
    toggleSingle: (() -> Unit)?,
    threadActions: (@Composable () -> Unit)?,
    collapsed: Boolean,
    face: MausState,
    waiting: Boolean,
    onClick: () -> Unit,
) {
    val chat = summary.chat
    val subtitle = directoryLabel ?: chat.rosterDetail
    val rows = LocalThreadRows.current
    val row = if (previewBelow) null else rows[chat.threadId]
    val count = if (previewBelow) 0 else rows.rosterUnread(chat, collapsed)
    val unread = count != 0
    val titleSpace = LocalConfiguration.current.screenWidthDp - 16 - CompanionSpacing.section.value - 42 -
        CompanionSpacing.row.value - (if (toggleSingle == null) 16 else MIN_TOUCH_TARGET.value.toInt())
    val narrowActions = threadActions != null && titleSpace - 2 * MIN_TOUCH_TARGET.value < 90 * LocalDensity.current.fontScale
    val inlineStamp = row != null && titleSpace > 247 * LocalDensity.current.fontScale &&
        chat.name.length + subtitle.length <= 14 && (count ?: 0) < 1000
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onClick)
            .heightIn(min = MIN_TOUCH_TARGET)
            .unreadState(unread)
            .padding(start = CompanionSpacing.section),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            modifier = Modifier
                .weight(1f)
                .padding(end = if (narrowActions) 4.dp else 16.dp),
            horizontalArrangement = Arrangement.spacedBy(CompanionSpacing.row),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ChatAvatar(
                chat = chat,
                size = 42.dp,
                state = face,
                modifier = Modifier,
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
                        val line = if (subtitle.isEmpty() || narrowActions) Modifier.fillMaxWidth() else Modifier.align(Alignment.CenterVertically)
                        Text(
                            text = chat.name,
                            fontSize = CompanionType.content,
                            fontWeight = listWeight(unread),
                            color = listColor(unread),
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                            modifier = line,
                        )
                        if (subtitle.isNotEmpty()) {
                            Text(
                                text = subtitle,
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
internal fun RosterBottomBar(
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
            val hint = stringResource(R.string.ui_search_hint)
            val cancel = stringResource(R.string.ui_cancel)
            val compact = LocalConfiguration.current.screenWidthDp < 360 || LocalDensity.current.fontScale >= 1.3f
            Row(
                modifier = Modifier
                    .weight(1f)
                    .chromeCapsule()
                    .heightIn(min = BAR_HEIGHT)
                    .padding(horizontal = 12.dp, vertical = 2.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(
                    imageVector = Icons.Filled.Search,
                    contentDescription = null,
                    tint = secondaryTint,
                    modifier = Modifier.size(18.dp),
                )
                Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                    if (bar.query.isEmpty()) {
                        Text(hint, fontSize = CompanionType.title, color = secondaryTint,
                            modifier = Modifier.padding(vertical = 4.dp).clearAndSetSemantics { })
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
                            .heightIn(min = MIN_TOUCH_TARGET)
                            .focusRequester(focus)
                            .semantics { contentDescription = hint },
                    )
                }
                if (bar.query.isNotEmpty()) {
                    TouchTarget(onClick = { onBar(bar.clearQuery()) }) {
                        Icon(
                            imageVector = Icons.Filled.Close,
                            contentDescription = stringResource(R.string.ui_clear_search),
                            tint = secondaryTint,
                            modifier = Modifier.size(20.dp),
                        )
                    }
                }
            }

            if (compact) {
                TouchTarget(onClick = { onBar(bar.cancelSearch()) }, size = BAR_HEIGHT,
                    modifier = Modifier.chromeCapsule(), contentDescription = cancel) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = null)
                }
            } else Box(
                modifier = Modifier
                    .chromeCapsule()
                    .clip(CircleShape)
                    .heightIn(min = BAR_HEIGHT)
                    .clickable(role = Role.Button, onClick = { onBar(bar.cancelSearch()) })
                    .padding(horizontal = 16.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(cancel, fontSize = CompanionType.title)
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
