package com.openmausbot.companion.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.Chat
import com.openmausbot.companion.core.CompanionState
import com.openmausbot.companion.core.ThreadDigest
import com.openmausbot.companion.core.allowsListPreview
import com.openmausbot.companion.core.chat
import com.openmausbot.companion.core.target
import com.openmausbot.companion.core.threadDigests
import com.openmausbot.companion.storage.ThreadShortcuts

internal data class HomeEntry(val chat: Chat, val title: String, val line: ThreadDigest?, val last: Double)

internal fun ThreadShortcuts.homeEntries(
    state: CompanionState, chief: Bot, mobile: Boolean, now: Long,
): List<HomeEntry> {
    val lines = state.threadDigests()
    return entries(state, now).mapNotNull { entry ->
        val chat = state.chat(entry.target)?.takeIf { it.allowsListPreview } ?: return@mapNotNull null
        val thread = chat.threadId
        val root = mobile && chat is Chat.BotChat && chat.id == chief.id && thread == chief.id
        if (root && chief.threadId == thread && state.hasLoadedPage(thread) && state.visibleTranscript(thread).isEmpty()) {
            return@mapNotNull null
        }
        val title = if (root && entry.title == "StartupBot" && chief.name == "Ken" && chief.title == "CEO")
            chief.name else entry.title
        val tasks = when (chat) {
            is Chat.BotChat -> chat.bot.tasks
            is Chat.RoomChat -> chat.room.tasks
        }
        val updated = tasks?.firstOrNull { it.threadId == thread }?.updatedAt ?: 0.0
        val latest = state.visibleTranscript(thread).lastOrNull()?.at ?: 0.0
        HomeEntry(chat, title, lines[thread], maxOf(entry.created, updated, latest))
    }.sortedByDescending { it.last }
}

@Composable
internal fun HomeRecentChats(
    chief: Bot,
    onOpen: (Chat) -> Unit,
    modifier: Modifier = Modifier,
    connecting: Boolean = false,
    welcome: @Composable (Boolean) -> Unit,
) {
    val environment = LocalCompanion.current
    val session = environment.session
    val state by session.state.collectAsState()
    val connection by session.connection.collectAsState()
    val epoch = session.clientEpoch.collectAsState().value
    val current = connection ?: return
    val dots by environment.chatPreferences.messageDot.collectAsState()
    val store = remember(current, epoch) { environment.chatPreferences.shortcuts(current) }
    val timers = remember(store, state.bots, state.rooms) { store.timedTasks(state) }
    val now = rememberSnoozeNow(timers)
    val entries = remember(state, chief, store, now) { store.homeEntries(state, chief, current.isMobileAccount, now) }
    val placement = when {
        entries.isNotEmpty() -> Arrangement.Top
        connecting -> Arrangement.aligned(androidx.compose.ui.BiasAlignment.Vertical(-0.35f))
        else -> Arrangement.Center
    }
    LazyColumn(modifier.fillMaxWidth(), verticalArrangement = placement) {
        item { welcome(entries.isNotEmpty()) }
        if (entries.size > 1) item {
            Text(stringResource(R.string.home_recent_chats), style = MaterialTheme.typography.titleLarge,
                modifier = Modifier.semantics { heading() }.padding(horizontal = CompanionSpacing.section, vertical = 8.dp))
        }
        items(entries, key = { it.chat.conversationId }) { entry ->
            val line = entry.line
            val unread = line?.unread == true
            val revision = state.clearRevisions[entry.chat.threadId]
            Row(Modifier.fillMaxWidth().testTag("home-thread." + entry.chat.threadId)
                .clickable(role = Role.Button) {
                    val fresh = session.state.value
                    if (session.clientEpoch.value == epoch && session.connection.value?.id == current.id &&
                        fresh.clearRevisions[entry.chat.threadId] == revision) {
                        val target = store.entries(fresh).singleOrNull { it.target == entry.chat.target }?.target
                        if (target != null) fresh.chat(target)?.takeIf { it.allowsListPreview }?.let(onOpen)
                    }
                }.unreadState(unread).padding(horizontal = CompanionSpacing.section, vertical = 7.dp),
                horizontalArrangement = Arrangement.spacedBy(CompanionSpacing.row), verticalAlignment = Alignment.CenterVertically) {
                ChatAvatar(entry.chat, 44.dp, animated = false)
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        if (dots && unread) {
                            Spacer(Modifier.size(8.dp).testTag("home.recent.unread").background(MaterialTheme.colorScheme.error, CircleShape))
                        }
                        Text(entry.title, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium,
                            color = listColor(unread), fontWeight = listWeight(unread), maxLines = 1, overflow = TextOverflow.Ellipsis)
                        UnreadCount(line?.count)
                    }
                    if (entry.title != entry.chat.name) Text(entry.chat.name, color = secondaryTint,
                        style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    ThreadPreview(line, count = 0)
                }
            }
        }
    }
}
