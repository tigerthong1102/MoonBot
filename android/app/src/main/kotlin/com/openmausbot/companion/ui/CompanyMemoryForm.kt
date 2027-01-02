package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.BusinessRegistration
import com.openmausbot.companion.core.CompanyIndex
import com.openmausbot.companion.core.CompanyMemory
import com.openmausbot.companion.core.MemoryItem
import com.openmausbot.companion.storage.PhoneTwinSensitive

internal fun memoryKindLabel(kind: String) = when (kind) {
    "skill" -> R.string.company_memory_skill
    "file" -> R.string.company_memory_file
    "image" -> R.string.company_memory_photo
    "license" -> R.string.company_memory_license
    else -> R.string.native_data_type_text
}

@Composable
private fun MemoryChoice(label: String, checked: Boolean, enabled: Boolean, tag: String, change: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag(tag)
        .toggleable(checked, enabled, Role.Checkbox, onValueChange = change), verticalAlignment = Alignment.CenterVertically) {
        Checkbox(checked, onCheckedChange = null, enabled = enabled, modifier = Modifier.padding(end = 12.dp))
        Text(label, Modifier.weight(1f))
    }
}

@Composable
private fun MemoryScopes(page: CompanyMemory, draft: MemoryDraft, editable: Boolean, update: (MemoryDraft) -> Unit) {
    val item = draft.item
    val companies = remember(page) {
        NewGroupRules.companyLabels(page.companies.map { CompanyIndex.Entry(it.id, it.name) })
    }
    val work = remember(page, item.companyIds) {
        NewGroupRules.companyLabels(page.companies.filter { it.id in item.companyIds }.flatMap { company ->
            company.work.map { CompanyIndex.Entry(it.id, companies.getValue(company.id) + " · " + it.title) }
        })
    }
    val unavailable = if (editable) draft.unavailableCompanies(page) else emptyList()
    var chooser by remember { mutableIntStateOf(0) }
    fun toggleCompany(company: String, checked: Boolean) {
        val selected = if (checked) item.companyIds + company else item.companyIds - company
        val removed = page.companies.single { it.id == company }.work.map { it.id }
        val workIds = if (checked) item.workIds else item.workIds - removed.toSet()
        update(draft.edit(item.copy(companyIds = selected, workIds = workIds)))
    }
    for (section in listOf(R.string.company_memory_companies, R.string.ui_work)) {
        val isWork = section == R.string.ui_work
        val summaries = if (isWork) {
            if (!draft.scoped) listOf(stringResource(R.string.company_memory_all_work))
            else item.workIds.mapNotNull { work[it] }
        } else item.companyIds.filterNot { it in unavailable }.mapNotNull { companies[it] }
        OutlinedButton(onClick = { chooser = section }, enabled = editable,
            modifier = Modifier.fillMaxWidth().testTag(if (isWork) "memory-work" else "memory-companies")) {
            Column(Modifier.fillMaxWidth()) {
                Text(stringResource(section), style = MaterialTheme.typography.labelLarge)
                if (summaries.isNotEmpty()) Text(summaries.joinToString("\n"), style = MaterialTheme.typography.bodySmall)
            }
        }
        if (!isWork && unavailable.isNotEmpty()) {
            val paused = stringResource(R.string.ui_run_paused)
            val unknown = stringResource(R.string.routine_calendar_unknown)
            val labels = unavailable.map { id -> companies[id]?.let { "$it · $paused" } ?: unknown }
            TextButton(onClick = { update(draft.removeUnavailableCompanies(page)) },
                modifier = Modifier.testTag("memory-remove-unavailable-companies")) {
                Text(stringResource(R.string.ui_remove, labels.joinToString("\n")))
            }
        }
        if (isWork && editable && item.workIds.any { it !in work }) {
            val unknown = stringResource(R.string.ui_work) + " · " + stringResource(R.string.routine_calendar_unknown)
            TextButton(onClick = { update(draft.edit(item.copy(workIds = item.workIds.filter { it in work }))) },
                modifier = Modifier.testTag("memory-remove-unavailable-work")) {
                Text(stringResource(R.string.ui_remove, unknown))
            }
        }
    }
    if (draft.scoped && (item.workIds.isEmpty() || !page.validWork(item, draft.replacement))) {
        Text(stringResource(R.string.company_memory_scope), color = MaterialTheme.colorScheme.error)
    }
    if (chooser == 0 || !editable) return
    val isWork = chooser == R.string.ui_work
    val choices = if (isWork) work else companies.filterKeys { key -> page.companies.any { it.id == key && !it.paused } }
    var query by remember { mutableStateOf("") }
    AlertDialog(onDismissRequest = { chooser = 0 }, title = { Text(stringResource(chooser)) },
        confirmButton = { TextButton(onClick = { chooser = 0 }, modifier = Modifier.testTag("memory-scope-done")) {
            Text(stringResource(R.string.ui_done))
        } },
        text = {
            Column {
                if (choices.size > 5) OutlinedTextField(query, { query = it }, modifier = Modifier.fillMaxWidth(),
                    singleLine = true, label = { Text(stringResource(R.string.ui_search)) })
                val matches = choices.keys.filter { NewGroupRules.matchesLabel(choices.getValue(it), query) }
                LazyColumn(Modifier.fillMaxWidth().weight(1f, fill = false)) {
                    if (isWork) item {
                        MemoryChoice(stringResource(R.string.company_memory_all_work), !draft.scoped, true, "memory-all-work") {
                            update(draft.edit(item.copy(workIds = emptyList()), limited = !it))
                        }
                    }
                    if (matches.isEmpty()) item { Text(stringResource(R.string.ui_nothing_matches)) }
                    items(matches, key = { it }) { key ->
                        if (isWork) {
                            MemoryChoice(work.getValue(key), key in item.workIds, true, "memory-work-choice") { checked ->
                                val ids = if (checked) item.workIds + key else item.workIds - key
                                update(draft.edit(item.copy(workIds = ids), limited = true))
                            }
                        } else {
                            MemoryChoice(companies.getValue(key), key in item.companyIds, key != page.id, "memory-company-choice") {
                                toggleCompany(key, it)
                            }
                        }
                    }
                }
            }
        })
}

