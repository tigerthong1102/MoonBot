package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.activity.compose.LocalActivity
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import com.openmausbot.companion.R
import com.openmausbot.companion.core.CompanionClient
import com.openmausbot.companion.core.PlanModels
import com.openmausbot.companion.core.MobilePlusCheck
import com.openmausbot.companion.core.PlanNotice
import com.openmausbot.companion.core.committedPercent
import com.openmausbot.companion.core.notice
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.UsageSection
import java.math.BigDecimal
import java.text.DateFormat
import java.text.NumberFormat
import java.util.Date
import java.util.Locale
import java.util.UUID
import kotlinx.coroutines.launch
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive

internal fun usageAmount(micros: Long, locale: Locale): String {
    val format = NumberFormat.getNumberInstance(locale).apply { maximumFractionDigits = 6 }
    return "USD " + format.format(BigDecimal.valueOf(micros, 6))
}

private fun CompanionClient.MobileHistoryScope.sameHistory(other: CompanionClient.MobileHistoryScope) =
    historyGeneration >= 0 && account == other.account && historyGeneration == other.historyGeneration

internal class PlanSubmission(val model: String, val text: String, val chat: Boolean, val id: UUID = UUID.randomUUID())

internal class PlanConversation(private val owner: CompanionClient.MobileHistoryScope, val period: String) {
    val team = PlanTeamDraft()
    val model = mutableStateOf("")
    var removed by mutableStateOf(false)
    var automaticSelection by mutableStateOf(true)
    val text = mutableStateOf("")
    val reply = mutableStateOf("")
    val prior = mutableStateOf<CompanionClient.PlanTurn?>(null)

    var pending by mutableStateOf<PlanSubmission?>(null)

    val needsDiscardConfirmation: Boolean
        get() = pending != null || team.job.value?.needsResume == true || text.value.isNotBlank() ||
            team.amendment.value.isNotBlank()

    fun unchangedSinceSelection(): () -> Boolean {
        val submission = pending
        val message = text.value
        val job = team.job.value
        val amendment = team.amendment.value
        return { pending === submission && text.value == message && team.job.value === job && team.amendment.value == amendment }
    }

    fun submission(model: String, text: String, chat: Boolean): PlanSubmission =
        pending?.takeIf { it.model == model && it.text == text && it.chat == chat } ?: PlanSubmission(model, text, chat)

    fun matches(identity: CompanionClient.MobileHistoryScope) = owner.sameHistory(identity)
}

private class PlanDraftOwner : ViewModel() {
    class Entry(val session: Session, val connectionId: String, val epoch: Long, val revoked: Boolean) {
        val chat = mutableStateOf<PlanConversation?>(null)
    }

    private val entries = mutableMapOf<String, Entry>()

    fun open(slot: String, session: Session, connectionId: String, epoch: Long, revoked: Boolean): Entry {
        return entries[slot]?.takeIf {
            it.session === session && it.connectionId == connectionId && it.epoch == epoch && it.revoked == revoked
        } ?: Entry(session, connectionId, epoch, revoked).also { entries[slot] = it }
    }

    fun close(slot: String, entry: Entry) {
        if (entries[slot] === entry) entries.remove(slot)
    }
}

