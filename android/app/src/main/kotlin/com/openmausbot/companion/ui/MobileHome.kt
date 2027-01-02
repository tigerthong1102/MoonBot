package com.openmausbot.companion.ui

import androidx.activity.compose.BackHandler
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import androidx.compose.ui.platform.LocalWindowInfo
import com.openmausbot.companion.core.AccountDesktop
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.coroutines.isActive
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.Chat
import com.openmausbot.companion.core.CompanionState
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.MobilePlus
import com.openmausbot.companion.core.forTask

internal enum class HubTab { HOME, AGENTS, CONNECT }

internal fun List<Bot>.homeChief(): Bot? =
    singleOrNull { it.hidden != true && it.chiefOfStaff == true && it.section.isNullOrBlank() }
        ?.takeIf { it.id.isNotBlank() && it.threadId.isNotBlank() }

internal data class HomeOwner(
    val connection: String, val epoch: Long, val agent: String, val thread: String, val cleared: Long?,
)

internal fun CompanionState.homeOwner(connection: String?, epoch: Long): HomeOwner? {
    val chief = bots.homeChief() ?: return null
    return HomeOwner(connection ?: return null, epoch, chief.id, chief.threadId, clearRevisions[chief.threadId])
}

// Neither dictated text nor attachment bytes belong in a saved-state Bundle.
internal class HomeDraftModel : ViewModel() {
    private data class Bond(val generation: Int, val connection: String, val epoch: Long)
    private var bond: Bond? = null
    private val drafts = mutableMapOf<HomeOwner, ChatDraftHolder>()

    private var plus: PlusDraft? = null
    private var consideredPaidHome = false

    fun openPaidHome(draft: PlusDraft, idle: Boolean): Boolean {
        if (consideredPaidHome || draft !== plus) return false
        consideredPaidHome = true
        return idle && !hasUnsentContent() && draft.text.isEmpty() && !draft.importFailed && !draft.dispatched.get()
    }

    fun hasUnsentContent(): Boolean = drafts.values.any { it.hasUnsentContent() } ||
        plus?.let { it.text.isNotBlank() || it.files.isNotEmpty() || it.importing || it.unconfirmed } == true

    fun clear() {
        drafts.clear()
        plus = null
        consideredPaidHome = false
        bond = null
    }

    private fun bind(active: Bond) {
        if (active != bond) {
            clear()
            bond = active
        }
    }

    fun forPlus(generation: Int, session: Session, plan: MobilePlus): PlusDraft {
        bind(Bond(generation, plan.scope.connectionId, plan.scope.clientEpoch))
        return plus?.takeIf { it.matches(session, plan) } ?: PlusDraft(session, plan).also { plus = it }
    }

    fun forOwner(
        generation: Int, owner: HomeOwner, clearRevisions: Map<String, Long>,
    ): ChatDraftHolder {
        bind(Bond(generation, owner.connection, owner.epoch))
        drafts.keys.removeAll { it.cleared != clearRevisions[it.thread] }
        return drafts.getOrPut(owner) { ChatDraftHolder() }
    }

    override fun onCleared() { clear() }
}

internal class HomeComposer(
    val drafts: ChatDraftHolder,
    val current: () -> Boolean,
    val openApps: () -> Unit,
    val welcome: @Composable (() -> Boolean) -> Unit,
)

