package com.openmausbot.companion.ui

import android.view.WindowManager
import android.os.SystemClock
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.PhoneProvider
import com.openmausbot.companion.core.PhoneTranscript
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.storage.KeystoreTokenStore
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

internal val LocalPhoneSetup = staticCompositionLocalOf<((PhoneProvider) -> Unit)?> { null }

private class LocalSource(
    val provider: PhoneProvider, val model: String, val credential: String,
    val revision: String? = java.util.UUID.randomUUID().toString(),
) {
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

internal class PhoneDraftModel : ViewModel() {
    class Draft(val session: Any, val account: String?, val epoch: Long) {
        val text = mutableStateOf("")
        val transcript = mutableStateOf(PhoneTranscript())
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
internal fun PhoneProviderHome(requested: PhoneProvider?, account: String?, onExit: () -> Unit, onEntered: () -> Unit = {}) {
    val session = LocalCompanion.current.session
    val epoch by session.clientEpoch.collectAsState()
    val connection by session.connection.collectAsState()
    val status by session.status.collectAsState()
    if (account != connection?.id || status == Session.Status.Unauthorized) {
        LaunchedEffect(Unit) { onExit() }
        return
    }
    key(account, epoch) { PhoneHome(requested, account, epoch, onExit, onEntered) }
}

@Composable
private fun PhoneHome(requested: PhoneProvider?, account: String?, epoch: Long, onExit: () -> Unit, onEntered: () -> Unit) {
    val activity = LocalActivity.current
    val window = activity?.window
    DisposableEffect(window) {
        val flag = WindowManager.LayoutParams.FLAG_SECURE
        val added = window != null && (window.attributes.flags and flag) == 0
        if (added) window.addFlags(flag)
        onDispose { if (added) window.clearFlags(flag) }
    }
    val context = LocalContext.current.applicationContext
    val session = LocalCompanion.current.session
    val consent by session.mobileSharing.choice.collectAsState()
    val scope = rememberCoroutineScope()
    val storage = if (account == null) "personal-ai.local" else "personal-ai.account.$account"
    var catalog by remember { mutableStateOf<Map<String,List<String>>>(emptyMap()) }
    var saved by remember { mutableStateOf<LocalSource?>(null) }
    var provider by remember { mutableStateOf(requested ?: PhoneProvider.OPENAI) }
    var typed by remember { mutableStateOf("") }
    var model by remember { mutableStateOf("") }
    var editing by remember { mutableStateOf(true) }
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
    LifecycleResumeEffect(Unit) {
        foreground = true
        onPauseOrDispose {
            foreground = false
            if (confirmation == Action.SEND) confirmation = null
        }
    }
    val holder: PhoneDraftModel = viewModel()
    val conversation = remember(session, account, epoch) { holder.open(session, account, epoch) }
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
    fun select(next: PhoneProvider, input: String = "") {
        provider = next
        model = saved?.takeIf { it.provider == next }?.model ?: catalog[next.catalog]?.firstOrNull().orEmpty()
        manual = model.isNotEmpty() && model !in catalog[next.catalog].orEmpty()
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
    val bound = saved?.takeIf { typed.isEmpty() && it.provider == provider }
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
        if (!editing && !PhoneProvider.needsRefresh(checkedAt, SystemClock.elapsedRealtime())) return@LaunchedEffect
        refreshing = true
        try {
            val list = bound.provider.models(bound.credential)
            ensureActive()
            if (current() && saved === bound && provider == bound.provider && typed.isEmpty()) acceptModels(list)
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
    val unavailableModel = !provider.supportsChat(model) || verified?.contains(model.trim()) == false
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
    suspend fun store(value: LocalSource?) = withContext(Dispatchers.IO) {
        val prefs = KeystoreTokenStore.openPrefs(context)
        val expected = saved?.encode()
        check(current() && prefs.getString(storage,null) == expected)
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
                catalog = entries
                conversation.bind(existing?.provider, existing?.revision, existing?.model)
                saved = existing
                select(requested ?: existing?.provider ?: provider)
                editing = existing?.provider != provider
                ready = true
                if (!editing) {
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
        if (busy) { operation?.cancel(); return }
        if (editing && saved != null) {
            select(requireNotNull(saved).provider)
            editing = false
        } else if (messages.isNotEmpty() || draft.isNotEmpty() || typed.isNotEmpty()) confirmation = Action.EXIT
        else onExit()
    }
    BackHandler { leave() }
    fun save() {
        val input = credential()
        val previous = saved
        val next = if (previous != null && previous.provider == provider && previous.credential == input)
            LocalSource(provider, model, input, previous.revision)
        else LocalSource(provider, model, input)
        if (verified?.isEmpty() == true || !provider.accepts(next.credential, model) || unavailableModel) {
            error = R.string.phone_provider_invalid
            return
        }
        run {
            if (saved?.matches(next) != true) {
                store(next)
                conversation.bind(next.provider, next.revision, next.model)
                savedModels = verified
                saved = next
            }
            typed = ""
            editing = false
            if (current()) onEntered()
        }
    }
    val approved = account == null || session.mobileSharing.permitsStep(account, consent)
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
        fun allowed() = current() && (account == null || session.mobileSharing.permitsStep(account, token))
        fun active() = foreground && lifecycle.currentState == androidx.lifecycle.Lifecycle.State.RESUMED
        if (!active() || !allowed() || draft.isBlank() || editing || unavailableModel || refreshing) return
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
    val title = provider.title + " · " + model
    Column(Modifier.fillMaxSize().imePadding().padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(if (editing) R.string.phone_provider_key else R.string.hub_home_title),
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
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                SourceMenu(stringResource(R.string.ui_provider), provider.title,PhoneProvider.entries.map { it.title },!busy) {
                    val next = PhoneProvider.entries.first { candidate -> candidate.title == it }
                    if (provider != next) select(next)
                }
                OutlinedTextField(typed, { input ->
                    val found = PhoneProvider.detect(input)
                    if (found != null && found != provider) select(found, input)
                    else {
                        typed = input
                        catalogError = null
                        verified = savedModels.takeIf { input.isEmpty() && saved?.provider == provider }
                        checkedAt = null
                        error = null
                    }
                }, Modifier.fillMaxWidth(), enabled = !busy, singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                    visualTransformation = PasswordVisualTransformation(),
                    label = { Text(stringResource(if (saved?.provider == provider) R.string.phone_provider_replace else R.string.phone_provider_key)) })
                val origin = stringResource(if (PhoneProvider.detect(typed) != null) R.string.share_automatic else R.string.ui_provider)
                Text(origin + " · " + provider.host, style = MaterialTheme.typography.bodySmall)
                val options = verified ?: catalog[provider.catalog].orEmpty()
                val custom = stringResource(R.string.phone_provider_manual)
                SourceMenu(stringResource(R.string.ui_model), if (manual) custom else model, options + custom, !busy) {
                    if (it != custom) model = it else if (!manual) model = ""
                    manual = it == custom
                }
                if (manual) OutlinedTextField(model,{ model = it.trim() },label = { Text(custom) }, enabled = !busy, singleLine = true)
                if (model.isNotBlank() && options.isNotEmpty() && unavailableModel) Text(stringResource(R.string.phone_provider_not_listed),color = MaterialTheme.colorScheme.error)
                TextButton(onClick = {
                    val api = provider
                    val input = credential()
                    run(cancellable = true) {
                        val list = api.models(input)
                        if (current()) acceptModels(list)
                    }
                }, enabled = !busy && !refreshing && credential().length >= 8) { Text(stringResource(R.string.ui_refresh) + " · " + options.size) }
                Text(cost,style = MaterialTheme.typography.bodyMedium)
                Button(onClick = {
                    if (saved != null && saved?.matches(LocalSource(provider,model,credential())) == false) confirmation = Action.CHANGE
                    else save()
                }, Modifier.fillMaxWidth(), enabled = !busy && !refreshing && verified?.isEmpty() != true && provider.accepts(credential(),model) && !unavailableModel && (manual || model in options)) { Text(stringResource(R.string.ui_save)) }
                if (saved?.provider == provider && typed.isEmpty()) TextButton(onClick = { confirmation = Action.REMOVE },enabled = !busy && !refreshing) {
                    Text(stringResource(R.string.phone_provider_delete))
                }
            }
        } else {
            TextButton(onClick = { editing = true },enabled = !busy) {
                Text(title, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
            }
            if (unavailableModel && verified?.isEmpty() != true) TextButton(onClick = { editing = true }, enabled = !busy) {
                Text(stringResource(R.string.phone_provider_not_listed))
            }
            LaunchedEffect(messages.size) { scroll.scrollTo(scroll.maxValue) }
            Column(Modifier.weight(1f).verticalScroll(scroll),verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(cost,style = MaterialTheme.typography.bodyMedium)
                messages.forEachIndexed { index, text ->
                    if (index in transcript.boundaries) {
                        HorizontalDivider()
                        Text(stringResource(R.string.ui_new_thread), style = MaterialTheme.typography.titleSmall)
                    }
                    Text(if (index % 2 == 0) stringResource(R.string.phone_provider_you) else provider.title,
                        style = MaterialTheme.typography.labelLarge)
                    if (index % 2 == 0) Text(text) else MarkdownText(text,preserveLineBreaks = true)
                }
            }
            if (messages.isNotEmpty()) TextButton(onClick = { confirmation = Action.CLEAR },enabled = !busy) {
                Text(stringResource(R.string.phone_provider_clear))
            }
            val oversized = draft.toByteArray().size > 128_000
            if (oversized) Text(stringResource(R.string.ui_message) + " · " + draft.toByteArray().size + " B > 128 000 B", color = MaterialTheme.colorScheme.error)
            if (!approved) TextButton(onClick = { privacy = true }) { Text(stringResource(R.string.startupbot_sharing)) }
            else Row(verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(draft, { draft = it },Modifier.weight(1f),enabled = !busy,
                    label = { Text(stringResource(R.string.ui_message)) }, maxLines = 5)
                TextButton(onClick = { confirmation = Action.SEND },
                    enabled = !oversized && !busy && !refreshing && !unavailableModel && draft.isNotBlank()) {
                    Text(stringResource(R.string.ui_send))
                }
            }
        }
    }
    if (privacy) PrivacyDialog(fromComposer = true, canChangeSharing = ::current) { privacy = false }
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
            text = { Text(target) },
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
                        Action.CHANGE -> save()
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
private fun SourceMenu(label: String, value: String, choices: List<String>, enabled: Boolean, choose: (String) -> Unit) {
    var picker by remember { mutableStateOf(false) }
    OutlinedButton({ picker = true },Modifier.fillMaxWidth(),enabled = enabled && choices.isNotEmpty()) { Text("$label · $value") }
    if (picker) {
        var query by remember { mutableStateOf("") }
        AlertDialog(onDismissRequest = { picker = false },title = { Text(label) },text = {
            Column {
                OutlinedTextField(query, { query = it }, label = { Text(stringResource(R.string.ui_search)) },singleLine = true)
                LazyColumn(Modifier.heightIn(max = 320.dp)) {
                    val filtered = choices.filter { it.contains(query.trim(),true) }
                    if (filtered.isEmpty()) item { Text(stringResource(R.string.switch_no_match)) }
                    items(filtered,key = { it }) { name ->
                        TextButton(onClick = { choose(name); picker = false }, modifier = Modifier.fillMaxWidth().semantics { selected = value == name }) {
                            Text(if (value == name) "✓ " + name else name)
                        }
                    }
                }
            }
        },confirmButton = { TextButton(onClick = { picker = false }) { Text(stringResource(R.string.ui_cancel)) } })
    }
}
