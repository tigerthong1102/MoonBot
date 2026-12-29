// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.openmausbot.companion.ProductAnalytics
import com.openmausbot.companion.R
import com.openmausbot.companion.core.ConnectedAppsRules
import com.openmausbot.companion.core.ConnectorAccount
import com.openmausbot.companion.core.ConnectorCard
import com.openmausbot.companion.core.ConnectorCatalog
import com.openmausbot.companion.core.ConnectorStatus
import com.openmausbot.companion.core.ConnectorStatuses
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.WorkspaceResourceScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

@Composable
internal fun MobileConnectScreen(navigator: CompanionNavigator) {
    ConnectDirectory(onSettings = { navigator.push(Destination.Settings) })
}

@Composable
fun ConnectedAppsScreen(onBack: () -> Unit) {
    ConnectDirectory(onBack = onBack)
}

@Composable
private fun ConnectDirectory(onSettings: (() -> Unit)? = null, onBack: (() -> Unit)? = null) {
    val session = LocalCompanion.current.session
    val connection by session.connection.collectAsState()
    val status by session.status.collectAsState()
    val epoch by session.clientEpoch.collectAsState()
    val live by session.pairedReadStreamLive.collectAsState()
    val stream by session.pairedReadStreamEpoch.collectAsState()
    val restore by session.restoreState.collectAsState()
    val bound = remember(connection, status, epoch, live, stream, restore) { session.workspaceResourceScope }
    LaunchedEffect(Unit) { ProductAnalytics.log(ProductAnalytics.Event.Connectors) }
    key(connection?.id, epoch, bound) {
        val apiEpoch = epoch.takeIf {
            connection != null && restore == Session.RestoreState.Ready && status == Session.Status.Live
        }
        ScopedConnectDirectory(bound, connection?.isMobileAccount == true, apiEpoch, onSettings, onBack)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ScopedConnectDirectory(
    bound: WorkspaceResourceScope?, mobile: Boolean, apiEpoch: Long?,
    onSettings: (() -> Unit)?, onBack: (() -> Unit)?,
) {
    val session = LocalCompanion.current.session
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val scope = rememberCoroutineScope()
    val featured = remember(context) {
        runCatching {
            context.resources.openRawResource(R.raw.featured_apps).bufferedReader().use {
                MobileConnectorDirectory.bundled(it.readText())
            }
        }.getOrDefault(emptyList())
    }
    var catalog by remember { mutableStateOf<ConnectorCatalog?>(null) }
    var inventory by remember { mutableStateOf(ConnectedAppsInventory()) }
    var query by remember { mutableStateOf("") }
    var refreshing by remember { mutableStateOf(false) }
    var authorizing by remember { mutableStateOf(false) }
    var expanded by remember { mutableStateOf<String?>(null) }
    var aliasTarget by remember { mutableStateOf<ConnectorCard?>(null) }
    var alias by remember { mutableStateOf("") }
    var removal by remember { mutableStateOf<ConnectorRemoval?>(null) }
    var revision by remember { mutableLongStateOf(0L) }
    var reading by remember { mutableStateOf<Job?>(null) }
    var launching by remember { mutableStateOf<Job?>(null) }
    var failed by remember { mutableStateOf(false) }
    var pendingRemoval by remember { mutableStateOf<RemovalReadback?>(null) }
    var removalUnconfirmed by remember { mutableStateOf(false) }

    fun presented(at: Long) = at == revision && lifecycle.currentState == Lifecycle.State.RESUMED &&
        bound != null && bound == session.workspaceResourceScope

    fun refresh(reloadCatalog: Boolean) {
        val at = revision
        val pending = pendingRemoval
        if (bound == null || !presented(at) || refreshing || authorizing ||
            (pending != null && pending.accepted == null)) return
        refreshing = true
        inventory = ConnectedAppsInventory()
        removal = null
        aliasTarget = null
        alias = ""
        failed = false
        removalUnconfirmed = false
        reading = scope.launch {
            try {
                if (reloadCatalog || catalog == null) {
                    val response = session.loadConnectorCatalog(bound)
                    if (!presented(at)) return@launch
                    catalog = response
                }
                val response = session.loadAllConnectorStatuses(bound)
                if (!presented(at)) return@launch
                val next = ConnectedAppsPolicy.current(response)
                if (pending != null) {
                    pendingRemoval = null
                    removalUnconfirmed = pending.accepted != true ||
                        next.verifiedResponse?.confirmsDisconnect(pending.slug, pending.account) != true
                }
                if (!removalUnconfirmed) inventory = next
            } finally {
                if (at == revision) refreshing = false
            }
        }
    }

    fun mayAuthorize(card: ConnectorCard, additional: Boolean, at: Long): Boolean =
        presented(at) && ConnectedAppsPolicy.permits(card, additional, inventory, catalog, refreshing)

    fun authorize(card: ConnectorCard, accountAlias: String?) {
        val at = revision
        fun current() = mayAuthorize(card, accountAlias != null, at)
        if (authorizing || bound == null || !current()) return
        authorizing = true
        failed = false
        launching = scope.launch {
            try {
                val url = session.authorizeConnector(card.slug, accountAlias, bound) { current() }
                if (!current()) return@launch
                if (url == null) {
                    failed = true
                    return@launch
                }
                context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url.toASCIIString())))
                inventory = ConnectedAppsInventory()
            } catch (_: ActivityNotFoundException) {
                if (presented(at)) failed = true
            } catch (_: SecurityException) {
                if (presented(at)) failed = true
            } finally {
                if (at == revision) authorizing = false
            }
        }
    }

    fun eligible(intent: ConnectorRemoval): Boolean =
        presented(intent.revision) && inventory === intent.inventory &&
            ConnectedAppsPolicy.canDisconnect(intent.card, intent.account, inventory, catalog, refreshing)

    fun disconnect(intent: ConnectorRemoval) {
        if (bound == null || authorizing || removal !== intent || !eligible(intent)) return
        removal = null
        authorizing = true
        failed = false
        val pending = RemovalReadback(intent.card.slug, intent.account)
        pendingRemoval = pending
        scope.launch {
            val accepted = try {
                session.disconnectConnectorAccount(intent.card, intent.account, bound) { eligible(intent) }
            } catch (_: CancellationException) {
                coroutineContext.ensureActive()
                false
            }
            if (pendingRemoval !== pending || session.workspaceResourceScope != bound) return@launch
            pendingRemoval = pending.copy(accepted = accepted)
            authorizing = false
            refresh(reloadCatalog = false)
        }
    }

    LifecycleResumeEffect(bound) {
        refresh(reloadCatalog = false)
        onPauseOrDispose {
            revision++
            reading?.cancel()
            launching?.cancel()
            inventory = ConnectedAppsInventory()
            refreshing = false
            authorizing = pendingRemoval?.let { it.accepted == null } == true
            removal = null
            aliasTarget = null
            alias = ""
            expanded = null
        }
    }

    val labels = mutableMapOf<String, String>()
    for ((name, resource) in MobileConnectorDirectory.categories) labels[name] = stringResource(resource)
    val vi = androidx.compose.ui.platform.LocalConfiguration.current.locales[0].language == "vi"
    var showZalo by remember { mutableStateOf(false) }
    if (showZalo) ZaloSheet(session, apiEpoch?.takeIf { mobile }, vi) { showZalo = false }
    val startWithZalo = mobile && onSettings != null && query.isBlank()
    val (zaloEntry, shops) = remember(query, vi, startWithZalo) {
        shopShortcuts(query, vi).partition { startWithZalo && it.first == "zalo" }
    }
    val groups = remember(catalog, featured, query, labels, shops) {
        val exactShop = shops.any { it.first.equals(query.trim(), ignoreCase = true) }
        MobileConnectorDirectory.grouped(catalog?.cards ?: featured, featured, query, labels, exactShop)
    }
    val known = bound != null && bound == session.workspaceResourceScope &&
        ConnectedAppsPolicy.canAuthorize(inventory, catalog, refreshing)
    val liveEpoch by session.workspaceLiveEpoch.collectAsState()
    val api = apiEpoch?.takeIf { matchesMisa(query, labels.getValue("Finance")) }
    val accountingFirst = MobileConnectorDirectory.accountingFirst(
        android.content.res.Resources.getSystem().configuration.locales[0]?.country,
    )
    val sections = MobileConnectorDirectory.sectionOrder(groups.keys, api != null && accountingFirst)
    val shopsFirst = accountingFirst || vi || query.isNotBlank() || sections.isEmpty()
    val searchFocus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    val list = rememberLazyListState()
    val webDirectory = mobile && bound == null && catalog == null
    val canReload = !mobile && !authorizing && !refreshing
    fun reload() {
        if (!canReload) return
        if (bound != null) refresh(reloadCatalog = true)
        else scope.launch { session.refresh() }
    }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = CompanionSpacing.row), verticalAlignment = Alignment.CenterVertically) {
            if (onBack != null) HeaderBackButton(onBack)
            Text(stringResource(R.string.ui_connected_apps), fontSize = CompanionType.title,
                fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f).semantics { heading() })
            IconButton(
                onClick = {
                    query = ""
                    searchFocus.requestFocus()
                    keyboard?.show()
                    scope.launch { list.scrollToItem(0) }
                },
                modifier = Modifier.testTag("catalog-add"),
            ) {
                Icon(Icons.Filled.Add, stringResource(R.string.ui_connected_apps))
            }
            if (!mobile) IconButton(onClick = ::reload, enabled = canReload) {
                Icon(Icons.Filled.Refresh, stringResource(R.string.ui_refresh))
            }
            if (onSettings != null) IconButton(onClick = onSettings) {
                Icon(Icons.Filled.Settings, stringResource(R.string.ui_settings))
            }
        }
        OutlinedTextField(
            value = query, onValueChange = { query = it }, singleLine = true,
            label = { Text(stringResource(R.string.ui_search_apps)) },
            modifier = Modifier.fillMaxWidth().padding(horizontal = CompanionSpacing.row).focusRequester(searchFocus),
        )
        if (removalUnconfirmed) {
            Text(
                stringResource(R.string.routine_receipt_uncertain),
                color = MaterialTheme.colorScheme.error,
                modifier = Modifier.padding(horizontal = CompanionSpacing.row).semantics { liveRegion = LiveRegionMode.Polite },
            )
        }
        PullToRefreshBox(
            isRefreshing = refreshing, onRefresh = ::reload, modifier = Modifier.fillMaxSize(),
        ) {
            LazyColumn(
                state = list,
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(horizontal = CompanionSpacing.row, vertical = CompanionSpacing.small),
            ) {
                if (inventory.credentialStoreUnreadable) {
                    item(key = "account-warning") {
                        CredentialStoreWarning(hasLastKnownInventory = inventory.statuses != null)
                    }
                }
                if (zaloEntry.isNotEmpty()) {
                    val intro = if (vi) "Nhận tin nhắn, quản lý khách và đơn hàng." else "Manage messages, customers and orders."
                    shopRows(zaloEntry, intro) { showZalo = true }
                }
                if (shopsFirst) shopRows(shops) { showZalo = true }
                item(key = "notice") {
                    if (inventory.credentialStoreUnreadable || ((api != null || shops.isNotEmpty()) && groups.isEmpty())) return@item
                    when {
                        webDirectory -> if (groups.isNotEmpty()) {
                            Text(stringResource(R.string.usage_plans_account), color = secondaryTint, style = MaterialTheme.typography.bodySmall)
                        }
                        refreshing -> Text(stringResource(R.string.ui_refreshing), color = secondaryTint)
                        ConnectedAppsPolicy.showSetupNotice(catalog, false) -> {
                            Text(stringResource(R.string.ui_connected_apps_need_setup), fontWeight = FontWeight.SemiBold)
                            Text(stringResource(R.string.ui_configure_composio_on_your_computer_first_provider_credentials_a),
                                color = secondaryTint, fontSize = CompanionType.detail)
                        }
                        !known -> Text(stringResource(R.string.ui_connection_unknown), color = secondaryTint)
                    }
                    if (failed) Text(stringResource(R.string.ui_something_went_wrong), color = MaterialTheme.colorScheme.error)
                    if (groups.isEmpty() && !refreshing) Text(
                        stringResource(if (query.isNotBlank()) R.string.ui_nothing_matches
                            else R.string.ui_no_connected_apps_are_available_from_this_computer),
                        color = secondaryTint,
                    )
                }
                for (category in sections) {
                    val cards = groups[category].orEmpty()
                    item(key = "category-$category") {
                        Text(labels.getValue(category), fontWeight = FontWeight.SemiBold, color = secondaryTint,
                            style = MaterialTheme.typography.labelMedium,
                            modifier = Modifier.padding(top = CompanionSpacing.small, bottom = 2.dp).semantics { heading() })
                    }
                    if (category == "Finance" && accountingFirst && api != null) {
                        item(key = "api-misa") { MisaConnectorRow(session, api, liveEpoch) }
                    }
                    items(cards, key = { "app-${it.slug}" }) { card ->
                        val status = if (known) inventory.statuses?.get(card.slug) else null
                        val additional = !status?.accounts.isNullOrEmpty()
                        val webUrl = if (webDirectory) MobileConnectorDirectory.featuredUrl(card, featured) else null
                        ConnectorCardView(
                            card, status, known, webUrl != null, expanded == card.slug,
                            canAdd = !authorizing && (webUrl != null || mayAuthorize(card, additional, revision)),
                            onToggle = { expanded = if (expanded == card.slug) null else card.slug },
                            canDisconnect = { account ->
                                !authorizing && !failed && ConnectedAppsPolicy.canDisconnect(card, account, inventory, catalog, refreshing)
                            },
                            onDisconnect = { account ->
                                val intent = ConnectorRemoval(card, account, inventory, revision)
                                if (!authorizing && !failed && eligible(intent)) removal = intent
                            },
                            onAdd = {
                                when {
                                    webUrl != null -> openCatalogTab(context, webUrl)
                                    additional -> { alias = ""; aliasTarget = card }
                                    else -> authorize(card, ConnectedAppsRules.firstAccountAlias)
                                }
                            },
                        )
                    }
                    if (!shopsFirst && category == sections.first()) shopRows(shops) { showZalo = true }
                }
                if (!accountingFirst && api != null) {
                    item(key = "api-misa") { MisaConnectorRow(session, api, liveEpoch) }
                }
            }
        }
    }

    removal?.takeIf { eligible(it) && !authorizing }?.let { intent ->
        AlertDialog(
            onDismissRequest = { removal = null },
            title = { Text(stringResource(R.string.ui_remove, intent.account.id)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(CompanionSpacing.small)) {
                    Text(intent.card.label, fontWeight = FontWeight.SemiBold)
                    intent.account.alias?.trim()?.takeIf { it.isNotEmpty() }?.let { Text(it) }
                    val activeConnection by session.connection.collectAsState()
                    activeConnection?.name?.let { Text(it, color = secondaryTint) }
                }
            },
            confirmButton = {
                TextButton(onClick = { disconnect(intent) }) { Text(stringResource(R.string.ui_remove_165)) }
            },
            dismissButton = { TextButton(onClick = { removal = null }) { Text(stringResource(R.string.ui_cancel)) } },
        )
    }

    aliasTarget?.let { target ->
        val normalized = ConnectedAppsRules.additionalAccountAlias(alias)
        AlertDialog(
            onDismissRequest = { aliasTarget = null },
            title = { Text(stringResource(R.string.ui_account_alias)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = alias,
                        onValueChange = { alias = it },
                        label = { Text(stringResource(R.string.ui_work_personal_client)) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Text(
                        stringResource(R.string.ui_an_alias_makes_the_account_explicit_when_an_agent_uses_more_than, target.label),
                        color = secondaryTint,
                        fontSize = CompanionType.detail,
                    )
                }
            },
            confirmButton = {
                TextButton(
                    enabled = normalized != null && !authorizing && mayAuthorize(target, true, revision),
                    onClick = {
                        aliasTarget = null
                        authorize(target, normalized)
                    },
                ) { Text(stringResource(R.string.ui_continue)) }
            },
            dismissButton = { TextButton(onClick = { aliasTarget = null }) { Text(stringResource(R.string.ui_cancel)) } },
        )
    }
}

