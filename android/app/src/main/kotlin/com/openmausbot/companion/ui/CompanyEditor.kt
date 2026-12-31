package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.CompanyIndex
import com.openmausbot.companion.core.CompanyOperation
import com.openmausbot.companion.core.CompanyProfileInput
import com.openmausbot.companion.core.CompanyRecord
import java.util.Locale

@Composable
internal fun companyLocale(): String {
    val locale = LocalConfiguration.current.locales[0]
    return when (val code = locale.language) {
        "zh" -> if (locale.script == "Hant" || locale.country in setOf("TW", "HK", "MO")) "zh-tw" else "zh"
        "pt" -> "pt-br"
        "in" -> "id"
        else -> code.takeIf { it in CompanyProfileInput.languages } ?: "en"
    }
}

private fun languageName(code: String): String = when (code) {
    "zh" -> "简体中文"
    "zh-tw" -> "繁體中文"
    else -> Locale.forLanguageTag(code).let { it.getDisplayName(it) }
}

@Composable
private fun Field(title: Int, text: String?, tag: String, limit: Int, preview: Boolean, update: (String) -> Unit) {
    if (preview) {
        if (!text.isNullOrBlank()) {
            Text(stringResource(title), style = MaterialTheme.typography.labelLarge)
            Text(text, modifier = Modifier.fillMaxWidth())
        }
    } else {
        val length = text.orEmpty().length
        OutlinedTextField(text.orEmpty(), update, modifier = Modifier.fillMaxWidth().testTag(tag),
            label = { Text(stringResource(title)) }, singleLine = true, isError = length > limit)
        if (length > limit) Text("$length/$limit", color = MaterialTheme.colorScheme.error)
    }
}

@Composable
internal fun CompanyEditor(
    input: CompanyProfileInput,
    possibleDuplicate: Boolean,
    update: (CompanyProfileInput) -> Unit,
    onBack: () -> Unit,
    onDiscard: () -> Unit,
    save: () -> Unit,
) {
    var preview by remember { mutableStateOf(false) }
    var choosing by remember { mutableStateOf(false) }
    var discarding by remember { mutableStateOf(false) }
    val focus = LocalFocusManager.current
    if (discarding) DiscardEditsDialog(onCancel = { discarding = false }, onDiscard = {
        discarding = false
        onDiscard()
    })
    key(preview) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                TextButton(onClick = { if (preview) preview = false else onBack() },
                    modifier = Modifier.weight(1f, fill = false).testTag("company-create-back")) {
                    Text(stringResource(R.string.ui_back))
                }
                TextButton(onClick = { focus.clearFocus(); discarding = true },
                    modifier = Modifier.weight(2f, fill = false).testTag("company-create-discard")) {
                    Text(stringResource(R.string.ui_discard_edits), color = MaterialTheme.colorScheme.error)
                }
            }
            Field(R.string.company_name, input.name, "company-name", 100, preview) { update(input.copy(name = it)) }
            Box {
                TextButton(enabled = !preview, onClick = { choosing = true }) {
                    Text(stringResource(R.string.ui_language) + " · " + languageName(input.locale))
                }
                DropdownMenu(expanded = choosing, onDismissRequest = { choosing = false }) {
                    CompanyProfileInput.languages.forEach { code ->
                        DropdownMenuItem(text = { Text(languageName(code)) }, onClick = {
                            choosing = false
                            update(input.copy(locale = code))
                        })
                    }
                }
            }
            Text(stringResource(R.string.company_stage), style = MaterialTheme.typography.labelLarge)
            for ((stage, label) in listOf("new" to R.string.company_testing, "existing" to R.string.company_operating)) {
                if (preview) {
                    if (stage == input.stage) Text(stringResource(label))
                } else {
                    FilterChip(selected = input.stage == stage, onClick = { update(input.copy(stage = stage)) },
                        label = { Text(stringResource(label)) }, modifier = Modifier.testTag("company-stage-" + stage))
                }
            }
            Field(R.string.company_goal, input.goal, "company-goal", 300, preview) { update(input.copy(goal = it)) }
            Field(R.string.company_product, input.product, "company-product", 300, preview) { update(input.copy(product = it)) }
            Field(R.string.company_audience, input.audience, "company-audience", 200, preview) { update(input.copy(audience = it)) }
            Field(R.string.company_source, input.source, "company-source", 200, preview) { update(input.copy(source = it)) }
            Field(R.string.company_business, input.business, "company-business", 100, preview) { update(input.copy(business = it)) }
            if (!input.complete) Text(stringResource(R.string.company_required))
            if (possibleDuplicate) Text(stringResource(R.string.company_possible_duplicate), color = MaterialTheme.colorScheme.error)
            if (preview) {
                Button(onClick = save, enabled = input.complete && !possibleDuplicate, modifier = Modifier.testTag("company-save")) {
                    Text(stringResource(R.string.ui_save))
                }
            } else {
                Button(onClick = { focus.clearFocus(); preview = true }, enabled = input.complete && !possibleDuplicate,
                    modifier = Modifier.testTag("company-preview")) { Text(stringResource(R.string.ui_continue)) }
            }
        }
    }
}