@Composable
internal fun rememberPlanDraft(session: Session, connectionId: String): MutableState<PlanConversation?> {
    val epoch by session.clientEpoch.collectAsState()
    val status by session.status.collectAsState()
    val revoked = status == Session.Status.Unauthorized
    val slot = rememberSaveable { UUID.randomUUID().toString() }
    val activity = LocalActivity.current
    val holder: PlanDraftOwner = viewModel { PlanDraftOwner() }
    val entry = remember(holder, slot, session, connectionId, epoch, revoked) {
        holder.open(slot, session, connectionId, epoch, revoked)
    }
    DisposableEffect(activity, entry) {
        onDispose { if (activity?.isChangingConfigurations != true) holder.close(slot, entry) }
    }
    return entry.chat
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AccountUsageButton(
    session: Session,
    connectionId: String,
    label: String = stringResource(R.string.usage_title),
    retained: MutableState<PlanConversation?> = rememberPlanDraft(session, connectionId),
    fromChat: Boolean = false,
    entryLabel: String = label,
    apiQuota: (@Composable () -> Unit)? = null,
) {
    val epoch by session.clientEpoch.collectAsState()
    val status by session.status.collectAsState()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val revoked = status == Session.Status.Unauthorized
    var open by remember(session, connectionId, epoch, revoked) { mutableStateOf(false) }
    fun dismiss() {
        open = false
        if (!fromChat) return
        val chat = retained.value ?: return
        if (!chat.needsDiscardConfirmation) retained.value = null
    }
    SettingsButton(entryLabel) { open = true }
    if (!open) return
    val greeting = session.workspaceLiveEpoch.collectAsState().value
    DisposableEffect(lifecycle, epoch, connectionId) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_PAUSE) open = false
        }
        lifecycle.addObserver(observer)
        if (lifecycle.currentState != Lifecycle.State.RESUMED) open = false
        onDispose { lifecycle.removeObserver(observer) }
    }
    ModalBottomSheet(onDismissRequest = ::dismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            DismissibleSheetTitle(label, ::dismiss)
            if (revoked) Text(stringResource(R.string.usage_failed))
            else key(session, connectionId, epoch, greeting) {
                UsageSnapshot(session, connectionId, lifecycle, retained, fromChat, apiQuota) {
                    open && session.clientEpoch.value == epoch && session.workspaceLiveEpoch.value == greeting &&
                        session.status.value != Session.Status.Unauthorized
                }
            }
        }
    }
}

private suspend fun Session.verifiedUsage(connectionId: String) =
    mobileUsageRequest(connectionId) { client ->
        val owner = client.mobileHistoryScope()
        val snapshot = client.accountUsage(owner.account)
        val verified = snapshot.commercial == null || owner.sameHistory(client.mobileHistoryScope())
        owner to snapshot.takeIf { verified }
    }

@Composable
internal fun rememberHomePlan(session: Session, connectionId: String): String? {
    val phase by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    val status by session.status.collectAsState()
    val greeting by session.workspaceLiveEpoch.collectAsState()
    val epoch by session.clientEpoch.collectAsState()
    val active = phase == Lifecycle.State.RESUMED && status == Session.Status.Live
    val scope = session.accountWorkspaceScope?.takeIf { it.connectionId == connectionId && active } ?: return null
    var name by remember(session, scope, epoch, greeting) { mutableStateOf<String?>(null) }
    LaunchedEffect(session, scope, epoch, greeting) {
        val plan = try {
            session.verifiedUsage(connectionId)?.second?.commercial
        } catch (error: CancellationException) {
            currentCoroutineContext().ensureActive()
            null
        }
        currentCoroutineContext().ensureActive()
        if (session.accountWorkspaceScope == scope) name = plan?.takeIf { it.active }?.name
    }
    return name
}

