// Modified for StartupBot.
package com.openmausbot.companion.ui

import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.openmausbot.companion.R
import com.openmausbot.companion.core.NativeFileReviewScope
import com.openmausbot.companion.core.NativeFileReviewSend
import com.openmausbot.companion.core.NativeFileReviewSnapshot
import com.openmausbot.companion.core.Session
import kotlinx.coroutines.launch

@Composable
internal fun NativeFileReviewSheet(session: Session, scope: NativeFileReviewScope, onDismiss: () -> Unit) {
    val state by session.state.collectAsState()
    val active by session.pairedReadStreamLive.collectAsState()
    val streamEpoch by session.pairedReadStreamEpoch.collectAsState()
    val clientEpoch by session.clientEpoch.collectAsState()
    val connection by session.connection.collectAsState()
    val status by session.status.collectAsState()
    val current = active && streamEpoch == scope.streamEpoch && clientEpoch == scope.clientEpoch &&
        connection?.id == scope.connectionId && status == Session.Status.Live &&
        state.visibleTranscript(scope.target.threadId).any { it.id == scope.target.messageId } && session.nativeFileReviewIsCurrent(scope)
    var snapshot by remember(scope) { mutableStateOf<NativeFileReviewSnapshot?>(null) }
    var selected by remember(scope) { mutableStateOf(TextFieldValue("")) }
    var note by remember(scope) { mutableStateOf("") }
    var pending by remember(scope) { mutableStateOf<NativeFileReviewSend?>(null) }
    var attempts by remember(scope) { mutableIntStateOf(0) }
    var loading by remember(scope) { mutableStateOf(true) }
    var sending by remember(scope) { mutableStateOf(false) }
    var failed by remember(scope) { mutableStateOf(false) }
    var invalid by remember(scope) { mutableStateOf(false) }
    val jobs = rememberCoroutineScope()
    val maySend = requireChatSharing(session, scope)
    LaunchedEffect(scope) {
        val result = session.loadNativeFileReview(scope)
        if (session.nativeFileReviewIsCurrent(scope)) {
            snapshot = result
            selected = TextFieldValue(result?.source.orEmpty())
        }
        loading = false
    }
    LaunchedEffect(current) {
        if (!current) {
            invalid = true; snapshot = null; selected = TextFieldValue(""); note = ""; pending = null; loading = false
        }
    }
    val candidate = remember(snapshot, selected.selection, note, pending) {
        pending ?: snapshot?.stage(selected.selection.min, selected.selection.max, note)
    }
    val priorAttempts = maxOf(attempts, candidate?.let { session.nativeFileReviewAttempts(it, scope) } ?: 0)
    Dialog(
        onDismissRequest = { if (!sending) onDismiss() },
        properties = DialogProperties(usePlatformDefaultWidth = false, dismissOnBackPress = !sending, dismissOnClickOutside = !sending),
    ) {
        Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.surface) {
            Column(Modifier.fillMaxSize().systemBarsPadding().imePadding().padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(stringResource(R.string.native_file_review_title), modifier = Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
                    androidx.compose.material3.IconButton(onClick = onDismiss, enabled = !sending) { CompactGlyph(R.string.ui_done) }
                }
                when {
                    !current || invalid -> Text(stringResource(R.string.native_file_review_scope_changed))
                    loading -> LinearProgressIndicator(Modifier.fillMaxWidth())
                    snapshot == null -> Text(stringResource(R.string.native_file_review_unavailable))
                    else -> {
                        Text(stringResource(R.string.native_file_review_select), color = MaterialTheme.colorScheme.onSurfaceVariant)
                        BasicTextField(
                            value = selected,
                            onValueChange = { next -> if (pending == null && !sending && next.text == selected.text) selected = next },
                            readOnly = true,
                            enabled = pending == null && !sending,
                            textStyle = TextStyle(color = MaterialTheme.colorScheme.onSurface, fontSize = 15.sp),
                            modifier = Modifier.weight(1f).fillMaxWidth().border(1.dp, MaterialTheme.colorScheme.outline).padding(8.dp).verticalScroll(rememberScrollState()),
                        )
                        candidate?.let { Text(it.quote, maxLines = 3, style = MaterialTheme.typography.bodySmall) }
                        OutlinedTextField(
                            value = note, onValueChange = { note = it }, label = { Text(stringResource(R.string.native_file_review_note)) },
                            enabled = pending == null && !sending, minLines = 2, maxLines = 4, modifier = Modifier.fillMaxWidth(),
                        )
                        if (failed || priorAttempts > 0 && !sending) Text(stringResource(R.string.native_file_review_unknown), color = MaterialTheme.colorScheme.error)
                        Button(
                            onClick = {
                                val exact = candidate ?: return@Button
                                if (sending || !session.nativeFileReviewIsCurrent(scope) || priorAttempts >= 2) return@Button
                                if (!maySend()) return@Button
                                sending = true
                                jobs.launch {
                                    try {
                                        if (!maySend()) return@launch
                                        pending = exact
                                        if (session.sendNativeFileReview(exact, scope)) {
                                            onDismiss()
                                        } else {
                                            attempts = session.nativeFileReviewAttempts(exact, scope)
                                            failed = attempts > 0
                                            if (!failed) pending = null
                                        }
                                    } finally {
                                        sending = false
                                    }
                                }
                            },
                            enabled = current && !invalid && !sending && priorAttempts < 2 && candidate != null,
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            if (sending) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
                            Text(stringResource(if (pending == null && priorAttempts == 0) R.string.native_file_review_send else R.string.native_file_review_retry))
                        }
                    }
                }
            }
        }
    }
}
