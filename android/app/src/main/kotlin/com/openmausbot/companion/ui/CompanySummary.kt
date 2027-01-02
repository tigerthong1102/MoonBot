package com.openmausbot.companion.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import com.openmausbot.companion.R
import com.openmausbot.companion.core.CompanyIndex
import com.openmausbot.companion.core.CompanyMemoryAccess
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.APIError
import com.openmausbot.companion.core.CompanyOperation
import com.openmausbot.companion.core.CompanyRegistration
import com.openmausbot.companion.core.CompanyRegistrationAccess
import com.openmausbot.companion.core.CompanyRecord
import com.openmausbot.companion.core.CompanyProfileInput
import com.openmausbot.companion.core.CompanyWorkspace
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

internal fun companyEntryAllowed(mobile: Boolean, planOnly: Boolean, status: Session.Status, attempt: String?) =
    mobile && !planOnly && status == Session.Status.Live && !attempt.isNullOrBlank()

internal val Exception.invalidatesCompanyScope: Boolean
    get() = this is CompanyWorkspace.ScopeChanged ||
        (this is APIError.Status && code == 409 && serverMessage in setOf("account_changed", "history_changed"))

internal sealed interface CompanyAccess {
    class Granted(
        val scopeKey: String,
        val perform: (suspend (CompanyOperation) -> CompanyRecord)? = null,
        val registration: CompanyRegistrationAccess? = null,
        val memory: CompanyMemoryAccess? = null,
        val read: suspend () -> CompanyIndex?,
    ) : CompanyAccess
    data object NotEnabled : CompanyAccess
    data object Failed : CompanyAccess
}

@Composable
internal fun CompanyEntry(session: Session, draft: CompanyDraftBuffer, presented: () -> Boolean) {
    // The picker pauses the activity. A reconnect may replace the panel before the result arrives.
    val launchFile = rememberCompanyFileLauncher(draft)
    val connection = session.connection.collectAsState().value ?: return
    val epoch = session.clientEpoch.collectAsState().value
    val attempt = session.companyReadScope.collectAsState().value
    val status by session.status.collectAsState()
    val state by session.state.collectAsState()
    if (!companyEntryAllowed(connection.isMobileAccount, state.planOnly, status, attempt)) return
    val active by rememberUpdatedState(presented)
    fun current() = active() && session.clientEpoch.value == epoch && session.companyReadScope.value == attempt &&
        session.connection.value?.let { it.id == connection.id && it.isMobileAccount } == true &&
        session.status.value == Session.Status.Live && !session.state.value.planOnly
    key(session, connection.id, epoch, attempt) {
        CompanySummaryPanel(::current, draft, launchFile) { visible ->
            try {
                val workspace = session.companyWorkspace(connection.id, requireNotNull(attempt), draft.scopeKey, visible)
                CompanyAccess.Granted(workspace.scopeKey, workspace.perform, workspace.registration, workspace.memory) { workspace.index }
            } catch (error: APIError.Status) {
                if (error.invalidatesCompanyScope) throw error
                if (error.code == 404 || (error.code == 403 && error.serverMessage == "opc_disabled"))
                    CompanyAccess.NotEnabled else CompanyAccess.Failed
            }
        }
    }
}

// Incomplete profiles and legal identifiers may survive rotation in memory, never in saved state.
internal class CompanyDraftModel : ViewModel() {
    private data class Bond(val session: Session, val connection: String?, val epoch: Long)
    private var bond: Bond? = null
    private var current = CompanyDraftBuffer()

    fun forConnection(session: Session, id: String?, epoch: Long): CompanyDraftBuffer {
        val next = Bond(session, id, epoch)
        if (bond != next) {
            clear()
            bond = next
        }
        return current
    }

    val edited: Boolean get() = current.edited
    fun unchangedSinceSelection(): () -> Boolean {
        val draft = current
        val scope = draft.scopeKey
        val profile = draft.input
        val registrations = draft.registrations.toMap()
        val names = draft.renames.toMap()
        val memories = draft.memories.toMap()
        return {
            current === draft && draft.scopeKey == scope && draft.input === profile &&
                draft.registrations.toMap() == registrations && draft.renames.toMap() == names &&
                draft.memories.toMap() == memories
        }
    }

    fun clear() {
        current.discard()
        current = CompanyDraftBuffer()
        bond = null
    }

    override fun onCleared() = clear()
}