@Composable
private fun UsageSnapshot(
    session: Session, connectionId: String, lifecycle: Lifecycle,
    retained: MutableState<PlanConversation?>, fromChat: Boolean,
    apiQuota: (@Composable () -> Unit)?, isOpen: () -> Boolean,
) {
    var refresh by remember { mutableIntStateOf(0) }
    var usage by remember { mutableStateOf<CompanionClient.AccountUsage?>(null) }
    var loaded by remember { mutableIntStateOf(0) }
    var loading by remember(refresh) { mutableStateOf(true) }
    LaunchedEffect(refresh, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (isActive && isOpen()) {
                val result = try {
                    session.verifiedUsage(connectionId)
                } catch (error: CancellationException) {
                    currentCoroutineContext().ensureActive()
                    null
                }
                currentCoroutineContext().ensureActive()
                if (!isOpen()) break
                usage = result?.second
                if (fromChat && result != null) {
                    val (owner, snapshot) = result
                    retained.value = snapshot?.commercial?.let { plan ->
                        retained.value?.takeIf { it.matches(owner) && it.period == plan.period }
                            ?: PlanConversation(owner, plan.period)
                    }
                    loaded = refresh
                }
                loading = false
                delay(if ((usage?.commercial?.pending ?: 0L) > 0L) 10_000L else 60_000L)
            }
        }
    }
    val locale = LocalConfiguration.current.locales[0]
    val account by session.state.collectAsState()
    val plus = if (fromChat) null else key(if (account.planOnly) refresh else 0) {
        rememberMobilePlus(session, connectionId, refresh)
    }
    when (plus) {
        is MobilePlusCheck.Active -> PlusBalance(plus.plan)
        MobilePlusCheck.Unavailable -> {
            Text(PlanModels.TOP, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium)
            Text(stringResource(R.string.usage_missing))
        }
        null, MobilePlusCheck.Inactive -> Unit
    }
    val current = usage
    if (current != null) {
        if (fromChat) {
            val chat = retained.value
            val plan = current.commercial
            if (plan != null && chat != null) {
                key(chat) {
                    PlanDraft(session, connectionId, plan, locale, chat, loaded, onOwnerChanged = {
                        usage = null
                        retained.value = null
                    }) {
                        isOpen() && usage != null && retained.value === chat
                    }
                }
            } else Text(stringResource(R.string.usage_failed))
        } else {
            if (account.planOnly && current.commercial == null &&
                current.breakdown?.isEmpty() == true && current.openaiPending.isEmpty()) {
                when (plus) {
                    null -> Text(stringResource(if (session.accountWorkspaceScope?.connectionId == connectionId)
                        R.string.usage_loading else R.string.usage_missing))
                    MobilePlusCheck.Inactive -> Text(stringResource(if (loading) R.string.usage_loading else R.string.billing_inactive))
                    else -> Unit
                }
            }
            current.commercial?.let { plan ->
                PlanBalance(plan, locale)
                PlanBreakdown(plan, locale)
            }
            if (!account.planOnly && (current.commercial == null || current.available != 0L || current.expires != null)) {
                val separatePlan = current.commercial != null || plus is MobilePlusCheck.Active || plus == MobilePlusCheck.Unavailable
                Text(if (separatePlan) "StartupBot · Pilot" else "StartupBot", Modifier.semantics { heading() })
                UsageValue(R.string.usage_available, usageAmount(current.available, locale))
                current.expires?.let {
                    val format = DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.LONG, locale)
                    UsageValue(R.string.usage_expiry, format.format(Date(it)))
                }
            }
            AccountModelUsage(current, locale)
            if (!account.planOnly) {
                Text("OpenRouter · " + stringResource(R.string.usage_byok), Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium)
                if (current.breakdown?.none { it.source == "openrouter" } != false) {
                    UsageValue(R.string.usage_settled, usageAmount(current.settled, locale))
                }
                UsageValue(R.string.usage_pending, usageAmount(current.pending, locale))
                UsageValue(R.string.usage_prior, current.pendingBeforeToday?.let { usageAmount(it, locale) }
                    ?: stringResource(R.string.usage_missing))
            }
        }
    } else Text(stringResource(if (loading) R.string.usage_loading else R.string.usage_failed))
    // Quota and balance can fail independently. One refresh restarts both reads.
    if (!fromChat && apiQuota != null) key(refresh) { apiQuota() }
    TextButton(onClick = { refresh++ }, enabled = !loading) { Text(stringResource(R.string.usage_refresh)) }
}

@Composable
private fun UsageValue(label: Int, value: String) {
    Column(Modifier.semantics(mergeDescendants = true) {}) {
        Text(stringResource(label))
        Text(value, style = MaterialTheme.typography.titleMedium)
    }
}

