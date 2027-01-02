package com.openmausbot.companion.ui

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.res.painterResource
import com.openmausbot.companion.core.PendingMessageAttachment
import com.openmausbot.companion.core.PlusAttachments
import java.util.concurrent.atomic.AtomicBoolean
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.contentDescription
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import com.openmausbot.companion.R
import com.openmausbot.companion.core.MobilePlus
import com.openmausbot.companion.core.MobilePlusCheck
import com.openmausbot.companion.core.PlusTurn
import com.openmausbot.companion.core.PlanModels
import com.openmausbot.companion.core.Session
import java.text.DateFormat
import java.text.NumberFormat
import java.util.Date
import java.util.Locale
import java.util.UUID
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

private val MobilePlus.balancePending get() = reconciling || settling || receiptReview
private val MobilePlus.pendingLabel get() = if (receiptReview) R.string.usage_receipt_review else R.string.usage_pending

@Composable
internal fun rememberMobilePlus(session: Session, connectionId: String, refresh: Int): MobilePlusCheck? {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val phase by lifecycle.currentStateAsState()
    val status by session.status.collectAsState()
    val live by session.workspaceLiveEpoch.collectAsState()
    val epoch by session.clientEpoch.collectAsState()
    if (phase != Lifecycle.State.RESUMED || status != Session.Status.Live) return null
    val scope = session.accountWorkspaceScope?.takeIf {
        it.connectionId == connectionId && it.liveEpoch == live && it.clientEpoch == epoch
    } ?: return null
    var check by remember(session, scope) { mutableStateOf<MobilePlusCheck?>(null) }
    val active = check as? MobilePlusCheck.Active
    LaunchedEffect(active) {
        if (active != null) {
            delay(active.plan.ends - System.currentTimeMillis())
            if (check === active) check = MobilePlusCheck.Unavailable
        }
    }
    LaunchedEffect(session, scope, refresh, lifecycle) {
        val activationDelays = listOf(5_000L, 15_000L, 40_000L, 60_000L).iterator()
        fun current() = lifecycle.currentState == Lifecycle.State.RESUMED && session.accountWorkspaceScope == scope
        while (isActive && current()) {
            val result = session.checkMobilePlus(scope)
            currentCoroutineContext().ensureActive()
            if (!current()) break
            val now = System.currentTimeMillis()
            val next = if (result is MobilePlusCheck.Active && result.plan.ends <= now) MobilePlusCheck.Unavailable else result
            check = next
            when {
                next is MobilePlusCheck.Active -> {
                    val interval = if (next.plan.balancePending && !next.plan.receiptReview) 10_000L else 60_000L
                    delay((next.plan.ends - now).coerceIn(1_000L, interval))
                }
                activationDelays.hasNext() -> delay(activationDelays.next())
                else -> break
            }
        }
    }
    return check
}

internal class PlusHomeAccess(val status: MobilePlusCheck?, val refresh: () -> Unit) {
    val plan = (status as? MobilePlusCheck.Active)?.plan
    val allowsAlternatives = status == null || status == MobilePlusCheck.Inactive
}

@Composable
internal fun rememberPlusHome(session: Session, connectionId: String): PlusHomeAccess {
    val scope = session.accountWorkspaceScope
    var refresh by remember(session, connectionId, scope) { mutableIntStateOf(0) }
    return PlusHomeAccess(rememberMobilePlus(session, connectionId, refresh)) {
        if (scope?.connectionId == connectionId && session.accountWorkspaceScope == scope) refresh++
    }
}

@Composable
private fun PlusRetry(refresh: () -> Unit) {
    Text(stringResource(R.string.usage_failed))
    TextButton(onClick = refresh) { Text(stringResource(R.string.usage_refresh)) }
}

