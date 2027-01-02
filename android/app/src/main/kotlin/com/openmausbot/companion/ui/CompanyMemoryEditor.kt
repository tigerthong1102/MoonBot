package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.APIError
import com.openmausbot.companion.core.CompanyIndex
import com.openmausbot.companion.core.CompanyMemory
import com.openmausbot.companion.core.CompanyMemoryAccess
import com.openmausbot.companion.core.CompanyRecord
import com.openmausbot.companion.core.MemoryAttachment
import com.openmausbot.companion.core.MemoryItem
import com.openmausbot.companion.core.MemoryRequest
import com.openmausbot.companion.core.MemoryResult
import com.openmausbot.companion.storage.PhoneTwinSensitive
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

internal data class MemoryDraft(
    val item: MemoryItem,
    val replacement: MemoryAttachment? = null,
    val scoped: Boolean = item.workIds.isNotEmpty(),
    val attempted: Set<String>? = null,
    private val generatedTitle: Boolean = false,
    private val generatedNote: Boolean = false,
    private val generatedKind: Boolean = false,
    private val original: MemoryItem = item,
) {
    val editedTitle get() = item.title.takeIf { !generatedTitle && it.trim() != original.title.trim() }
    val editedNote get() = item.note.takeIf { !generatedNote && it.trim() != original.note.trim() }
    val editedLocation get() = item.location.takeIf { it.trim() != original.location.trim() }

    fun sourceChanged(saved: MemoryItem?): Boolean =
        item.key.isNotEmpty() && (saved == null || !original.equivalent(saved))

    fun edit(next: MemoryItem, limited: Boolean = scoped): MemoryDraft {
        val changed = next.note != item.note || next.location != item.location || next.kind != item.kind ||
            next.companyIds != item.companyIds || next.workIds != item.workIds || limited != scoped
        return copy(item = if (changed) next.copy(approved = false) else next, scoped = limited, attempted = null,
            generatedTitle = generatedTitle && next.title.trim() == item.title.trim(),
            generatedNote = generatedNote && next.note.trim() == item.note.trim(),
            generatedKind = generatedKind && next.kind == item.kind)
    }

    fun removeAttachment(): MemoryDraft {
        if (replacement == null) return this
        return copy(item = item.copy(
            title = if (generatedTitle) "" else item.title,
            note = if (generatedNote) "" else item.note,
            kind = if (generatedKind) "note" else item.kind,
            approved = false,
        ), replacement = null, attempted = null, generatedTitle = false, generatedNote = false, generatedKind = false)
    }

    fun attach(attachment: MemoryAttachment): MemoryDraft {
        val fillTitle = if (replacement == null) item.title.isBlank() else generatedTitle
        val fillNote = if (replacement == null) item.note.isBlank() else generatedNote
        val fillKind = if (replacement == null) item.kind == "note" else generatedKind
        val name = attachment.file.name
        val skill = name.equals("SKILL.md", ignoreCase = true)
        val kind = when {
            !fillKind -> item.kind
            skill -> "skill"
            attachment.file.type.startsWith("image/") -> "image"
            attachment.file.type == "application/pdf" -> "file"
            else -> "note"
        }
        val excerpt = attachment.excerpt?.takeIf { kind in setOf("note", "skill") && !PhoneTwinSensitive.blocks(it) }
        val title = name.substringBeforeLast('.').takeIf { it.length in 1..120 }.orEmpty()
        return copy(item = item.copy(kind = kind, approved = false,
            title = if (fillTitle) title else item.title,
            note = if (fillNote) excerpt.orEmpty() else item.note),
            replacement = attachment, attempted = null,
            generatedTitle = fillTitle, generatedNote = fillNote, generatedKind = fillKind)
    }

    fun conflictingItem(page: CompanyMemory): MemoryItem? = if (item.key.isEmpty()) {
        attempted?.let { prior -> page.items.firstOrNull { it.key !in prior && it.title == item.title.trim() } }
    } else page.items.find { it.key == item.key && it.revision != item.revision }

    fun afterCreateFailure(status: APIError.Status?): MemoryDraft {
        if (status == null || item.key.isNotEmpty() || attempted == null) return this
        return when {
            status.code == 409 && status.serverMessage in setOf("opc_paused", "opc_busy", "opc_limit") ->
                copy(attempted = null)
            status.code == 400 && status.serverMessage == "opc_sensitive" ->
                copy(attempted = null, item = item.copy(approved = false))
            else -> this
        }
    }

    fun unavailableCompanies(page: CompanyMemory): List<String> {
        if (page.id !in item.companyIds || conflictingItem(page) != null) return emptyList()
        val original = if (item.key.isEmpty()) MemoryItem.new(page.id)
            else page.items.singleOrNull { it.key == item.key } ?: return emptyList()
        if (!page.active(original.companyIds)) return emptyList()
        val active = page.companies.filterNot { it.paused }.mapTo(mutableSetOf()) { it.id }
        return item.companyIds.filterNot { it in active }
    }

    fun removeUnavailableCompanies(page: CompanyMemory): MemoryDraft {
        val removed = unavailableCompanies(page).toSet()
        if (removed.isEmpty()) return this
        val remaining = item.companyIds - removed
        val removedWork = page.companies.filter { it.id in removed }.flatMap { it.work }.mapTo(mutableSetOf()) { it.id }
        val remainingWork = page.companies.filter { it.id in remaining }.flatMap { it.work }.mapTo(mutableSetOf()) { it.id }
        remainingWork.addAll(page.items.singleOrNull { it.key == item.key }?.workIds.orEmpty())
        val removedOnly = removedWork - remainingWork
        return edit(item.copy(companyIds = remaining, workIds = item.workIds - removedOnly))
    }

    override fun toString() = "MemoryDraft(redacted)"
}

