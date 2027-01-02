// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import com.openmausbot.companion.ProductAnalytics
import com.openmausbot.companion.dictation.TinySpeechEngine

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.res.Resources
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.ActivityDetail
import com.openmausbot.companion.core.CompanionClient
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.mayReadAppsDashboard
import com.openmausbot.companion.core.mayReadWorkspaceInventory
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

// Android recreates the activity after a language change and reloads localized resources.
internal fun openLanguageSettings(context: Context) {
    val targets = buildList {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            add(Intent(Settings.ACTION_APP_LOCALE_SETTINGS, Uri.fromParts("package", context.packageName, null)))
        }
        add(Intent(Settings.ACTION_LOCALE_SETTINGS))
        add(Intent(Settings.ACTION_SETTINGS))
    }
    for (target in targets) {
        try {
            context.startActivity(target)
            return
        } catch (_: ActivityNotFoundException) {
            // Some devices omit individual Settings screens.
        } catch (_: SecurityException) {
            // A managed device may restrict access to a particular screen.
        }
    }
}

@Composable
internal fun PrivacyDialog(
    fromComposer: Boolean = false,
    canChangeSharing: () -> Boolean = { true },
    directDisclosure: String? = null,
    close: () -> Unit,
) {
    val context = LocalContext.current
    var analytics by remember { mutableStateOf(ProductAnalytics.choice(context)) }
    AlertDialog(
        onDismissRequest = close,
        title = { Text(stringResource(R.string.startupbot_privacy_title)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(CompanionSpacing.row)) {
                val session = LocalCompanion.current.session
                val connection by session.connection.collectAsState()
                val sharing = session.mobileSharing
                val permission by sharing.choice.collectAsState()
                permission?.let { choice ->
                    Row(
                        Modifier.fillMaxWidth().toggleable(
                            value = choice.allowed,
                            enabled = canChangeSharing(),
                            role = androidx.compose.ui.semantics.Role.Switch,
                            onValueChange = { if (canChangeSharing()) sharing.set(choice, it) },
                        ),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(stringResource(R.string.startupbot_sharing), modifier = Modifier.weight(1f))
                        androidx.compose.material3.Switch(checked = choice.allowed, onCheckedChange = null)
                    }
                    if (directDisclosure != null) {
                        Footnote(directDisclosure)
                        Footnote(stringResource(R.string.startupbot_paired_disclosure))
                    } else {
                        Footnote(stringResource(if (connection?.isMobileAccount == true)
                            R.string.startupbot_chat_disclosure else R.string.startupbot_paired_examples))
                    }
                }
                if (fromComposer) return@Column
                connection?.takeIf { it.isMobileAccount }?.let { account ->
                    DraftPromptPreference(session, account.id)
                }
                Row(
                    Modifier.fillMaxWidth().toggleable(
                        value = analytics,
                        role = androidx.compose.ui.semantics.Role.Switch,
                        onValueChange = {
                            ProductAnalytics.setChoice(context, it)
                            analytics = ProductAnalytics.choice(context)
                        },
                    ),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(stringResource(R.string.share_google_analytics), modifier = Modifier.weight(1f))
                    androidx.compose.material3.Switch(checked = analytics, onCheckedChange = null)
                }
                if (analytics && !ProductAnalytics.active) Footnote(stringResource(R.string.startupbot_privacy_inactive))
                Footnote(stringResource(R.string.google_analytics_details))
            }
        },
        confirmButton = {
            androidx.compose.material3.IconButton(onClick = close) { CompactGlyph(R.string.ui_done) }
        },
    )
}

