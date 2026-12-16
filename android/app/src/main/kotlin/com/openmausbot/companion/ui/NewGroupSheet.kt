// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.CompanionState
import com.openmausbot.companion.core.Room
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun NewGroupSheet(onCreated: (Room) -> Unit, onDismiss: () -> Unit) {
    val session = LocalCompanion.current.session
    val scope = rememberCoroutineScope()
    val haptics = rememberHaptics()
    val state by session.state.collectAsState()

    var name by remember { mutableStateOf("") }
    var members by remember { mutableStateOf(emptySet<String>()) }
    var creating by remember { mutableStateOf(false) }

    val bots = remember(state) { NewGroupRules.selectable(state) }

    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            BotPickerHeader(
                title = stringResource(R.string.ui_new_group),
                cancel = stringResource(R.string.ui_cancel),
                save = stringResource(R.string.ui_create),
                canDismiss = true,
                canSave = NewGroupRules.canCreate(members, creating),
                onDismiss = onDismiss,
                onSave = {
                    creating = true
                    scope.launch {
                        val ordered = NewGroupRules.members(bots, members)
                        val room = session.createRoom(name, ordered)
                        if (room != null) {
                            haptics.play(TactileAction.CREATE_GROUP_SUCCESS)
                            onCreated(room)
                        }
                        creating = false
                    }
                },
            )
            LazyColumn(modifier = Modifier.heightIn(max = 600.dp)) {
                item {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        OutlinedTextField(
                            value = name,
                            onValueChange = { name = it },
                            label = { Text(stringResource(R.string.ui_group_name_optional)) },
                            singleLine = true,
                            keyboardOptions = KeyboardOptions(
                                autoCorrectEnabled = false,
                                imeAction = ImeAction.Done,
                            ),
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp),
                        )

                        Text(
                            text = stringResource(R.string.ui_bots),
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = secondaryTint,
                            modifier = Modifier.padding(horizontal = 20.dp),
                        )
                    }
                }
                items(bots, key = { it.id }) { bot ->
                    BotPickRow(
                        bot = bot,
                        selected = bot.id in members,
                        onToggle = {
                            members = if (bot.id in members) members - bot.id else members + bot.id
                            haptics.play(TactileAction.TOGGLE_GROUP_MEMBER)
                        },
                    )
                }
            }
        }
    }
}

/** Keep the title clear of both actions, even when the labels wrap. */
@Composable
internal fun BotPickerHeader(
    title: String,
    cancel: String,
    save: String,
    canDismiss: Boolean,
    canSave: Boolean,
    onDismiss: () -> Unit,
    onSave: () -> Unit,
) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp)) {
        Text(
            text = title,
            fontSize = 17.sp,
            fontWeight = FontWeight.SemiBold,
            textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth(),
        )
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TextButton(onClick = onDismiss, enabled = canDismiss, modifier = Modifier.weight(1f, fill = false)) {
                Text(cancel, textAlign = TextAlign.Center)
            }
            TextButton(onClick = onSave, enabled = canSave, modifier = Modifier.weight(1f, fill = false)) {
                Text(save, textAlign = TextAlign.Center)
            }
        }
    }
}

@Composable
internal fun BotPickRow(bot: Bot, selected: Boolean, onToggle: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .toggleable(value = selected, role = Role.Checkbox, onValueChange = { onToggle() })
            .padding(horizontal = 20.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        BotAvatar(bot = bot, size = 36.dp, state = MausState.IDLE, animated = false)

        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = bot.name,
                fontSize = 16.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (bot.chiefOfStaff == true) {
                Text(stringResource(R.string.ui_section_chief), fontSize = 13.sp, color = secondaryTint)
            }
            if (bot.title.isNotEmpty()) {
                Text(
                    text = bot.title,
                    fontSize = 13.sp,
                    color = secondaryTint,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }

        if (selected) {
            Icon(
                imageVector = Icons.Filled.CheckCircle,
                contentDescription = null,
                tint = Color(MausPalette.argb(bot.color)),
                modifier = Modifier.size(22.dp),
            )
        } else {
            Box(
                Modifier
                    .size(22.dp)
                    .border(2.dp, secondaryTint.copy(alpha = 0.4f), CircleShape),
            )
        }
    }
}

internal object NewGroupRules {
    fun selectable(state: CompanionState): List<Bot> = state.bots.filter { it.hidden != true }

    fun members(bots: List<Bot>, selected: Set<String>): List<String> =
        bots.mapNotNull { bot -> bot.id.takeIf { it in selected } }

    fun canCreate(selected: Set<String>, creating: Boolean): Boolean =
        selected.isNotEmpty() && !creating
}