@Composable
internal fun MobileHub(navigator: CompanionNavigator, tab: HubTab, select: (HubTab) -> Unit,
                       drafts: HomeDraftModel, generation: Int, owner: HomeOwner?, state: CompanionState,
                       retainedPlan: MutableState<PlanConversation?>?, currentTab: () -> Boolean = { true },
                       hasWorkspaceDraft: () -> Boolean = drafts::hasUnsentContent,
                       homeSelected: () -> Boolean) {
    val session = LocalCompanion.current.session
    val chief = state.bots.homeChief()
    val connection by session.connection.collectAsState()
    val planConnection = connection?.takeIf { it.isMobileAccount && state.planOnly }
    val epoch by session.clientEpoch.collectAsState()
    val status by session.status.collectAsState()
    val providerOwner = connection?.takeIf { status != Session.Status.Unauthorized }?.id
    val accountId = providerOwner?.takeIf { connection?.isMobileAccount == true }
    val phoneDrafts: PhoneDraftModel = viewModel()
    var provider by rememberSaveable(session, accountId, epoch) {
        mutableStateOf(accountId != null && phoneDrafts.active(session, accountId, epoch) != null)
    }
    var fallback by remember(session, accountId, epoch) { mutableStateOf<PhoneModelSummary?>(null) }
    val context = androidx.compose.ui.platform.LocalContext.current.applicationContext
    var choosingAI by rememberSaveable(session, providerOwner, epoch) { mutableStateOf(false) }
    if (choosingAI && providerOwner != null) {
        ConnectAI(providerOwner, epoch) { choosingAI = false }
        return
    }
    if ((provider || fallback != null) && accountId != null) {
        PhoneProviderHome(null, accountId, onExit = { provider = false; fallback = null }, fallback = fallback)
        return
    }
    val modelStatus = if (accountId != null && tab == HubTab.HOME) rememberSavedPhoneModel(accountId, epoch) else null
    val savedModel = modelStatus?.saved
    val openHomeAI: (() -> Unit)? = if (accountId == null || (savedModel == null && !state.planOnly)) null else ({
        if (savedModel == null) choosingAI = true else provider = true
    })
    val plusSources = PlusSources(
        saved = savedModel,
        retainedPlan = retainedPlan,
        verify = { target, current ->
            accountId != null && verifyPhoneFallback(context, accountId, target, current)
        },
        openVerified = { target ->
            if (accountId != null && target.scopedTo(accountId) && session.accountWorkspaceScope?.connectionId == accountId &&
                session.clientEpoch.value == epoch && phoneDrafts.active(session, accountId, epoch) == null &&
                !drafts.hasUnsentContent() && currentTab() && navigator.current == Destination.Roster) {
                fallback = target
            }
        },
        idle = { !drafts.hasUnsentContent() && currentTab() && navigator.current == Destination.Roster },
        direct = { if (session.clientEpoch.value == epoch && currentTab()) provider = true },
        connect = { if (session.clientEpoch.value == epoch && currentTab()) choosingAI = true },
    )
    var search by remember { mutableStateOf(false) }
    val hasHome = owner != null || planConnection != null
    val active = when {
        tab == HubTab.HOME && !hasHome -> HubTab.AGENTS
        tab == HubTab.AGENTS && planConnection != null -> HubTab.HOME
        else -> tab
    }
    val showsHomeActions = active == HubTab.HOME || (!hasHome && active == HubTab.AGENTS)
    val access = if (accountId != null && showsHomeActions) rememberPlusHome(session, accountId) else null
    val checking = access != null && access.status == null && (status == Session.Status.Connecting ||
        status == Session.Status.Live && session.accountWorkspaceScope != null)
    var firstCheck by remember(session, accountId, epoch, generation) { mutableStateOf(true) }
    if (firstCheck && access?.status != null) SideEffect { firstCheck = false }
    val showAlternatives = !checking && access?.allowsAlternatives != false
    val fresh = showAlternatives && modelStatus != null && state.showFreshProviderChoices(savedModel)
    val showLegacy = showAlternatives || retainedPlan?.value != null
    val planName = if (accountId != null && !state.planOnly && showsHomeActions && retainedPlan != null && showLegacy)
        rememberHomePlan(session, accountId) else null
    val paidEntry: @Composable (() -> Boolean) -> Unit = { idle ->
        if (accountId != null && access != null) {
            val task = chief?.forTask(chief.threadId)
            PlusChatEntry(session, accountId, drafts, generation, plusSources, access,
                preferPaid = if (modelStatus == null) null else ({
                    homeSelected() && currentTab() && navigator.current == Destination.Roster && idle() &&
                        !session.pairingRequested.value && retainedPlan?.value == null &&
                        phoneDrafts.active(session, accountId, epoch) == null && task?.busy != true &&
                        (task == null || task.modelSelection.instanceId == "startupbot-text")
                }))
        }
    }
    val homeActions: (@Composable (() -> Boolean) -> Unit)? = if (accountId == null || state.planOnly) null else ({ idle ->
        paidEntry(idle)
        if (planName != null && retainedPlan != null) {
            val title = stringResource(R.string.ui_chat) + " · StartupBot " + planName.removePrefix("StartupBot ")
            AccountUsageButton(session, accountId, title, retainedPlan, fromChat = true)
        }
    })
    BackHandler(enabled = active != HubTab.HOME && (hasHome || active == HubTab.CONNECT)) {
        select(if (!hasHome) HubTab.AGENTS else HubTab.HOME)
    }
    Column(Modifier.fillMaxSize()) {
        Box(Modifier.weight(1f).fillMaxWidth()) {
            when {
                active == HubTab.CONNECT -> MobileConnectScreen(navigator)
                checking && firstCheck && savedModel == null && retainedPlan?.value == null &&
                    !drafts.hasUnsentContent() -> CircularProgressIndicator(Modifier.align(Alignment.Center))
                planConnection != null && retainedPlan != null -> Column(Modifier.align(Alignment.Center),
                    horizontalAlignment = Alignment.CenterHorizontally) {
                    if (active == HubTab.HOME) {
                        MausAvatar(color = "chrome", bodyId = LocalAccountIcons.current?.mascot, size = 76.dp, animated = false)
                    }
                    paidEntry { true }
                    if (showLegacy) AccountUsageButton(session, planConnection.id, stringResource(R.string.ui_chat), retainedPlan, fromChat = true)
                    if (openHomeAI != null && (showAlternatives || savedModel != null))
                        ConnectAIRow(Modifier.padding(horizontal = 16.dp), savedModel, openHomeAI)
                    TextButton(onClick = { navigator.push(Destination.Settings) }) { Text(stringResource(R.string.ui_settings)) }
                }
                active == HubTab.HOME && owner != null && chief != null -> key(owner) {
                    val chat = Chat.BotChat(chief)
                    val holder = drafts.forOwner(generation, owner, state.clearRevisions)
                    val lifecycle = LocalLifecycleOwner.current.lifecycle
                    val current = {
                        homeSelected() && lifecycle.currentState == Lifecycle.State.RESUMED &&
                            navigator.current == Destination.Roster &&
                            session.state.value.homeOwner(session.connection.value?.id, session.clientEpoch.value) == owner
                    }
                    RosterScreen(navigator, currentTab = currentTab, hasHomeDraft = hasWorkspaceDraft, home = { create ->
                        LoadedChat(chat, state, onBack = { select(HubTab.AGENTS) },
                            onOpenComputer = { navigator.push(Destination.Computer(it)) },
                            onOpenOverview = { navigator.push(Destination.Overview(it)) },
                            retainsDraft = { true }, onSelectTask = { navigator.push(Destination.Chat(it)) },
                            onOpenChat = navigator::open,
                            home = HomeComposer(holder, current, openApps = { select(HubTab.CONNECT) }) { idle ->
                                val presented = { current() && !provider && !choosingAI }
                                val desktop = if (accountId == null || !showAlternatives) null else rememberHomeDesktop(session, epoch, status, presented, retainedPlan) {
                                    idle() && !drafts.hasUnsentContent()
                                }
                                val choices: (@Composable () -> Unit)? = if (desktop == null || !fresh) null else ({
                                    HomeProviderChoices(owner, desktop, presented, idle, showHint = planName == null) { if (presented()) provider = true }
                                })
                                HomeWelcome(chief, savedModel, choices, onProvider = openHomeAI, onSearch = { search = true; select(HubTab.AGENTS) },
                                    onOpen = { if (current()) navigator.open(chat) },
                                    onOpenChat = { if (current()) navigator.openRecent(it) },
                                    onSettings = { navigator.push(Destination.Settings) }, desktop = desktop,
                                    planActions = if (homeActions == null) null else ({ homeActions(idle) }), create = create)
                            })
                    })
                }
                else -> RosterScreen(navigator, initialSearch = search, onSearchHandled = { search = false },
                    agentsTab = true, planActions = if (hasHome || homeActions == null) null else ({ homeActions { true } }),
                    hasHomeDraft = hasWorkspaceDraft, currentTab = currentTab)
            }
        }
        Row(Modifier.fillMaxWidth().selectableGroup().padding(vertical = 4.dp),
            horizontalArrangement = Arrangement.SpaceEvenly, verticalAlignment = Alignment.CenterVertically) {
            if (hasHome) {
                HubButton(active == HubTab.HOME, stringResource(R.string.hub_home_title), { select(HubTab.HOME) }) {
                    val icon = LocalAppearance.current?.home?.selected()
                    if (icon == null) CircularProgressIndicator(Modifier.size(18.dp)) else HouseIcon(icon)
                }
            }
            if (planConnection == null) HubButton(active == HubTab.AGENTS, null, { select(HubTab.AGENTS) }) {
                val preset = LocalAccountIcons.current?.mascot
                if (chief == null && preset != null) {
                    MausAvatar(color = "chrome", bodyId = preset, size = 28.dp, animated = false)
                    Spacer(Modifier.width(6.dp))
                } else if (chief != null) {
                    BotAvatar(chief, 28.dp, animated = false)
                    Spacer(Modifier.width(6.dp))
                }
                Text(AI_AGENTS_TITLE, fontWeight = FontWeight.SemiBold)
            }
            HubButton(active == HubTab.CONNECT, stringResource(R.string.hub_home_connect), { select(HubTab.CONNECT) }) {
                ConnectMark()
            }
        }
    }
}