@Composable
internal fun SettingsScreen(
    onBack: () -> Unit,
    accountDraft: androidx.compose.runtime.MutableState<PlanConversation?>? = null,
    hasHomeDraft: () -> Boolean = { false },
    onOpenRoutines: (() -> Unit)? = null,
    onOpenConnectedApps: (() -> Unit)? = null,
    onOpenVoice: (() -> Unit)? = null,
    companyEntry: (@Composable () -> Unit)? = null,
    onConnect: (() -> Unit)? = null,
) {
    val resources = androidx.compose.ui.platform.LocalResources.current
    val environment = LocalCompanion.current
    val session = environment.session
    val connection by session.connection.collectAsState()
    val connections by session.connections.collectAsState()
    val placeLabels = workspaceLabels(connections)
    val mobileAccount = connection?.isMobileAccount == true
    val status by session.status.collectAsState()
    val epoch by session.clientEpoch.collectAsState()
    val accountState by session.state.collectAsState()
    val accountKey = connection?.takeIf { status != Session.Status.Unauthorized }?.id
    val retainedPlan = accountDraft ?: connection?.takeIf { it.isMobileAccount }?.let { rememberPlanDraft(session, it.id) }
    var showingProvider by rememberSaveable(accountKey, epoch) { mutableStateOf(false) }
    if (showingProvider && accountKey != null) {
        ConnectAI(accountKey, epoch) { showingProvider = false }
        return
    }
    val activityDetail by environment.chatPreferences.activityDetail.collectAsState()
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboard.current
    val haptics = rememberHaptics()

    var showingDiagnostics by remember(connection?.id) { mutableStateOf(false) }
    if (showingDiagnostics && connection?.canReadProviderDiagnostics == true) {
        key(connection?.id) { ProviderDiagnosticsScreen { showingDiagnostics = false } }
        return
    }

    var showingLocalTwin by remember(connection?.id) { mutableStateOf(false) }
    if (showingLocalTwin) {
        val epoch by session.clientEpoch.collectAsState()
        val restoreState by session.restoreState.collectAsState()
        val twinScope = remember(connection, status, epoch, restoreState) { session.phoneTwinScope }
        PhoneTwinChatScreen(twinScope, { session.phoneTwinScope },session) { showingLocalTwin = false }
        return
    }
    var showingTwin by remember(connection?.id) { mutableStateOf(false) }
    if (showingTwin && connection != null && !mobileAccount) {
        key(connection?.id) { AiTwinScreen { showingTwin = false } }
        return
    }

    var showingWorkspaceInventory by remember(connection?.id) { mutableStateOf(false) }
    if (showingWorkspaceInventory && mayReadWorkspaceInventory(connection)) {
        connection?.id?.let { id -> WorkspaceInventoryScreen(connectionId = id) { showingWorkspaceInventory = false } }
        return
    }

    var showingAppsDashboard by remember(connection?.id) { mutableStateOf(false) }
    if (showingAppsDashboard && mayReadAppsDashboard(connection)) {
        connection?.id?.let { id -> AppsDashboardScreen(connectionId = id) { showingAppsDashboard = false } }
        return
    }

    var showingInbox by rememberSaveable { mutableStateOf(false) }
    val inboxOrigin = personalInboxOrigin(resources.getString(R.string.startupbot_inbox_origin))
    if (showingInbox && inboxOrigin != null) {
        PersonalInboxScreen(inboxOrigin) { showingInbox = false }
        return
    }

    var editingAddress by remember(connection?.id) { mutableStateOf(false) }
    var addressText by remember(connection?.id) { mutableStateOf("") }
    var addressError by remember(connection?.id) { mutableStateOf<String?>(null) }
    var showingFullAddress by remember(connection?.id) { mutableStateOf(false) }
    var addressCopied by remember(connection?.id) { mutableStateOf(false) }
    var reconnecting by remember { mutableStateOf(false) }
    var confirmingUnpair by remember(connection?.id) { mutableStateOf<(() -> Unit)?>(null) }
    var pendingComputerRemoval by remember { mutableStateOf<Pair<Connection, () -> Unit>?>(null) }
    var pendingSwitch by remember(epoch, connections) { mutableStateOf<Connection?>(null) }
    fun switchTo(computer: Connection) {
        if (session.clientEpoch.value != epoch || computer !in session.connections.value ||
            computer.id == session.connection.value?.id) return
        haptics.play(TactileAction.SWITCH_COMPUTER)
        session.switchComputer(computer.id)
    }
    pendingSwitch?.let { computer ->
        DiscardEditsDialog(onCancel = { pendingSwitch = null }, onDiscard = {
            pendingSwitch = null
            switchTo(computer)
        })
    }
    var choosingActivity by remember { mutableStateOf(false) }
    var editingQuickReplies by remember { mutableStateOf(false) }

    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 10.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            HeaderBackButton(onBack)
            Text(stringResource(R.string.ui_settings), fontSize = CompanionType.title, fontWeight = FontWeight.SemiBold)
        }
        HorizontalDivider()

        Column(
            modifier = Modifier
                .verticalScroll(rememberScrollState())
                .padding(horizontal = CompanionSpacing.section, vertical = CompanionSpacing.row),
            verticalArrangement = Arrangement.spacedBy(CompanionSpacing.row),
        ) {
            connection?.takeIf { it.isMobileAccount }?.let { account ->
                key(account.id) {
                    SettingsSection(stringResource(R.string.usage_account)) {
                        if (accountKey != null) ConnectAIRow { showingProvider = true }
                        if (status != Session.Status.Unauthorized) {
                            AiPlansButton(session, account.id)
                        }
                        if (retainedPlan != null) AccountUsageButton(
                            session, account.id, retained = retainedPlan, entryLabel = stringResource(R.string.quota_title),
                        ) {
                            if (!accountState.planOnly && status != Session.Status.Unauthorized) {
                                key(account.id, account.serverEnvironmentId, account.localPairingId, epoch) {
                                    EngineQuotaButton(session, account.id, mobile = true, state = accountState)
                                }
                            }
                        }
                        if (!accountState.planOnly) companyEntry?.invoke()
                        MobileSecurityButton(account)
                    }
                }
            }

            SettingsSection(null) {
                if (!mobileAccount && accountKey != null) ConnectAIRow { showingProvider = true }
                connection?.takeIf { it.canAdministerComputer && status != Session.Status.Unauthorized }?.let { current ->
                    key(current.id, current.serverEnvironmentId, current.localPairingId, epoch) {
                        EngineQuotaButton(session, current.id, mobile = false, state = accountState)
                    }
                }
                val context = LocalContext.current
                val origin = mobileChatOrigin()?.toString()?.trimEnd('/')
                InviteFriendsButton(session, connection?.takeIf {
                    origin != null && it.serverEnvironmentId == "startupbot-mobile:" + origin
                }?.id)
                SettingsButton(stringResource(R.string.ui_language)) {
                    openLanguageSettings(context)
                }
            }

            val bound = connection?.takeUnless { it.isMobileAccount }
            SettingsSection(if (bound != null) stringResource(R.string.ui_computer) else null) {
                if (bound != null) {
                    val address = SettingsPolicy.addressText(bound)
                    SettingsRow(stringResource(R.string.ui_name), bound.name)
                    AddressRow(
                        address = address,
                        expanded = showingFullAddress,
                        copied = addressCopied,
                        onToggle = { showingFullAddress = !showingFullAddress },
                        onCopy = {
                            scope.launch {
                                clipboard.setClipEntry(
                                    ClipEntry(ClipData.newPlainText(ADDRESS_CLIP_LABEL, address)),
                                )
                                addressCopied = true
                                delay(COPIED_LABEL_MILLIS)
                                addressCopied = false
                            }
                        },
                    )
                    SettingsButton(stringResource(R.string.ui_edit_address)) {
                        addressText = address
                        addressError = null
                        editingAddress = true
                    }
                } else if (onConnect != null) {
                    SettingsButton(stringResource(R.string.ui_connect_a_computer), onClick = onConnect)
                } else if (mobileAccount && accountKey != null) {
                    SettingsButton(stringResource(R.string.ui_connect_a_computer)) {
                        if (session.connection.value?.id == accountKey && session.clientEpoch.value == epoch &&
                            session.status.value != Session.Status.Unauthorized) session.beginPairing()
                    }
                }
                SettingsRow(stringResource(R.string.ui_connection), SettingsPolicy.statusText(resources, status))
                if (bound != null) {
                    SettingsButton(stringResource(R.string.ui_connect_another_computer)) {
                        haptics.play(TactileAction.CONNECT_ANOTHER_COMPUTER)
                        session.beginPairing()
                    }
                }
            }

            SavedWorkspaceChoices(connections, connection?.id, labels = placeLabels, onChoose = { computer ->
                if (hasHomeDraft()) pendingSwitch = computer else switchTo(computer)
            }, onRemove = { computer ->
                pendingComputerRemoval = computer to session.prepareRemoval(computer.id, signOut = false)
            })

            if (connection != null) {
                SettingsSection(stringResource(R.string.ui_troubleshooting)) {
                    if (status != Session.Status.Live) Footnote(troubleshootingText(resources, status))
                    SettingsButton(
                        text = stringResource(R.string.ui_try_reconnecting),
                        enabled = !reconnecting,
                        trailing = {
                            if (reconnecting) {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(16.dp),
                                    strokeWidth = 2.dp,
                                )
                            }
                        },
                    ) {
                        scope.launch {
                            reconnecting = true
                            session.refresh()
                            reconnecting = false
                        }
                    }
                }
            }

            SettingsSection(stringResource(R.string.ui_background_connection)) {
                val alwaysOnEnabled by environment.alwaysOnEnabled.collectAsState()
                SettingsRow(
                    stringResource(R.string.ui_status),
                    stringResource(if (alwaysOnEnabled) R.string.settings_always_on else R.string.settings_only_open),
                )
                SettingsButton(
                    text = if (alwaysOnEnabled) stringResource(R.string.ui_turn_off) else stringResource(R.string.ui_turn_on),
                    onClick = environment.onToggleAlwaysOn,
                )
            }

            if (LocalReading.current != null) {
                SettingsSection(stringResource(R.string.reading_title)) { ReadingSettings() }
            }

            SettingsSection(stringResource(R.string.ui_chat)) {
                val context = LocalContext.current
                if (inboxOrigin != null) SettingsButton(stringResource(R.string.ui_messages)) { showingInbox = true }
                MessageAlertSettings(environment.chatPreferences) {
                    com.openmausbot.companion.InboxDelivery.refresh(context)
                }
                TinyDictationPreference()
                SettingsRow(stringResource(R.string.ui_activity), activityDetail.label)
                SettingsButton(stringResource(R.string.ui_change_activity_detail)) { choosingActivity = true }
                SettingsButton(stringResource(R.string.phone_twin_title)+" · "+stringResource(R.string.workspace_resource_memory)) { showingLocalTwin = true }
                SettingsButton(stringResource(R.string.ui_quick_replies)) { editingQuickReplies = true }
                MobileChatButton(hasHomeDraft = hasHomeDraft)
                connection?.takeIf { it.isMobileAccount && !accountState.planOnly }?.let { account ->
                    key(account.id) {
                        NativeTodayButton(session, account.id)
                        ManagedAiScheduleButton(session, account.id)
                    }
                }
            }

            if (connection != null && !mobileAccount) {
                key(connection?.id) { WorkspaceResourcesButton(session) }
            }

            if (onOpenRoutines != null || (!mobileAccount && (onOpenConnectedApps != null || onOpenVoice != null))) {
                SettingsSection(stringResource(R.string.ui_workspace)) {
                    if (connection != null && !mobileAccount) {
                        SettingsButton(stringResource(R.string.ai_twin_title)) { showingTwin = true }
                    }
                    onOpenRoutines?.let { openRoutines ->
                        SettingsButton(
                            text = stringResource(R.string.ui_threads_routines),
                            icon = R.drawable.ic_schedule,
                            onClick = openRoutines,
                        )
                    }
                    if (mayReadWorkspaceInventory(connection)) {
                        SettingsButton(stringResource(R.string.workspace_inventory_title)) { showingWorkspaceInventory = true }
                    }
                    if (mayReadAppsDashboard(connection)) {
                        SettingsButton(stringResource(R.string.apps_dashboard_title)) { showingAppsDashboard = true }
                    }
                    if (!mobileAccount) {
                        if (connection?.canReadProviderDiagnostics == true) {
                            SettingsButton(stringResource(R.string.provider_diagnostics_title)) { showingDiagnostics = true }
                        }
                        onOpenConnectedApps?.let { openConnectedApps ->
                            SettingsButton(
                                text = stringResource(R.string.ui_connected_apps),
                                onClick = openConnectedApps,
                            )
                        }
                        onOpenVoice?.let { openVoice ->
                            SettingsButton(
                                text = stringResource(R.string.ui_voice),
                                icon = R.drawable.ic_phone,
                                onClick = openVoice,
                            )
                        }
                    }
                }
            }

            if (connection != null) {
                SettingsSection(null) {
                    SettingsButton(
                        text = stringResource(when {
                            mobileAccount -> R.string.mobile_sign_out
                            connections.size > 1 -> R.string.ui_remove_this_computer
                            else -> R.string.ui_unpair_this_phone
                        }),
                        destructive = true,
                    ) { confirmingUnpair = session.prepareRemoval(connection?.id, signOut = true) }
                }
            }

            SettingsSection(null) {
                var privacyOpen by rememberSaveable { mutableStateOf(false) }
                SettingsButton(stringResource(R.string.startupbot_privacy_title)) { privacyOpen = true }
                if (privacyOpen) PrivacyDialog { privacyOpen = false }
                if (mobileAccount) connection?.id?.let { PersonalUpdates(session, it, settings = true) }
            }

            SettingsSection(null) {
                val context = LocalContext.current
                val edition = stringResource(R.string.startupbot_privacy_edition)
                val privacy = "https://startupbot.ai/$edition/privacy/#delete-account"
                var showAddress by remember(privacy) { mutableStateOf(false) }
                SettingsButton(stringResource(R.string.startupbot_privacy_delete)) {
                    showAddress = try {
                        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(privacy)))
                        false
                    } catch (_: ActivityNotFoundException) {
                        true
                    } catch (_: SecurityException) {
                        true
                    }
                }
                if (showAddress) SelectionContainer { Text(privacy) }
            }

            connection?.takeIf { it.isMobileAccount && !accountState.planOnly }?.let { account ->
                key(account.id) {
                    SettingsSection(null) { EraseMobileHistoryButton(session) }
                }
            }
        }
    }

    if (editingAddress && !mobileAccount && connection != null) {
        AlertDialog(
            onDismissRequest = { editingAddress = false },
            title = { Text(stringResource(R.string.ui_edit_address)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(stringResource(R.string.ui_settingspolicy_edit_address_message), fontSize = CompanionType.content)
                    OutlinedTextField(
                        value = addressText,
                        onValueChange = {
                            addressText = it
                            addressError = null
                        },
                        placeholder = { Text("https://mac.example or 192.168.1.42:8810") },
                        singleLine = true,
                        isError = addressError != null,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    addressError?.let {
                        Text(it, fontSize = CompanionType.detail, color = MaterialTheme.colorScheme.error)
                    }
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        if (session.updateAddress(addressText)) {
                            editingAddress = false
                        } else {
                            addressError = AddressEdit.INVALID
                        }
                    },
                ) { Text(stringResource(R.string.ui_save)) }
            },
            dismissButton = {
                TextButton(onClick = { editingAddress = false }) { Text(stringResource(R.string.ui_cancel)) }
            },
        )
    }

    confirmingUnpair?.let { remove ->
        AlertDialog(
            onDismissRequest = { confirmingUnpair = null },
            title = {
                Text(when {
                    mobileAccount -> stringResource(R.string.mobile_sign_out)
                    connections.size > 1 -> stringResource(R.string.ui_remove_163, connection?.let { placeLabels[it.id] ?: it.name }.orEmpty())
                    else -> stringResource(R.string.ui_settingspolicy_unpair_confirm_title)
                })
            },
            text = {
                Text(
                    if (mobileAccount) {
                        stringResource(R.string.mobile_logout_confirmation)
                    } else if (connections.size > 1) {
                        stringResource(R.string.ui_this_removes_the_saved_connection_from_this_phone_only_another_s)
                    } else {
                        stringResource(R.string.ui_settingspolicy_unpair_confirm_message)
                    },
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmingUnpair = null
                        remove()
                    },
                ) {
                    Text(
                        text = stringResource(when {
                            mobileAccount -> R.string.mobile_sign_out
                            connections.size > 1 -> R.string.ui_remove_165
                            else -> R.string.ui_unpair
                        }),
                        color = MaterialTheme.colorScheme.error,
                    )
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmingUnpair = null }) { Text(stringResource(R.string.ui_cancel)) }
            },
        )
    }

    pendingComputerRemoval?.let { (computer, remove) ->
        AlertDialog(
            onDismissRequest = { pendingComputerRemoval = null },
            title = { Text(stringResource(R.string.ui_remove_163, placeLabels[computer.id] ?: computer.name)) },
            text = {
                val message = if (computer.isMobileAccount) R.string.mobile_logout_confirmation
                    else R.string.ui_this_removes_the_saved_connection_from_this_phone_only
                Text(stringResource(message))
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        pendingComputerRemoval = null
                        remove()
                    },
                ) { Text(stringResource(R.string.ui_remove_165), color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(onClick = { pendingComputerRemoval = null }) { Text(stringResource(R.string.ui_cancel)) }
            },
        )
    }

    if (choosingActivity) {
        AlertDialog(
            onDismissRequest = { choosingActivity = false },
            title = { Text(stringResource(R.string.ui_activity_detail)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    ActivityDetail.entries.forEach { detail ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = MIN_TOUCH_TARGET)
                                .selectable(
                                    selected = detail == activityDetail,
                                    role = Role.RadioButton,
                                    onClick = {
                                        environment.chatPreferences.setActivityDetail(detail)
                                        choosingActivity = false
                                    },
                                )
                                .padding(vertical = 6.dp),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            RadioButton(selected = detail == activityDetail, onClick = null)
                            Column(modifier = Modifier.weight(1f)) {
                                Text(detail.label, textAlign = TextAlign.Start)
                                Text(detail.caption, fontSize = CompanionType.detail, color = secondaryTint)
                            }
                        }
                    }
                }
            },
            confirmButton = {},
            dismissButton = { TextButton(onClick = { choosingActivity = false }) { Text(stringResource(R.string.ui_cancel)) } },
        )
    }

    if (editingQuickReplies) {
        QuickRepliesEditor(
            preferences = environment.chatPreferences,
            onDismiss = { editingQuickReplies = false },
        )
    }
}

