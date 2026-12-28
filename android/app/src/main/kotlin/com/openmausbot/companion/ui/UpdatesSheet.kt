// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import com.openmausbot.companion.core.ThreadDigest
import com.openmausbot.companion.core.threadDigests
import com.openmausbot.companion.core.unreadMessages
import com.openmausbot.companion.core.allowsListPreview
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.Chat
import kotlinx.coroutines.launch


@Composable
internal fun UpdatesBar(updates: List<ChatUpdate>, onOpen: () -> Unit, modifier: Modifier = Modifier) {
    val first = updates.firstOrNull()
    val label = stringResource(R.string.ui_updates)
    val rows = LocalThreadRows.current
    val count = rows.unreadMessages()
    val stack = remember(updates) { updates.map { it.chat }.distinctBy { it.id }.take(UpdatesSummary.MASCOTS) }
    Row(
        modifier = modifier
            .chromeCapsule()
            .clip(CircleShape)
            .clickable(onClickLabel = label, role = Role.Button, onClick = onOpen)
            .unreadState(count != 0)
            .heightIn(min = 52.dp)
            .padding(start = if (first == null) 16.dp else 7.dp, end = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (first != null) {
            MascotStack(chats = stack)
        }

        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(1.dp),
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                UnreadCount(count)
                Text(
                    text = when (first?.kind) {
                        UpdateKind.NEEDS_YOU -> stringResource(R.string.ui_waiting_on_you)
                        UpdateKind.WORKING -> stringResource(R.string.ui_attention_working)
                        else -> label
                    },
                    fontSize = CompanionType.content,
                    fontWeight = listWeight(count != 0),
                    color = listColor(count != 0),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (first != null && stack.size == 1) Text(first.chat.name,
                fontSize = CompanionType.detail, color = secondaryTint,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
        }

        Icon(
            imageVector = Icons.Filled.KeyboardArrowUp,
            contentDescription = null,
            tint = secondaryTint,
            modifier = Modifier.size(18.dp),
        )
    }
}

@Composable
private fun MascotStack(chats: List<Chat>, size: Dp = 28.dp, overlap: Dp = 12.dp) {
    Row(horizontalArrangement = Arrangement.spacedBy(-overlap)) {
        chats.forEach { chat ->
            Box(
                modifier = Modifier
                    .background(MaterialTheme.colorScheme.surface, CircleShape)
                    .padding(2.dp),
            ) {
                ChatAvatar(chat = chat, size = size, animated = false)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun UpdatesSheet(onOpen: (Chat) -> Unit, onDismiss: () -> Unit) {
    val session = LocalCompanion.current.session
    val state by session.state.collectAsState()

    val updates = remember(state) { state.updates }
    val rows = remember(state) { state.threadDigests() }
    val sections = remember(updates) {
        UpdateKind.entries.mapNotNull { kind ->
            val items = updates.filter { it.kind == kind }
            if (items.isEmpty()) null else kind to items
        }
    }
    val faces = remember(state, updates) {
        updates.associate { it.id to MausState.forChat(it.chat, state) }
    }

    ModalBottomSheet(onDismissRequest = onDismiss) {
        LazyColumn(contentPadding = PaddingValues(bottom = 24.dp)) {
            item(key = "header") {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(start = 20.dp, end = 20.dp, top = 2.dp, bottom = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f)) {
                        Text(stringResource(R.string.ui_updates), fontSize = CompanionType.title, fontWeight = FontWeight.SemiBold)
                        if (updates.isNotEmpty()) Text(stringResource(R.string.ui_threads) + " · " + updates.size,
                            fontSize = CompanionType.detail, color = secondaryTint)
                    }
                    SheetCloseButton(onDismiss)
                }
            }

            if (sections.isEmpty()) {
                item(key = "empty") {
                    EmptyState(
                        title = stringResource(R.string.updates_empty_title),
                        description = stringResource(R.string.updates_empty_description),
                        modifier = Modifier.padding(top = 24.dp),
                    )
                }
            }

            sections.forEach { (kind, items) ->
                item(key = "section-$kind") {
                    Text(
                        text = stringResource(when (kind) {
                            UpdateKind.NEEDS_YOU -> R.string.ui_waiting_on_you
                            UpdateKind.WORKING -> R.string.ui_attention_working
                            UpdateKind.TO_REVIEW -> R.string.ui_needs_attention
                        }).uppercase(),
                        fontSize = CompanionType.detail,
                        fontWeight = FontWeight.Bold,
                        letterSpacing = 0.5.sp,
                        color = secondaryTint,
                        modifier = Modifier.padding(start = 20.dp, end = 20.dp, top = 14.dp, bottom = 2.dp),
                    )
                }
                items(items, key = { it.id }) { update ->
                    UpdateRow(
                        update = update,
                        preview = rows[update.chat.threadId],
                        face = faces[update.id] ?: MausState.IDLE,
                        onOpen = { onOpen(update.chat) },
                    )
                }
            }
        }
    }
}

@Composable
private fun UpdateRow(update: ChatUpdate, preview: ThreadDigest?, face: MausState, onOpen: () -> Unit) {
    val session = LocalCompanion.current.session
    val scope = rememberCoroutineScope()
    val haptics = rememberHaptics()
    var answering by remember(update.id) { mutableStateOf(false) }
    val card = update.card.takeIf { update.chat.allowsListPreview }
    val mayAnswer = requireChatSharing(session, update.id, update.chat)

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onOpen)
            .padding(horizontal = 20.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.Top,
    ) {
        ChatAvatar(chat = update.chat, size = 40.dp, state = face)

        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(3.dp),
        ) {
            Text(update.chat.name, fontSize = CompanionType.content, color = listColor(preview?.unread == true),
                fontWeight = listWeight(preview?.unread == true))
            Text(
                text = update.chat.localizedThreadTitle(),
                fontSize = CompanionType.detail,
                fontWeight = FontWeight.Medium,
                color = secondaryTint,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            ThreadPreview(preview)
            if (card != null && update.line.isNotBlank()) {
                Text(update.line, fontSize = CompanionType.detail, color = secondaryTint,
                    maxLines = 2, overflow = TextOverflow.Ellipsis)
            }

            if (update.kind == UpdateKind.NEEDS_YOU && card != null && card.isPending && card.transferSource == null) {
                if (card.skillRequest != null) {
                    Text(
                        stringResource(R.string.ui_open_the_chat_to_review_skill_md),
                        fontSize = CompanionType.detail,
                        fontWeight = FontWeight.Medium,
                        color = secondaryTint,
                        modifier = Modifier.padding(top = 6.dp),
                    )
                } else {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        modifier = Modifier.padding(top = 6.dp),
                    ) {
                        card.options.forEach { option ->
                            val refusal = ApprovalChoices.emphasis(option) == OptionEmphasis.SECONDARY
                            Button(
                                onClick = {
                                    if (!card.isPermission && !mayAnswer()) return@Button
                                    haptics.play(TactileAction.CHOOSE_APPROVAL)
                                    answering = true
                                    scope.launch {
                                        ApprovalAnswers.choose(session, update.chat, card, option)
                                        answering = false
                                    }
                                },
                                enabled = !answering,
                                colors = if (refusal) {
                                    ButtonDefaults.filledTonalButtonColors()
                                } else {
                                    ButtonDefaults.buttonColors()
                                },
                            ) {
                                Text(option, fontSize = CompanionType.detail)
                            }
                        }
                    }
                }
            }
        }

        when (update.kind) {
            UpdateKind.NEEDS_YOU -> Unit
            UpdateKind.WORKING -> CircularProgressIndicator(
                modifier = Modifier
                    .padding(top = 10.dp)
                    .size(16.dp),
                strokeWidth = 2.dp,
                color = secondaryTint,
            )
            UpdateKind.TO_REVIEW -> Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.padding(top = 10.dp),
            ) {
                Icon(
                    imageVector = Icons.AutoMirrored.Filled.KeyboardArrowRight,
                    contentDescription = null,
                    tint = secondaryTint.copy(alpha = 0.5f),
                    modifier = Modifier.size(18.dp),
                )
            }
        }
    }
}