@Composable
private fun MemoryField(label: Int, value: String, max: Int, tag: String, editable: Boolean, update: (String) -> Unit) {
    val note = label == R.string.company_memory_notes
    val valid = if (note) MemoryItem.validNote(value) else BusinessRegistration.naturalText(value, max)
    OutlinedTextField(value, update, readOnly = !editable, singleLine = !note, minLines = if (note) 3 else 1,
        maxLines = if (note) 7 else 1, isError = !valid, keyboardOptions = KeyboardOptions(autoCorrectEnabled = false),
        modifier = Modifier.fillMaxWidth().testTag(tag), label = { Text(stringResource(label)) })
    if (!valid) Text("${value.length}/$max", color = MaterialTheme.colorScheme.error)
}

@Composable
internal fun MemoryDraftReview(input: MemoryDraft, name: String, missing: Boolean, back: () -> Unit, discard: () -> Unit) {
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)) {
        TextButton(onClick = back, modifier = Modifier.testTag("memory-back")) { Text(stringResource(R.string.ui_back)) }
        Text(name, style = MaterialTheme.typography.titleMedium)
        val status = stringResource(if (missing) R.string.usage_missing else R.string.ui_ken_status_updated)
        Text(stringResource(R.string.company_memory) + " · " + status)
        if (input.editedTitle != null || input.editedNote != null || input.editedLocation != null) {
            Text(stringResource(R.string.draft_block_title), style = MaterialTheme.typography.titleMedium)
        }
        @Composable fun field(label: Int, value: String?, tag: String) {
            if (value == null) return
            Text(stringResource(label), style = MaterialTheme.typography.labelMedium)
            SelectionContainer {
                Text(value.ifBlank { "—" }, modifier = Modifier.testTag(tag))
            }
        }
        field(R.string.ui_title, input.editedTitle, "memory-title")
        field(R.string.company_memory_notes, input.editedNote, "memory-note")
        field(R.string.company_memory_location, input.editedLocation, "memory-location")
        TextButton(onClick = discard, modifier = Modifier.testTag("memory-cancel")) {
            Text(stringResource(R.string.ui_discard_edits))
        }
    }
}