@Composable
internal fun workspaceLabels(connections: List<Connection>): Map<String, String> {
    val computer = stringResource(R.string.ui_computer)
    val account = stringResource(R.string.usage_account)
    return remember(connections, computer, account) {
        buildMap {
            connections.groupBy { it.name.trim().lowercase() }.values.forEach { sameName ->
                if (sameName.size > 1) sameName.sortedBy { it.id }.forEachIndexed { index, item ->
                    val kind = if (item.isMobileAccount) account else computer
                    put(item.id, "$kind #${index + 1} · ${item.name}")
                }
            }
        }
    }
}

@Composable
internal fun SavedWorkspaceChoices(
    connections: List<Connection>,
    activeId: String?,
    confirmSeparately: Boolean = false,
    labels: Map<String, String> = workspaceLabels(connections),
    onRemove: ((Connection) -> Unit)? = null,
    onChoose: (Connection) -> Unit,
) {
    val alternatives = connections.filter { it.id != activeId }
    alternatives.groupBy { it.isMobileAccount }.forEach { (account, entries) ->
        SettingsSection(stringResource(if (account) R.string.usage_account else R.string.ui_other_computers)) {
            entries.forEach { computer ->
                val name = labels[computer.id] ?: computer.name
                val label = if (confirmSeparately) name else stringResource(R.string.ui_use, name)
                SettingsButton(label) { onChoose(computer) }
                if (onRemove != null) {
                    SettingsButton(stringResource(R.string.ui_remove, name), destructive = true) {
                        onRemove(computer)
                    }
                }
            }
        }
    }
}

