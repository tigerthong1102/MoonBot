// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.ChatTarget
import com.openmausbot.companion.core.BotTask
import com.openmausbot.companion.core.CompanionState

@Immutable
internal data class AttentionEntry(
    val botId: String,
    val botName: String,
    val task: BotTask,
    val queued: Boolean,
    val target: ChatTarget = ChatTarget.Bot(botId, task.threadId),
) {
    fun duplicatesUnreadBot(visible: Set<ChatTarget>) =
        target is ChatTarget.Bot && target in visible && task.unread == true && attentionRank(this) == 3

    val id: String get() = if (target is ChatTarget.Room) "room:$botId:${task.threadId}" else "bot:$botId:${task.threadId}"

    fun statusLine(
        waiting: String = "Waiting on you",
        working: String = "Working",
        inQueue: String = "Queued",
        unread: String = "Unread",
    ): String = when (attentionRank(this)) {
        0 -> waiting
        1 -> working
        2 -> inQueue
        else -> unread
    }
}

internal fun CompanionState.crossBotAttention(exceptBotId: String? = null): List<AttentionEntry> {
    val entries = bots
        .filter { it.id != exceptBotId && it.hidden != true }
        .flatMap { bot ->
            attentionTasks(bot)
                .map { it to (it.activity == "queued" || pendingQueued[it.threadId].orEmpty().isNotEmpty()) }
                .filter { (task, queued) ->
                    task.activity == "waiting-on-you" || task.activity == "working" ||
                        task.busy == true || queued || task.unread == true
                }
                .map { (task, queued) -> AttentionEntry(bot.id, bot.name, task, queued) }
        }
    val channels = rooms.flatMap { room ->
        val tasks = room.tasks.orEmpty().ifEmpty {
            listOf(BotTask(room.threadId, room.name, room.createdAt, unread = room.unread))
        }
        tasks.filter { it.routineRunId == null }.mapNotNull { task ->
            val active = if (task.threadId == room.threadId && room.busyBotId != null) task.copy(busy = true) else task
            if (active.unread != true && active.busy != true && active.activity !in setOf("waiting-on-you", "working", "queued")) null
            else AttentionEntry(room.id, room.name, active, active.activity == "queued", ChatTarget.Room(room.id, active.threadId))
        }
    }
    return (entries + channels).sortedBy(::attentionRank)
}

private fun attentionTasks(bot: Bot): List<BotTask> {
    val tasks = bot.tasks ?: listOf(
        BotTask(
            threadId = bot.threadId, title = "", createdAt = bot.createdAt,
            busy = bot.busy, activity = bot.activity, unread = bot.unread,
        ),
    )
    return tasks.filter { it.routineRunId == null }
}

private fun attentionRank(entry: AttentionEntry): Int = when {
    entry.task.activity == "waiting-on-you" -> 0
    entry.task.busy == true || entry.task.activity == "working" -> 1
    entry.queued -> 2
    else -> 3
}

@Composable
internal fun AttentionRow(entry: AttentionEntry, onOpen: () -> Unit) {
    val preview = LocalThreadRows.current[entry.task.threadId]
    val unread = preview?.unread ?: (entry.task.unread == true)
    val status = entry.statusLine(
        stringResource(R.string.ui_waiting_on_you),
        stringResource(R.string.ui_attention_working),
        stringResource(R.string.ui_attention_queued),
        "",
    )
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onOpen)
            .unreadState(unread)
            .padding(horizontal = 20.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = entry.task.localizedTitle(),
                fontSize = 15.sp,
                fontWeight = listWeight(unread),
                color = listColor(unread),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = if (status.isBlank()) entry.botName else "${entry.botName} · $status",
                fontSize = 12.sp,
                color = secondaryTint,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            ThreadPreview(preview)
        }
    }
}
