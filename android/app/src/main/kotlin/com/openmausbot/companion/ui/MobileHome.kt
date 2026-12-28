package com.openmausbot.companion.ui

import androidx.activity.compose.BackHandler
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.*
import androidx.compose.runtime.*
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

    fun clear() {
        drafts.clear()
        bond = null
    }

    fun forOwner(
        generation: Int, owner: HomeOwner, clearRevisions: Map<String, Long>,
    ): ChatDraftHolder {
        val active = Bond(generation, owner.connection, owner.epoch)
        if (active != bond) {
            clear()
            bond = active
        }
        drafts.keys.removeAll { it.cleared != clearRevisions[it.thread] }
        return drafts.getOrPut(owner) { ChatDraftHolder() }
    }

    override fun onCleared() { clear() }
}

internal class HomeComposer(
    val drafts: ChatDraftHolder,
    val current: () -> Boolean,
    val welcome: @Composable () -> Unit,
)

@Composable
internal fun MobileHub(navigator: CompanionNavigator, tab: HubTab, select: (HubTab) -> Unit,
                       drafts: HomeDraftModel, generation: Int, owner: HomeOwner?, state: CompanionState,
                       retainedPlan: MutableState<PlanConversation?>?, homeSelected: () -> Boolean) {
    val session = LocalCompanion.current.session
    val chief = state.bots.homeChief()
    val connection by session.connection.collectAsState()
    val planConnection = connection?.takeIf { it.isMobileAccount && state.planOnly }
    val epoch by session.clientEpoch.collectAsState()
    val accountId = connection?.takeIf { it.isMobileAccount }?.id
    val phoneDrafts: PhoneDraftModel = viewModel()
    var provider by remember(session, accountId, epoch) {
        mutableStateOf(accountId != null && phoneDrafts.active(session, accountId, epoch) != null)
    }
    if (provider && accountId != null) {
        PhoneProviderHome(null, accountId, onExit = { provider = false })
        return
    }
    var search by remember { mutableStateOf(false) }
    val hasHome = owner != null || planConnection != null
    val active = when {
        tab == HubTab.HOME && !hasHome -> HubTab.AGENTS
        tab == HubTab.AGENTS && planConnection != null -> HubTab.HOME
        else -> tab
    }
    BackHandler(enabled = active != HubTab.HOME && (hasHome || active == HubTab.CONNECT)) {
        select(if (!hasHome) HubTab.AGENTS else HubTab.HOME)
    }
    Column(Modifier.fillMaxSize()) {
        Box(Modifier.weight(1f).fillMaxWidth()) {
            when {
                active == HubTab.CONNECT -> MobileConnectScreen(navigator)
                planConnection != null && retainedPlan != null -> Column(Modifier.align(Alignment.Center),
                    horizontalAlignment = Alignment.CenterHorizontally) {
                    if (active == HubTab.HOME) {
                        MausAvatar(color = "chrome", bodyId = LocalAccountIcons.current?.mascot, size = 76.dp, animated = false)
                    }
                    AccountUsageButton(session, planConnection.id, stringResource(R.string.ui_chat), retainedPlan)
                    TextButton(onClick = { provider = true }) { Text(stringResource(R.string.phone_provider_key)) }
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
                    LoadedChat(chat, state, onBack = { select(HubTab.AGENTS) },
                        onOpenComputer = { navigator.push(Destination.Computer(it)) },
                        onOpenOverview = { navigator.push(Destination.Overview(it)) },
                        retainsDraft = { true }, onSelectTask = { navigator.push(Destination.Chat(it)) },
                        onOpenChat = navigator::open,
                        home = HomeComposer(holder, current) {
                            Welcome(chief, onProvider = if (accountId == null) null else ({ provider = true }), onSearch = { search = true; select(HubTab.AGENTS) },
                                onOpen = { if (current()) navigator.open(chat) },
                                onSettings = { navigator.push(Destination.Settings) })
                        })
                }
                else -> RosterScreen(navigator, initialSearch = search, onSearchHandled = { search = false })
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
                Text("AI Agents", fontWeight = FontWeight.SemiBold)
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

@Composable
private fun Welcome(chief: Bot, onProvider: (() -> Unit)?, onSearch: () -> Unit, onOpen: () -> Unit, onSettings: () -> Unit) {
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            PersonalInboxButton(compact = true)
            if (onProvider != null) IconButton(onClick = onProvider) {
                Icon(androidx.compose.material.icons.Icons.Filled.Lock, contentDescription = stringResource(R.string.phone_provider_key))
            }
            Spacer(Modifier.weight(1f))
            ChromeButton(icon = Icons.Filled.Search, contentDescription = stringResource(R.string.ui_search), onClick = onSearch)
            ChromeButton(icon = Icons.Filled.Settings, contentDescription = stringResource(R.string.ui_settings), onClick = onSettings)
        }
        StatusBanner()
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp),
            horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
            Column(Modifier.clickable(role = Role.Button, onClick = onOpen).padding(8.dp),
                horizontalAlignment = Alignment.CenterHorizontally) {
                BotAvatar(chief, 76.dp)
                Text(chief.name, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold)
            }
            Text(stringResource(R.string.hub_home_slogan), textAlign = TextAlign.Center,
                style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
        }
    }
}