@Composable
private fun SettingsSection(title: String?, content: @Composable () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(CompanionSpacing.tight)) {
        title?.let {
            Text(
                text = it.uppercase(),
                fontSize = CompanionType.detail,
                fontWeight = FontWeight.SemiBold,
                color = secondaryTint,
            )
        }
        HorizontalDivider()
        content()
    }
}

@Composable
private fun SettingsRow(label: String, value: String) {
    Row(modifier = Modifier.fillMaxWidth()) {
        Text(label, fontSize = CompanionType.content, color = secondaryTint)
        Text(
            text = value,
            fontSize = CompanionType.content,
            textAlign = TextAlign.End,
            modifier = Modifier
                .weight(1f)
                .padding(start = 12.dp),
        )
    }
}

@Composable
private fun AddressRow(
    address: String,
    expanded: Boolean,
    copied: Boolean,
    onToggle: () -> Unit,
    onCopy: () -> Unit,
) {
    Column(modifier = Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(stringResource(R.string.ui_address), fontSize = CompanionType.content, color = secondaryTint)
        if (expanded) {
            SelectionContainer {
                Text(
                    text = address,
                    fontSize = CompanionType.detail,
                    fontFamily = FontFamily.Monospace,
                    color = secondaryTint,
                )
            }
        } else {
            Text(
                text = shortenedAddress(address),
                fontSize = CompanionType.detail,
                fontFamily = FontFamily.Monospace,
                color = secondaryTint,
                maxLines = 1,
                overflow = TextOverflow.MiddleEllipsis,
            )
        }
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            TextButton(onClick = onToggle) {
                Text(if (expanded) stringResource(R.string.ui_hide_full_address) else stringResource(R.string.ui_show_full_address))
            }
            androidx.compose.material3.IconButton(onClick = onCopy) {
                CompactGlyph(if (copied) R.string.ui_copied else R.string.ui_copy)
            }
        }
    }
}