@Composable
private fun draftTitle(kind: String): String = when (kind) {
    "brief" -> stringResource(R.string.company_brief)
    "sales" -> stringResource(R.string.company_sales)
    "marketing" -> stringResource(R.string.company_marketing)
    "week" -> stringResource(R.string.company_week)
    "cash" -> stringResource(R.string.company_cash)
    else -> "Ken"
}

@Composable
private fun CompanyRename(
    record: CompanyRecord,
    label: String,
    draft: CompanyDraftBuffer,
    perform: (CompanyOperation) -> Unit,
    close: () -> Unit,
) {
    val edit = draft.renames[record.id]
    val current = CompanyOperation.Rename(record.id, record.revision, record.name)
    val input = edit ?: current
    val stale = input.revision != record.revision
    var confirming by remember { mutableStateOf(false) }
    fun cancel() {
        if (edit == null) close() else confirming = true
    }
    if (confirming) DiscardEditsDialog(onCancel = { confirming = false }, onDiscard = {
        draft.renames.remove(record.id)
        close()
    })
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)) {
        TextButton(onClick = ::cancel) { Text(stringResource(R.string.ui_cancel)) }
        Text(stringResource(R.string.ui_rename, label), style = MaterialTheme.typography.titleLarge)
        if (stale) {
            Text(stringResource(R.string.company_rename_conflict))
            Text(input.name)
            TextButton(onClick = {
                draft.renames[record.id] = current.copy(name = input.name)
            }) { Text(stringResource(R.string.ui_edit)) }
        } else {
            OutlinedTextField(
                value = input.name,
                onValueChange = {
                    if (it == record.name) draft.renames.remove(record.id)
                    else draft.renames[record.id] = current.copy(name = it)
                },
                label = { Text(stringResource(R.string.company_name)) },
                modifier = Modifier.fillMaxWidth().testTag("company-rename-name"),
                singleLine = true,
                isError = edit != null && !input.validFor(record),
            )
            if (input.name.length > 100) Text("${input.name.length}/100", color = MaterialTheme.colorScheme.error)
            Button(onClick = { if (input.validFor(record)) perform(input) }, enabled = input.validFor(record),
                modifier = Modifier.testTag("company-rename-save")) { Text(stringResource(R.string.ui_save)) }
        }
    }
}

