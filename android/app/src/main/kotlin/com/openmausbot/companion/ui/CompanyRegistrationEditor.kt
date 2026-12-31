package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.APIError
import com.openmausbot.companion.core.BusinessRegistration
import com.openmausbot.companion.core.CompanyRecord
import com.openmausbot.companion.core.CompanyRegistration
import com.openmausbot.companion.core.CompanyRegistrationAccess
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

internal enum class RegistrationField(val title: Int, val tag: String, val value: (BusinessRegistration) -> String) {
    Name(R.string.company_legal_name, "name", BusinessRegistration::legalName),
    Number(R.string.company_number, "number", BusinessRegistration::number),
    Authority(R.string.company_authority, "authority", BusinessRegistration::authority),
    Date(R.string.company_issued_on, "date", BusinessRegistration::issuedOn),
}

private fun CompanyRegistration.confirms(write: CompanyRegistration): Boolean =
    id == write.id && revision == write.revision + 1 && registration == write.registration?.normalized

private fun CompanyRegistration.matchesDraft(edits: CompanyRegistration?): Boolean =
    if (registration == null) edits == null
    else edits != null && id == edits.id && revision == edits.revision && registration == edits.registration?.normalized

@Composable
internal fun RegistrationEditor(
    record: CompanyRecord,
    draft: CompanyDraftBuffer,
    access: CompanyRegistrationAccess,
    setBusy: (Boolean) -> Unit,
    invalidate: (changedOwner: Boolean) -> Unit,
    back: () -> Unit,
) {
    val scope = remember(record.id) { draft.scopeKey }
    if (scope == null || scope != draft.scopeKey || record.revoked || !record.registrationAvailable) return
    var snapshot by remember(record.id) { mutableStateOf<CompanyRegistration?>(null) }
    var pending by remember(record.id) { mutableStateOf<CompanyRegistration?>(null) }
    var loading by remember(record.id) { mutableStateOf(true) }
    var failure by remember(record.id) { mutableIntStateOf(R.string.usage_missing) }
    var pausedOnWrite by remember(record.id) { mutableStateOf(false) }
    val paused = record.paused || pausedOnWrite
    val canWrite by rememberUpdatedState(!paused && !record.revoked && record.registrationAvailable)
    var conflict by remember(record.id) { mutableStateOf(false) }
    var saved by remember(record.id) { mutableStateOf(false) }
    var deleting by remember { mutableStateOf(false) }
    var leaving by remember { mutableStateOf(false) }
    var discarding by remember { mutableStateOf(false) }
    val focus = LocalFocusManager.current
    val edits = draft.registrations[record.id]?.takeIf { it.id == record.id }
    fun request(change: CompanyRegistration?) {
        if (scope != draft.scopeKey || loading || change != null && paused) return
        focus.clearFocus()
        pending = change
        loading = true
        setBusy(change != null)
    }
    LaunchedEffect(loading, record.id, scope) {
        if (!loading || scope != draft.scopeKey) return@LaunchedEffect
        val change = pending
        if (change != null && paused) {
            pending = null
            loading = false
            setBusy(false)
            return@LaunchedEffect
        }
        if (change != null && !change.matchesDraft(edits)) {
            invalidate(false)
            return@LaunchedEffect
        }
        val write = change ?: draft.registrationWrites[record.id]
        val result = try {
            access(record.id, change) {
                require(canWrite && scope == draft.scopeKey && draft.registrations[record.id] === edits)
                draft.registrationWrites[record.id] = requireNotNull(change)
            }.also {
                require(it.id == record.id && (edits == null || it.revision >= edits.revision))
                require(change == null || it.confirms(change))
            }
        } catch (error: Exception) {
            currentCoroutineContext().ensureActive()
            if (scope != draft.scopeKey) return@LaunchedEffect
            val status = error as? APIError.Status
            val denied = status?.code == 401 || status?.code == 403 || status?.code == 404
            if (change != null && (error is IllegalArgumentException ||
                status != null && status.code in 400..499 && status.code != 408)) {
                draft.registrationWrites.remove(record.id)
            }
            if (denied || error.invalidatesCompanyScope || error is IllegalArgumentException) {
                if (denied) draft.clearRegistration(record.id)
                invalidate(error.invalidatesCompanyScope)
                return@LaunchedEffect
            }
            failure = when {
                status?.code == 409 && status.serverMessage == "opc_changed" -> {
                    conflict = true
                    R.string.company_registration_changed
                }
                status?.code == 409 && status.serverMessage == "opc_paused" -> {
                    pausedOnWrite = true
                    R.string.company_index_review_only
                }
                change != null -> R.string.company_write_uncertain
                else -> R.string.usage_missing
            }
            null
        }
        currentCoroutineContext().ensureActive()
        if (scope != draft.scopeKey) return@LaunchedEffect
        snapshot = result
        saved = false
        if (result != null) {
            if (draft.registrations[record.id] !== edits || draft.registrationWrites[record.id] !== write) {
                invalidate(false)
                return@LaunchedEffect
            }
            draft.registrationWrites.remove(record.id)
            if (write != null && result.confirms(write) && write.matchesDraft(edits)) {
                saved = true
                draft.clearRegistration(record.id)
            }
        }
        pending = null
        loading = false
        setBusy(false)
    }
    if (discarding) DiscardEditsDialog(onCancel = { discarding = false }, onDiscard = {
        if (scope == draft.scopeKey) draft.clearRegistration(record.id)
        conflict = false
        discarding = false
        if (leaving) back()
    })
    if (deleting) AlertDialog(
        title = { Text(stringResource(R.string.company_registration_delete)) },
        text = { Text(record.name) },
        onDismissRequest = { deleting = false },
        dismissButton = { TextButton(onClick = { deleting = false }) { Text(stringResource(R.string.ui_cancel)) } },
        confirmButton = { TextButton(modifier = Modifier.testTag("registration-delete-confirm"), onClick = {
            deleting = false
            if (edits == null) snapshot?.let { request(it.copy(registration = null)) }
        }) { Text(stringResource(R.string.ui_delete_9)) } },
    )
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)) {
        TextButton(onClick = {
            if (edits == null) back() else {
                leaving = true
                discarding = true
            }
        }, enabled = !loading, modifier = Modifier.testTag("registration-back")) { Text(stringResource(R.string.ui_back)) }
        Text(record.name, style = MaterialTheme.typography.titleLarge)
        Text(stringResource(R.string.company_registration), style = MaterialTheme.typography.titleMedium)
        Text(stringResource(R.string.company_registration_note), style = MaterialTheme.typography.bodySmall)
        if (loading) {
            CircularProgressIndicator()
            return@Column
        }
        val current = snapshot
        if (current == null) {
            Text(stringResource(failure))
            TextButton(onClick = { request(null) }, modifier = Modifier.testTag("registration-refresh")) {
                Text(stringResource(R.string.ui_refresh))
            }
            return@Column
        }
        val original = current.registration ?: BusinessRegistration()
        val changed = edits != null && (conflict || edits.revision != current.revision)
        val readOnly = paused || changed
        var input by remember(current, readOnly) { mutableStateOf<BusinessRegistration?>(null) }
        val form = if (readOnly) original else input ?: edits?.registration ?: original
        if (paused) Text(stringResource(R.string.company_index_review_only))
        if (changed) Text(stringResource(R.string.company_registration_changed))
        if (saved) Text(stringResource(R.string.ui_ken_status_updated), modifier = Modifier.testTag("registration-updated"))
        fun update(next: BusinessRegistration) {
            if (scope != draft.scopeKey || readOnly || loading) return
            saved = false
            input = next
            val fields = RegistrationField.entries.filter { it.value(next).trim() != it.value(original).trim() }
            if (fields.isEmpty()) draft.clearRegistration(record.id)
            else {
                // Compare with the verified baseline, never with a later read that may have erased private fields.
                draft.registrationFields[record.id] = fields
                draft.registrations[record.id] = current.copy(registration = next)
            }
        }
        @Composable fun field(title: Int, tag: String, value: String, max: Int,
                              invalid: Boolean = false, edit: (String) -> Unit) {
            val allowed = if (title == R.string.company_legal_name || title == R.string.company_authority)
                BusinessRegistration.naturalText(value, max) else BusinessRegistration.allowed(value, max)
            OutlinedTextField(value, edit, modifier = Modifier.fillMaxWidth().testTag(tag),
                keyboardOptions = KeyboardOptions(autoCorrectEnabled = false),
                isError = invalid || !allowed,
                singleLine = true, readOnly = readOnly, label = { Text(stringResource(title)) })
            if (value.length > max) Text("${value.length}/$max", color = MaterialTheme.colorScheme.error)
        }
        field(R.string.company_legal_name, "registration-name", form.legalName, 160, !readOnly && edits != null && form.legalName.isBlank()) {
            update(form.copy(legalName = it))
        }
        field(R.string.company_number, "registration-number", form.number, 80) { update(form.copy(number = it)) }
        field(R.string.company_authority, "registration-authority", form.authority, 160) { update(form.copy(authority = it)) }
        field(R.string.company_issued_on, "registration-date", form.issuedOn, 10, !form.validDate) { update(form.copy(issuedOn = it)) }
        if (readOnly && edits?.registration != null) {
            val old = requireNotNull(edits.registration)
            val fields = draft.registrationFields[record.id].orEmpty()
            if (fields.isNotEmpty()) Text(stringResource(R.string.draft_block_title), style = MaterialTheme.typography.titleMedium)
            for (field in fields) {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(stringResource(field.title), style = MaterialTheme.typography.labelMedium,
                        modifier = Modifier.testTag("registration-draft-label-${field.tag}"))
                    SelectionContainer {
                        Text(field.value(old).ifBlank { "—" }, modifier = Modifier.testTag("registration-draft-${field.tag}"))
                    }
                }
            }
            TextButton(onClick = { leaving = false; discarding = true }, modifier = Modifier.testTag("registration-discard")) {
                Text(stringResource(R.string.ui_discard_edits))
            }
        }
        if (!readOnly) {
            Button(onClick = { request(current.copy(registration = form.normalized)) },
                enabled = edits != null && form.valid && form.normalized != original,
                modifier = Modifier.testTag("registration-save")) { Text(stringResource(R.string.ui_save)) }
            if (current.registration != null) {
                TextButton(onClick = { deleting = true }, enabled = edits == null, modifier = Modifier.testTag("registration-delete")) {
                    Text(stringResource(R.string.ui_delete_9), color = MaterialTheme.colorScheme.error)
                }
            }
        }
    }
}