@Composable
internal fun SettingsButton(
    text: String,
    enabled: Boolean = true,
    destructive: Boolean = false,
    icon: Int? = null,
    trailing: (@Composable () -> Unit)? = null,
    onClick: () -> Unit,
) {
    val tint = if (destructive) {
        MaterialTheme.colorScheme.error
    } else {
        MaterialTheme.colorScheme.primary
    }
    TextButton(
        onClick = onClick,
        enabled = enabled,
        modifier = Modifier.fillMaxWidth().heightIn(min = MIN_TOUCH_TARGET),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(CompanionSpacing.row),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            icon?.let {
                Icon(
                    painter = painterResource(it),
                    contentDescription = null,
                    tint = tint,
                    modifier = Modifier.size(20.dp),
                )
            }
            Text(
                text = text,
                modifier = Modifier.weight(1f),
                textAlign = TextAlign.Start,
                color = tint,
            )
            trailing?.invoke()
        }
    }
}

@Composable
private fun Footnote(text: String) {
    Text(text = text, fontSize = CompanionType.detail, color = secondaryTint)
}

private const val ADDRESS_CLIP_LABEL = "StartupBot computer address"

private const val COPIED_LABEL_MILLIS = 2_000L

internal fun troubleshootingText(resources: Resources, status: Session.Status): String = when (status) {
    Session.Status.Live -> resources.getString(R.string.settings_connected)
    Session.Status.Connecting -> resources.getString(R.string.settings_connecting)
    Session.Status.Unauthorized -> resources.getString(R.string.settings_removed)
    Session.Status.Unpaired -> resources.getString(R.string.settings_unpaired)
    is Session.Status.Offline -> status.message
}