@Composable
internal fun AccountModelUsage(usage: CompanionClient.AccountUsage, locale: Locale) {
    val sections = usage.breakdown
    if (sections == null) {
        UsageValue(R.string.usage_detail_models, stringResource(R.string.usage_missing))
        return
    }
    for (section in sections) {
        val name = when (section.source) {
            "wallet" -> "StartupBot"
            "plan" -> usage.commercial?.name ?: "StartupBot"
            "openrouter" -> "OpenRouter"
            else -> "OpenAI"
        }
        val period = when (section.source) {
            "plan" -> R.string.usage_detail_period
            "wallet" -> R.string.usage_detail_lifetime
            else -> R.string.usage_detail_today
        }
        Text(name + " · " + stringResource(period), Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium)
        ModelMetrics(section.total, locale)
        if (section.models.isNotEmpty()) {
            var expanded by remember(section.source, usage.commercial?.period) { mutableStateOf(false) }
            TextButton(onClick = { expanded = !expanded }) { Text(stringResource(R.string.usage_detail_models)) }
            if (expanded) section.models.forEach { row ->
                HorizontalDivider()
                Text(row.model ?: "—", style = MaterialTheme.typography.titleSmall)
                ModelMetrics(row, locale)
            }
        }
    }
    if (usage.openaiPending.isNotEmpty()) {
        Text("OpenAI · " + stringResource(R.string.usage_detail_lifetime), Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium)
        for (row in usage.openaiPending) {
            Text(row.model, style = MaterialTheme.typography.titleSmall)
            UsageValue(R.string.usage_pending, usageAmount(row.reserved, locale))
            ModelTokens(row.tokens, row.input, row.output, locale)
        }
    }
}

@Composable
private fun ModelMetrics(row: UsageSection.Metrics, locale: Locale) {
    UsageValue(R.string.usage_settled, usageAmount(row.cost, locale))
    ModelTokens(row.tokens, row.input, row.output, locale)
}

@Composable
private fun ModelTokens(tokens: Long?, input: Long?, output: Long?, locale: Locale) {
    val numbers = remember(locale) { NumberFormat.getIntegerInstance(locale) }
    fun count(value: Long?) = value?.let { numbers.format(it) } ?: "—"
    UsageValue(R.string.usage_detail_tokens, count(tokens))
    UsageValue(R.string.usage_detail_input, count(input))
    UsageValue(R.string.usage_detail_output, count(output))
}

@Composable
private fun PlanBalance(current: CompanionClient.PlanUsage, locale: Locale) {
    Text(current.name + " · " + usageAmount(current.remaining, locale) + " / " + usageAmount(current.allowance, locale), Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium)
    UsageValue(R.string.usage_available, usageAmount(current.availableNow, locale))
    UsageValue(R.string.usage_pending, usageAmount(current.pending, locale))
}

@Composable
private fun PlanBreakdown(current: CompanionClient.PlanUsage, locale: Locale) {
    UsageValue(R.string.usage_committed, NumberFormat.getPercentInstance(locale).format(current.committedPercent / 100.0))
    when (current.notice) {
        PlanNotice.CUSTOM -> {
            val at = requireNotNull(current.noticeAt)
            UsageValue(R.string.usage_alert, NumberFormat.getPercentInstance(locale).format(at / 100.0))
        }
        PlanNotice.HALF -> Text(stringResource(R.string.usage_half))
        PlanNotice.LOW -> Text(stringResource(R.string.usage_low))
        PlanNotice.CRITICAL -> Text(stringResource(R.string.usage_critical))
        PlanNotice.FULL -> Text(stringResource(R.string.usage_full))
        null -> Unit
    }
    for (window in current.windows) {
        Column(Modifier.semantics(mergeDescendants = true) {}) {
            Text(stringResource(R.string.usage_window, window.hours, usageAmount(window.remaining, locale), usageAmount(window.limit, locale)))
            window.nextAt?.let {
                val format = DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT, locale)
                Text(stringResource(R.string.usage_recovery, format.format(Date(it))))
            }
        }
    }
}