internal fun plusPercentage(remaining: Double, locale: Locale): String {
    val tiny = remaining > 0 && remaining < 0.01
    val percent = NumberFormat.getPercentInstance(locale).apply { maximumFractionDigits = 2 }
    val value = percent.format((if (tiny) 0.01 else remaining) / 100.0)
    return if (tiny) "\u2066<$value\u2069" else value
}

@Composable
internal fun PlusBalance(plan: MobilePlus) {
    val locale = LocalConfiguration.current.locales[0]
    Text(plan.name, style = MaterialTheme.typography.titleMedium)
    if (plan.balancePending) {
        Text(stringResource(plan.pendingLabel))
    } else {
        Text(stringResource(R.string.usage_available) + " · " + plusPercentage(plan.remaining, locale))
        if (!plan.hasAllowance) Text(stringResource(R.string.usage_full))
    }
    val whenLocal = DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT, locale)
    val endLabel = when (plan.autoRenew) {
        true -> R.string.usage_plan_auto_renew
        false -> R.string.usage_plan_no_renewal
        null -> R.string.usage_plan_period_end
    }
    Text(stringResource(endLabel) + " · " + whenLocal.format(Date(plan.ends)))
    plan.next?.let {
        Text(stringResource(R.string.usage_recovery, whenLocal.format(Date(it))))
    }
}

internal class PlusDraft(private val session: Session, private val owner: MobilePlus) {
    fun matches(active: Session, plan: MobilePlus) = session === active && owner.sharesHistory(plan)

    var model by mutableStateOf(PlanModels.initial(owner.models))
    var removed by mutableStateOf(false)
    val input = mutableStateOf("")
    var text by input
    var files by mutableStateOf<List<PendingMessageAttachment>>(emptyList())
    var importing by mutableStateOf(false)
    var importTooLarge by mutableStateOf(false)
    var importFailed by mutableStateOf(false)
    var unconfirmed by mutableStateOf(false)
    val dispatched = AtomicBoolean(false)
    val turns = mutableStateListOf<PlusTurn>()
}