@Composable
internal fun CompanyMemoryEditor(
    record: CompanyRecord,
    draft: CompanyDraftBuffer,
    access: CompanyMemoryAccess,
    setBusy: (Boolean) -> Unit,
    invalidate: (Boolean) -> Unit,
    visible: () -> Boolean,
    launch: (String, MemoryItem, Boolean) -> Unit,
    consumeTransfer: () -> CompanyFileRequest?,
    back: () -> Unit,
) {
    val context = LocalContext.current
    val focus = LocalFocusManager.current
    val id = record.id
    var snapshot by remember(id) { mutableStateOf<CompanyMemory?>(null) }
    var editing by remember(id) { mutableStateOf(draft.memories[id]?.item?.key) }
    var pending by remember(id) { mutableStateOf<MemoryRequest?>(MemoryRequest.Load) }
    var awaitingRefresh by remember(id) { mutableStateOf(false) }
    var transferring by remember(id) { mutableStateOf(false) }
    var message by remember(id) { mutableIntStateOf(0) }
    var deleting by remember { mutableStateOf(false) }
    var discarding by remember { mutableStateOf(false) }

    fun submit(request: MemoryRequest) {
        if (!visible() || pending != null) return
        if (request is MemoryRequest.Save) {
            val current = draft.memories[id] ?: return
            val page = snapshot ?: return
            draft.memories[id] = current.copy(attempted = page.items.mapTo(mutableSetOf()) { it.key })
        }
        focus.clearFocus()
        setBusy(request != MemoryRequest.Load)
        pending = request
    }

    suspend fun picked(page: CompanyMemory, request: CompanyFileRequest) {
        if (!visible() || id != request.company || draft.scopeKey != request.scope) return
        val item = if (request.key.isEmpty()) MemoryItem.new(id) else page.items.find { it.key == request.key }
        val existing = draft.memories[id]
        if (item == null || item.revision != request.revision ||
            existing != null && (existing.item.key != item.key || existing.item.revision != item.revision ||
                existing.sourceChanged(item))) {
            message = R.string.company_registration_changed
            return
        }
        editing = item.key
        val uri = request.uri
        if (request.failed) message = R.string.ui_open_file_failure
        if (uri == null) return
        setBusy(true)
        transferring = true
        if (request.exporting) {
            val file = access(id, MemoryRequest.Download(item)) as MemoryAttachment
            currentCoroutineContext().ensureActive()
            if (visible() && transferring && draft.scopeKey == request.scope && file.file == item.file) {
                context.writeCompanyAttachment(uri, file)
                message = R.string.ui_ken_status_updated
            }
        } else if (!record.paused && page.active(item.companyIds)) {
            val input = existing ?: MemoryDraft(item)
            val file = context.readCompanyAttachment(uri)
            currentCoroutineContext().ensureActive()
            if (visible() && transferring && draft.scopeKey == request.scope && draft.memories[id] === existing) {
                draft.memories[id] = input.attach(file)
            }
        }
    }

    LaunchedEffect(pending) {
        val action = pending ?: return@LaunchedEffect
        if (!visible()) return@LaunchedEffect
        val submitted = if (action is MemoryRequest.Save) draft.memories[id] else null
        message = 0
        try {
            if (action != MemoryRequest.Load) {
                val response = access(id, action)
                currentCoroutineContext().ensureActive()
                if (!visible() || pending !== action) return@LaunchedEffect
                check(action is MemoryRequest.Save && response is MemoryItem ||
                    action is MemoryRequest.Delete && response == MemoryResult.Deleted)
                draft.memories.remove(id)
                editing = null
                snapshot = null
                awaitingRefresh = true
                transferring = false
                setBusy(false)
                pending = MemoryRequest.Load
                return@LaunchedEffect
            }
            val page = access(id, MemoryRequest.Load) as CompanyMemory
            currentCoroutineContext().ensureActive()
            if (!visible() || pending !== action) return@LaunchedEffect
            check(page.id == id)
            snapshot = page
            if (awaitingRefresh) {
                message = R.string.ui_ken_status_updated
                awaitingRefresh = false
            }
            val transfer = consumeTransfer()
            if (transfer != null) {
                try {
                    picked(page, transfer)
                } catch (error: Exception) {
                    currentCoroutineContext().ensureActive()
                    if (error.invalidatesCompanyScope || error is APIError) throw error
                    message = if (transfer.exporting) R.string.ui_open_file_failure else R.string.ui_attach_failure
                }
            }
        } catch (error: Exception) {
            currentCoroutineContext().ensureActive()
            if (!visible() || pending !== action) return@LaunchedEffect
            val status = error as? APIError.Status
            if (error.invalidatesCompanyScope || status?.code in setOf(401, 403, 404)) {
                draft.memories.remove(id)
                invalidate(error.invalidatesCompanyScope || status?.code == 401 || status?.serverMessage == "opc_disabled")
                return@LaunchedEffect
            }
            if (submitted != null && draft.memories[id] === submitted) {
                draft.memories[id] = submitted.afterCreateFailure(status)
            }
            snapshot = null
            message = when {
                awaitingRefresh -> R.string.workspace_resource_unavailable
                status?.code == 409 && status.serverMessage == "opc_changed" -> R.string.company_registration_changed
                status?.code == 409 && status.serverMessage == "opc_limit" -> R.string.company_memory_limit
                status?.code == 409 && status.serverMessage in setOf("opc_paused", "opc_busy", "opc_locked") ->
                    R.string.company_memory_locked
                status?.code == 400 && status.serverMessage == "opc_sensitive" -> R.string.company_memory_sensitive
                action != MemoryRequest.Load -> R.string.company_write_uncertain
                else -> R.string.usage_missing
            }
        }
        if (visible() && pending === action) {
            pending = null
            transferring = false
            setBusy(false)
        }
    }

    if (pending != null) {
        if (awaitingRefresh) Text(stringResource(R.string.ui_ken_status_updated))
        CircularProgressIndicator()
        if (transferring || (pending as? MemoryRequest.Save)?.replacement != null) {
            TextButton(onClick = {
                if (awaitingRefresh) return@TextButton
                message = if (pending is MemoryRequest.Save) R.string.company_write_uncertain else R.string.usage_missing
                pending = null
                snapshot = null
                transferring = false
                setBusy(false)
            }, modifier = Modifier.testTag("memory-stop")) { Text(stringResource(R.string.ui_cancel)) }
        }
        return
    }
    val page = snapshot
    val sourceLabels = remember(page) {
        NewGroupRules.companyLabels(page?.items.orEmpty().map { CompanyIndex.Entry(it.key, it.title) })
    }
    val edit = draft.memories[id]
    if (discarding) DiscardEditsDialog(onCancel = { discarding = false }, onDiscard = {
        draft.memories.remove(id)
        editing = null
        discarding = false
        message = 0
    })
    val key = editing
    if (page != null && key != null) {
        val saved = if (key.isEmpty()) MemoryItem.new(id) else page.items.find { it.key == key }
        if (edit != null && edit.sourceChanged(saved)) {
            MemoryDraftReview(edit, record.name, saved == null, back, discard = { discarding = true })
            return
        }
        val input = edit ?: saved?.let { MemoryDraft(it) }
        if (input != null) {
            val conflict = input.conflictingItem(page)
            val editable = saved != null && !record.paused && conflict == null && page.active(saved.companyIds)
            if (deleting && editable && edit == null) {
                val companies = remember(page) {
                    NewGroupRules.companyLabels(page.companies.map { CompanyIndex.Entry(it.id, it.name) })
                }
                AlertDialog(onDismissRequest = { deleting = false },
                    title = { Text(stringResource(R.string.company_memory_delete)) },
                    text = {
                        Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(sourceLabels.getValue(saved.key))
                            Text(stringResource(R.string.company_memory_companies), style = MaterialTheme.typography.titleSmall)
                            saved.companyIds.forEach { Text(companies.getValue(it)) }
                        }
                    },
                    dismissButton = { TextButton(onClick = { deleting = false }) { Text(stringResource(R.string.ui_cancel)) } },
                    confirmButton = { TextButton(modifier = Modifier.testTag("memory-delete-confirm"), onClick = {
                        deleting = false
                        submit(MemoryRequest.Delete(saved))
                    }) { Text(stringResource(R.string.ui_delete_9), color = MaterialTheme.colorScheme.error) } })
            }
            MemoryForm(page, input, record.name, editable, edit != null, conflict, message, update = { changed ->
                if (editable && visible()) {
                    message = 0
                    if (changed == MemoryDraft(saved)) draft.memories.remove(id)
                    else draft.memories[id] = changed
                }
            }, cancel = {
                if (edit != null) discarding = true else { editing = null; message = 0 }
            }, pick = { export ->
                if (visible() && saved != null && conflict == null) launch(id, input.item, export)
            }, save = { submit(MemoryRequest.Save(input.item, input.replacement)) }, delete = { deleting = true })
            return
        }
    }

    LazyColumn(Modifier.fillMaxWidth().testTag("memory-list"), contentPadding = PaddingValues(bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item {
            TextButton(onClick = back, modifier = Modifier.testTag("memory-back")) { Text(stringResource(R.string.ui_back)) }
            Text(record.name, style = MaterialTheme.typography.titleLarge)
            Text(stringResource(R.string.company_memory), style = MaterialTheme.typography.titleMedium)
            Text(stringResource(R.string.company_memory_private), style = MaterialTheme.typography.bodySmall)
            if (awaitingRefresh) Text(stringResource(R.string.ui_ken_status_updated))
            if (message != 0) Text(stringResource(message))
            if (page != null && (record.paused || page.paused)) Text(stringResource(R.string.company_index_review_only))
            if (page != null && !record.paused && !page.paused) {
                FilledTonalButton(onClick = { editing = ""; message = 0 }, modifier = Modifier.testTag("memory-add")) {
                    Text(stringResource(R.string.ui_add))
                }
            }
            TextButton(onClick = { submit(MemoryRequest.Load) }, modifier = Modifier.testTag("memory-refresh")) {
                Text(stringResource(R.string.ui_refresh))
            }
        }
        if (page != null) {
            if (page.items.isEmpty()) item { Text(stringResource(R.string.company_memory_empty)) }
            items(page.items, key = { it.key }) { item ->
                OutlinedButton(onClick = { editing = item.key; message = 0 }, modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.fillMaxWidth()) {
                        Text(sourceLabels.getValue(item.key))
                        val permission = if (item.approved) R.string.settings_allowed else R.string.settings_only_open
                        Text(stringResource(memoryKindLabel(item.kind)) + " · Ken · " + stringResource(permission),
                            style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        }
    }
}