internal fun shortenedAddress(address: String): String {
    if (address.length <= 14) return address
    val leading = minOf(20, maxOf(8, address.length - 8))
    return address.take(leading) + "…" + address.takeLast(6)
}


@Composable
private fun TinyDictationPreference() {
    val context = LocalContext.current
    var enabled by remember(context) { mutableStateOf(TinySpeechEngine.enabled(context)) }
    Row(
        Modifier.fillMaxWidth().heightIn(min = MIN_TOUCH_TARGET).toggleable(enabled, role = Role.Switch) { value ->
            TinySpeechEngine.preferences(context).edit().putBoolean("tinyasr", value).apply()
            enabled = value
        },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text("TinyASR", modifier = Modifier.weight(1f))
        androidx.compose.material3.Switch(checked = enabled, onCheckedChange = null)
    }
    if (enabled) TinyLanguagePicker()
}

@Composable
private fun TinyLanguagePicker() {
    val context = LocalContext.current
    val prefs = remember(context) { TinySpeechEngine.preferences(context) }
    var selected by remember(prefs) { mutableStateOf(prefs.getString(TinySpeechEngine.LANGUAGE, "").orEmpty()) }
    var languages by remember(context) { mutableStateOf(emptyMap<String, String>()) }
    var expanded by rememberSaveable { mutableStateOf(false) }
    androidx.compose.runtime.LaunchedEffect(context) {
        languages = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
            runCatching { TinySpeechEngine.languages(context) }.getOrDefault(emptyMap())
        }
    }
    if (languages.isEmpty()) return
    val system = stringResource(R.string.appearance_system)
    val title = "TinyASR · " + stringResource(R.string.ui_language)
    SettingsButton(title, trailing = { Text(languages[selected] ?: system) }) { expanded = true }
    if (expanded) {
        AlertDialog(
            onDismissRequest = { expanded = false },
            title = { Text(title) },
            text = {
                val choices = listOf("" to system) + languages.toList()
                androidx.compose.foundation.lazy.LazyColumn(Modifier.heightIn(max = 420.dp)) {
                    items(choices.size, key = { choices[it].first }) { index ->
                        val (code, name) = choices[index]
                        val current = selected == code
                        Row(
                            Modifier.fillMaxWidth().heightIn(min = MIN_TOUCH_TARGET)
                                .selectable(current, role = Role.RadioButton) {
                                    prefs.edit().putString(TinySpeechEngine.LANGUAGE, code).apply()
                                    selected = code
                                    expanded = false
                                },
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            RadioButton(selected = current, onClick = null)
                            Text(name, Modifier.padding(start = 12.dp))
                        }
                    }
                }
            },
            confirmButton = {
                androidx.compose.material3.IconButton(onClick = { expanded = false }) { CompactGlyph(R.string.ui_ken_status_close) }
            },
        )
    }
}

