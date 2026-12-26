package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import com.openmausbot.companion.R
import com.openmausbot.companion.core.*
import kotlinx.coroutines.launch

@Composable
internal fun PageReviewRequestView(
    session: Session, hint: PageReviewHint, thread: String, message: String,
    connectionId: String?, epoch: Long, stream: Long, publishing: Boolean = false,
) {
    if (connectionId == null) return
    val state by session.state.collectAsState()
    val bot = state.bots.singleOrNull { it.threadId == thread } ?: return
    val source = PageReviewSource(connectionId, epoch, stream, bot.id, thread, message, hint, publishing)
    key(source) { PageReviewControls(session, source) }
}

@Composable
private fun PageReviewControls(session: Session, source: PageReviewSource) {
    val scope = rememberCoroutineScope()
    val requests by session.pageReviewRequests.collectAsState()
    val request = requests[source]
    val receipt = request?.receipt
    val publishing = source.publishing
    var page by remember { mutableStateOf<PageReviewCandidate?>(null) }
    var probed by remember { mutableStateOf(false) }
    var probing by remember { mutableStateOf(false) }
    var probeFailed by remember { mutableStateOf(false) }
    var choosing by remember { mutableStateOf(false) }
    var selected by remember { mutableStateOf("owner") }

    suspend fun probe(showFailure: Boolean) {
        if (probing || receipt != null) return
        probing = true
        try {
            val candidate = session.pageReviewCandidate(source)
            page = candidate
            probeFailed = showFailure && (candidate == null || (request != null && request.manifest != candidate.manifest))
            probed = true
        } finally {
            probing = false
        }
    }
    LaunchedEffect(source) { probe(false) }

    val candidate = page
    val enabled = !probing && request?.busy != true
    val label = stringResource(if (publishing) R.string.private_publish_request else R.string.page_review_request)
    val check = stringResource(if (publishing) R.string.private_publish_check else R.string.page_review_check)
    Column(modifier = Modifier.testTag(if (publishing) "transcript.privatePublish" else "transcript.pageReview")) {
        if (receipt != null) {
            val state = when (receipt.state) {
                "pending", "reviewing", "executing" -> if (publishing) R.string.private_publish_pending else R.string.page_review_pending
                "published" -> R.string.private_publish_published
                "uncertain" -> R.string.private_publish_uncertain
                "reviewed" -> R.string.page_review_reviewed
                else -> if (publishing) R.string.private_publish_closed else R.string.page_review_closed
            }
            Text(stringResource(state))
            if (receipt.state in listOf("pending", "reviewing", "executing")) {
                TextButton(enabled = enabled, onClick = {
                    session.performPageReview(source, PageReviewAction.Check(receipt.id))
                }) { Text(check) }
            }
        } else if (candidate != null && (request == null || request.manifest == candidate.manifest)) {
            TextButton(enabled = enabled, onClick = {
                selected = request?.visibility ?: "owner"
                choosing = true
            }) { Text(label) }
        } else if (probed) {
            TextButton(enabled = enabled, onClick = { scope.launch { probe(true) } }) { Text(check) }
        }
        if (probeFailed || request?.failed == true) Text(stringResource(R.string.page_review_unavailable))
    }
    if (choosing && candidate != null && receipt == null) {
        AlertDialog(
            onDismissRequest = { choosing = false },
            title = { Text(label) },
            text = {
                Column {
                    Text(candidate.title)
                    Text(stringResource(R.string.page_review_version, candidate.rev))
                    Text(stringResource(if (publishing) R.string.private_publish_note else R.string.page_review_note))
                    // A retry may only confirm the same audience, using the original key.
                    val choices = when {
                        request != null -> listOf(request.visibility)
                        publishing -> listOf("owner")
                        else -> listOf("owner", "public")
                    }
                    for (choice in choices) {
                        TextButton(onClick = { selected = choice }) {
                            val audience = stringResource(if (choice == "owner") R.string.page_review_owner else R.string.page_review_public)
                            Text((if (selected == choice) "✓ " else "") + audience)
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(enabled = enabled, onClick = {
                    choosing = false
                    session.performPageReview(source, PageReviewAction.Submit(candidate, selected))
                }) { Text(label) }
            },
            dismissButton = { TextButton(onClick = { choosing = false }) { Text(stringResource(android.R.string.cancel)) } },
        )
    }
}
