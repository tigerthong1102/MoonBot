package com.openmausbot.companion.ui

import android.view.WindowManager
import android.os.SystemClock
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.PhoneProvider
import com.openmausbot.companion.core.PhoneModelVerification
import com.openmausbot.companion.core.PhoneTranscript
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.AgentBatchCommand
import com.openmausbot.companion.storage.KeystoreTokenStore
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

internal val LocalPhoneSetup = staticCompositionLocalOf<((PhoneProvider) -> Unit)?> { null }

internal data class PhoneModelSummary(
    val provider: PhoneProvider, val model: String, val account: String? = null, val revision: String? = null,
) {
    fun scopedTo(id: String) = account == id && id.isNotBlank() && !revision.isNullOrBlank() && provider.supportsChat(model)
}
internal data class PhoneModelStatus(val saved: PhoneModelSummary?)

@Composable
internal fun rememberSavedPhoneModel(account: String, epoch: Long): PhoneModelStatus? {
    val context = LocalContext.current.applicationContext
    val session = LocalCompanion.current.session
    var summary by remember(session, account, epoch) { mutableStateOf<PhoneModelStatus?>(null) }
    LaunchedEffect(session, account, epoch) {
        val current = {
            session.connection.value?.let { it.isMobileAccount && it.id == account } == true &&
                session.clientEpoch.value == epoch && session.status.value != Session.Status.Unauthorized
        }
        if (!current()) return@LaunchedEffect
        val saved = withContext(Dispatchers.IO) {
            try {
                val stored = KeystoreTokenStore.openPrefs(context).getString("personal-ai.account.$account", null)
                    ?.let(LocalSource::decode)
                PhoneModelStatus(stored?.summary(account))
            } catch (cancel: CancellationException) { throw cancel }
            catch (_: Exception) { null }
        }
        if (current()) summary = saved
    }
    return summary
}

private class LocalSource(
    val provider: PhoneProvider, val model: String, val credential: String,
    val revision: String? = java.util.UUID.randomUUID().toString(),
) {
    fun summary(account: String?) = PhoneModelSummary(provider, model, account, revision)
    fun encode() = buildJsonArray {
        add(provider.name); add(model); add(credential)
        revision?.let { add(it) }
    }.toString()
    fun matches(other: LocalSource) = provider == other.provider && model == other.model && credential == other.credential
    companion object {
        fun decode(value: String): LocalSource {
            val fields = Json.parseToJsonElement(value).jsonArray.map { it.jsonPrimitive.content }
            require(fields.size in 3..4)
            val source = LocalSource(PhoneProvider.valueOf(fields[0]), fields[1], fields[2], fields.getOrNull(3))
            require(source.provider.accepts(source.credential, source.model))
            return source
        }
    }
}

// Only the exact account's credential may be used to list available models.
// No user text, files, or conversation state are inputs to this check.
internal suspend fun verifyPhoneFallback(
    context: android.content.Context, account: String, target: PhoneModelSummary, current: () -> Boolean,
): Boolean {
    if (!target.scopedTo(account) || !current()) return false
    suspend fun read() = withContext(Dispatchers.IO) {
        KeystoreTokenStore.openPrefs(context).getString("personal-ai.account.$account", null)?.let(LocalSource::decode)
    }
    return try {
        val saved = read() ?: return false
        current() && saved.summary(account) == target && target.model in saved.provider.models(saved.credential) &&
            current() && read()?.encode() == saved.encode() && current()
    } catch (_: TimeoutCancellationException) { false }
    catch (cancel: CancellationException) { throw cancel }
    catch (_: Exception) { false }
}

internal class PhoneDraftModel : ViewModel() {
    class Draft(val session: Any, val account: String?, val epoch: Long) {
        val text = mutableStateOf("")
        val transcript = mutableStateOf(PhoneTranscript())
        var hasKeyInput = false
        val needsDiscardConfirmation: Boolean
            get() = text.value.isNotEmpty() || transcript.value.visible.isNotEmpty() || hasKeyInput
        val requiresBatchConfirmation: Boolean
            get() = account != null && AgentBatchCommand.attempted(text.value)
        var sending = false
        private var source: Pair<PhoneProvider, String?>? = null
        private var model: String? = null

