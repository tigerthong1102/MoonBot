package com.openmausbot.companion.ui

import android.net.Uri
import android.provider.OpenableColumns
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.res.stringResource
import com.openmausbot.companion.R
import com.openmausbot.companion.storage.PhoneTwinSensitive
import com.openmausbot.companion.storage.PhoneTwinSensitiveContent
import com.openmausbot.companion.storage.PhoneTwinChat
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@Composable
internal fun PhoneTwinImport(store: PhoneTwinChat, file: Uri?, choose: () -> Unit, consumed: () -> Unit, changed: () -> Unit, canAccess: () -> Boolean, paused: Boolean = false, memoryEditing: Boolean = false) {
    val resolver = LocalContext.current.contentResolver
    var expanded by remember { mutableStateOf(false) }
    var transcript by remember { mutableStateOf("") }
    var filename by remember { mutableStateOf("") }
    var question by remember { mutableStateOf("") }
    var answer by remember { mutableStateOf("") }
    var selected by remember { mutableStateOf(emptyList<Pair<String,String>>()) }
    var sources by remember { mutableStateOf(emptyList<Pair<String,String>>()) }
    var inspected by remember { mutableStateOf<String?>(null) }
    var excerpts by remember { mutableStateOf(emptyList<Pair<String,String>>()) }
    var blocked by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    val pasted = stringResource(R.string.twin_import_pasted)
    fun persist() {
        if (!canAccess()) return
        try { store.saveImportDraft(PhoneTwinChat.ImportDraft(transcript, filename, question, answer, selected)) }
        catch (_: PhoneTwinSensitiveContent) { blocked = true }
        catch (_: Exception) { failed = true }
    }
    fun replace(raw: String, name: String) {
        if (!canAccess()) return
        if (raw.length > 65536 || raw.toByteArray().size > 65536) { failed = true; return }
        if (PhoneTwinSensitive.blocks(raw) || PhoneTwinSensitive.blocks(name)) {
            blocked = true
            transcript = if (name.isEmpty()) raw else ""; filename = ""; selected = emptyList(); question = ""; answer = ""
            try { store.saveImportDraft(PhoneTwinChat.ImportDraft()) } catch (_: Exception) { failed = true }
            return
        }
        val value = raw.replace("\r\n","\n").replace('\r','\n')
        failed = '\u0000' in value || value.count { it == '\n' } >= 256
        if (failed) return
        blocked = false
        question = ""; answer = ""; selected = emptyList(); filename = name
        transcript = value
        persist()
    }
    fun reload() { if (!canAccess()) return; try { sources = store.importedSources() } catch (_: Exception) { failed = true } }
    LaunchedEffect(store) {
        if (!canAccess()) return@LaunchedEffect
        try {
            val state = store.importDraft()
            transcript = state.transcript
            filename = state.name
            question = state.question
            answer = state.answer
            selected = state.selected
            expanded = transcript.isNotEmpty()
        } catch (_: Exception) { failed = true }
        reload()
    }
    LaunchedEffect(file) {
        if (!canAccess()) return@LaunchedEffect
        val uri = file ?: return@LaunchedEffect
        expanded = true
        try {
            val (raw, name) = withContext(Dispatchers.IO) {
                val bytes = resolver.openInputStream(uri)?.use { input ->
                    val output = java.io.ByteArrayOutputStream()
                    val buffer = ByteArray(8192)
                    while (true) {
                        val n = input.read(buffer)
                        if (n < 0) break
                        require(output.size() + n <= PhoneTwinDocument.maxFile)
                        output.write(buffer, 0, n)
                    }
                    output.toByteArray()
                } ?: error("Unavailable file")
                val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
                    if (it.moveToFirst()) it.getString(0) else null
                }
                val filename = requireNotNull(name)
                PhoneTwinDocument.read(bytes, filename.substringAfterLast('.').lowercase()) to filename.take(100)
            }
            if (!canAccess()) return@LaunchedEffect
            replace(raw, name)
        } catch (cancel: kotlinx.coroutines.CancellationException) { throw cancel }
        catch (_: Exception) { failed = true }
        if (canAccess()) consumed()
    }
    if (file != null) { CircularProgressIndicator(); return }
    TextButton(onClick = { expanded = !expanded }) { Text(stringResource(R.string.twin_import_title)) }
    if (expanded) Column {
        Text(stringResource(R.string.twin_import_help))
        Button(enabled = !memoryEditing, onClick = { if (canAccess()) choose() }) { Text(stringResource(R.string.twin_import_choose)) }
        OutlinedTextField(transcript, { replace(it, "") }, maxLines = 5, visualTransformation = if (blocked) PasswordVisualTransformation() else VisualTransformation.None, label = { Text(stringResource(R.string.twin_import_transcript)) })
        val lines = remember(transcript) { transcript.lines().map { it.trim() }.filter { it.isNotEmpty() } }
        if (!blocked && lines.isNotEmpty()) {
            LineSelector(R.string.twin_import_question, lines, listOf("Q:", "Hỏi:"), question) { question = it; persist() }
            LineSelector(R.string.twin_import_answer, lines, listOf("A:", "Đáp:"), answer) { answer = it; persist() }
            Button(enabled = question.isNotEmpty() && answer.isNotEmpty() && selected.none { it.first == question } && selected.size < 128,
                onClick = { selected = selected + (question to answer); question = ""; answer = ""; persist() }) { Text(stringResource(R.string.twin_import_add)) }
        }
        if (transcript.isNotEmpty()) TextButton(onClick = { replace("", "") }) { Text(stringResource(R.string.twin_import_discard)) }
        selected.forEach { Text(it.first + "\n" + it.second) }
        if (selected.isNotEmpty()) Button(enabled = !paused, onClick = {
            if (!canAccess()) return@Button
            try { store.importLessons(filename.ifBlank { pasted }, selected); replace("", ""); reload(); changed() }
            catch (_: PhoneTwinSensitiveContent) { blocked = true }
            catch (_: Exception) { failed = true }
        }) { Text(stringResource(R.string.twin_import_approve)) }
        sources.forEach { (id, name) ->
            TextButton(onClick = {
                if (!canAccess()) return@TextButton
                if (inspected == id) { inspected = null; excerpts = emptyList() }
                else try { excerpts = store.importedExcerpts(id); inspected = id } catch (_: Exception) { failed = true }
            }) { Text(name) }
            if (inspected == id) {
                excerpts.forEach { Text(it.first + "\n" + it.second) }
                TextButton(onClick = {
                    if (!canAccess()) return@TextButton
                    try { store.withdrawImport(id); inspected = null; excerpts = emptyList(); reload(); changed() }
                    catch (_: Exception) { failed = true }
                }) { Text(stringResource(R.string.twin_import_withdraw)) }
            }
        }
        if (blocked) Text(stringResource(R.string.phone_twin_sensitive))
        if (failed) Text(stringResource(R.string.twin_import_error))
    }
}

@Composable
private fun LineSelector(label: Int, lines: List<String>, prefixes: List<String>, current: String, select: (String) -> Unit) {
    var opened by remember { mutableStateOf(false) }
    androidx.compose.foundation.layout.Box {
        TextButton(onClick = { opened = true }) { Text(stringResource(label) + if (current.isEmpty()) "" else "\n$current") }
        DropdownMenu(expanded = opened, onDismissRequest = { opened = false }) {
            lines.forEach { line ->
                val value = line.removePrefix(prefixes.firstOrNull { line.startsWith(it) } ?: "").trim()
                if (value.isNotEmpty() && value.length <= 2000) DropdownMenuItem(text = { Text(line) }, onClick = { select(value); opened = false })
            }
        }
    }
}
