package com.openmausbot.companion.storage

import android.content.SharedPreferences
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.BotTask
import com.openmausbot.companion.core.Chat
import com.openmausbot.companion.core.ChatTarget
import com.openmausbot.companion.core.CompanionState
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.isClosed
import com.openmausbot.companion.core.isSnoozed
import java.security.MessageDigest
import java.util.Base64

internal fun Bot.hasLegacyChiefTitle(task: BotTask?): Boolean =
    chiefOfStaff == true && name == "Ken" && title == "CEO" && task != null &&
        id == task.threadId && task.title == "StartupBot" && task.titleMode != "manual"

internal class ThreadShortcuts(private val prefs: SharedPreferences, connection: Connection) {
    private val includeRooms = !connection.isMobileAccount
    private val scope = digest(connection.id, connection.serverEnvironmentId.orEmpty(), connection.localPairingId)
    private val recentKey = "switch.recent.$scope"
    private val savedKey = "switch.saved.$scope"
    private fun read(key: String) = prefs.getString(key, null).orEmpty().split(',').filter(String::isNotEmpty).distinct()
    val recent get() = read(recentKey)
    val saved get() = read(savedKey)

    private fun digest(vararg parts: String?): String {
        val data = parts.filterNotNull().joinToString("") { "${it.length}:$it" }.toByteArray()
        return Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-256").digest(data))
    }

    private fun key(parent: String, room: Boolean, thread: String) =
        digest(scope, if (room) "room" else "bot", parent, thread)

    fun visited(chat: Chat) {
        val id = key(chat.id, chat is Chat.RoomChat, chat.threadId)
        val old = recent
        if (old.firstOrNull() != id) {
            prefs.edit().putString(recentKey, (listOf(id) + (old - id)).take(8).joinToString(",")).apply()
        }
    }

    fun toggle(id: String) {
        val old = saved
        val next = if (id in old) old - id else listOf(id) + old
        prefs.edit().putString(savedKey, next.joinToString(",")).apply()
    }

    fun clearRecent() = prefs.edit().remove(recentKey).apply()

    fun forget() = prefs.edit().remove(recentKey).remove(savedKey).apply()

    data class Entry(
        val id: String,
        val target: ChatTarget,
        val name: String,
        val title: String,
        val created: Double,
    )

    fun timedTasks(state: CompanionState): List<BotTask> = buildList {
        fun collect(tasks: List<BotTask>?) {
            tasks.orEmpty().filterTo(this) {
                (it.snoozedUntil ?: 0.0) > 0 && it.pinned != true &&
                    it.routineRunId == null && it.archivedAt == null && !it.isClosed
            }
        }
        for (bot in state.bots) if (bot.hidden != true) collect(bot.tasks)
        if (includeRooms) for (room in state.rooms) if (room.dm != true) collect(room.tasks)
    }

    fun entries(state: CompanionState, now: Long = System.currentTimeMillis()): List<Entry> {
        val result = mutableListOf<Entry>()
        fun add(parent: String, room: Boolean, name: String, current: String, created: Double, tasks: List<BotTask>?,
                mobileBot: Bot? = null) {
            fun append(thread: String, title: String, stamp: Double) {
                if (thread.isEmpty()) return
                val target = if (room) ChatTarget.Room(parent, thread) else ChatTarget.Bot(parent, thread)
                result.add(Entry(key(parent, room, thread), target, name, title.trim().ifBlank { name }, stamp))
            }
            if (tasks == null) append(current, name, created)
            else for (task in tasks) {
                if (task.routineRunId != null || task.archivedAt != null) continue
                if (task.pinned != true && (task.isClosed || task.isSnoozed(now))) continue
                val label = if (mobileBot?.hasLegacyChiefTitle(task) == true) name else task.title
                append(task.threadId, label, task.createdAt)
            }
        }
        for (bot in state.bots) if (bot.hidden != true) {
            add(bot.id, false, bot.name, bot.threadId, bot.createdAt, bot.tasks,
                mobileBot = bot.takeUnless { includeRooms })
        }
        if (includeRooms) for (room in state.rooms) {
            add(room.id, true, room.name, room.threadId, room.createdAt, room.tasks.takeUnless { room.dm == true })
        }
        return result.distinctBy { it.id }
    }
}
