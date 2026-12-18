package com.openmausbot.companion.ui

import android.content.ClipData
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.Message
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

internal const val DESKTOP_DOWNLOAD = "https://startupbot.ai/en/download/"

internal fun Message.needsComputerHelp(notice: String): Boolean =
    role == Message.Role.BOT && kind == Message.Kind.TEXT &&
        (computerNeeded ?: (parentId != null && id == "$parentId-answer" &&
            (text == notice || text == "This task needs a computer.")))

@Composable
internal fun ComputerHelp(messageId: String) {
    val browser = LocalUriHandler.current
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    var copied by remember(messageId) { mutableStateOf(false) }
    var noBrowser by remember(messageId) { mutableStateOf(false) }
    LaunchedEffect(copied) {
        if (copied) {
            delay(2000)
            copied = false
        }
    }
    Text(
        stringResource(R.string.mobile_computer_options),
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        TextButton(onClick = {
            noBrowser = try {
                browser.openUri(DESKTOP_DOWNLOAD)
                false
            } catch (_: IllegalArgumentException) {
                true
            }
        }) { Text(DESKTOP_DOWNLOAD.removePrefix("https://")) }
        TextButton(onClick = {
            scope.launch {
                clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("StartupBot Desktop", DESKTOP_DOWNLOAD)))
                copied = true
            }
        }) { Text(stringResource(if (copied) R.string.ui_copied else R.string.mobile_copy_link)) }
    }
    if (noBrowser) Text(stringResource(R.string.mobile_browser_unavailable))
}
