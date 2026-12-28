package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import com.openmausbot.companion.R
import com.openmausbot.companion.core.Chat
import com.openmausbot.companion.core.CompanionState
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.WorkspaceReview
import java.util.UUID
import kotlinx.coroutines.launch

@Composable
internal fun ReviewShelf(session: Session, state: CompanionState, open: (Chat) -> Unit) {
    val connection by session.connection.collectAsState()
    val epoch by session.clientEpoch.collectAsState()
    val status by session.status.collectAsState()
    val current = connection ?: return
    if (status == Session.Status.Unauthorized ||
        (current.pairedWithServer && !current.isMobileAccount && current.serverScopes?.contains("admin") != true)) return
    key(current.id, current.serverEnvironmentId, current.localPairingId, epoch) {
        var showing by remember { mutableStateOf(false) }
        TextButton(onClick = { showing = true }) {
            Text(stringResource(R.string.ui_pinned) + " · " + stringResource(R.string.ui_ken_status_notes))
        }
        if (showing) {
            ReviewDialog(session, current.id, state, { showing = false }) { chat ->
                if (session.connection.value?.id == current.id && session.clientEpoch.value == epoch) {
                    showing = false
                    open(chat)
                }
            }
        }
    }
}

@Composable
private fun ReviewDialog(session: Session, id: String, state: CompanionState, close: () -> Unit, open: (Chat) -> Unit) {
    var board by remember { mutableStateOf<WorkspaceReview?>(null) }
    var busy by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    var draft by remember { mutableStateOf("") }
    var editing by remember { mutableStateOf<WorkspaceReview.Note?>(null) }
    var submitted by remember { mutableStateOf<WorkspaceReview.Note?>(null) }
    var adding by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    fun sync(change: WorkspaceReview? = null, receipt: WorkspaceReview.Note? = null) {
        if (busy || (change != null && (failed || change.revision != board?.revision))) return
        if (receipt != null) submitted = receipt
        busy = true
        scope.launch {
            try {
                val result = session.workspaceReview(id, change, onDenied = close)
                failed = result == null
                if (result != null) {
                    board = result
                    submitted?.let { sent ->
                        submitted = null
                        val saved = result.notes.firstOrNull { it.id == sent.id }
                        if (saved == sent && draft == sent.text) {
                            draft = ""
                            editing = null
                        } else if (saved == sent || (saved != null && editing == null)) {
                            editing = sent
                        }
                    }
                }
            } finally { busy = false }
        }
    }

    LaunchedEffect(id) { sync() }
    val ready = !busy && !failed
    val hasDraft = editing != null || draft.isNotEmpty()
    val edited = draft != editing?.text.orEmpty()
    var confirming by remember { mutableStateOf(false) }
    fun requestClose() {
        if (busy) return
        if (edited) confirming = true else close()
    }
    Dialog(onDismissRequest = ::requestClose) {
        Surface(shape = MaterialTheme.shapes.large) {
            Column(Modifier.fillMaxWidth().padding(12.dp)) {
                Row {
                    TextButton(onClick = { sync() }, enabled = !busy) { Text(stringResource(R.string.ui_refresh)) }
                    Spacer(Modifier.weight(1f))
                    SheetCloseButton(::requestClose, enabled = !busy)
                }
                if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                if (failed) Text(stringResource(R.string.ui_run_failed), color = MaterialTheme.colorScheme.error)
                board?.let { current ->
                    val choices = current.choices(state)
                    LazyColumn {
                        item {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                TextButton(onClick = { sync(current.copy(folded = !current.folded)) }, enabled = ready) {
                                    Text(stringResource(R.string.ui_pinned) + if (current.folded) " ▸" else " ▾")
                                }
                                Spacer(Modifier.weight(1f))
                                Box {
                                    TextButton(onClick = { adding = true }, enabled = ready && choices.isNotEmpty() && current.pins.size < 64) {
                                        Text(stringResource(R.string.ui_pin))
                                    }
                                    DropdownMenu(expanded = adding, onDismissRequest = { adding = false }) {
                                        choices.forEach { item ->
                                            DropdownMenuItem(text = { Text(item.label) }, onClick = {
                                                adding = false
                                                sync(current.copy(pins = current.pins + item, folded = false))
                                            })
                                        }
                                    }
                                }
                            }
                        }
                        if (!current.folded) items(current.pins, key = { it.key }) { pin ->
                            val chat = state.bots.firstOrNull { it.hidden != true && "bot:" + it.id == pin.key }?.let { Chat.BotChat(it) }
                                ?: state.rooms.firstOrNull { "group:" + it.id == pin.key }?.let { Chat.RoomChat(it) }
                            var menu by remember { mutableStateOf(false) }
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Box(Modifier.weight(1f)) {
                                    if (chat != null) TextButton(onClick = { open(chat) }, enabled = ready && !hasDraft) { Text(pin.label) }
                                    else Text(pin.label)
                                }
                                Box {
                                    TextButton(onClick = { menu = true }, enabled = ready) { Text(stringResource(R.string.ui_edit)) }
                                    DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                                        listOf(-1, 1).forEach { step ->
                                            val moved = current.moving(pin, step)
                                            DropdownMenuItem(text = { Text(stringResource(if (step < 0) R.string.ui_move_up else R.string.ui_move_down)) },
                                                enabled = moved != current, onClick = { menu = false; sync(moved) })
                                        }
                                        DropdownMenuItem(text = { Text(stringResource(R.string.ui_remove_165)) },
                                            onClick = { menu = false; sync(current.copy(pins = current.pins - pin)) })
                                    }
                                }
                            }
                        }
                        item {
                            val original = editing
                            val valid = if (original == null) current.notes.size < 24 else original in current.notes
                            OutlinedTextField(draft, { draft = it }, enabled = !busy, maxLines = 6,
                                label = { Text(stringResource(R.string.ui_ken_status_notes)) },
                                supportingText = { Text(draft.length.toString() + "/2048") },
                                isError = draft.length > 2048 || !valid)
                            Row {
                                TextButton(enabled = ready && draft.isNotBlank() && draft.length <= 2048 && valid, onClick = {
                                    val sent = original?.copy(text = draft) ?: WorkspaceReview.Note(UUID.randomUUID().toString(), draft, false)
                                    val updated = if (original == null) current.notes + sent
                                        else current.notes.map { if (it == original) sent else it }
                                    sync(current.copy(notes = updated), sent)
                                }) { Text(stringResource(R.string.ui_save)) }
                                if (hasDraft) TextButton(enabled = !busy, onClick = { draft = ""; editing = null; submitted = null }) {
                                    Text(stringResource(R.string.twin_profile_cancel))
                                }
                            }
                        }
                        items(current.notes, key = { it.id }) { note ->
                            SelectionContainer {
                                Text(note.text, textDecoration = if (note.done) TextDecoration.LineThrough else null)
                            }
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                val doneLabel = stringResource(R.string.ui_done)
                                Checkbox(note.done, { done ->
                                    sync(current.copy(notes = current.notes.map { if (it == note) it.copy(done = done) else it }))
                                }, modifier = Modifier.semantics { contentDescription = doneLabel }, enabled = ready && editing?.id != note.id)
                                TextButton(onClick = { editing = note; draft = note.text }, enabled = ready && !hasDraft) {
                                    Text(stringResource(R.string.ui_edit))
                                }
                                TextButton(onClick = { sync(current.copy(notes = current.notes - note)) }, enabled = ready && editing?.id != note.id) {
                                    Text(stringResource(R.string.ui_delete_9))
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    if (confirming && !busy) {
        DiscardEditsDialog(onCancel = { confirming = false }, onDiscard = { if (!busy) close() })
    }
}