@Composable
private fun DraftPromptPreference(session: Session, id: String) {
    val epoch by session.clientEpoch.collectAsState()
    val coroutine = rememberCoroutineScope()
    var setting by remember(id, epoch) { mutableStateOf<CompanionClient.MobileHistoryScope?>(null) }
    var busy by remember(id, epoch) { mutableStateOf(false) }
    var failed by remember(id, epoch) { mutableStateOf(false) }
    androidx.compose.runtime.LaunchedEffect(id, epoch) {
        setting = session.mobileAccountRequest(id) { it.mobileHistoryScope() }
    }
    val scope = setting ?: return
    val enabled = scope.draftPrompts ?: return
    Row(
        Modifier.fillMaxWidth().heightIn(min = MIN_TOUCH_TARGET).toggleable(enabled, enabled = !busy, role = Role.Switch) { value ->
            if (session.clientEpoch.value != epoch || busy) return@toggleable
            busy = true
            coroutine.launch {
                if (session.clientEpoch.value != epoch) return@launch
                val saved = session.mobileAccountRequest(id) { it.setDraftPrompts(scope, value) }
                failed = saved?.account != scope.account || saved.draftPrompts != value
                if (!failed) setting = saved
                busy = false
            }
        },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(stringResource(R.string.mobile_allow_drafts), modifier = Modifier.weight(1f))
        androidx.compose.material3.Switch(checked = enabled, onCheckedChange = null, enabled = !busy)
    }
    if (failed) Text(stringResource(R.string.ui_something_went_wrong), color = MaterialTheme.colorScheme.error)
}

@Composable
private fun EraseMobileHistoryButton(session: Session) {
    val scope = rememberCoroutineScope()
    val language = androidx.compose.ui.platform.LocalConfiguration.current.locales[0].toLanguageTag()
    var busy by remember { mutableStateOf(false) }
    var erase by remember { mutableStateOf<(suspend () -> Unit)?>(null) }
    SettingsButton(stringResource(R.string.mobile_erase_history), enabled = !busy) {
        busy = true
        scope.launch {
            try { erase = session.prepareMobileHistoryErasure(language) } finally { busy = false }
        }
    }
    erase?.let { confirmed ->
        AlertDialog(
            onDismissRequest = { erase = null },
            title = { Text(stringResource(R.string.mobile_erase_history)) },
            text = { Text(stringResource(R.string.mobile_erase_history_confirm)) },
            dismissButton = { TextButton(onClick = { erase = null }) { Text(stringResource(R.string.ui_cancel)) } },
            confirmButton = {
                TextButton(onClick = {
                    erase = null
                    busy = true
                    scope.launch { try { confirmed() } finally { busy = false } }
                }) { Text(stringResource(R.string.mobile_erase_history), color = MaterialTheme.colorScheme.error) }
            },
        )
    }
}