@Composable
internal fun CompanyDetails(record: CompanyRecord, label: String, draft: CompanyDraftBuffer,
                            directory: CompanyIndex?, back: () -> Unit, perform: (CompanyOperation) -> Unit,
                            openRegistration: (() -> Unit)?, openMemory: (() -> Unit)?) {
    var renaming by remember(record.id, record.revision) { mutableStateOf(false) }
    val readOnly = directory?.reviewOnly != false
    val canRename = directory?.canManageProfiles == true && record.renameAvailable && !record.revoked
    if (renaming && canRename) {
        CompanyRename(record, label, draft, perform) { renaming = false }
        return
    }
    var confirmPause by remember(record.id, record.revision) { mutableStateOf(false) }
    val manage = !readOnly && record.writable
    if (confirmPause) {
        AlertDialog(onDismissRequest = { confirmPause = false },
            title = { Text(label) }, text = { Text(stringResource(R.string.company_pause_warning)) },
            confirmButton = { TextButton(onClick = {
                confirmPause = false
                perform(CompanyOperation.Pause(true))
            }) { Text(stringResource(R.string.company_pause)) } },
            dismissButton = { TextButton(onClick = { confirmPause = false }) { Text(stringResource(R.string.ui_cancel)) } })
    }
    LazyColumn(Modifier.fillMaxWidth().testTag("company-detail"), contentPadding = PaddingValues(bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)) {
        item {
            TextButton(onClick = back) { Text(stringResource(R.string.ui_back)) }
            Text(label, style = MaterialTheme.typography.titleLarge)
            if (canRename) TextButton(onClick = { renaming = true }, modifier = Modifier.testTag("company-rename")) {
                Text(stringResource(R.string.company_rename))
            }
            if (!record.writable) Text(stringResource(R.string.company_stale))
            if (readOnly) Text(stringResource(if (directory?.canManageProfiles == true)
                R.string.company_work_review_only else R.string.company_index_review_only))
        }
        if (record.revoked) return@LazyColumn
        if (openRegistration != null) item {
            OutlinedButton(onClick = openRegistration, modifier = Modifier.testTag("company-registration")) {
                Text(stringResource(R.string.company_registration))
            }
        }
        if (openMemory != null) item {
            OutlinedButton(onClick = openMemory, modifier = Modifier.testTag("company-memory")) {
                Text(stringResource(R.string.company_memory))
                if (record.id in draft.memories) Text(" · " + stringResource(R.string.draft_block_title))
            }
        }
        item {
            for ((label, value) in listOf(R.string.company_business to record.businessLabel,
                R.string.company_goal to record.goal, R.string.company_priority to record.priority,
                R.string.company_deadline to record.deadline, R.string.company_blocker to record.blocker,
                R.string.company_source to record.source)) {
                if (!value.isNullOrBlank()) {
                    Text(stringResource(label), style = MaterialTheme.typography.labelLarge)
                    Text(value, Modifier.padding(bottom = 8.dp))
                }
            }
        }
        if (manage && record.pauseAvailable) item {
            OutlinedButton(onClick = {
                if (!record.paused && record.hasRemaining) confirmPause = true
                else perform(CompanyOperation.Pause(!record.paused))
            }, modifier = Modifier.testTag("company-pause")) {
                Text(stringResource(if (record.paused) R.string.company_resume else R.string.company_pause))
            }
        }
        if (manage && record.draftKinds.isNotEmpty()) {
            item { Text(stringResource(R.string.company_internal)) }
            items(record.draftKinds) { kind ->
                FilledTonalButton(onClick = { perform(CompanyOperation.Draft(kind)) },
                    modifier = Modifier.testTag("company-draft-" + kind)) { Text(draftTitle(kind)) }
            }
        }
        items(record.tasks, key = { it.id }) { task ->
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                HorizontalDivider()
                Text(draftTitle(task.kind), style = MaterialTheme.typography.titleMedium)
                Text(task.output)
                when (task.status) {
                    "accepted" -> Text(stringResource(R.string.company_accepted))
                    "rejected" -> Text(stringResource(R.string.company_rejected))
                    "review" -> if (manage && !record.paused) {
                        if (!task.incomplete) Button(onClick = { perform(CompanyOperation.Review(task.id, true)) }) {
                            Text(stringResource(R.string.company_accept))
                        }
                        TextButton(onClick = { perform(CompanyOperation.Review(task.id, false)) }) {
                            Text(stringResource(R.string.company_reject))
                        }
                    }
                }
            }
        }
    }
}
