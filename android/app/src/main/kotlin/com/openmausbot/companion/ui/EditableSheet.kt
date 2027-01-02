package com.openmausbot.companion.ui

import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ModalBottomSheetProperties
import androidx.compose.ui.window.SecureFlagPolicy
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.saveable.LocalSaveableStateRegistry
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
    skipPartiallyExpanded: Boolean = false,
    secure: Boolean = false,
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
        skipPartiallyExpanded = skipPartiallyExpanded,
        confirmValueChange = { it != SheetValue.Hidden || canClose() },
    )
    val security = if (secure) SecureFlagPolicy.SecureOn else SecureFlagPolicy.Inherit
    ModalBottomSheet(onDismissRequest = requestClose, sheetState = sheet,
        properties = ModalBottomSheetProperties(securePolicy = security)) {
        if (secure) CompositionLocalProvider(LocalSaveableStateRegistry provides null) { content(requestClose) }
        else content(requestClose)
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
            TextButton(onClick = onDiscard, modifier = Modifier.testTag("discard-edits-confirm")) {
                Text(stringResource(R.string.ui_discard_edits))
            }
        },
    )
}