@Composable
private fun HubButton(selected: Boolean, label: String?, action: () -> Unit, content: @Composable RowScope.() -> Unit) {
    Surface(shape = MaterialTheme.shapes.extraLarge,
        color = if (selected) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surface) {
        Row(Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
            .selectable(selected, role = Role.Tab, onClick = action)
            .semantics { if (label != null) contentDescription = label }
            .padding(horizontal = 10.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.Center, content = content)
    }
}

internal fun CompanionState.showFreshProviderChoices(saved: PhoneModelSummary?): Boolean =
    saved == null && !planOnly && messages.values.all { it.isEmpty() } && bots.none { bot ->
        bot.modelSelection.instanceId != "startupbot-text" || bot.tasks.orEmpty().any { task ->
            task.modelSelection?.instanceId?.let { it != "startupbot-text" } == true ||
                task.lastReadMessageId != null || task.unread == true
        }
    }

internal class HomeDesktopAction(val name: String?, val enabled: Boolean, val checking: Boolean,
                                 val failed: Boolean = false, val open: () -> Unit)

private class DesktopSelection(val source: AccountDesktop, val unchanged: () -> Boolean)

@Composable
internal fun HomeProviderChoices(owner: HomeOwner, desktop: HomeDesktopAction, current: () -> Boolean,
                                 idle: () -> Boolean, showHint: Boolean = true, enterKey: () -> Unit) {
    val session = LocalCompanion.current.session
    fun canPair() = current() && idle() && !session.pairingRequested.value &&
        session.connection.value?.let { it.id == owner.connection && it.isMobileAccount } == true &&
        session.clientEpoch.value == owner.epoch && session.status.value != Session.Status.Unauthorized
    ProviderChooser(connectComputer = { if (canPair()) session.beginPairing() }, canPair = canPair(),
        enterKey = enterKey, desktop = desktop, direct = null, showHint = showHint)
}

@Composable
internal fun rememberHomeDesktop(session: Session, epoch: Long, status: Session.Status,
                                presented: () -> Boolean, retainedPlan: State<PlanConversation?>? = null,
                                idle: () -> Boolean): HomeDesktopAction {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val phase by lifecycle.currentStateAsState()
    val window = LocalWindowInfo.current
    val profiles: CompanyDraftModel = viewModel()
    val connections by session.connections.collectAsState()
    val owner = if (status == Session.Status.Live) session.phoneTwinScope else null
    val visible = phase == Lifecycle.State.RESUMED && presented()
    var selection by remember(session, owner, connections, visible) { mutableStateOf<DesktopSelection?>(null) }
    var confirmed by remember(selection) { mutableStateOf(false) }
    // Our confirmation dialog briefly takes window focus. Keep its target but never switch behind the dialog.
    val awake = visible && (window.isWindowFocused || selection != null)
    val active by rememberUpdatedState(presented)
    val draftIdle by rememberUpdatedState(idle)
    fun current() = lifecycle.currentState == Lifecycle.State.RESUMED && window.isWindowFocused &&
        session.clientEpoch.value == epoch && active()
    val scope = rememberCoroutineScope()
    var verified by remember(session, owner, connections, awake) { mutableStateOf<AccountDesktop?>(null) }
    var checking by remember(session, owner, connections, awake) { mutableStateOf(awake && owner != null) }
    var failed by remember(session, owner, connections, awake) { mutableStateOf(false) }
    LaunchedEffect(session, owner, connections, awake) {
        val atEntry = active
        if (owner == null || !awake || !current()) return@LaunchedEffect
        try { verified = session.accountDesktop(owner) { scope.isActive && current() && atEntry() } }
        finally { checking = false }
    }
    fun select(choice: DesktopSelection) {
        val source = choice.source
        fun allowed() = source === verified && current() && draftIdle() && choice.unchanged()
        if (checking || !allowed()) return
        checking = true
        failed = false
        scope.launch {
            try {
                if (!session.selectAccountDesktop(source) { isActive && allowed() }) {
                    if (!session.isAccountDesktopSaved(source)) verified = null
                    else failed = true
                }
            } catch (error: CancellationException) { throw error }
            catch (_: Exception) { failed = true }
            finally { checking = false }
        }
    }
    selection?.let { choice ->
        if (!confirmed) DiscardEditsDialog(onCancel = { selection = null }, onDiscard = { confirmed = true })
        else if (window.isWindowFocused) {
            LaunchedEffect(choice) {
                selection = null
                select(choice)
            }
        }
    }
    return HomeDesktopAction(verified?.name, awake && idle() && !checking && selection == null, checking, failed) {
        val source = verified
        if (source != null && current() && draftIdle() && !checking && selection == null) {
            val atTap = draftIdle
            val sameDraft = profiles.unchangedSinceSelection()
            val plan = retainedPlan?.value
            val samePlan = plan?.unchangedSinceSelection()
            val choice = DesktopSelection(source) {
                atTap() && sameDraft() && retainedPlan?.value === plan && samePlan?.invoke() != false
            }
            if (profiles.edited || plan?.needsDiscardConfirmation == true) selection = choice else select(choice)
        }
    }
}

@Composable
internal fun HomeWelcome(chief: Bot, savedModel: PhoneModelSummary?, choices: (@Composable () -> Unit)?,
                    onProvider: (() -> Unit)?, onSearch: () -> Unit,
                    onOpen: () -> Unit, onOpenChat: (Chat) -> Unit, onSettings: () -> Unit,
                    desktop: HomeDesktopAction? = null, planActions: (@Composable () -> Unit)? = null,
                    create: @Composable () -> Unit = {}) {
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(CompanionSpacing.tight), verticalAlignment = Alignment.CenterVertically) {
            PersonalInboxButton(compact = true)
            Spacer(Modifier.weight(1f))
            RosterActions(create, onSearch, onSettings)
        }
        StatusBanner()
        if (onProvider != null && savedModel != null) ConnectAIRow(Modifier.padding(horizontal = 16.dp), savedModel, onProvider)
        HomeRecentChats(chief, onOpenChat, Modifier.weight(1f), connecting = choices != null) { compact ->
            val showingChoices = !compact && savedModel == null && choices != null
            Column(Modifier.fillMaxWidth().padding(if (compact) 8.dp else 16.dp),
                horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                Column(Modifier.clickable(role = Role.Button, onClick = onOpen).padding(8.dp),
                    horizontalAlignment = Alignment.CenterHorizontally) {
                    BotAvatar(chief, if (compact) 48.dp else if (showingChoices) 64.dp else 76.dp)
                    Text(chief.name, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold)
                }
                if (!showingChoices) {
                    Text(stringResource(R.string.hub_home_slogan), textAlign = TextAlign.Center,
                        style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
                }
                planActions?.invoke()
                if (showingChoices) choices()
                else if (desktop?.name != null) LinkedComputerButton(desktop)
            }
        }
    }
}
