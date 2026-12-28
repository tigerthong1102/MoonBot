// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.BotTask
import com.openmausbot.companion.core.Chat
import com.openmausbot.companion.core.ChatSummary
import com.openmausbot.companion.core.forTask
import com.openmausbot.companion.core.threadGroups

internal fun rosterThreadRows(
    summaries: List<ChatSummary>,
    query: String,
    untitled: String,
    queuedThreadIds: Set<String> = emptySet(),
): List<ChatSummary> {
    val visible = RosterLayout.rows(summaries, query)
    if (query.trimStart().startsWith("@")) return visible
    val matching = visible.mapTo(mutableSetOf()) { it.id }
    return summaries.filter { summary ->
        summary.id in matching || (summary.chat as? Chat.BotChat)?.bot
            ?.threadGroups(matching = query, queuedThreadIds = queuedThreadIds, untitled = untitled)?.isNotEmpty() == true
    }
}

@Composable
internal fun BotThreadTree(
    bot: Bot,
    query: String,
    expanded: Boolean,
    collapsedFolders: Set<String>,
    creating: Boolean,
    onToggle: () -> Unit,
    onToggleFolder: (String) -> Unit,
    onCreate: () -> Unit,
    onManage: () -> Unit,
    onOpen: (Chat) -> Unit,
    queuedThreadIds: Set<String> = emptySet(),
    inlineControls: Boolean = false,
) {
    val searching = query.isNotBlank()
    val isExpanded = searching || expanded
    val now = rememberSnoozeNow(bot.tasks.orEmpty())
    val groups = bot.threadGroups(
        matching = if (bot.name.contains(query, ignoreCase = true)) "" else query,
        now = now,
        queuedThreadIds = queuedThreadIds,
        untitled = stringResource(R.string.ui_thread_untitled),
    )
    val count = bot.threadGroups(queuedThreadIds = queuedThreadIds).sumOf { it.tasks.size }
    val description = stringResource(R.string.ui_s_threads, bot.name)
    val disclosure = stringResource(if (isExpanded) R.string.ui_expanded else R.string.ui_collapsed)
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = CompanionSpacing.section, end = 16.dp, bottom = if (isExpanded) 6.dp else 0.dp),
    ) {
        if (!inlineControls) Row(verticalAlignment = Alignment.CenterVertically) {
            Row(
                modifier = Modifier
                    .weight(1f)
                    .testTag("threads-toggle.${bot.id}")
                    .semantics(mergeDescendants = true) {
                        contentDescription = description
                        stateDescription = "$disclosure · $count"
                    }
                    .clickable(enabled = !searching, role = Role.Button, onClick = onToggle)
                    .heightIn(min = 48.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                DisclosureIcon(isExpanded)
                Text(stringResource(R.string.ui_threads), fontSize = 13.sp, fontWeight = FontWeight.Medium, color = secondaryTint)
                Text(count.toString(), fontSize = 13.sp, color = secondaryTint)
            }
            if (isExpanded) ThreadActions(bot, creating, onCreate, onManage)
        }
        if (isExpanded) {
            groups.forEach { group ->
                val folder = group.project
                if (folder == null) {
                    ThreadLinks(group.tasks, bot, now, queuedThreadIds, onOpen)
                } else {
                    val key = "${bot.id}:${folder.id}"
                    val folderExpanded = searching || key !in collapsedFolders
                    val folderState = stringResource(if (folderExpanded) R.string.ui_expanded else R.string.ui_collapsed)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("thread-folder.$key")
                            .semantics(mergeDescendants = true) {
                                contentDescription = folder.name
                                stateDescription = folderState
                            }
                            .clickable(enabled = !searching, role = Role.Button) { onToggleFolder(key) }
                            .heightIn(min = 48.dp),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        DisclosureIcon(folderExpanded)
                        Text(folder.emoji?.takeIf { it.isNotBlank() } ?: "📁", fontSize = 13.sp)
                        Text(
                            folder.name,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Medium,
                            color = secondaryTint,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    if (folderExpanded) {
                        Column(Modifier.padding(start = 8.dp)) { ThreadLinks(group.tasks, bot, now, queuedThreadIds, onOpen) }
                    }
                }
            }
        }
    }
}

@Composable
private fun ThreadLinks(
    tasks: List<BotTask>,
    bot: Bot,
    now: Long,
    queuedThreadIds: Set<String>,
    onOpen: (Chat) -> Unit,
) {
    tasks.forEach { task ->
        val projected = bot.forTask(task.threadId)
        if (projected != null) {
            BotThreadRow(
                task,
                now = now,
                queued = task.threadId in queuedThreadIds,
                modifier = Modifier
                    .testTag("thread.${task.threadId}")
                    .clickable(role = Role.Button) { onOpen(Chat.BotChat(projected)) }
                    .heightIn(min = 48.dp)
                    .padding(vertical = 3.dp),
            )
        }
    }
}

@Composable
private fun DisclosureIcon(expanded: Boolean) {
    Icon(
        if (expanded) Icons.Filled.KeyboardArrowDown else Icons.AutoMirrored.Filled.KeyboardArrowRight,
        contentDescription = null,
        tint = secondaryTint,
        modifier = Modifier.size(16.dp),
    )
}

@Composable
internal fun ThreadActions(bot: Bot, creating: Boolean, onCreate: () -> Unit, onManage: () -> Unit) {
    TouchTarget(
        onClick = onCreate,
        enabled = !creating,
        size = 48.dp,
        contentDescription = stringResource(R.string.ui_new_thread_with, bot.name),
    ) {
        Icon(Icons.Filled.Add, contentDescription = null, tint = secondaryTint)
    }
    TouchTarget(
        onClick = onManage,
        size = 48.dp,
        contentDescription = stringResource(R.string.ui_manage_s_threads, bot.name),
    ) {
        Icon(Icons.Filled.MoreVert, contentDescription = null, tint = secondaryTint)
    }
}
