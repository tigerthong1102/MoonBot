package com.openmausbot.companion.core

data class ThreadDigest(
    val text: String = "",
    val at: Long? = null,
    val unread: Boolean = false,
    val count: Int? = null,
)

val Chat.readBoundary: String?
    get() = (this as? Chat.BotChat)?.bot?.tasks?.singleOrNull { it.threadId == threadId }?.unreadThroughId

val Chat.allowsListPreview: Boolean
    get() {
        val tasks = when (this) {
            is Chat.BotChat -> if (bot.hidden == true) return false else bot.tasks
            is Chat.RoomChat -> room.tasks
        }
        if (tasks.isNullOrEmpty()) return true
        val task = tasks.singleOrNull { it.threadId == threadId } ?: return false
        return task.privateConversation != true && task.shopReadOnly != true && task.routineRunId == null
    }

fun CompanionState.allowsSearchTarget(hit: SearchHit): Boolean {
    if (hit.threadId.isBlank() || hit.messageId.isBlank()) return false
    when (hit.kind) {
        Message.Kind.TEXT, Message.Kind.ACTIVITY, Message.Kind.APP -> Unit
        else -> return false
    }
    val chat = when {
        hit.botId != null && hit.groupId == null -> chat(ChatTarget.Bot(hit.botId, hit.threadId))
        hit.groupId != null && hit.botId == null -> chat(ChatTarget.Room(hit.groupId, hit.threadId))
        else -> null
    }
    return chat?.allowsListPreview == true && hit.threadId !in pendingEdits
}

fun CompanionState.allowsSearchPreview(hit: SearchHit): Boolean {
    if (hit.kind != Message.Kind.TEXT || !allowsSearchTarget(hit) || hit.previewSafe == false || hit.role == Message.Role.UNKNOWN ||
        hit.snippet.contains("<attached-", ignoreCase = true) || hit.snippet.contains("<file-ref", ignoreCase = true)) return false
    val matches = messages[hit.threadId].orEmpty().filter { it.id == hit.messageId }
    if (matches.isEmpty()) return hit.previewSafe == true
    val known = matches.singleOrNull() ?: return false
    return known.role == hit.role && known.isPreviewableText()
}

fun CompanionState.hasReadBoundary(chat: Chat): Boolean {
    if (chat !is Chat.BotChat) return true
    val current = bot(chat.id)?.forTask(chat.threadId) ?: return false
    val task = current.tasks?.singleOrNull { it.threadId == chat.threadId }
    if (current.hidden == true || task?.unreadThroughId != chat.readBoundary) return false
    val id = chat.readBoundary ?: return true
    if (id.isBlank() || !chat.unread || !current.unread || chat.shopReadOnly ||
        task?.shopReadOnly == true || task?.heldUnread != null || chat.threadId in pendingEdits) return false
    val rows = visibleTranscript(chat.threadId)
    val leaf = if (activeLeafIds.containsKey(chat.threadId)) activeLeafIds[chat.threadId] else current.activeLeafId
    if (leaf != null && rows.lastOrNull()?.id != leaf) return false
    return rows.singleOrNull { it.id == id }?.let { it.role == Message.Role.BOT && it.isConversationText() } == true
}

fun Map<String, ThreadDigest>.unreadMessages(except: String? = null, threads: Set<String> = keys): Int? {
    var total = 0
    for (thread in threads) {
        val row = this[thread] ?: continue
        if (except == thread || !row.unread) continue
        val count = row.count ?: return null
        if (count <= 0 || Int.MAX_VALUE - total < count) return null
        total += count
    }
    return total
}

fun Map<String, ThreadDigest>.rosterUnread(chat: Chat, collapsed: Boolean): Int? {
    val tasks = when (chat) {
        is Chat.BotChat -> chat.bot.tasks
        is Chat.RoomChat -> chat.room.tasks
    }
    val threads = mutableSetOf(chat.threadId)
    if (collapsed) tasks?.forEach { if (it.routineRunId == null) threads += it.threadId }
    return unreadMessages(threads = threads)
}

fun Map<String, ThreadDigest>.roomPreview(room: Room): ThreadDigest {
    val active = this[room.threadId] ?: ThreadDigest()
    val total = rosterUnread(Chat.RoomChat(room), collapsed = true)
    return active.copy(unread = total != 0 || room.unread, count = total?.takeIf { it > 0 })
}

