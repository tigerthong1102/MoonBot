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
import androidx.compose.ui.unit.sp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.BotTask
import com.openmausbot.companion.core.Chat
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
    selected: Boolean = false,
    modifier: Modifier = Modifier,
    now: Long = System.currentTimeMillis(),
    queued: Boolean = false,
) {
    val runtime = task.runtimeLabel(queued)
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
            .semantics(mergeDescendants = true) {
                this.selected = selected
                if (dimmed) foldedState?.let { stateDescription = it }
            }
            .padding(vertical = 3.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
            Text(
                text = task.localizedTitle(),
                fontSize = 16.sp,
                fontWeight = if (task.unread == true) FontWeight.SemiBold else FontWeight.Normal,
                color = if (dimmed) secondaryTint else MaterialTheme.colorScheme.onSurface,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            if (runtime != null || task.unread == true) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    if (runtime != null) {
                        Text(
                            text = stringResource(runtime),
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            color = when (runtime) {
                                R.string.ui_waiting_on_you -> MaterialTheme.colorScheme.error
                                R.string.ui_thread_teammate -> secondaryTint
                                R.string.ui_attention_queued -> secondaryTint
                                else -> MaterialTheme.colorScheme.primary
                            },
                        )
                    }
                    if (task.unread == true) {
                        Text(
                            stringResource(R.string.ui_unread),
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            color = MaterialTheme.colorScheme.primary,
                        )
                    }
                }
            }
            val byline = listOfNotNull(
                RelativeStamp.updated(task.listStamp, locale = LocalConfiguration.current.locales[0]).takeIf { it.isNotEmpty() },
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
                    fontSize = 12.sp,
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
