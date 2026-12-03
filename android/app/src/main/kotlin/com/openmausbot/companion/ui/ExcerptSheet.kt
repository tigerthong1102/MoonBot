package com.openmausbot.companion.ui

import android.icu.text.BreakIterator
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import com.openmausbot.companion.R
import com.openmausbot.companion.core.CompanionClient
import com.openmausbot.companion.core.Message
import com.openmausbot.companion.core.Session
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

internal fun selectedExcerpt(content: String, start: Int, end: Int): String? {
    if (start < 0 || end > content.length || end - start !in 1..2000) return null
    val boundaries = BreakIterator.getCharacterInstance().apply { setText(content) }
    if (!boundaries.isBoundary(start) || !boundaries.isBoundary(end)) return null
    return content.substring(start, end).takeIf { it.isNotBlank() }
}

internal fun matchesCitation(content: String, start: Int, end: Int, quote: String): Boolean {
    if (start < 0 || end > content.length || start >= end || end - start > 2000) return false
    if (content[start].isLowSurrogate() || content[end - 1].isHighSurrogate()) return false
    return content.substring(start, end) == quote
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ExcerptSheet(session: Session, connection: String, thread: String, messages: List<Message>, refreshMillis: Long = 15_000, close: () -> Unit) {
    val active by session.connection.collectAsState()
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    if (active?.id != connection || !lifecycle.isAtLeast(Lifecycle.State.RESUMED)) return
    var owner by remember { mutableStateOf<CompanionClient.MobileHistoryScope?>(null) }
    var list by remember { mutableStateOf<CompanionClient.ExcerptList?>(null) }
    var prepared by remember { mutableStateOf<CompanionClient.ExcerptSource?>(null) }
    var unavailableTurns by remember { mutableStateOf(emptySet<String>()) }
    var sourceTurn by remember { mutableStateOf("") }
    var sourcePart by remember { mutableStateOf("") }
    var editor by remember { mutableStateOf(TextFieldValue()) }
    var citation by remember { mutableStateOf<CompanionClient.Citation?>(null) }
    var deletion by remember { mutableStateOf<CompanionClient.Excerpt?>(null) }
    var failed by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    fun clear() {
        editor = TextFieldValue()
        prepared = null
        citation = null
        deletion = null
        owner = null
        list = null
    }
    suspend fun reload(revalidate: Boolean = false) {
        if (!revalidate) clear()
        val history = session.excerptRequest(connection) { it.mobileHistoryScope() }
        if (history?.savedExcerpts != true) { clear(); failed = true; return }
        if (history != owner) clear()
        val rows = session.excerptRequest(connection) { it.excerpts(history) }
        if (rows == null) { clear(); failed = true; return }
        if (rows != list) clear()
        prepared?.let { displayed ->
            val current = session.excerptRequest(connection) { it.excerptSource(history, thread, sourceTurn, sourcePart) }
            if (current != displayed) {
                unavailableTurns = unavailableTurns + sourceTurn
                clear()
                failed = true
            }
        }
        owner = history
        list = rows
    }
    fun run(action: suspend () -> Unit) {
        if (busy) return
        busy = true
        failed = false
        scope.launch {
            try { action() }
            catch (error: CancellationException) {
                clear()
                failed = true
                throw error
            }
            finally { busy = false }
        }
    }
    LaunchedEffect(connection, thread) {
        reload()
        while (true) {
            delay(refreshMillis)
            if (!busy) {
                busy = true
                try { reload(revalidate = true) }
                catch (error: CancellationException) {
                    clear()
                    failed = true
                    kotlinx.coroutines.currentCoroutineContext().ensureActive()
                } finally { busy = false }
            }
        }
    }
    ModalBottomSheet(onDismissRequest = close) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(20.dp)) {
            Text(stringResource(R.string.excerpts), style = MaterialTheme.typography.titleLarge)
            if (failed) {
                Text(stringResource(R.string.excerpt_failed))
                TextButton(onClick = { run { reload() } }, enabled = !busy) { Text(stringResource(R.string.excerpt_reload)) }
            }
            val account = owner
            val rows = list
            if (account != null && rows != null) {
                val source = prepared
                val shown = citation
                val removing = deletion
                when {
                    removing != null -> {
                        Text(removing.quote)
                        Button(onClick = { run {
                            failed = session.excerptRequest(connection) { it.forgetExcerpt(account, removing.id, rows.revision) } == null
                            reload()
                        } }, enabled = !busy) { Text(stringResource(R.string.excerpt_confirm_delete)) }
                        TextButton(onClick = { deletion = null }, enabled = !busy) { Text(stringResource(android.R.string.cancel)) }
                    }
                    shown != null -> {
                        Text(shown.quote, style = MaterialTheme.typography.titleMedium)
                        Text(buildAnnotatedString {
                            append(shown.content)
                            addStyle(SpanStyle(fontWeight = FontWeight.Bold), shown.start, shown.end)
                        })
                        TextButton(onClick = { citation = null }) { Text(stringResource(R.string.excerpt_back)) }
                    }
                    source != null -> {
                        Text(stringResource(R.string.excerpt_select))
                        OutlinedTextField(editor, { editor = it }, readOnly = true, modifier = Modifier.fillMaxWidth())
                        val start = editor.selection.min
                        val end = editor.selection.max
                        val selected = selectedExcerpt(source.content, start, end)
                        if (selected != null) Text(selected)
                        Button(enabled = selected != null && !busy, onClick = { run {
                            failed = session.excerptRequest(connection) { it.saveExcerpt(account, thread, sourceTurn, sourcePart, source, start, end) } == null
                            reload()
                        } }) { Text(stringResource(R.string.excerpt_save)) }
                        TextButton(onClick = { prepared = null }, enabled = !busy) { Text(stringResource(android.R.string.cancel)) }
                    }
                    else -> {
                        rows.items.forEach { item ->
                            Text(item.title)
                            Text(item.quote)
                            Row {
                                TextButton(enabled = !busy, onClick = { run {
                                    citation = session.excerptRequest(connection) { it.citation(account, item.id) }?.takeIf { source ->
                                        matchesCitation(source.content, source.start, source.end, source.quote)
                                    }
                                    if (citation == null) { failed = true; reload() }
                                } }) { Text(stringResource(R.string.excerpt_source)) }
                                TextButton(enabled = !busy, onClick = { deletion = item }) { Text(stringResource(R.string.excerpt_delete)) }
                            }
                        }
                        Text(stringResource(R.string.excerpt_choose))
                        messages.filter { it.historyGeneration == account.historyGeneration && it.kind == Message.Kind.TEXT && !it.text.isNullOrBlank() }.forEach { message ->
                            val prompt = message.role == Message.Role.USER
                            val turn = if (prompt) message.id else message.parentId
                            if (turn != null && turn !in unavailableTurns) TextButton(enabled = !busy, onClick = { run {
                                sourceTurn = turn
                                sourcePart = if (prompt) "prompt" else "answer"
                                prepared = session.excerptRequest(connection) { it.excerptSource(account, thread, turn, sourcePart) }?.takeIf { it.content == message.text }
                                editor = TextFieldValue(prepared?.content.orEmpty())
                                failed = prepared == null
                            } }) { Text(message.text.orEmpty(), maxLines = 2) }
                        }
                    }
                }
            }
        }
    }
}