fun CompanionState.threadDigests(): Map<String, ThreadDigest> = collectThreadDigests(unreadExcept = null)

fun CompanionState.unreadElsewhere(threadId: String): Int? =
    collectThreadDigests(unreadExcept = threadId).unreadMessages(except = threadId)

private fun CompanionState.collectThreadDigests(unreadExcept: String?): Map<String, ThreadDigest> {
    val rows = mutableMapOf<String, ThreadDigest>()
    fun add(thread: String, task: BotTask?, unread: Boolean, cursor: String?) {
        if (thread.isBlank()) return
        if (rows.containsKey(thread)) {
            rows[thread] = ThreadDigest(unread = rows.getValue(thread).unread || unread)
            return
        }
        val trusted = task?.unreadCount?.takeIf { it > 0 && task.unread == true && task.heldUnread == null }
        val fallback = ThreadDigest(unread = unread, count = trusted)
        rows[thread] = fallback
        if (unreadExcept != null && (thread == unreadExcept || !unread || trusted != null ||
                cursor.isNullOrBlank() || task?.heldUnread != null)) return
        if (task?.privateConversation == true || task?.shopReadOnly == true || task?.routineRunId != null ||
            thread in pendingEdits || messages[thread].isNullOrEmpty()) return
        val leaf = if (activeLeafIds.containsKey(thread)) activeLeafIds[thread] else botForThread(thread)?.activeLeafId
        val branch = visibleTranscript(thread)
        if (leaf != null && branch.lastOrNull()?.id != leaf) return
        if (branch.isEmpty() || branch.any { it.id.isBlank() } || branch.distinctBy { it.id }.size != branch.size) return
        if ((1 until branch.size).any { i -> branch[i].parentId?.let { it != branch[i - 1].id } == true }) return
        val boundary = cursor?.takeIf { it.isNotBlank() }?.let { id -> branch.indexOfLast { it.id == id } } ?: -1
        var latest: Message? = null
        var incoming = 0
        for (index in branch.indices.reversed()) {
            val message = branch[index]
            if (!message.isPreviewableText()) continue
            if (latest == null) latest = message
            if (index > boundary && message.role == Message.Role.BOT) incoming++
            if (!unread || boundary < 0 || index <= boundary) break
        }
        val proven = unread && boundary >= 0 && task?.heldUnread == null &&
            (task?.updatedAt ?: 0.0) <= branch.last().at
        rows[thread] = ThreadDigest(
            text = if (unreadExcept == null) latest?.let(::previewText)?.trim()?.take(512).orEmpty() else "",
            at = latest?.at?.toLong(),
            unread = unread,
            count = trusted ?: incoming.takeIf { proven && it > 0 },
        )
    }
    for (bot in bots) {
        if (bot.hidden == true) continue
        val tasks = bot.tasks
        if (tasks.isNullOrEmpty()) add(bot.threadId, null, bot.unread, null)
        else for (task in tasks) {
            if (task.routineRunId != null) continue
            val unread = task.unread ?: (task.threadId == bot.threadId && bot.unread && tasks.none { it.unread != null })
            add(task.threadId, task, unread, task.lastReadMessageId)
        }
    }
    for (room in rooms) {
        if (room.tasks.isNullOrEmpty()) add(room.threadId, null, room.unread, room.lastReadMessageId)
        else for (task in room.tasks) {
            if (task.routineRunId != null) continue
            val cursor = if (task.threadId == room.threadId) room.lastReadMessageId ?: task.lastReadMessageId else task.lastReadMessageId
            add(task.threadId, task, task.unread == true, cursor)
        }
    }
    return rows
}

private fun Message.isConversationText(): Boolean {
    if (kind != Message.Kind.TEXT || role == Message.Role.UNKNOWN || !at.isFinite() || at < 1.0 ||
        text.isNullOrBlank() || draftBlock != null || threadRef != null || comm != null ||
        peerAsk != null || peerPost != null || inbox != null || relay != null || reaction != null ||
        automated == true || relayed == true || aside == true || webhookPost == true ||
        (role == Message.Role.BOT && turnId != null && turnTerminal != true) || webhookContent != null
    ) return false
    return true
}

private fun Message.isPreviewableText(): Boolean {
    val content = text ?: return false
    return isConversationText() && !content.contains("<attached-", ignoreCase = true) &&
        !content.contains("<file-ref", ignoreCase = true)
}
