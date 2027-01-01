package com.openmausbot.companion.ui

import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import com.openmausbot.companion.R

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun EditableSheet(
    busy: Boolean,
    edited: Boolean,
    onClose: () -> Unit,
    content: @Composable (requestClose: () -> Unit) -> Unit,
) {
    var confirming by remember { mutableStateOf(false) }
    val isSaving by rememberUpdatedState(busy)
    val hasEdits by rememberUpdatedState(edited)
    fun canClose(): Boolean {
        if (isSaving) return false
        if (hasEdits) confirming = true
        return !hasEdits
    }
    val requestClose: () -> Unit = { if (canClose()) onClose() }
    val sheet = rememberModalBottomSheetState(
        confirmValueChange = { it != SheetValue.Hidden || canClose() },
    )
    ModalBottomSheet(onDismissRequest = requestClose, sheetState = sheet) {
        content(requestClose)
    }
    if (confirming && !busy && edited) {
        DiscardEditsDialog(onCancel = { confirming = false }, onDiscard = { if (!isSaving) onClose() })
    }
}

@Composable
internal fun DiscardEditsDialog(onCancel: () -> Unit, onDiscard: () -> Unit) {
    AlertDialog(
        onDismissRequest = onCancel,
        title = { Text(stringResource(R.string.ui_discard_changes)) },
        dismissButton = {
            TextButton(onClick = onCancel, modifier = Modifier.testTag("discard-edits-cancel")) {
                Text(stringResource(R.string.ui_cancel))
            }
        },
        confirmButton = {
            TextButton(onClick = onDiscard) { Text(stringResource(R.string.ui_discard_edits)) }
        },
    )
}