internal class PlusSources(
    val saved: PhoneModelSummary?, val direct: () -> Unit, val connect: () -> Unit, val idle: () -> Boolean = { true },
    val retainedPlan: State<PlanConversation?>? = null,
    val verify: suspend (PhoneModelSummary, () -> Boolean) -> Boolean = { _, _ -> false },
    val openVerified: (PhoneModelSummary) -> Unit = {},
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PlusChatEntry(
    session: Session, connectionId: String, drafts: HomeDraftModel, generation: Int, sources: PlusSources? = null,
    access: PlusHomeAccess = rememberPlusHome(session, connectionId), preferPaid: (() -> Boolean)? = null,
) {
    val epoch by session.clientEpoch.collectAsState()
    val picker = key(session, connectionId, generation, epoch) { rememberPlusFiles(session, connectionId) }
    var open by remember(session, connectionId, generation, epoch) { mutableStateOf(false) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val consent by session.mobileSharing.choice.collectAsState()
    val permission = rememberPhoneMicPermission(session, connectionId, generation, epoch, open, consent, session.accountWorkspaceScope)
    if (open) DisposableEffect(lifecycle, permission) {
        val observer = LifecycleEventObserver { _, event ->
            if (picker.owner == null && (event == Lifecycle.Event.ON_STOP ||
                    event == Lifecycle.Event.ON_PAUSE && !permission.waiting)) open = false
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    if (access.status == null || access.status == MobilePlusCheck.Inactive) return
    if (!open && access.status == MobilePlusCheck.Unavailable) {
        PlusRetry(access.refresh)
        return
    }
    val plan = access.plan
    val draft = plan?.let { drafts.forPlus(generation, session, it) }
    LaunchedEffect(draft, preferPaid != null) {
        if (plan != null && plan.ends > System.currentTimeMillis() && draft != null && preferPaid != null &&
            lifecycle.currentState == Lifecycle.State.RESUMED && session.accountWorkspaceScope == plan.scope &&
            drafts.openPaidHome(draft, !open && sources?.saved == null && preferPaid())) open = true
    }
    val title = stringResource(R.string.ui_chat) + " · " + (plan?.name ?: PlanModels.TOP)
    SettingsButton(title) { open = true }
    if (!open) return
    key(session, connectionId, generation) {
        fun current() = open && plan != null && lifecycle.currentState == Lifecycle.State.RESUMED && session.accountWorkspaceScope == plan.scope
        ModalBottomSheet(onDismissRequest = { open = false }, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
            Column(
                Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                DismissibleSheetTitle(title, { open = false })
                if (plan == null || draft == null) {
                    // Keep the draft private until the same account and period are verified again.
                    PlusRetry(access.refresh)
                } else key(draft) {
                    if (plan.settling || plan.receiptReview || !plan.hasAllowance) {
                        Text(stringResource(if (plan.balancePending) plan.pendingLabel else R.string.usage_full))
                    }
                    val captured = consent
                    var privacy by remember { mutableStateOf(false) }
                    if (privacy) PrivacyDialog(fromComposer = true, canChangeSharing = ::current) { privacy = false }
                    PlusComposer(
                        draft, plan, picker, session.mobileSharing.permitsStep(connectionId, captured), permission,
                        current = ::current, sources = sources, changeSource = { action ->
                            if (current() && !draft.unconfirmed && !draft.importing && !drafts.hasUnsentContent()) {
                                open = false
                                action()
                            }
                        },
                        privacy = { privacy = true }, refresh = access.refresh,
                    ) { model, text, history, files, dispatched, tooLarge, delta ->
                        if (!current() || captured == null) return@PlusComposer null
                        val priorDispatch = draft.dispatched.get()
                        session.sendPlus(plan, captured, UUID.randomUUID(), model, text, history, files, onDispatch = {
                            check(current())
                            draft.dispatched.set(true)
                            dispatched.set(true)
                        }, onTooLarge = {
                            check(current())
                            draft.dispatched.set(priorDispatch)
                            dispatched.set(false)
                            tooLarge()
                        }) {
                            check(current())
                            delta(it)
                        }?.takeIf { current() && session.mobileSharing.permitsStep(connectionId, captured) }
                    }
                }
            }
        }
    }
}

@Composable
internal fun PlusComposer(
    draft: PlusDraft, plan: MobilePlus, picker: PlusFilePicker, allowed: Boolean, permission: PhoneMicPermission,
    current: () -> Boolean, sources: PlusSources?, changeSource: (() -> Unit) -> Unit,
    privacy: () -> Unit, refresh: () -> Unit,
    send: suspend (String, String, List<PlusTurn>, List<PendingMessageAttachment>, AtomicBoolean, () -> Unit, (String) -> Unit) -> PlusTurn?,
) {
    val scope = rememberCoroutineScope()
    var sending by remember { mutableStateOf(false) }
    var partial by remember { mutableStateOf("") }
    val models = plan.models
    val environment = LocalCompanion.current
    val window = LocalWindowInfo.current
    val mic = remember(environment.dictation, draft) {
        PhoneDraftDictation(environment.dictation, draft.input, environment.permissions::recordAudioGranted)
    }
    var settings by remember { mutableStateOf(false) }
    var sendFailed by remember { mutableStateOf(false) }
    val target = sources?.saved?.takeIf { it.scopedTo(plan.scope.connectionId) }
    var fallback by remember(plan.scope, target) { mutableStateOf<PhoneModelSummary?>(null) }
    var fallbackFailed by remember(plan.scope, target) { mutableStateOf(false) }
    val editable = !sending && !draft.unconfirmed && !draft.importing && picker.owner == null
    val canRecord by rememberUpdatedState(allowed && editable && !settings && window.isWindowFocused)
    LaunchedEffect(mic) { mic.observe() }
    DisposableEffect(mic, canRecord) { onDispose { mic.cancel() } }
    val panel = rememberScrollState()
    LaunchedEffect(draft.turns.size, partial) { panel.scrollTo(panel.maxValue) }
    val session = environment.session
    val canSwitch = editable && !mic.active && draft.text.isEmpty() && draft.files.isEmpty() &&
        !draft.importFailed && sources?.idle() == true
    LaunchedEffect(plan, fallback, settings, allowed, canSwitch, sendFailed) {
        if (!allowed) fallback = null
        val chosen = fallback ?: return@LaunchedEffect
        if (sources == null || chosen != target || settings || !canSwitch || sendFailed) return@LaunchedEffect
        val consent = session.mobileSharing.choice.value
        fun eligible(check: MobilePlus): Boolean {
            val idle = !sending && !settings && !draft.unconfirmed && !draft.importing && picker.owner == null &&
                draft.text.isEmpty() && draft.files.isEmpty() && !draft.importFailed && !mic.active && sources.idle()
            return fallback == chosen && current() && check.permitsFallback(plan, idle, draft.dispatched.get(),
                session.mobileSharing.permitsStep(plan.scope.connectionId, consent))
        }
        if (!eligible(plan)) return@LaunchedEffect
        val verified = sources.verify(chosen) { eligible(plan) }
        currentCoroutineContext().ensureActive()
        if (!eligible(plan)) return@LaunchedEffect
        if (!verified) {
            fallbackFailed = true
            fallback = null
            return@LaunchedEffect
        }
        val confirmed = session.mobilePlus(plan.scope) ?: return@LaunchedEffect
        currentCoroutineContext().ensureActive()
        if (eligible(confirmed)) {
            fallback = null
            changeSource { sources.openVerified(chosen) }
        }
    }
    if (settings) AlertDialog(
        onDismissRequest = { settings = false },
        title = { Text(plan.name) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                PlusBalance(plan)
                for (id in draft.turns.mapNotNull { it.effectiveModel }.asReversed().distinct()) {
                    Text(stringResource(R.string.ui_model) + " · " + PlanModels.label(id))
                    if (id != PlanModels.label(id)) Text(id, style = MaterialTheme.typography.bodySmall)
                }
                if (sources != null) {
                    val idle = canSwitch
                    val sent = draft.dispatched.get()
                    if (target != null && sent && idle) {
                        Text(
                            listOf(stringResource(R.string.ui_new_thread), stringResource(R.string.ui_settings),
                                stringResource(R.string.plus_api_fallback)).joinToString(" › "),
                            style = MaterialTheme.typography.bodySmall,
                        )
                    } else if (target != null && !sent && (idle || fallback == target)) {
                        val fallbackLabel = stringResource(R.string.plus_api_fallback) + " · " + target.provider.title + " · " + target.model
                        Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                            Text(fallbackLabel, Modifier.weight(1f))
                            Switch(
                                checked = fallback != null, enabled = fallback != null || allowed && idle,
                                onCheckedChange = {
                                    fallbackFailed = false
                                    if (it) sendFailed = false
                                    fallback = target.takeIf { _ -> it && current() && allowed && idle && !draft.dispatched.get() }
                                },
                                modifier = Modifier.semantics { contentDescription = fallbackLabel },
                            )
                        }
                        Text(stringResource(R.string.plus_api_fallback_hint), style = MaterialTheme.typography.bodySmall)
                    }
                    val connections by session.connections.collectAsState()
                    if (connections.any { !it.isMobileAccount }) {
                        val status by session.status.collectAsState()
                        val desktop = rememberHomeDesktop(session, plan.scope.clientEpoch, status, current, sources.retainedPlan) {
                            editable && draft.text.isBlank() && draft.files.isEmpty() && sources.idle()
                        }
                        LinkedComputerButton(desktop)
                    }
                    TextButton(enabled = idle, onClick = { changeSource(sources.direct) }) {
                        Text(sources.saved?.let { it.provider.title + " · " + it.model } ?: stringResource(R.string.phone_provider_key))
                    }
                    TextButton(enabled = idle, onClick = { changeSource(sources.connect) }) {
                        Text(stringResource(R.string.phone_connect_ai))
                    }
                }
            }
        },
        confirmButton = { androidx.compose.material3.IconButton(onClick = { settings = false }) { CompactGlyph(R.string.ui_done) } },
    )
    LaunchedEffect(models) {
        if (draft.model.isNotEmpty() && draft.model !in models) {
            draft.model = ""
            draft.removed = true
        } else if (draft.model.isEmpty() && !draft.removed) {
            draft.model = PlanModels.initial(models)
        }
    }
    Column(Modifier.heightIn(max = (LocalConfiguration.current.screenHeightDp * 0.42f).dp).verticalScroll(panel)) {
        draft.turns.forEach { turn ->
            Text(turn.question, style = MaterialTheme.typography.titleSmall)
            if (turn.attachmentNames.isNotEmpty()) {
                Text(turn.attachmentNames.joinToString(" · "), style = MaterialTheme.typography.bodySmall)
            }
            if (turn.answer.isNotBlank()) KenReading(turn.answer)
            if (turn.truncated) Text(stringResource(R.string.phone_provider_incomplete))
            if (turn.historyTruncated) Text(stringResource(R.string.account_group_earlier) + " · " + stringResource(R.string.ai_run_incomplete))
        }
        if (partial.isNotEmpty()) Text(partial)
    }
    PlanModelPicker(models, draft.model, editable, clearable = false) {
        if (editable && it in models) {
            draft.model = it
            draft.removed = false
        }
    }
    if (draft.model.isEmpty()) {
        Text(stringResource(if (draft.removed) R.string.phone_provider_not_listed else R.string.chat_choose_thread_model))
    }
    if (!allowed) TextButton(onClick = privacy) { Text(stringResource(R.string.native_file_review_privacy)) }
    if (draft.files.isNotEmpty()) Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        draft.files.forEach { file ->
            PendingAttachmentChip(file, enabled = editable) {
                draft.files = draft.files.filterNot { it.id == file.id }
                draft.importFailed = false
            }
        }
    }
    val filePrompt = stringResource(R.string.native_file_review_title)
    val request = draft.text.ifBlank { filePrompt }
    val batch = remember(plan, draft.files, request) { PlusAttachments.status(plan, draft.files, request) }
    var rejectedForSize by remember(draft.text, draft.files, draft.model) { mutableStateOf(false) }
    val valid = batch == PlusAttachments.Status.READY && !rejectedForSize
    val photos = draft.files.count { it.kind == PendingMessageAttachment.Kind.IMAGE }
    val needsImageModel = photos > 0 && !plan.supportsImages(draft.model)
    if (needsImageModel) Text(stringResource(R.string.plus_image_model), style = MaterialTheme.typography.bodySmall)
    if (batch == PlusAttachments.Status.TOO_LARGE || rejectedForSize || (draft.importFailed && draft.importTooLarge))
        Text(stringResource(R.string.plus_image_limit), color = MaterialTheme.colorScheme.error)
    else if (draft.importFailed || batch == PlusAttachments.Status.INVALID)
        Text(stringResource(R.string.ui_attach_failure), color = MaterialTheme.colorScheme.error)
    if (draft.importing) Text(stringResource(R.string.ui_preparing_attachments))
    if (draft.importFailed) TextButton(onClick = { draft.importFailed = false }) { Text(stringResource(R.string.ui_dismiss)) }
    if (fallbackFailed) Text(stringResource(R.string.phone_provider_invalid), color = MaterialTheme.colorScheme.error)
    if (sendFailed) Text(stringResource(R.string.ui_send_failure))
    mic.error?.let { Text(dictationErrorText(it), color = MaterialTheme.colorScheme.error) }
    val ready = allowed && plan.canSend(draft.model) && editable && valid && !needsImageModel && !draft.importFailed &&
        (draft.text.isNotBlank() || draft.files.isNotEmpty()) && draft.text.length <= 1000
    PhoneComposerBar(
        draft.text, { draft.text = it; sendFailed = false }, mic,
        { canRecord && current() && plan.ends > System.currentTimeMillis() }, permission, editable, ready,
        leading = {
            if (plan.attachments || plan.images) PlusAttachButton(draft, plan, picker, editable && !mic.active && !permission.waiting)
        },
    ) {
        if (!ready || sending || draft.unconfirmed || !current()) return@PhoneComposerBar
        sending = true
        sendFailed = false
        val text = draft.text.ifBlank { filePrompt }
        val selected = draft.model
        val files = draft.files
        val history = draft.turns.toList()
        val dispatched = AtomicBoolean(false)
        scope.launch {
            try {
                val reply = send(selected, text, history, files, dispatched, { rejectedForSize = true }) { partial += it }
                currentCoroutineContext().ensureActive()
                if (reply != null) {
                    draft.turns.add(reply)
                    draft.text = ""
                    draft.files = emptyList()
                    dispatched.set(false)
                } else sendFailed = !dispatched.get() && !rejectedForSize
                refresh()
            } finally {
                draft.unconfirmed = dispatched.get()
                partial = ""
                sending = false
            }
        }
    }
    if (draft.text.length > 900) Text(draft.text.length.toString() + " / 1000")
    androidx.compose.material3.IconButton(onClick = { settings = true }, enabled = !sending && !mic.active) {
        CompactGlyph(R.string.ui_settings)
    }
    if (sending) CircularProgressIndicator()
    if (!sending && draft.unconfirmed) Text(stringResource(R.string.team_uncertain))
    if (draft.turns.isNotEmpty() || draft.unconfirmed) TextButton(enabled = !sending && !draft.importing && !mic.active, onClick = {
        draft.model = PlanModels.initial(models)
        sendFailed = false
        draft.removed = false
        draft.unconfirmed = false
        fallback = null
        fallbackFailed = false
        draft.dispatched.set(false)
        draft.turns.clear()
    }) { Text(stringResource(R.string.ui_new_thread)) }
    TextButton(enabled = !sending, onClick = refresh) { Text(stringResource(R.string.usage_refresh)) }
}

@Composable
private fun PlusAttachButton(draft: PlusDraft, plan: MobilePlus, picker: PlusFilePicker, editable: Boolean) {
    var expanded by remember { mutableStateOf(false) }
    Box {
        IconButton(enabled = editable, onClick = { expanded = true }) {
            Icon(painterResource(R.drawable.ic_attach_file), stringResource(R.string.ui_more))
        }
        DropdownMenu(expanded && editable, onDismissRequest = { expanded = false }) {
            if (plan.attachments) DropdownMenuItem(
                text = { Text(stringResource(R.string.chat_add_a_document_from_files)) },
                enabled = draft.files.count { it.kind == PendingMessageAttachment.Kind.FILE } < PlusAttachments.MAX_ITEMS,
                onClick = { expanded = false; picker.launch(draft, plan, false) },
            )
            if (plan.attachments) DropdownMenuItem(
                text = { Text(stringResource(R.string.pdf_preview)) },
                enabled = draft.files.count { it.kind == PendingMessageAttachment.Kind.FILE } < PlusAttachments.MAX_ITEMS,
                onClick = { expanded = false; picker.pdf(draft, plan) },
            )
            if (plan.images) DropdownMenuItem(
                text = { Text(stringResource(R.string.chat_add_a_photo_to_this_message)) },
                enabled = draft.files.count { it.kind == PendingMessageAttachment.Kind.IMAGE } < PlusAttachments.MAX_ITEMS,
                onClick = { expanded = false; picker.launch(draft, plan, true) },
            )
        }
    }
}
