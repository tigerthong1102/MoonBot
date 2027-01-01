// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import android.content.ClipData
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.DraftBlockCardData
import com.openmausbot.companion.core.DraftBlockEditState
import com.openmausbot.companion.core.DraftBlockSaveReceipt
import com.openmausbot.companion.core.DraftBlockEditorIdentity
import com.openmausbot.companion.core.Message
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

internal class DraftBlockEditor(block: DraftBlockCardData) {
    val edit = mutableStateOf(DraftBlockEditState(block.text, editedAt = block.editedAt))
    val saving = mutableStateOf(false)
    val failed = mutableStateOf(false)
}

// LazyColumn may dispose a row during a save. Private edits must stay out of saved state.
internal class DraftBlockEditors(
    val owner: DraftBlockEditorIdentity,
    val threadId: String,
    val scope: CoroutineScope,
) {
    private val rows = mutableMapOf<Pair<String, String>, DraftBlockEditor>()

    fun editor(messageId: String, block: DraftBlockCardData): DraftBlockEditor =
        rows.getOrPut(messageId to block.botId) { DraftBlockEditor(block) }

    fun retain(messages: List<Message>) {
        if (rows.isEmpty()) return
        val loaded = messages.associateBy { it.id }
        rows.entries.removeAll { (key, editor) ->
            val current = loaded[key.first]
            val edit = editor.edit.value
            if (current != null) {
                current.publishedPage != null || current.draftBlock?.botId != key.second ||
                    current.role != Message.Role.BOT || current.kind != Message.Kind.TEXT
            } else {
                !editor.saving.value && !edit.awaitingConfirmation && edit.text == edit.saved
            }
        }
    }
}

internal val LocalDraftBlockEditors = compositionLocalOf<DraftBlockEditors?> { null }

@Composable
internal fun rememberDraftBlockEditors(
    owner: DraftBlockEditorIdentity,
    threadId: String,
    clearRevision: Long? = null,
): DraftBlockEditors {
    val scope = rememberCoroutineScope()
    return remember(owner, threadId, clearRevision, scope) { DraftBlockEditors(owner, threadId, scope) }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun NativeDraftBlockCard(
    block: DraftBlockCardData,
    canEdit: Boolean,
    useText: ((String) -> Unit)?,
    messageId: String? = null,
    owner: DraftBlockEditorIdentity? = null,
    threadId: String? = null,
    save: suspend (String) -> DraftBlockSaveReceipt?,
) {
    val editors = LocalDraftBlockEditors.current?.takeIf {
        it.owner == owner && it.threadId == threadId && messageId != null
    }
    val editor = remember(editors, owner, threadId, messageId, block.botId) {
        if (editors != null && messageId != null) editors.editor(messageId, block) else DraftBlockEditor(block)
    }
    var edit by editor.edit
    val writable = canEdit && edit.canAdvanceRevision
    val text = edit.text
    var saving by editor.saving
    var failed by editor.failed
    var copied by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboard.current
    val valid = DraftBlockCardData.accepts(text)
    LaunchedEffect(editor, block) {
        edit = edit.observe(block.text, block.editedAt)
    }
    Card(Modifier.fillMaxWidth().testTag("native-draft-block")) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(block.title?.takeIf { it.isNotEmpty() } ?: stringResource(R.string.draft_block_title),
                style = MaterialTheme.typography.titleSmall)
            if (edit.editedAt != null) Text(stringResource(R.string.draft_block_edited),
                style = MaterialTheme.typography.labelSmall)
            if (writable) {
                OutlinedTextField(
                    value = text, onValueChange = { edit = edit.copy(text = it, awaitingConfirmation = false, hasConflict = edit.hasConflict && it != edit.saved); copied = false },
                    label = { Text(stringResource(R.string.draft_block_title)) },
                    enabled = !saving, minLines = 4, maxLines = 8,
                    modifier = Modifier.fillMaxWidth().testTag("native-draft-block-text"),
                )
            } else {
                SelectionContainer { Text(edit.saved) }
            }
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                if (writable && text != edit.saved) {
                    Button(enabled = valid && !saving && !edit.awaitingConfirmation && !edit.hasConflict && block.editedAt == edit.editedAt, onClick = {
                        val submitted = text
                        val baseline = edit
                        edit = edit.beginSave()
                        saving = true
                        failed = false
                        (editors?.scope ?: scope).launch {
                            try {
                                val receipt = save(submitted)
                                val authoritative = receipt?.draftBlock
                                failed = receipt?.matches(block.botId, baseline.editedAt) != true
                                if (!failed) {
                                    edit = if (authoritative != null) edit.confirm(submitted, authoritative)
                                        else edit.confirmLegacy(submitted)
                                }
                            }
                            catch (cancel: CancellationException) { throw cancel }
                            catch (_: Exception) { failed = true }
                            finally { saving = false }
                        }
                    }, modifier = Modifier.testTag("native-draft-block-save")) {
                        Text(stringResource(R.string.ui_save))
                    }
                    TextButton(enabled = !saving, onClick = { edit = edit.cancel(); failed = false; copied = false }) {
                        Text(stringResource(R.string.ui_cancel))
                    }
                    if (saving) CircularProgressIndicator()
                }
                androidx.compose.material3.IconButton(onClick = {
                    scope.launch {
                        clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("Draft", if (writable) text else edit.saved)))
                        copied = true
                    }
                }) { CopyGlyph(copied, R.string.ui_copy) { copied = false } }
                if (writable && useText != null) {
                    TextButton(enabled = valid && !saving, onClick = { useText(text) },
                        modifier = Modifier.testTag("native-draft-block-use")) {
                        Text(stringResource(R.string.draft_block_use))
                    }
                }
            }
            if (writable && edit.hasConflict) {
                Text(stringResource(R.string.draft_block_edited), style = MaterialTheme.typography.labelSmall)
                SelectionContainer { Text(edit.saved) }
            } else if (edit.awaitingConfirmation) Text(stringResource(R.string.ui_pending), style = MaterialTheme.typography.bodySmall)
            else if (failed) Text(stringResource(R.string.draft_block_save_failed),
                color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
        }
    }
}