        fun bind(provider: PhoneProvider?, revision: String?, selected: String?) {
            val next = provider?.let { it to revision }
            if (next == null || source != next || selected != model) {
                if (next == null || source != next) text.value = ""
                transcript.value = PhoneTranscript()
                sending = false
            }
            source = next
            model = selected
        }
    }
    private var current: Draft? = null

    fun active(session: Any, account: String?, epoch: Long): Draft? =
        current?.takeIf { it.session === session && it.account == account && it.epoch == epoch }

    fun open(session: Any, account: String?, epoch: Long): Draft =
        active(session, account, epoch) ?: Draft(session, account, epoch).also { current = it }

    fun close(draft: Draft) {
        if (current === draft) current = null
    }

    override fun onCleared() { current = null }
}

private enum class Action { SEND, CHANGE, REMOVE, EXIT, CLEAR }

@Composable
internal fun ProviderConfirmationDetails(target: String) {
    Column(Modifier.verticalScroll(rememberScrollState())) { Text(target) }
}

internal fun shouldEditPhoneProvider(account: String?, requested: PhoneProvider?, saved: PhoneProvider?): Boolean =
    saved == null || (requested != null && (account != null || requested != saved))

internal suspend fun commitVerifiedPhoneProvider(persist: suspend () -> Unit, bind: () -> Unit) {
    currentCoroutineContext().ensureActive()
    withContext(NonCancellable) {
        persist()
        bind()
    }
}

@Composable
internal fun PhoneProviderHome(
    requested: PhoneProvider?, account: String?, onExit: () -> Unit,
    fallback: PhoneModelSummary? = null, onEntered: () -> Unit = {},
) {
    val session = LocalCompanion.current.session
    val epoch by session.clientEpoch.collectAsState()
    val connection by session.connection.collectAsState()
    val status by session.status.collectAsState()
    if (account != connection?.id || status == Session.Status.Unauthorized ||
        fallback != null && (account == null || !fallback.scopedTo(account) || connection?.isMobileAccount != true)) {
        LaunchedEffect(Unit) { onExit() }
        return
    }
    key(account, epoch, fallback) { PhoneHome(requested, account, epoch, onExit, onEntered, fallback) }
}