internal class CompanyDraftBuffer {
    var scopeKey by mutableStateOf<String?>(null)
        private set
    var input by mutableStateOf<CompanyProfileInput?>(null)
    val registrations = mutableStateMapOf<String, CompanyRegistration>()
    val registrationFields = mutableStateMapOf<String, List<RegistrationField>>()
    val registrationWrites = mutableMapOf<String, CompanyRegistration>()
    val renames = mutableStateMapOf<String, CompanyOperation.Rename>()
    val memories = mutableStateMapOf<String, MemoryDraft>()
    val files = CompanyFilePicker()
    private data class Attempt(val name: String, val prior: Set<String>)
    private var attempt by mutableStateOf<Attempt?>(null)
    val uncertain: Boolean get() = attempt != null
    val edited: Boolean get() = input != null || registrations.isNotEmpty() || renames.isNotEmpty() || memories.isNotEmpty()

    fun authorize(key: String, index: CompanyIndex) {
        if (scopeKey != key || !index.canManageProfiles) discard()
        scopeKey = key
        if (registrations.isNotEmpty() || registrationWrites.isNotEmpty() || renames.isNotEmpty() || memories.isNotEmpty()) {
            val ids = index.companies.mapTo(mutableSetOf()) { it.id }
            (registrations.keys + registrationWrites.keys).filterNot { it in ids }.forEach { clearRegistration(it) }
            renames.keys.filterNot { it in ids }.forEach { renames.remove(it) }
            memories.keys.filterNot { it in ids }.forEach { memories.remove(it) }
        }
    }

    fun beginCreate(profile: CompanyProfileInput, index: CompanyIndex) {
        attempt = Attempt(profile.name.trim(), index.companies.mapTo(mutableSetOf()) { it.id })
    }

    fun possibleDuplicate(name: String, index: CompanyIndex): Boolean {
        val pending = attempt ?: return false
        return name.trim().equals(pending.name, true) && index.companies.any {
            it.id !in pending.prior && it.name.trim().equals(pending.name, true)
        }
    }

    fun clearCreation() {
        input = null
        attempt = null
    }

    fun clearRegistration(id: String) {
        registrations.remove(id)
        registrationFields.remove(id)
        registrationWrites.remove(id)
    }

    fun discard() {
        clearCreation()
        registrations.clear()
        registrationFields.clear()
        registrationWrites.clear()
        renames.clear()
        memories.clear()
        files.clear()
        scopeKey = null
    }
}

