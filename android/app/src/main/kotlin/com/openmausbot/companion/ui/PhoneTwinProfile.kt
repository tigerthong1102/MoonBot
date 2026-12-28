package com.openmausbot.companion.ui

import android.net.Uri
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import com.openmausbot.companion.R
import com.openmausbot.companion.storage.PhoneTwinChat

@Composable
internal fun PhoneTwinProfile(store: PhoneTwinChat, pending: Uri?, choose: () -> Unit, clear: () -> Unit, changed: () -> Unit, canAccess: () -> Boolean, deleted: () -> Unit, memoryEditing: Boolean = false) {
    val resolver = LocalContext.current.contentResolver
    var expanded by remember { mutableStateOf(false) }
    var delete by remember { mutableStateOf(false) }
    var current by remember { mutableStateOf(PhoneTwinChat.Profile()) }
    var name by remember { mutableStateOf("") }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(store, pending) {
        if (!canAccess()) return@LaunchedEffect
        try { current = store.profile(); name = current.name } catch (_: Exception) { failed = true }
        if (pending != null) {
            expanded = true
            try {
                check(canAccess() && !current.paused)
                val bytes = store.exportLessons().toByteArray(Charsets.UTF_8)
                if (canAccess()) withContext(Dispatchers.IO) {
                    requireNotNull(resolver.openOutputStream(pending,"wt")).use { it.write(bytes) }
                }
            } catch (cancel: kotlinx.coroutines.CancellationException) { throw cancel }
            catch (_: Exception) { failed = true }
            finally { clear() }
        }
    }
    fun save(value: String, pause: Boolean) {
        if (!canAccess()) return
        try { store.saveProfile(value, pause); current = store.profile(); name = current.name; failed = false; changed() }
        catch (_: Exception) { failed = true }
    }
    TextButton(onClick = { expanded = !expanded }) { Text(stringResource(R.string.twin_profile_title)) }
    if (current.name.isNotEmpty()) Text(current.name)
    if (!expanded) return
    Text(stringResource(R.string.twin_profile_offline))
    OutlinedTextField(name, { if (it.length <= 100) name = it }, label = { Text(stringResource(R.string.twin_profile_name)) })
    TextButton(enabled = name.isNotBlank() && name != current.name, onClick = { save(name, current.paused) }) {
        Text(stringResource(if (current.name.isEmpty()) R.string.twin_profile_create else R.string.twin_profile_save))
    }
    TextButton(enabled = !memoryEditing || current.paused, onClick = { save(current.name, !current.paused) }) {
        Text(stringResource(if (current.paused) R.string.twin_profile_resume else R.string.twin_profile_pause))
    }
    Text(stringResource(R.string.twin_profile_export_help))
    Button(enabled = pending == null && !current.paused && !memoryEditing, onClick = {
        if (canAccess()) choose()
    }) { Text(stringResource(R.string.twin_profile_export)) }
    TextButton(onClick = { delete = true }) { Text(stringResource(R.string.twin_profile_delete)) }
    if (delete) AlertDialog(onDismissRequest = { delete = false },
        text = { androidx.compose.foundation.layout.Column {
            Text(stringResource(R.string.twin_profile_delete_question))
            Text(stringResource(R.string.device_memory_deletion))
        } },
        confirmButton = { TextButton(onClick = {
            if (!canAccess()) return@TextButton
            try { store.deleteTwin(); delete = false; deleted() } catch (_: Exception) { failed = true }
        }) { Text(stringResource(R.string.twin_profile_delete)) } },
        dismissButton = { TextButton(onClick = { delete = false }) { Text(stringResource(R.string.twin_profile_cancel)) } })
    if (failed) Text(stringResource(R.string.phone_twin_failed))
}

@Composable
internal fun PhoneTwinEditAnswer(initial: String, save: (String) -> Boolean) {
    var editing by remember { mutableStateOf(false) }
    var answer by remember { mutableStateOf("") }
    if (!editing) {
        TextButton(onClick = { answer = initial; editing = true }) { Text(stringResource(R.string.twin_profile_edit)) }
    } else {
        OutlinedTextField(answer, { if (it.length <= 2000) answer = it }, label = { Text(stringResource(R.string.twin_profile_revised)) })
        Button(enabled = answer.isNotBlank(), onClick = { if (save(answer)) editing = false }) { Text(stringResource(R.string.twin_profile_review)) }
        TextButton(onClick = { editing = false }) { Text(stringResource(R.string.twin_profile_cancel)) }
    }
}
