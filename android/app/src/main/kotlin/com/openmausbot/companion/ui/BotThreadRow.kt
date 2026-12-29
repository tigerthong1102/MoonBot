// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.BotTask
import com.openmausbot.companion.core.Chat
import com.openmausbot.companion.core.ThreadDigest
import com.openmausbot.companion.core.displayTitle
import com.openmausbot.companion.core.isArchived
import com.openmausbot.companion.core.isClosed
import com.openmausbot.companion.core.isSnoozed
import com.openmausbot.companion.core.isWaitingOnTeammate
import com.openmausbot.companion.core.isWorking
import com.openmausbot.companion.core.listStamp

@Composable
internal fun BotTask.localizedTitle(): String = displayTitle(stringResource(R.string.ui_thread_untitled))

@Composable
internal fun Chat.localizedThreadTitle(): String =
    threadTitle(stringResource(R.string.ui_thread_untitled), stringResource(R.string.ui_chat))

internal fun BotTask.runtimeLabel(queued: Boolean = false): Int? = when {
    activity == "waiting-on-you" -> R.string.ui_waiting_on_you
    isWaitingOnTeammate -> R.string.ui_thread_teammate
    isWorking -> R.string.ui_attention_working
    activity == "queued" || queued -> R.string.ui_attention_queued
    else -> null
}

@Composable
internal fun BotThreadRow(
    task: BotTask,
    preview: ThreadDigest? = LocalThreadRows.current[task.threadId],
    selected: Boolean = false,
    modifier: Modifier = Modifier,
    now: Long = System.currentTimeMillis(),
    queued: Boolean = false,
) {
    val runtime = task.runtimeLabel(queued)
    val unread = preview?.unread ?: (task.unread == true)
    val snoozed = task.isSnoozed(now)
    val dimmed = (task.isClosed || task.isArchived || snoozed) && runtime == null && task.unread != true
    val foldedState = when {
        task.isClosed -> stringResource(R.string.ui_thread_closed)
        task.isArchived -> stringResource(R.string.ui_archived)
        snoozed -> stringResource(R.string.ui_thread_snoozed)
        else -> null
    }
    Row(
        modifier = modifier
            .fillMaxWidth()
            .unreadState(unread)
            .semantics(mergeDescendants = true) {
                this.selected = selected
                if (dimmed) foldedState?.let { stateDescription = it }
            }
            .padding(vertical = 3.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text(
                    text = task.localizedTitle(),
                    modifier = Modifier.padding(end = CompanionSpacing.small),
                    fontSize = CompanionType.title,
                    fontWeight = listWeight(unread),
                    color = listColor(unread),
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                if (preview != null) ThreadStamp(preview)
            }
            if (preview != null) ThreadExcerpt(preview)
            if (runtime != null) {
                Text(stringResource(runtime), fontSize = CompanionType.detail, fontWeight = FontWeight.Medium, color = secondaryTint)
            }
            val byline = listOfNotNull(
                if (preview?.at == null) RelativeStamp.updated(task.listStamp, locale = LocalConfiguration.current.locales[0])
                    .takeIf { it.isNotEmpty() } else null,
                if (task.pinned == true) stringResource(R.string.ui_pinned) else null,
                when {
                    task.closedBy != null -> stringResource(R.string.ui_thread_closer, task.closedBy?.name.orEmpty())
                    task.isArchived || snoozed -> foldedState
                    else -> task.openedBy?.let { stringResource(R.string.ui_thread_opener, it.name) }
                },
            ).joinToString(" · ")
            if (byline.isNotEmpty()) {
                Text(
                    byline,
                    fontSize = CompanionType.detail,
                    color = secondaryTint,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        if (selected) {
            Icon(
                Icons.Filled.CheckCircle,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.primary,
                modifier = Modifier.size(20.dp),
            )
        }
    }
}