@Composable
internal fun CompanySummaryPanel(
    current: () -> Boolean,
    draft: CompanyDraftBuffer = remember { CompanyDraftBuffer() },
    launchFile: CompanyFileLauncher = rememberCompanyFileLauncher(draft),
    authorize: suspend (() -> Boolean) -> CompanyAccess,
) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val dictation = LocalCompanion.current.dictation
    val focus = LocalFocusManager.current
    val phase by lifecycle.currentStateAsState()
    var open by remember { mutableStateOf(false) }
    var scopeKey by remember { mutableStateOf<String?>(null) }
    var index by remember { mutableStateOf<CompanyIndex?>(null) }
    var loading by remember { mutableStateOf(true) }
    var notEnabled by remember { mutableStateOf(false) }
    var ticket by remember { mutableIntStateOf(0) }
    var query by remember { mutableStateOf("") }
    var workspace by remember { mutableStateOf<CompanyAccess.Granted?>(null) }
    var record by remember { mutableStateOf<CompanyRecord?>(null) }
    var pending by remember { mutableStateOf<CompanyOperation?>(null) }
    var editing by remember { mutableStateOf(false) }
    var registrationOpen by remember { mutableStateOf(false) }
    var memoryOpen by remember { mutableStateOf(false) }
    var privateBusy by remember { mutableStateOf(false) }
    var transfer by remember { mutableStateOf<CompanyFileRequest?>(null) }
    var failedWrite by remember { mutableStateOf(false) }
    fun clear() {
        pending = null
        registrationOpen = false
        memoryOpen = false
        privateBusy = false
        transfer = null
        record = null
        workspace = null
        editing = false
        failedWrite = false
        ticket++
        open = false
        scopeKey = null
        index = null
        loading = true
        notEnabled = false
        query = ""
    }
    // Hidden screens may retain only unsaved drafts. All reads require fresh authorization on return.
    DisposableEffect(lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_PAUSE || event == Lifecycle.Event.ON_STOP) clear()
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    val resumed = phase == Lifecycle.State.RESUMED
    val returned = draft.files.returned
    LaunchedEffect(resumed, returned) {
        if (!resumed || returned == null) return@LaunchedEffect
        draft.files.clear()
        if (current() && returned.scope == draft.scopeKey) {
            clear()
            transfer = returned
            open = true
        }
    }
    val ink = MaterialTheme.colorScheme.primary
    Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp)
        .clip(MaterialTheme.shapes.medium).background(MaterialTheme.colorScheme.surfaceVariant)
        .testTag("my-company").clickable(enabled = resumed && !open, role = Role.Button) {
            if (!open && lifecycle.currentState == Lifecycle.State.RESUMED && current()) {
                dictation.stop()
                focus.clearFocus()
                ticket++
                open = true
            }
        }.heightIn(min = 48.dp).padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Canvas(Modifier.size(22.dp)) {
            val u = size.minDimension / 24f
            drawRect(ink, Offset(5*u, 3*u), Size(14*u, 18*u), style = Stroke(1.8f*u))
            for (y in listOf(6, 11)) for (x in listOf(8, 13)) drawRect(ink, Offset(x*u, y*u), Size(3*u, 2.5f*u))
            drawRect(ink, Offset(10*u, 16*u), Size(4*u, 5*u))
            drawLine(ink, Offset(2*u, 21*u), Offset(22*u, 21*u), 1.8f*u)
        }
        Text(stringResource(R.string.company_index_title), Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null)
    }
    if (!open) return
    if (!resumed || !current()) {
        LaunchedEffect(Unit) { clear() }
        return
    }
    val request = ticket
    fun visible() = open && request == ticket && lifecycle.currentState == Lifecycle.State.RESUMED && current()
    fun expire() {
        if (visible()) {
            draft.discard()
            clear()
        }
    }
    LaunchedEffect(open, request, lifecycle) {
        if (!visible()) return@LaunchedEffect
        loading = true
        index = null
        workspace = null
        val response = try {
            val access = authorize(::visible)
            currentCoroutineContext().ensureActive()
            if (!visible()) return@LaunchedEffect
            when (access) {
                CompanyAccess.NotEnabled -> {
                    draft.discard()
                    notEnabled = true
                    query = ""
                    null
                }
                CompanyAccess.Failed -> null
                is CompanyAccess.Granted -> {
                    if (scopeKey != null && scopeKey != access.scopeKey) {
                        expire()
                        return@LaunchedEffect
                    }
                    scopeKey = access.scopeKey
                    val page = access.read()
                    if (page != null && visible()) {
                        draft.authorize(access.scopeKey, page)
                        workspace = access
                        val file = transfer
                        if (file != null && file.scope == access.scopeKey && page.canManageProfiles &&
                            access.memory != null && page.companies.any { it.id == file.company }) {
                            pending = CompanyOperation.Read(file.company)
                        } else transfer = null
                    }
                    page
                }
            }
        } catch (cancelled: CancellationException) {
            currentCoroutineContext().ensureActive()
            null
        } catch (error: Exception) {
            currentCoroutineContext().ensureActive()
            if (error.invalidatesCompanyScope) {
                expire()
                return@LaunchedEffect
            }
            null
        }
        currentCoroutineContext().ensureActive()
        if (visible()) {
            index = response
            loading = false
        }
    }
    val action = workspace?.perform
    val busy = pending != null
    fun perform(operation: CompanyOperation) {
        if (pending != null || action == null || loading || !visible()) return
        if (operation is CompanyOperation.Create) {
            val page = index ?: return
            if (draft.possibleDuplicate(operation.profile.name, page)) return
            draft.beginCreate(operation.profile, page)
        }
        pending = operation
    }
    LaunchedEffect(pending) {
        val requestAction = pending ?: return@LaunchedEffect
        if (!visible() || action == null) return@LaunchedEffect
        val result = try {
            val result = action(requestAction)
            result.forDirectory(requireNotNull(index))
        } catch (error: Exception) {
            currentCoroutineContext().ensureActive()
            if (error.invalidatesCompanyScope) {
                expire()
                return@LaunchedEffect
            }
            null
        }
        if (!visible()) return@LaunchedEffect
        pending = null
        editing = false
        record = result
        if (result == null) {
            failedWrite = requestAction !is CompanyOperation.Read
            if (requestAction is CompanyOperation.Create || requestAction is CompanyOperation.Rename) query = ""
            workspace = null
            index = null
        } else {
            if (!result.registrationAvailable || result.revoked) {
                draft.clearRegistration(result.id)
                draft.memories.remove(result.id)
            }
            memoryOpen = transfer?.company == result.id && result.registrationAvailable && !result.revoked
            if (!memoryOpen) transfer = null
            if (!result.renameAvailable || draft.renames[result.id]?.name?.trim() == result.name) draft.renames.remove(result.id)
            if (requestAction is CompanyOperation.Rename) query = ""
            if (requestAction is CompanyOperation.Create) {
                draft.clearCreation()
                query = ""
            }
        }
    }
    fun refresh() {
        if (pending == null && !loading && visible()) {
            record = null
            failedWrite = false
            loading = true
            ticket++
        }
    }
    EditableSheet(busy || privateBusy, draft.edited, { draft.discard(); clear() }, skipPartiallyExpanded = true, secure = true) { close ->
        Column(Modifier.fillMaxWidth().testTag("companySummary").imePadding().padding(horizontal = 20.dp)) {
            DismissibleSheetTitle(stringResource(R.string.company_index_title), close, enabled = !busy && !privateBusy)
            val page = index
            val companies = page?.companies.orEmpty()
            val selected = record
            if (busy) {
                CircularProgressIndicator()
                return@Column
            }
            val form = draft.input
            if (editing && form != null && action != null && page?.canManageProfiles == true) {
                CompanyEditor(form, draft.possibleDuplicate(form.name, page),
                    update = { draft.input = it },
                    onBack = { editing = false },
                    onDiscard = {
                        if (visible() && draft.input === form) {
                            draft.clearCreation()
                            editing = false
                        }
                    },
                    save = { perform(CompanyOperation.Create(form)) })
                return@Column
            }
            if (selected != null) {
                val access = workspace?.registration
                val memory = workspace?.memory
                val privateAccess = page?.canManageProfiles == true && selected.registrationAvailable && !selected.revoked
                val legal = access != null && privateAccess
                val library = memory != null && privateAccess
                val displayed = remember(selected, companies) {
                    val entries = companies.filterNot { it.id == selected.id } + CompanyIndex.Entry(selected.id, selected.name)
                    selected.copy(name = NewGroupRules.companyLabels(entries).getValue(selected.id))
                }
                fun invalidate(changedOwner: Boolean) {
                    if (changedOwner) expire() else if (visible()) clear()
                }
                if (memoryOpen && library) {
                    CompanyMemoryEditor(displayed, draft, memory, { privateBusy = it }, ::invalidate, ::visible,
                        launchFile, { transfer.also { transfer = null } }) { memoryOpen = false }
                } else if (registrationOpen && legal) {
                    RegistrationEditor(displayed, draft, access, { privateBusy = it }, ::invalidate) { registrationOpen = false }
                } else {
                    CompanyDetails(selected, displayed.name, draft, page, ::refresh, ::perform,
                        if (legal) ({ registrationOpen = true }) else null, if (library) ({ memoryOpen = true }) else null)
                }
                return@Column
            }
            val sheetFocus = LocalFocusManager.current
            val labels = remember(companies) { NewGroupRules.companyLabels(companies) }
            val matches = remember(companies, query) {
                companies.filter { NewGroupRules.matchesLabel(labels.getValue(it.id), query) }
            }
            val locale = companyLocale()
            LazyColumn(Modifier.fillMaxWidth().weight(1f, fill = false).testTag("company-list"),
                contentPadding = PaddingValues(vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (page != null && (companies.size > 1 || query.isNotEmpty())) item(key = "search") {
                    OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth(),
                        label = { Text(stringResource(R.string.ui_search) + " · " + stringResource(R.string.company_index_title)) },
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                        keyboardActions = KeyboardActions(onSearch = { sheetFocus.clearFocus() }),
                        singleLine = true)
                }
                if (notEnabled) item {
                    Text(stringResource(R.string.company_index_not_enabled))
                } else item(key = "refresh") {
                    TextButton(enabled = !loading, onClick = {
                        sheetFocus.clearFocus()
                        refresh()
                    }) { Text(stringResource(R.string.company_index_refresh)) }
                }
                if (failedWrite || draft.uncertain) item { Text(stringResource(R.string.company_write_uncertain)) }
                if (page?.canManageProfiles == true && action != null) item(key = "create") {
                    FilledTonalButton(onClick = {
                        if (visible()) {
                            sheetFocus.clearFocus()
                            if (draft.input == null) draft.input = CompanyProfileInput(locale = locale)
                            editing = true
                        }
                    }, modifier = Modifier.testTag("company-create")) {
                        Text(stringResource(if (draft.input == null) R.string.company_create else R.string.ui_continue))
                    }
                }
                if (loading) item { CircularProgressIndicator() }
                if (!loading && !notEnabled && page == null) item { Text(stringResource(R.string.company_index_unavailable)) }
                if (page?.reviewOnly == true) item {
                    Text(stringResource(if (page.canManageProfiles) R.string.company_work_review_only
                        else R.string.company_index_review_only), style = MaterialTheme.typography.bodySmall)
                }
                if (page != null && matches.isEmpty()) item {
                    Text(stringResource(if (companies.isEmpty()) R.string.company_index_empty else R.string.ui_nothing_matches))
                }
                items(matches, key = { "company-" + it.id }) { company ->
                    val label = labels.getValue(company.id)
                    if (action == null) Text(label, Modifier.padding(vertical = 6.dp))
                    else TextButton(onClick = {
                        sheetFocus.clearFocus()
                        perform(CompanyOperation.Read(company.id))
                    }, modifier = Modifier.fillMaxWidth()) {
                        Column(Modifier.weight(1f)) {
                            Text(label)
                            if (company.id in draft.registrations || company.id in draft.renames || company.id in draft.memories) {
                                Text(stringResource(R.string.draft_block_title), style = MaterialTheme.typography.labelSmall)
                            }
                        }
                        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null)
                    }
                }
            }
        }
    }
}
