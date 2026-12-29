package com.openmausbot.companion.ui

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.derivedStateOf
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import com.openmausbot.companion.core.Chat
import com.openmausbot.companion.core.CompanionState
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.hasReadBoundary
import com.openmausbot.companion.core.readBoundary

@Composable
internal fun ChatReadReceipt(
    chat: Chat,
    state: CompanionState,
    list: LazyListState,
    epoch: Long,
    desktopControls: Boolean,
    covered: Boolean,
    roomTail: String? = null,
    roomRowKey: String? = roomTail,
) {
    val session = LocalCompanion.current.session
    val owner = LocalLifecycleOwner.current.lifecycle
    val lifecycle by owner.currentStateAsState()
    val window = LocalWindowInfo.current
    val status by session.status.collectAsState()
    val boundary = if (chat is Chat.RoomChat) roomTail else chat.readBoundary.takeUnless { desktopControls }
    val present = remember(state, chat, boundary) {
        if (chat is Chat.RoomChat) {
            !boundary.isNullOrBlank() && state.hasLoadedPage(chat.threadId) &&
                (state.activeLeafIds[chat.threadId] ?: boundary) == boundary &&
                !state.messages[chat.threadId].isNullOrEmpty() && chat.threadId !in state.pendingEdits
        } else boundary == null || state.hasReadBoundary(chat)
    }
    val threshold = with(LocalDensity.current) { 48.dp.roundToPx() }
    val rowKey = if (chat is Chat.RoomChat) roomRowKey else boundary
    val inView by remember(list, boundary, rowKey, threshold) {
        derivedStateOf { boundary == null || rowKey != null && list.replyVisible(rowKey, threshold) }
    }
    val ready = chat.unread && present && !covered && lifecycle == Lifecycle.State.RESUMED &&
        window.isWindowFocused && status == Session.Status.Live && inView
    val sent = remember(chat.id, chat.threadId, epoch, boundary, chat.unread) { java.util.concurrent.atomic.AtomicBoolean() }
    LaunchedEffect(ready, sent) {
        if (ready && !sent.get() && owner.currentState == Lifecycle.State.RESUMED && window.isWindowFocused &&
            session.clientEpoch.value == epoch && session.status.value == Session.Status.Live &&
            inView && session.markRead(chat, roomTail = boundary.takeIf { chat is Chat.RoomChat })) {
            sent.set(true)
        }
    }
}

private fun LazyListState.replyVisible(id: String, threshold: Int): Boolean {
    val layout = layoutInfo
    val target = layout.visibleItemsInfo.singleOrNull { it.key == id } ?: return false
    val top = layout.viewportStartOffset + layout.beforeContentPadding
    val bottom = layout.viewportEndOffset
    val visible = minOf(bottom, target.offset + target.size) - maxOf(top, target.offset)
    return visible > 0 && visible >= minOf(threshold, target.size)
}