@Composable
private fun PhoneHome(
    requested: PhoneProvider?, account: String?, epoch: Long, onExit: () -> Unit,
    onEntered: () -> Unit, fallback: PhoneModelSummary?,
) {
    val activity = LocalActivity.current
    val window = activity?.window
    DisposableEffect(window) {
        val flag = WindowManager.LayoutParams.FLAG_SECURE
        val added = window != null && (window.attributes.flags and flag) == 0
        if (added) window.addFlags(flag)
        onDispose { if (added) window.clearFlags(flag) }
    }
    val context = LocalContext.current.applicationContext
    val environment = LocalCompanion.current
    val session = environment.session
    val consent by session.mobileSharing.choice.collectAsState()
    val scope = rememberCoroutineScope()
    val storage = if (account == null) "personal-ai.local" else "personal-ai.account.$account"
    var catalog by remember { mutableStateOf<Map<String,List<String>>>(emptyMap()) }
    var saved by remember { mutableStateOf<LocalSource?>(null) }
    var provider by remember { mutableStateOf(requested) }
    var typed by remember { mutableStateOf("") }
    var model by remember { mutableStateOf("") }
    var modelSelected by remember { mutableStateOf(false) }
    val verification = remember { PhoneModelVerification() }
    var editing by remember { mutableStateOf(true) }
    var fromDirectory by rememberSaveable(account, epoch, requested) { mutableStateOf(requested != null) }
    var ready by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<Int?>(null) }
    var manual by remember { mutableStateOf(false) }
    var operation by remember { mutableStateOf<Job?>(null) }
    var privacy by remember { mutableStateOf(false) }
    var confirmation by remember { mutableStateOf<Action?>(null) }
    var verified by remember { mutableStateOf<List<String>?>(null) }
    var checkedAt by remember { mutableStateOf<Long?>(null) }
    var savedModels by remember { mutableStateOf<List<String>?>(null) }
    var refreshTick by remember { mutableIntStateOf(0) }
    val lifecycle = androidx.lifecycle.compose.LocalLifecycleOwner.current.lifecycle
    var foreground by remember { mutableStateOf(false) }
    var refreshing by remember { mutableStateOf(false) }
    val holder: PhoneDraftModel = viewModel()
    val conversation = remember(session, account, epoch) { holder.open(session, account, epoch) }
    SideEffect { conversation.hasKeyInput = typed.isNotEmpty() }
    val mic = remember(environment.dictation, conversation) {
        PhoneDraftDictation(environment.dictation, conversation.text, environment.permissions::recordAudioGranted)
    }
    val focus = LocalFocusManager.current
    val windowInfo = LocalWindowInfo.current
    LaunchedEffect(mic) { mic.observe() }
    LifecycleResumeEffect(mic) {
        foreground = true
        onPauseOrDispose {
            foreground = false
            mic.cancel()
            verification.invalidate()
            if (confirmation == Action.SEND) confirmation = null
        }
    }
    var draft by conversation.text
    var transcript by conversation.transcript
    DisposableEffect(activity, conversation) {
        onDispose {
            if (activity?.isChangingConfigurations != true) holder.close(conversation)
        }
    }
    val messages = transcript.visible
    var catalogError by remember { mutableStateOf<Int?>(null) }
    val scroll = rememberScrollState()
    fun current() = session.clientEpoch.value == epoch && session.connection.value?.id == account &&
        session.status.value != Session.Status.Unauthorized
    fun credential() = typed.trim().ifEmpty { saved?.takeIf { it.provider == provider }?.credential.orEmpty() }
    fun select(next: PhoneProvider?, input: String = "") {
        verification.invalidate()
        provider = next
        modelSelected = false
        val choices = next?.let { catalog[it.catalog] }.orEmpty()
        model = saved?.takeIf { it.provider == next }?.model ?: choices.firstOrNull().orEmpty()
        manual = model.isNotEmpty() && model !in choices
        typed = input
        error = null
        catalogError = null
        verified = savedModels.takeIf { input.isEmpty() && next == saved?.provider }
        if (verified?.contains(model) == true) manual = false
        checkedAt = null
    }
    fun acceptModels(list: List<String>) {
        verified = list
        if (typed.isEmpty() && saved?.provider == provider) savedModels = list
        checkedAt = SystemClock.elapsedRealtime()
        if (model in list) manual = false
        catalogError = R.string.phone_provider_invalid.takeIf { list.isEmpty() }
    }
    val bound = saved?.takeIf { !editing && typed.isEmpty() && it.provider == provider }
    LaunchedEffect(foreground, bound) {
        if (foreground && bound != null) {
            while (isActive) {
                delay(900_000L)
                refreshTick++
            }
        }
    }
    LaunchedEffect(foreground, bound, editing, ready, refreshTick) {
        if (!foreground || !ready || bound == null || !current() || busy || confirmation == Action.SEND) return@LaunchedEffect
        if (verified == null) verified = savedModels
        if (!PhoneProvider.needsRefresh(checkedAt, SystemClock.elapsedRealtime())) return@LaunchedEffect
        refreshing = true
        try {
            val listing = verification.resolve(bound.provider, true, SystemClock::elapsedRealtime,
                { current() && foreground && !editing && saved === bound && provider == bound.provider && typed.isEmpty() }) {
                bound.provider.listing(bound.credential, catalog[bound.provider.catalog].orEmpty())
            } ?: return@LaunchedEffect
            acceptModels(listing.ids)
        } catch (_: PhoneProvider.Rejected) {
            if (current() && saved === bound && provider == bound.provider && typed.isEmpty()) acceptModels(emptyList())
        } catch (_: TimeoutCancellationException) {
            if (editing) catalogError = R.string.phone_provider_failed
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (_: Exception) {
            if (editing) catalogError = R.string.phone_provider_failed
        } finally {
            refreshing = false
        }
    }
    val unavailableModel = provider?.supportsChat(model) != true || verified?.contains(model.trim()) == false
    fun run(cancellable: Boolean = false, block: suspend () -> Unit) {
        if (busy || refreshing || !current()) return
        busy = true
        error = null
        operation = scope.launch {
            try { block() }
            catch (_: PhoneProvider.Rejected) { acceptModels(emptyList()) }
            catch (_: PhoneProvider.RefreshModels) {
                if (current()) {
                    error = R.string.phone_provider_invalid
                    checkedAt = null
                    refreshTick++
                }
            }
            catch (_: PhoneProvider.TooLong) { error = R.string.phone_provider_too_long }
            catch (_: TimeoutCancellationException) { error = R.string.phone_provider_failed }
            catch (cancel: CancellationException) {
                if (cancellable && !editing && current()) error = R.string.ui_run_cancelled
                throw cancel
            }
            catch (_: Exception) { error = R.string.phone_provider_failed }
            finally { busy = false; operation = null }
        }.takeIf { cancellable }
    }
    suspend fun store(value: LocalSource?, valid: () -> Boolean = ::current) = withContext(Dispatchers.IO) {
        val prefs = KeystoreTokenStore.openPrefs(context)
        val expected = saved?.encode()
        ensureActive()
        check(prefs.getString(storage,null) == expected && valid())
        check(prefs.edit().putString(storage, value?.encode()).commit())
    }
    LaunchedEffect(Unit) {
        run {
            val (entries, existing) = withContext(Dispatchers.IO) {
                val data = context.assets.open("direct-models.json").bufferedReader().use { it.readText() }
                val bundled = Json.decodeFromString<Map<String,List<String>>>(data)
                val entries = PhoneProvider.entries.associate { api ->
                    api.catalog to bundled[api.catalog].orEmpty().filter(api::supportsChat)
                }
                entries to KeystoreTokenStore.openPrefs(context).getString(storage,null)?.let(LocalSource::decode)
            }
            if (current()) {
                if (fallback != null && (existing?.summary(account) != fallback ||
                        session.status.value != Session.Status.Live || account == null ||
                        !session.mobileSharing.permitsStep(account, consent))) {
                    onExit()
                    return@run
                }
                catalog = entries
                conversation.bind(existing?.provider, existing?.revision, existing?.model)
                saved = existing
                val initial = requested.takeIf { account == null || fromDirectory }
                select(initial ?: existing?.provider)
                editing = shouldEditPhoneProvider(account, initial, existing?.provider)
                ready = true
                if (!editing) {
                    fromDirectory = false
                    if (conversation.sending) {
                        conversation.sending = false
                        error = R.string.ui_run_cancelled
                    }
                    onEntered()
                }
                else if (account == null && requested == null) onExit()
            }
        }
    }
    fun leave() {
        mic.cancel()
        if (busy) { operation?.cancel(); return }
        if (editing && saved != null && !fromDirectory) {
            select(requireNotNull(saved).provider)
            editing = false
        } else if (messages.isNotEmpty() || draft.isNotEmpty() || typed.isNotEmpty()) confirmation = Action.EXIT
        else onExit()
    }
    BackHandler { leave() }
    fun save(confirmed: Boolean = false) {
        val api = provider ?: return
        val input = credential()
        val previous = saved
        val selected = model
        val automatic = !modelSelected && !manual && previous?.provider != api
        val changingSelection = previous == null || previous.provider != api ||
            previous.credential != input || previous.model != selected
        val ticket = verification.revision
        fun valid() = current() && foreground && editing && previous === saved && provider == api &&
            holder.active(session, account, epoch) === conversation &&
            verification.revision === ticket && credential() == input
        if (!valid() || !api.accepts(input, selected) || verified?.isEmpty() == true || unavailableModel) {
            error = R.string.phone_provider_invalid
            return
        }
        run(cancellable = changingSelection) {
            if (changingSelection) {
                val listing = verification.resolve(api, false, SystemClock::elapsedRealtime, ::valid) {
                    api.listing(input, catalog[api.catalog].orEmpty())
                } ?: return@run
                acceptModels(listing.ids)
                val preferred = listing.modelForSave(selected, automatic)
                if (preferred == null || !api.accepts(input, preferred) || !api.supportsChat(preferred)) {
                    error = R.string.phone_provider_invalid
                    return@run
                }
                model = preferred
            }
            if (!valid()) return@run
            val next = if (previous != null && previous.provider == api && previous.credential == input)
                LocalSource(api, model, input, previous.revision)
            else LocalSource(api, model, input)
            if (previous != null && !previous.matches(next) && (!confirmed || selected != model)) {
                confirmation = Action.CHANGE
                return@run
            }
            if (previous?.matches(next) != true) {
                operation = null
                commitVerifiedPhoneProvider({ store(next, ::valid) }) {
                    conversation.bind(next.provider, next.revision, next.model)
                    savedModels = verified
                    saved = next
                }
            }
            typed = ""
            fromDirectory = false
            editing = false
            if (current() && foreground && holder.active(session, account, epoch) === conversation) onEntered()
        }
    }
    val approved = account == null || session.mobileSharing.permitsStep(account, consent)
    val choice = consent
    val batchDraft = remember(conversation, draft) { conversation.requiresBatchConfirmation }
    val chiefId = if (batchDraft) session.state.collectAsState().value.bots.homeChief()?.id else null
    var showingBatch by remember(conversation, draft, chiefId, editing, choice) { mutableStateOf(false) }
    if (showingBatch && chiefId != null) {
        val submitted = draft
        AgentBatchDialog(submitted, chiefId,
            presented = {
                showingBatch && current() && foreground && !editing && !busy && !mic.active &&
                    holder.active(session, account, epoch) === conversation && draft == submitted
            },
            onCreated = { if (draft == submitted) draft = "" },
            onDismiss = { showingBatch = false },
        )
    }
    fun canDictate() = current() && holder.active(session, account, epoch) === conversation &&
        !showingBatch && foreground && lifecycle.currentState == androidx.lifecycle.Lifecycle.State.RESUMED && windowInfo.isWindowFocused &&
        ready && !editing && !busy && !privacy && confirmation == null && bound != null &&
        saved === bound && provider == bound.provider && model == bound.model &&
        (account == null || session.mobileSharing.permitsStep(account, choice))
    val micVisible = canDictate()
    DisposableEffect(mic, micVisible, bound, choice) {
        onDispose { mic.cancel() }
    }
    LaunchedEffect(mic, mic.active) {
        while (mic.active) {
            delay(250)
            mic.update()
        }
    }
    LaunchedEffect(consent) {
        if (account != null && !editing) {
            if (confirmation == Action.SEND) confirmation = null
            operation?.cancel()
        }
    }
    fun submit(newThread: Boolean = false) {
        val token = consent
        val source = saved ?: return
        val text = draft
        if (conversation.requiresBatchConfirmation) return
        fun allowed() = current() && (account == null || session.mobileSharing.permitsStep(account, token))
        fun active() = foreground && lifecycle.currentState == androidx.lifecycle.Lifecycle.State.RESUMED
        if (mic.active || !active() || !allowed() || draft.isBlank() || editing || unavailableModel || refreshing) return
        transcript = transcript.begin(newThread)
        val turns = transcript.request(text, newThread)
        run(cancellable = true) {
            val stored = withContext(Dispatchers.IO) { KeystoreTokenStore.openPrefs(context).getString(storage,null) }
            check(stored == source.encode())
            conversation.sending = true
            val reply = try {
                source.provider.complete(source.credential, source.model, turns, ::allowed, ::active)
            } finally {
                if (currentCoroutineContext().isActive || activity?.isChangingConfigurations != true) conversation.sending = false
            }
            if (allowed()) {
                transcript = transcript.accept(text, reply.text, newThread)
                if (reply.partial) error = R.string.phone_provider_incomplete
                draft = ""
            }
        }
    }
    val cost = stringResource(R.string.phone_provider_cost) +
        if (provider == PhoneProvider.OPENROUTER) " " + stringResource(R.string.phone_provider_routing) else ""
    val title = provider?.let { it.title + " · " + model }.orEmpty()
    Column(Modifier.fillMaxSize().imePadding().padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(when {
                fallback != null && !editing -> R.string.plus_api_fallback
                !editing -> R.string.hub_home_title
                account != null -> R.string.phone_connect_ai
                else -> R.string.phone_provider_key
            }),
                Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
            TextButton(onClick = ::leave, enabled = !busy) {
                Text(stringResource(if (account == null && !editing) R.string.mobile_device_login else R.string.ui_cancel))
            }
        }
        if (busy || refreshing) {
            LinearProgressIndicator(Modifier.fillMaxWidth())
            operation?.let { pending -> TextButton(onClick = { pending.cancel() }) { Text(stringResource(R.string.ui_cancel)) } }
        }
        (error ?: catalogError)?.let {
            if (it == R.string.ui_run_cancelled) Text(stringResource(it) + " · " + cost)
            else Text(stringResource(it), color = MaterialTheme.colorScheme.error)
        }
        if (!ready) return@Column
        if (editing) {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(6.dp)) editor@ {
                PhoneKeyEntry(typed, provider, automatic = account != null && requested == null && saved == null,
                    replacing = saved != null && saved?.provider == provider, enabled = !busy) { next, input ->
                    if (next != provider) select(next, input)
                    else {
                        if (typed != input) verification.invalidate()
                        typed = input
                        catalogError = null
                        verified = savedModels.takeIf { input.isEmpty() && saved?.provider == provider }
                        if (!modelSelected && next != null && saved?.provider != next) model = catalog[next.catalog]?.firstOrNull().orEmpty()
                        checkedAt = null
                        error = null
                    }
                }
                val api = provider ?: return@editor
                val options = verified ?: catalog[api.catalog].orEmpty()
                PhoneModelMenu(model, manual, options, enabled = !busy) { next, isManual ->
                    model = next
                    modelSelected = true
                    manual = isManual
                }
                if (model.isNotBlank() && options.isNotEmpty() && unavailableModel) Text(stringResource(R.string.phone_provider_not_listed),color = MaterialTheme.colorScheme.error)
                TextButton(onClick = {
                    val input = credential()
                    if (provider != api || !api.accepts(input, "m")) return@TextButton
                    run(cancellable = true) {
                        val listing = verification.resolve(api, true, SystemClock::elapsedRealtime,
                            { current() && provider == api && credential() == input }) {
                            api.listing(input, catalog[api.catalog].orEmpty())
                        } ?: return@run
                        if (current() && provider == api && credential() == input) {
                            model = listing.selection(model, explicit = modelSelected, saved = saved?.provider == api)
                            acceptModels(listing.ids)
                        }
                    }
                }, enabled = !busy && !refreshing && api.accepts(credential(), "m")) { Text(stringResource(R.string.ui_refresh) + " · " + options.size) }
                Text(cost,style = MaterialTheme.typography.bodyMedium)
                Button(onClick = { save() }, Modifier.fillMaxWidth(),
                    enabled = !busy && !refreshing && verified?.isEmpty() != true && api.accepts(credential(),model) &&
                        !unavailableModel && (manual || model in options)) { Text(stringResource(R.string.ui_save)) }
                if (saved?.provider == provider && typed.isEmpty()) TextButton(onClick = { confirmation = Action.REMOVE },enabled = !busy && !refreshing) {
                    Text(stringResource(R.string.phone_provider_delete))
                }
            }
        } else {
            TextButton(onClick = { mic.cancel(); editing = true },enabled = !busy) {
                Text(title, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
            }
            if (unavailableModel && verified?.isEmpty() != true) TextButton(onClick = { mic.cancel(); editing = true }, enabled = !busy) {
                Text(stringResource(R.string.phone_provider_not_listed))
            }
            LaunchedEffect(messages.size) { scroll.scrollTo(scroll.maxValue) }
            Column(Modifier.weight(1f).verticalScroll(scroll),verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(cost,style = MaterialTheme.typography.bodyMedium)
                messages.forEachIndexed { index, text ->
                    if (index in transcript.boundaries) {
                        HorizontalDivider()
                        Text(stringResource(R.string.ui_new_thread), style = MaterialTheme.typography.titleSmall)
                    }
                    Text(if (index % 2 == 0) stringResource(R.string.phone_provider_you) else saved?.provider?.title.orEmpty(),
                        style = MaterialTheme.typography.labelLarge)
                    if (index % 2 == 0) Text(text) else MarkdownText(text,preserveLineBreaks = true)
                }
            }
            if (messages.isNotEmpty()) TextButton(onClick = { mic.cancel(); confirmation = Action.CLEAR },enabled = !busy) {
                Text(stringResource(R.string.phone_provider_clear))
            }
            val oversized = draft.toByteArray().size > 128_000
            mic.error?.let { Text(dictationErrorText(it), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
            if (oversized) Text(stringResource(R.string.ui_message) + " · " + draft.toByteArray().size + " B > 128 000 B", color = MaterialTheme.colorScheme.error)
            if (!approved) TextButton(onClick = { privacy = true }) { Text(stringResource(R.string.startupbot_sharing)) }
            else PhoneComposerBar(
                draft, { draft = it }, mic, ::canDictate, rememberPhoneMicPermission(conversation, bound, choice),
                editable = !busy,
                canSend = !oversized && !busy && (batchDraft || !refreshing && !unavailableModel) && draft.isNotBlank(),
            ) {
                if (batchDraft) {
                    focus.clearFocus()
                    if (chiefId != null) {
                        error = null
                        showingBatch = true
                    } else error = R.string.ui_something_went_wrong
                } else confirmation = Action.SEND
            }
        }
    }
    if (privacy) PrivacyDialog(fromComposer = true, canChangeSharing = ::current,
        directDisclosure = "$title\n$cost") { privacy = false }
    confirmation?.let { decision ->
        val copy = when (decision) {
            Action.SEND -> R.string.phone_provider_confirm
            Action.CHANGE -> R.string.phone_provider_change
            Action.REMOVE -> R.string.phone_provider_delete
            Action.EXIT -> R.string.ui_discard_changes
            Action.CLEAR -> R.string.phone_provider_clear
        }
        val stored = saved?.let { it.provider.title + " · " + it.model }.orEmpty()
        val target = when (decision) {
            Action.SEND -> {
                val bytes = draft.toByteArray().size.toLong()
                fun size(count: Long) = java.text.NumberFormat.getIntegerInstance().format(count) + " B"
                val history = if (transcript.canIncludeHistory(draft))
                    "\n" + stringResource(R.string.ui_messages) + " · " + transcript.nextCount + " · " + size(bytes + transcript.historyBytes)
                else ""
                val fresh = if (messages.isNotEmpty()) "\n" + stringResource(R.string.ui_new_thread) + " · 1 · " + size(bytes) else ""
                title + "\n" + cost + history + fresh
            }
            Action.REMOVE -> stored + "\n" + stringResource(R.string.phone_provider_change)
            Action.CHANGE -> stored + " → " + title
            Action.EXIT -> stringResource(R.string.phone_provider_exit)
            Action.CLEAR -> title
        }
        AlertDialog(onDismissRequest = { confirmation = null },title = { Text(stringResource(copy)) },
            text = { ProviderConfirmationDetails(target) },
            confirmButton = {
                if (decision == Action.SEND && messages.isNotEmpty()) {
                    TextButton(onClick = { confirmation = null; submit(newThread = true) }) {
                        Text(stringResource(R.string.ui_send) + " · " + stringResource(R.string.ui_new_thread))
                    }
                }
                if (decision != Action.SEND || messages.isEmpty() || transcript.canIncludeHistory(draft)) TextButton(onClick = {
                    confirmation = null
                    when (decision) {
                        Action.SEND -> submit()
                        Action.CHANGE -> save(confirmed = true)
                        Action.EXIT -> onExit()
                        Action.CLEAR -> { transcript = PhoneTranscript(); error = null }
                        Action.REMOVE -> run { store(null); onExit() }
                    }
                }) { Text(stringResource(when (decision) {
                    Action.SEND -> R.string.ui_send
                    Action.EXIT -> R.string.ui_discard_edits
                    Action.CLEAR -> R.string.phone_provider_clear
                    else -> android.R.string.ok
                })) }
            },dismissButton = { TextButton(onClick = { confirmation = null }) { Text(stringResource(R.string.ui_cancel)) } })
    }
}

@Composable
internal fun PhoneKeyEntry(typed: String, provider: PhoneProvider?, automatic: Boolean, replacing: Boolean,
                           enabled: Boolean, change: (PhoneProvider?, String) -> Unit) {
    val detected = PhoneProvider.detect(typed)
    var boundChoice by remember { mutableStateOf(false) }
    fun choose(next: PhoneProvider) {
        boundChoice = typed.isNotBlank() && detected == null
        change(next, if (boundChoice) typed else "")
    }
    if (!automatic) PhoneProviderMenu(provider, enabled, ::choose)
    OutlinedTextField(typed, { input ->
        val found = PhoneProvider.detect(input)
        val chosen = when {
            found != null -> found
            input != typed && (detected != null || automatic || boundChoice) -> null
            else -> provider
        }
        if (input != typed) boundChoice = false
        change(chosen, input)
    }, Modifier.fillMaxWidth(), enabled = enabled, singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
        visualTransformation = PasswordVisualTransformation(),
        label = { Text(stringResource(if (replacing) R.string.phone_provider_replace else R.string.phone_provider_key)) })
    if (automatic && detected == null && typed.isNotBlank()) {
        PhoneProviderMenu(provider, enabled, ::choose)
    }
    if (provider != null) {
        val label = if (automatic && detected != null) provider.title
            else stringResource(if (detected != null) R.string.share_automatic else R.string.ui_provider)
        Text(label + " · " + provider.host, style = MaterialTheme.typography.bodySmall)
    }
}

@Composable
internal fun PhoneProviderMenu(provider: PhoneProvider?, enabled: Boolean, select: (PhoneProvider) -> Unit) {
    SourceMenu(stringResource(R.string.ui_provider), provider?.title.orEmpty(), PhoneProvider.entries.map { it.title }, enabled) { title ->
        val next = PhoneProvider.entries.first { it.title == title }
        if (provider != next) select(next)
    }
}

@Composable
internal fun PhoneModelMenu(model: String, manual: Boolean, options: List<String>, enabled: Boolean,
                            change: (String, Boolean) -> Unit) {
    val custom = stringResource(R.string.phone_provider_manual)
    SourceMenu(stringResource(R.string.ui_model), if (manual) custom else model, options + custom, enabled) {
        if (it != custom) change(it, false) else if (!manual) change("", true)
    }
    if (manual) OutlinedTextField(model, { change(it.trim(), true) }, label = { Text(custom) },
        enabled = enabled, singleLine = true)
}

@Composable
private fun SourceMenu(label: String, value: String, choices: List<String>, enabled: Boolean, choose: (String) -> Unit) {
    var picker by remember { mutableStateOf(false) }
    OutlinedButton({ picker = true },Modifier.fillMaxWidth(),enabled = enabled && choices.isNotEmpty()) {
        Text(if (value.isEmpty()) label else "$label · $value")
    }
    if (picker && enabled) SearchChoices(label, { picker = false }) { query ->
        val filtered = choices.filter { it.contains(query, true) }
        if (filtered.isEmpty()) item { Text(stringResource(R.string.switch_no_match)) }
        items(filtered, key = { it }) { name ->
            TextButton(onClick = { choose(name); picker = false },
                modifier = Modifier.fillMaxWidth().semantics { selected = value == name }) {
                Text(if (value == name) "✓ " + name else name)
            }
        }
    }
}

@Composable
internal fun PhoneComposerBar(
    draft: String, change: (String) -> Unit, mic: PhoneDraftDictation, canDictate: () -> Boolean,
    permission: PhoneMicPermission, editable: Boolean, canSend: Boolean,
    leading: @Composable () -> Unit = {}, submit: () -> Unit,
) {
    val focus = LocalFocusManager.current
    val environment = LocalCompanion.current
    val micStarting by mic.starting.collectAsState()
    val pending = permission.waiting
    val locked = mic.active || pending
    val allowed = canDictate()
    val current by rememberUpdatedState(canDictate)
    LaunchedEffect(mic, permission, permission.result, allowed) {
        if (allowed) permission.resume(mic, environment.permissions::recordAudioGranted) { current() }
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        leading()
        OutlinedTextField(draft, { if (editable && !locked) change(it) },
            Modifier.weight(1f), enabled = editable, readOnly = locked,
            label = { Text(stringResource(R.string.ui_message)) }, maxLines = 5)
        IconButton(onClick = {
            if (permission.waiting) permission.cancel()
            else if (mic.active) mic.finish()
            else if (canDictate() && !environment.dictation.locksComposer()) {
                focus.clearFocus()
                if (environment.permissions.recordAudioGranted()) mic.start { current() }
                else permission.ask(mic, environment.mic)
            }
        }, enabled = allowed || locked, modifier = Modifier.size(48.dp)) {
            val label = stringResource(if (locked) R.string.ui_stop_dictation else R.string.ui_start_dictation)
            if (pending || mic.active && micStarting) {
                CircularProgressIndicator(Modifier.size(20.dp).semantics { contentDescription = label }, strokeWidth = 2.dp)
            } else Icon(painterResource(R.drawable.ic_mic), label,
                tint = if (mic.active) MaterialTheme.colorScheme.error else LocalContentColor.current)
        }
        TextButton(onClick = { if (!permission.waiting && !mic.active && canSend) submit() }, enabled = !locked && canSend) {
            Text(stringResource(R.string.ui_send))
        }
    }
}