@Composable
private fun CredentialStoreWarning(hasLastKnownInventory: Boolean) {
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(stringResource(R.string.ui_accounts_could_not_be_re_checked), fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.tertiary)
            Text(
                if (hasLastKnownInventory) {
                    stringResource(R.string.ui_showing_what_was_connected_last_time_your_computer_could_not_ope)
                } else {
                    stringResource(R.string.ui_your_computer_could_not_open_its_credential_store_so_it_cannot_s)
                },
                color = secondaryTint,
                fontSize = CompanionType.detail,
            )
        }
    }
}

@Composable
private fun ConnectorCardView(
    card: ConnectorCard,
    status: ConnectorStatus?,
    known: Boolean,
    web: Boolean,
    expanded: Boolean,
    canAdd: Boolean,
    canDisconnect: (ConnectorAccount) -> Boolean,
    onDisconnect: (ConnectorAccount) -> Unit,
    onToggle: () -> Unit,
    onAdd: () -> Unit,
) {
    val accounts = status?.accounts.orEmpty()
    val statusText = when {
        web -> null
        !known -> R.string.ui_connection_unknown
        status?.connected == true -> R.string.ui_connected
        status?.pending == true -> R.string.ui_connecting
        accounts.isNotEmpty() -> R.string.ui_connection_unknown
        else -> R.string.mobile_connect_not_connected
    }
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth().heightIn(min = 54.dp), verticalAlignment = Alignment.CenterVertically) {
            Row(
                modifier = Modifier.weight(1f).heightIn(min = MIN_TOUCH_TARGET)
                    .clickable(role = Role.Button, onClick = onToggle),
                horizontalArrangement = Arrangement.spacedBy(CompanionSpacing.row),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val mark = MobileConnectorDirectory.mark(card.slug)
                Box(
                    modifier = Modifier.size(36.dp).background(
                        if (mark != null) Color.White else MaterialTheme.colorScheme.surfaceVariant,
                        RoundedCornerShape(9.dp),
                    ),
                    contentAlignment = Alignment.Center,
                ) {
                    if (mark != null) Image(painterResource(mark), null, modifier = Modifier.size(23.dp))
                    else Text(card.label.take(1).uppercase(), color = secondaryTint, fontWeight = FontWeight.SemiBold)
                }
                Column(Modifier.weight(1f)) {
                    Text(card.label, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodyMedium)
                    Text(if (statusText == null) "Composio · app.startupbot.ai" else stringResource(statusText),
                        color = secondaryTint, style = MaterialTheme.typography.bodySmall)
                    if (web && !expanded) {
                        Text(stringResource(R.string.mobile_device_open),
                            color = secondaryTint, style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
            if (canAdd) IconButton(onClick = onAdd, modifier = Modifier.size(MIN_TOUCH_TARGET)) {
                Icon(Icons.Filled.Add, if (accounts.isEmpty()) stringResource(R.string.ui_connect, card.label)
                    else stringResource(R.string.ui_add_another_account) + " · " + card.label)
            }
        }
        if (expanded) {
            Column(Modifier.fillMaxWidth().padding(bottom = CompanionSpacing.small),
                verticalArrangement = Arrangement.spacedBy(CompanionSpacing.small)) {
                // Featured descriptions are supplied in English only.
                if (card.blurb.isNotBlank() && androidx.compose.ui.platform.LocalConfiguration.current.locales[0].language == "en") {
                    Text(card.blurb, color = secondaryTint, fontSize = CompanionType.detail)
                }
                if (web && canAdd) TextButton(onClick = onAdd) { Text(stringResource(R.string.mobile_device_open)) }
                if (known && accounts.isEmpty() && status?.connected == true) {
                    Text(stringResource(R.string.ui_account_details_are_unavailable_from_this_provider_refresh_after),
                        color = secondaryTint, fontSize = CompanionType.detail)
                }
                accounts.forEach { account ->
                    ConnectorAccountRow(card.label, account, canDisconnect(account)) { onDisconnect(account) }
                }
            }
        }
        HorizontalDivider()
    }
}

@Composable
private fun ConnectorAccountRow(
    service: String, account: ConnectorAccount, canDisconnect: Boolean, disconnect: () -> Unit,
) {
    Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Column(modifier = Modifier.weight(1f)) {
            Text(account.displayName)
            val state = when {
                account.isActive -> stringResource(R.string.ui_active)
                account.status.equals("pending", ignoreCase = true) -> stringResource(R.string.ui_pending)
                account.status.isBlank() -> stringResource(R.string.ui_connection_unknown)
                else -> ConnectedAppsPolicy.statusLabel(account.status)
            }
            Text(state, color = secondaryTint, fontSize = CompanionType.detail)
            SelectionContainer { Text(account.id, color = secondaryTint, fontSize = 11.sp) }
        }
        if (canDisconnect) {
            val target = listOfNotNull(service, account.alias?.trim()?.takeIf { it.isNotEmpty() }, account.id)
                .joinToString(" · ")
            val label = stringResource(R.string.ui_remove, target)
            TextButton(onClick = disconnect, modifier = Modifier.semantics { contentDescription = label }) {
                Text(stringResource(R.string.ui_remove, stringResource(R.string.ui_connection)))
            }
        }
    }
}

private data class RemovalReadback(val slug: String, val account: ConnectorAccount, val accepted: Boolean? = null)

private class ConnectorRemoval(
    val card: ConnectorCard, val account: ConnectorAccount,
    val inventory: ConnectedAppsInventory, val revision: Long,
)

data class ConnectedAppsInventory(
    val statuses: Map<String, ConnectorStatus>? = null,
    val credentialStoreUnreadable: Boolean = false,
    val verifiedResponse: ConnectorStatuses? = null,
)

object ConnectedAppsPolicy {
    fun current(response: ConnectorStatuses?): ConnectedAppsInventory {
        if (response == null) return ConnectedAppsInventory()
        if (response.credentialStore == "unavailable") return ConnectedAppsInventory(credentialStoreUnreadable = true)
        if (response.credentialStore != "ok" || (response.configured && response.inventoryComplete != true)) {
            return ConnectedAppsInventory()
        }
        return accept(ConnectedAppsInventory(), response).copy(verifiedResponse = response)
    }

    fun canDisconnect(
        card: ConnectorCard, account: ConnectorAccount, inventory: ConnectedAppsInventory,
        catalog: ConnectorCatalog?, refreshing: Boolean,
    ): Boolean {
        val source = inventory.verifiedResponse ?: return false
        return canAuthorize(inventory, catalog, refreshing) && source.services == inventory.statuses &&
            catalog?.cards?.singleOrNull { it.slug == card.slug } == card &&
            source.permitsDisconnect(card.slug, account)
    }

    fun permits(card: ConnectorCard, additional: Boolean, inventory: ConnectedAppsInventory,
                catalog: ConnectorCatalog?, refreshing: Boolean): Boolean {
        if (!canAuthorize(inventory, catalog, refreshing) ||
            catalog?.cards?.singleOrNull { it.slug == card.slug } != card) return false
        val status = inventory.statuses?.get(card.slug)
        val accounts = status?.accounts.orEmpty()
        if (status?.pending == true) return false
        return if (additional) accounts.isNotEmpty() && ConnectedAppsRules.canAddAnotherAccount(accounts)
            else accounts.isEmpty() && status?.connected != true
    }

    fun accept(previous: ConnectedAppsInventory, response: ConnectorStatuses): ConnectedAppsInventory =
        if (response.isAuthoritative) {
            ConnectedAppsInventory(statuses = response.services.takeIf { response.configured })
        } else {
            previous.copy(credentialStoreUnreadable = true)
        }

    fun canAuthorize(inventory: ConnectedAppsInventory, catalog: ConnectorCatalog?, refreshing: Boolean): Boolean =
        !refreshing && catalog?.configured == true && inventory.statuses != null && !inventory.credentialStoreUnreadable

    fun statusLabel(status: String): String =
        status.replace('_', ' ').split(' ').joinToString(" ") { word ->
            word.lowercase().replaceFirstChar(Char::uppercaseChar)
        }

    fun showSetupNotice(catalog: ConnectorCatalog?, credentialStoreUnreadable: Boolean): Boolean =
        catalog?.configured == false && !credentialStoreUnreadable

    fun filterCards(cards: List<ConnectorCard>, query: String): List<ConnectorCard> {
        val needle = query.trim()
        if (needle.isEmpty()) return cards
        return cards.filter { card ->
            card.label.contains(needle, ignoreCase = true) || card.slug.contains(needle, ignoreCase = true)
        }
    }
}

internal fun shopShortcuts(query: String, vi: Boolean): List<Pair<String, String>> {
    val beta = if (vi) " (Thử nghiệm)" else " (Beta)"
    fun searchable(value: String) = java.text.Normalizer.normalize(value, java.text.Normalizer.Form.NFD)
        .filterNot { it.category == CharCategory.NON_SPACING_MARK }
    val words = searchable(query).trim().split(Regex("\\s+"))
    return listOf(
        "zalo" to "Zalo",
        "printer" to (if (vi) "Máy in" else "Printer") + beta,
        "pos" to "POS$beta",
        "kiotviet" to "KiotViet Retail$beta",
        "sapo" to "Sapo Web$beta",
    ).filter { (id, title) ->
        val text = searchable("$title $id")
        words.all { word -> text.contains(word, ignoreCase = true) }
    }
}

private fun openCatalogTab(context: Context, url: String) {
    fun unavailable() {
        Toast.makeText(context, context.getString(R.string.ui_something_went_wrong) + " · app.startupbot.ai", Toast.LENGTH_LONG).show()
    }
    try {
        CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(context, Uri.parse(url))
    } catch (_: ActivityNotFoundException) {
        unavailable()
    } catch (_: SecurityException) {
        unavailable()
    }
}

private fun androidx.compose.foundation.lazy.LazyListScope.shopRows(
    services: List<Pair<String, String>>, zaloIntro: String? = null, openZalo: () -> Unit,
) {
    items(services, key = { "shop-open-${it.first}" }) { (id, label) ->
        val context = LocalContext.current
        val webUrl = MobileConnectorDirectory.counterUrl(id)
        if (webUrl == null && id != "zalo") return@items
        val connect = stringResource(R.string.ui_connect, label)
        val subtitle = if (webUrl != null) stringResource(R.string.mobile_device_open) else zaloIntro
        Row(
            Modifier.fillMaxWidth().heightIn(min = MIN_TOUCH_TARGET).testTag("shop-open-$id")
                .clickable(role = Role.Button, onClickLabel = connect) {
                    if (webUrl == null) openZalo() else openCatalogTab(context, webUrl)
                },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(CompanionSpacing.row),
        ) {
            Box(
                Modifier.size(36.dp).background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(9.dp)),
                contentAlignment = Alignment.Center,
            ) {
                val mark = when (id) {
                    "printer" -> R.drawable.shop_printer
                    "pos" -> R.drawable.shop_pos
                    "kiotviet" -> R.drawable.shop_kiotviet
                    "sapo" -> R.drawable.shop_sapo
                    else -> R.drawable.shop_zalo
                }
                Image(painterResource(mark), null, modifier = Modifier.size(28.dp))
            }
            Column(Modifier.weight(1f)) {
                Text(if (zaloIntro != null) connect else label, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodyMedium)
                if (subtitle != null) Text(subtitle, color = secondaryTint, style = MaterialTheme.typography.bodySmall)
            }
            Box(Modifier.size(MIN_TOUCH_TARGET), contentAlignment = Alignment.Center) {
                Icon(Icons.Filled.Add, null)
            }
        }
    }
}
