package com.openmausbot.companion.ui

import android.net.Uri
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
        if (pending != null) expanded = true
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
    TextButton(onClick = { save(current.name, !current.paused) }) {
        Text(stringResource(if (current.paused) R.string.twin_profile_resume else R.string.twin_profile_pause))
    }
    Text(stringResource(R.string.twin_profile_export_help))
    if (pending == null) {
        Button(enabled = !current.paused && !memoryEditing, onClick = { if (canAccess()) choose() }) { Text(stringResource(R.string.twin_profile_export)) }
    } else {
        Button(enabled = !current.paused, onClick = {
            if (!canAccess()) return@Button
            try {
                val bytes = store.exportLessons().toByteArray(Charsets.UTF_8)
                if (!canAccess()) return@Button
                val stream = resolver.openOutputStream(pending, "wt") ?: error("Unavailable destination")
                stream.use { it.write(bytes) }
                clear(); failed = false
            } catch (_: Exception) { failed = true }
        }) { Text(stringResource(R.string.twin_profile_write)) }
        TextButton(onClick = clear) { Text(stringResource(R.string.twin_profile_cancel)) }
    }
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