@Composable
internal fun PlanModelPicker(
    models: List<String>, model: String, enabled: Boolean, clearable: Boolean, onSelect: (String) -> Unit,
) {
    val choices = remember(models) { models.distinct().map { ModelChoice(it, PlanModels.label(it)) } }
    SearchableModelPicker(
        choices = choices,
        available = remember(models) { models.toSet() },
        manualModelCount = remember(models) { PlanModels.manualCount(models) },
        selected = model.takeIf { it in models }.orEmpty(),
        enabled = enabled,
        groups = { query ->
            PlanModels.matching(models, query).mapValues { (_, rows) ->
                rows.map { ModelChoice(it, PlanModels.label(it)) }
            }
        },
        details = { id ->
            if (id == PlanModels.AUTO) ModelDisplayGuide(PlanModels.ATTRIBUTION, emptyList()) else null
        },
        leading = { id ->
            if (id == PlanModels.AUTO) Icon(
                painterResource(R.drawable.ic_smart_auto), contentDescription = null,
                modifier = Modifier.padding(end = 8.dp), tint = MaterialTheme.colorScheme.primary,
            )
        },
        clearLabel = if (clearable) stringResource(R.string.team_auto) else null,
        onSelect = onSelect,
    )
}

@Composable
private fun PlanDraft(
    session: Session, connectionId: String, plan: CompanionClient.PlanUsage, locale: Locale,
    chat: PlanConversation, loaded: Int, onOwnerChanged: () -> Unit, isOpen: () -> Boolean,
) {
    fun verifyOwner(identity: CompanionClient.MobileHistoryScope): Boolean {
        if (!isOpen()) return false
        if (chat.matches(identity)) return true
        onOwnerChanged()
        return false
    }
    val scope = rememberCoroutineScope()
    var model by chat.model
    val sharing by session.mobileSharing.choice.collectAsState()
    val permission = sharing
    fun permitted() = session.mobileSharing.permitsStep(connectionId, permission)
    var prior by chat.prior
    var text by chat.text
    var sending by remember { mutableStateOf(false) }
    val teamActive = chat.team.job.value != null
    var teamBusy by remember { mutableStateOf(false) }
    var failed by remember(loaded) { mutableStateOf(false) }
    var reply by chat.reply
    var current by remember(plan, loaded) { mutableStateOf(plan) }
    fun initialModel() = PlanModels.initial(current.models, current.name)
    LaunchedEffect(current.models, current.active) {
        if (model.isNotEmpty() && model !in current.models) {
            model = ""
            chat.removed = true
        } else if (!current.active) model = ""
        else if (model.isEmpty() && chat.automaticSelection && !chat.removed && prior == null) model = initialModel()
    }
    PlanBalance(current, locale)
    if (current.active && current.availableNow > 0) {
        PlanModelPicker(current.models, model, !sending && !teamActive && !teamBusy, prior == null) {
            if (it.isEmpty() || it in current.models) {
                model = it
                chat.automaticSelection = false
                chat.removed = false
            }
        }
        if (chat.removed || model.isEmpty()) {
            Text(stringResource(if (chat.removed) R.string.phone_provider_not_listed else R.string.chat_choose_thread_model),
                style = MaterialTheme.typography.bodySmall)
        }
        OutlinedTextField(value = text, onValueChange = { text = it }, enabled = !sending && !teamActive && !teamBusy,
            label = { Text(stringResource(R.string.ui_message)) }, maxLines = 6, modifier = Modifier.fillMaxWidth())
        var privacy by remember(chat) { mutableStateOf(false) }
        if (!permitted()) TextButton(onClick = { privacy = true }, enabled = !sending && !teamBusy) {
            Text(stringResource(R.string.native_file_review_privacy))
        }
        if (privacy) PrivacyDialog(fromComposer = true, canChangeSharing = isOpen) { privacy = false }
        val ready = permitted() && model in current.models && !sending && !teamActive && !teamBusy && !failed && current.pending == 0L && text.isNotBlank()
        Button(enabled = ready && prior?.done != true && text.toByteArray().size <= 6000, onClick = {
            if (!permitted() || sending || teamActive || teamBusy || !isOpen()) return@Button
            sending = true
            val question = text
            val selected = model
            scope.launch {
                try {
                    val result = session.mobileAccountRequest(connectionId) { client ->
                        val identity = client.mobileHistoryScope()
                        currentCoroutineContext().ensureActive()
                        if (!verifyOwner(identity) || !permitted()) throw CancellationException()
                        val submission = chat.submission(selected, question, true)
                        chat.pending = submission
                        client.planChat(identity.account, current, selected, question, prior, identity.historyGeneration, submission.id)
                    }
                    currentCoroutineContext().ensureActive()
                    if (isOpen() && result != null) {
                        chat.pending = null
                        current = result.commercial
                        reply = (if (prior == null) "" else reply) + question + "\n" + result.reply + "\n\n"
                        prior = result
                        text = ""
                    } else failed = true
                } catch (error: CancellationException) {
                    currentCoroutineContext().ensureActive()
                    failed = true
                } finally { sending = false }
            }
        }) { Text(stringResource(R.string.ui_chat) + " · " + plan.name + " · ≤ " + usageAmount(50000, locale)) }
        if (prior != null) {
            TextButton(enabled = !sending && !teamActive && !teamBusy, onClick = {
                chat.pending = null
                prior = null
                text = ""
                reply = ""
                failed = false
                model = initialModel()
                chat.automaticSelection = true
                chat.removed = false
            }) {
                Text(stringResource(R.string.ui_new_thread))
            }
        } else Button(enabled = ready && text.toByteArray().size <= 12000, onClick = {
            if (!permitted() || sending || teamActive || teamBusy || !isOpen()) return@Button
            sending = true
            reply = ""
            val question = text
            val selected = model
            scope.launch {
                try {
                    val result = session.mobileAccountRequest(connectionId) { client ->
                        val identity = client.mobileHistoryScope()
                        currentCoroutineContext().ensureActive()
                        if (!verifyOwner(identity) || !permitted()) throw CancellationException()
                        val submission = chat.submission(selected, question, false)
                        chat.pending = submission
                        client.planReply(identity.account, current, selected, question, submission.id.toString(), identity.historyGeneration)
                    }
                    currentCoroutineContext().ensureActive()
                    if (isOpen() && result != null) {
                        chat.pending = null
                        current = result.commercial
                        reply = result.reply
                    } else failed = true
                } catch (error: CancellationException) {
                    currentCoroutineContext().ensureActive()
                    failed = true
                } finally { sending = false }
            }
        }) { Text(stringResource(R.string.usage_plan_draft)) }
    }
    if (sending) CircularProgressIndicator()
    if (chat.pending != null && !sending) Text(stringResource(R.string.team_uncertain))
    if (failed) Text(stringResource(R.string.usage_refresh))
    if (reply.isNotEmpty()) KenReading(reply)
    if (teamActive || current.availableNow == 0L) PlanBreakdown(current, locale)
    PlanTeamPanel(
        session, connectionId, current, locale, isOpen, model, text, ::verifyOwner,
        canLoad = prior == null && chat.pending == null && !sending && !failed,
        canStart = prior == null && chat.pending == null && !sending && !failed && current.pending == 0L,
        onUsage = { current = it },
        draft = chat.team,
        onBusy = { teamBusy = it },
        onChanged = { model = ""; text = ""; prior = null; reply = ""; failed = true },
    )
}
