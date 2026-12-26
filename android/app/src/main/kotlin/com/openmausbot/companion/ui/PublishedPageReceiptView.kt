package com.openmausbot.companion.ui

import android.content.ClipData
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.PublishedPagePreview
import kotlinx.coroutines.launch

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun PublishedPageReceiptView(receipt: PublishedPagePreview, visibleUrl: String?, validSource: Boolean = true, currentPublicUrl: () -> String?) {
    val clipboard = LocalClipboard.current
    val opener = LocalUriHandler.current
    val scope = rememberCoroutineScope()
    var copied by remember(receipt.publicUrl) { mutableStateOf(false) }
    var failedToOpen by remember(receipt.publicUrl) { mutableStateOf(false) }
    val status = if (!validSource) R.string.published_page_unavailable else when (receipt.state) {
        PublishedPagePreview.State.LIVE -> if (receipt.ownerOnly) R.string.published_page_private else R.string.published_page_public
        PublishedPagePreview.State.UNCERTAIN -> R.string.published_page_pending
        PublishedPagePreview.State.UNPUBLISHED -> R.string.published_page_removed
        PublishedPagePreview.State.LIMIT -> R.string.published_page_limit
        PublishedPagePreview.State.UNAVAILABLE -> R.string.published_page_unavailable
    }
    Column(Modifier.testTag("transcript.publishedPage"), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        val title = if (receipt.title.isEmpty()) stringResource(R.string.published_page_title) else receipt.title
        Text(title, style = MaterialTheme.typography.titleSmall)
        Text(stringResource(status), style = MaterialTheme.typography.bodySmall)
        if (validSource && receipt.ownerOnly && receipt.state != PublishedPagePreview.State.LIVE) Text(stringResource(R.string.published_page_private))
        val url = visibleUrl
        if (validSource && url != null && url == receipt.publicUrl) {
            Text(url, style = MaterialTheme.typography.bodySmall.copy(textDirection = TextDirection.Ltr))
            FlowRow {
                TextButton(onClick = {
                    scope.launch {
                        if (url != currentPublicUrl()) return@launch
                        clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("StartupBot", url)))
                        copied = true
                    }
                }, modifier = Modifier.testTag("publishedPage.copy")) {
                    Text(stringResource(if (copied) R.string.published_page_copied else R.string.published_page_copy))
                }
                TextButton(onClick = {
                    if (url == currentPublicUrl()) {
                        try { opener.openUri(url); failedToOpen = false } catch (_: IllegalArgumentException) { failedToOpen = true }
                    }
                }, modifier = Modifier.testTag("publishedPage.open")) { Text(stringResource(R.string.published_page_open)) }
            }
            if (failedToOpen) Text(stringResource(R.string.published_page_unavailable), style = MaterialTheme.typography.bodySmall)
        }
    }
}
