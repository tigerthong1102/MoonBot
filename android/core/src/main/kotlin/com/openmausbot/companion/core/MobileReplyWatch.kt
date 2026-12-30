package com.openmausbot.companion.core

private const val REPLY_CLOCK_SKEW_MS = 5_000L

/** No message text, account ID or thread ID leaves the session on this signal. */
data class MobileReplySignal(val at: Long, val epoch: Long, val greeting: Long) {
    fun arrivedSince(since: Long): Boolean = at >= since - REPLY_CLOCK_SKEW_MS
}

internal class MobileReplyWatch(private val started: Long = System.currentTimeMillis()) {
    private val delivered = linkedSetOf<String>()

    fun changed(previous: CompanionState, current: CompanionState, now: Long = System.currentTimeMillis()): Long? {
        var latest: Long? = null
        for (bot in current.bots) {
            val old = previous.bot(bot.id)?.takeIf { it.hidden != true } ?: continue
            if (bot.hidden == true) continue
            for (task in bot.tasks.orEmpty()) {
                val prior = old.tasks?.singleOrNull { it.threadId == task.threadId } ?: continue
                val id = task.unreadThroughId ?: continue
                if (task.threadId.isBlank() || id.isBlank() || id == prior.unreadThroughId || id in delivered || task.unread != true ||
                    (task.unreadCount ?: 0) <= 0 || prior.quiet() || task.quiet() ||
                    bot.tasks?.singleOrNull { it.threadId == task.threadId } == null ||
                    previous.messages[task.threadId]?.any { it.id == id } == true) continue
                val thread = task.threadId
                val at = if (thread != bot.threadId && thread !in current.messages &&
                    !current.hasLoadedPage(thread) && thread !in current.activeLeafIds && thread !in current.pendingEdits) {
                    if (!id.endsWith("-answer") || id.length <= "-answer".length) continue
                    task.unreadThroughAt ?: continue
                } else {
                    val chat = bot.forTask(thread)?.let(Chat::BotChat) ?: continue
                    if (!current.hasReadBoundary(chat)) continue
                    val reply = current.messages[thread]?.singleOrNull { it.id == id } ?: continue
                    if (task.unreadThroughAt != null && task.unreadThroughAt != reply.at.toLong()) continue
                    reply.at.toLong()
                }
                if (at <= 0L || at < started - REPLY_CLOCK_SKEW_MS || at > now + REPLY_CLOCK_SKEW_MS || task.isSnoozed(at)) continue
                if (prior.snoozedUntil != 0.0 && prior.isSnoozed(at)) continue
                delivered += id
                if (delivered.size > 128) delivered.remove(delivered.first())
                latest = maxOf(latest ?: 0L, at)
            }
        }
        return latest
    }

    private fun BotTask.quiet(): Boolean = isArchived || heldUnread != null || privateConversation == true ||
        shopReadOnly == true || routineRunId != null
}