@Composable
internal fun MemoryForm(
    page: CompanyMemory,
    input: MemoryDraft,
    name: String,
    editable: Boolean,
    dirty: Boolean,
    conflict: MemoryItem?,
    message: Int,
    update: (MemoryDraft) -> Unit,
    cancel: () -> Unit,
    pick: (Boolean) -> Unit,
    save: () -> Unit,
    delete: () -> Unit,
) {
    val item = input.item
    val file = input.replacement?.file ?: item.file
    var choosingKind by remember { mutableStateOf(false) }
    val sensitive = remember(item.title, item.note, item.location, file?.name) {
        MemoryItem.validNote(item.note) && BusinessRegistration.naturalText(item.location, 180) && item.title.length <= 120 &&
            (PhoneTwinSensitive.blocks(item.note + "\n" + item.location) || PhoneTwinSensitive.blocks(item.title) ||
                file?.name?.let(PhoneTwinSensitive::blocks) == true)
    }
    val shareable = (item.note.isNotBlank() || item.location.isNotBlank()) && !sensitive
    val valid = dirty && (!input.scoped || item.workIds.isNotEmpty()) && (!item.approved || shareable) &&
        page.canSave(item, input.replacement)
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)) {
        TextButton(onClick = cancel, modifier = Modifier.testTag("memory-cancel")) {
            Text(stringResource(if (dirty) R.string.ui_cancel else R.string.ui_back))
        }
        Text(name, style = MaterialTheme.typography.titleMedium)
        if (message != 0) Text(stringResource(message))
        if (conflict != null || !editable && dirty) {
            Text(stringResource(R.string.company_registration_changed))
            if (conflict != null) {
                Text(listOf(conflict.title, conflict.note, conflict.location, conflict.file?.name.orEmpty())
                    .filter { it.isNotBlank() }.joinToString("\n"))
            }
            Text(stringResource(R.string.draft_block_title), style = MaterialTheme.typography.titleMedium)
        } else if (!editable) Text(stringResource(R.string.company_index_review_only))
        Box {
            FilledTonalButton(onClick = { choosingKind = true }, enabled = editable, modifier = Modifier.testTag("memory-kind")) {
                Text(stringResource(memoryKindLabel(item.kind)))
            }
            DropdownMenu(choosingKind, onDismissRequest = { choosingKind = false }) {
                MemoryItem.kinds.forEach { kind ->
                    DropdownMenuItem(text = { Text(stringResource(memoryKindLabel(kind))) }, onClick = {
                        choosingKind = false
                        update(input.edit(item.copy(kind = kind)))
                    })
                }
            }
        }
        MemoryField(R.string.ui_title, item.title, 120, "memory-title", editable) { update(input.edit(item.copy(title = it))) }
        if (editable) {
            TextButton(onClick = { pick(false) }, modifier = Modifier.testTag("memory-attach")) {
                Text(stringResource(if (item.kind == "image") R.string.ui_upload_image else R.string.chat_choose_file))
            }
            Text(stringResource(R.string.company_memory_formats), style = MaterialTheme.typography.bodySmall)
        }
        if (file != null) {
            Text(file.name)
            if (input.replacement == null && conflict == null && page.items.any { it.key == item.key }) {
                TextButton(onClick = { pick(true) }, modifier = Modifier.testTag("memory-export")) {
                    Text(stringResource(R.string.device_memory_export))
                }
            } else if (editable) {
                TextButton(onClick = { update(input.removeAttachment()) }) {
                    Text(stringResource(R.string.ui_remove_attachment, file.name))
                }
            }
        }
        MemoryField(R.string.company_memory_notes, item.note, 3000, "memory-note", editable) {
            update(input.edit(item.copy(note = it)))
        }
        MemoryField(R.string.company_memory_location, item.location, 180, "memory-location", editable) {
            update(input.edit(item.copy(location = it)))
        }
        MemoryScopes(page, input, editable, update)
        Text(stringResource(R.string.company_memory_private), style = MaterialTheme.typography.bodySmall)
        MemoryChoice(stringResource(R.string.company_memory_approve), item.approved, editable && (shareable || item.approved),
            "memory-approve") { update(input.edit(item.copy(approved = it))) }
        if (sensitive) Text(stringResource(R.string.company_memory_sensitive), color = MaterialTheme.colorScheme.error)
        if (editable) {
            Button(enabled = valid, onClick = save, modifier = Modifier.testTag("memory-save")) {
                Text(stringResource(R.string.ui_save))
            }
            if (item.key.isNotEmpty()) TextButton(enabled = !dirty, onClick = delete, modifier = Modifier.testTag("memory-delete")) {
                Text(stringResource(R.string.ui_delete_9), color = MaterialTheme.colorScheme.error)
            }
        }
    }
}
