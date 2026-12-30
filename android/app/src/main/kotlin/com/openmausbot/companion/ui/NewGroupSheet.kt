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
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected as isSelected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.AccountAgentWorkspace
import com.openmausbot.companion.core.AccountGroup
import com.openmausbot.companion.core.AccountGroupTarget
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.CompanionState
import com.openmausbot.companion.core.CompanyIndex
import com.openmausbot.companion.core.Room
import com.openmausbot.companion.core.Session
import kotlinx.coroutines.launch

@Composable
internal fun NewGroupSheet(onCreated: (Room) -> Unit, onDismiss: () -> Unit) {
    val session = LocalCompanion.current.session
    val scope = rememberCoroutineScope()
    val haptics = rememberHaptics()
    val state by session.state.collectAsState()
    val connection by session.connection.collectAsState()
    val status by session.status.collectAsState()
    val live by session.pairedReadStreamLive.collectAsState()
    val greeting = session.pairedReadStreamEpoch.collectAsState().value

    var name by remember { mutableStateOf("") }
    var members by remember { mutableStateOf(emptySet<String>()) }
    var creating by remember { mutableStateOf(false) }
    var addingAgent by remember(greeting, live) { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    val owner = remember { session.connection.value?.id }
    val epoch = remember { session.clientEpoch.value }
    val language = LocalConfiguration.current.locales[0].toLanguageTag()
    fun current() = owner != null && session.isCurrentPairedReadScope(owner, epoch, greeting)

    val available = live && status == Session.Status.Live && current()
    val bots = remember(state, available, greeting) {
        if (available) NewGroupRules.selectable(session.state.value) else emptyList()
    }
    LaunchedEffect(available, greeting, bots) {
        if (available && current()) members = members.intersect(bots.mapTo(mutableSetOf()) { it.id })
    }
    val labels = remember(bots) { NewGroupRules.agentLabels(bots) }
    val ordered = NewGroupRules.members(bots, members)

    EditableSheet(creating, name.isNotBlank() || members.isNotEmpty(), onDismiss) { close ->
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            BotPickerHeader(
                title = stringResource(R.string.ui_new_group),
                cancel = stringResource(R.string.ui_cancel),
                save = stringResource(R.string.ui_create),
                canDismiss = !creating,
                canSave = available && NewGroupRules.canCreate(ordered, creating),
                onDismiss = close,
                onSave = {
                    if (creating || !current()) return@BotPickerHeader
                    creating = true
                    failed = false
                    scope.launch {
                        try {
                            val latest = NewGroupRules.selectable(session.state.value)
                            if (!current() || !NewGroupRules.canCreate(ordered, false) ||
                                NewGroupRules.members(latest, members).toSet() != ordered.toSet()) return@launch
                            val room = session.createRoom(name, ordered)
                            if (!current()) return@launch
                            if (room != null) {
                                haptics.play(TactileAction.CREATE_GROUP_SUCCESS)
                                onCreated(room)
                            } else failed = true
                        } finally {
                            creating = false
                        }
                    }
                },
            )
            LazyColumn(modifier = Modifier.heightIn(max = 600.dp)) {
                item {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        OutlinedTextField(
                            value = name,
                            onValueChange = { name = it },
                            enabled = !creating,
                            label = { Text(stringResource(R.string.ui_group_name_optional)) },
                            singleLine = true,
                            keyboardOptions = KeyboardOptions(
                                autoCorrectEnabled = false,
                                imeAction = ImeAction.Done,
                            ),
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp),
                        )
                        if (!available) StatusBanner()
                        if (available && bots.size < 2 && connection?.canAdministerComputer == true) {
                            TextButton(onClick = { if (current()) addingAgent = true },
                                enabled = !creating && current(), modifier = Modifier.padding(horizontal = 12.dp)) {
                                Text(stringResource(R.string.account_agent_new))
                            }
                        }
                        if (failed) Text(stringResource(R.string.ui_something_went_wrong), Modifier.padding(horizontal = 20.dp))

                        Text(
                            text = AI_AGENTS_TITLE,
                            fontSize = CompanionType.detail,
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
                        label = labels.getValue(bot.id),
                        enabled = !creating,
                        onToggle = {
                            if (creating) return@BotPickRow
                            members = if (bot.id in members) members - bot.id else members + bot.id
                            haptics.play(TactileAction.TOGGLE_GROUP_MEMBER)
                        },
                    )
                }
            }
        }
    }
    if (addingAgent && available && connection?.canAdministerComputer == true) AlertDialog(
        onDismissRequest = { addingAgent = false },
        title = { Text(stringResource(R.string.account_agent_new)) },
        dismissButton = {
            TextButton(onClick = { addingAgent = false }) { Text(stringResource(R.string.ui_cancel)) }
        },
        confirmButton = {
            TextButton(modifier = Modifier.testTag("new-group-confirm-agent"), enabled = !creating && current(), onClick = {
                if (creating || !current()) return@TextButton
                addingAgent = false
                creating = true
                failed = false
                scope.launch {
                    try {
                        if (!current() || session.connection.value?.canAdministerComputer != true) return@launch
                        val agent = session.createBot(language)
                        if (!current()) return@launch
                        if (agent == null) failed = true else haptics.play(TactileAction.CREATE_BOT_SUCCESS)
                    } finally {
                        creating = false
                    }
                }
            }) { Text(stringResource(R.string.ui_create)) }
        },
    )
}

@Composable
internal fun CouncilRoomPicker(rooms: List<Room>, onDismiss: () -> Unit, onPick: (Room) -> Unit) {
    val labels = remember(rooms) { NewGroupRules.roomLabels(rooms) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("AI Council") },
        text = {
            LazyColumn(Modifier.fillMaxWidth().heightIn(max = 400.dp)) {
                items(rooms, key = { it.id }) { room ->
                    TextButton(onClick = { onPick(room) }, modifier = Modifier.fillMaxWidth().testTag("council-room.${room.id}")) {
                        Column(Modifier.fillMaxWidth()) {
                            Text(labels.getValue(room.id))
                            room.section?.takeIf { it.isNotBlank() }?.let { Text(it, color = secondaryTint) }
                        }
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.ui_cancel)) } },
    )
}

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
            fontSize = CompanionType.title,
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
internal fun BotPickRow(
    bot: Bot,
    selected: Boolean,
    label: String = bot.name,
    enabled: Boolean = true,
    onToggle: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("agent-picker.${bot.id}")
            .semantics { isSelected = selected }
            .toggleable(value = selected, enabled = enabled, role = Role.Checkbox, onValueChange = { onToggle() })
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
                text = label,
                fontSize = CompanionType.content,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (bot.chiefOfStaff == true) {
                Text(stringResource(R.string.ui_section_chief), fontSize = CompanionType.detail, color = secondaryTint)
            }
            if (bot.title.isNotEmpty()) {
                Text(
                    text = bot.title,
                    fontSize = CompanionType.detail,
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
    fun accountFormAvailable(workspace: AccountAgentWorkspace?) =
        workspace?.durableGroupTurnState == true && workspace.agents.groupStateSupported

    fun selectable(state: CompanionState): List<Bot> = state.bots.filter { it.hidden != true && it.id.isNotBlank() }.distinctBy(Bot::id)

    fun members(bots: List<Bot>, selected: Set<String>): List<String> =
        bots.mapNotNull { bot -> bot.id.takeIf { it in selected } }

    fun canCreate(selected: Collection<String>, creating: Boolean): Boolean =
        !creating && selected.any { it.isNotBlank() }

    fun agentLabels(bots: List<Bot>) = pickerLabels(bots, Bot::id, Bot::name, Bot::section)

    fun roomLabels(rooms: List<Room>) = pickerLabels(rooms, Room::id, Room::name) { null }

    fun openableGroups(workspace: AccountAgentWorkspace?): List<AccountGroup> {
        if (workspace == null || !accountFormAvailable(workspace)) return emptyList()
        return workspace.groups.mapNotNull { AccountGroupTarget(workspace, it).resolve(workspace) }
    }

    fun accountGroupLabels(groups: List<AccountGroup>) = pickerLabels(groups, AccountGroup::id, AccountGroup::name) { null }

    fun companyLabels(companies: List<CompanyIndex.Entry>): Map<String, String> {
        val labels = pickerLabels(companies, CompanyIndex.Entry::id, CompanyIndex.Entry::name) { null }
        val reserved = labels.values.mapTo(mutableSetOf()) { it.trim().lowercase() }
        if (reserved.size == labels.size) return labels
        val used = mutableSetOf<String>()
        return labels.toSortedMap().mapValues { (_, label) ->
            if (used.add(label.trim().lowercase())) label
            else {
                var number = 2
                var unique = "$label · #$number"
                while (!reserved.add(unique.trim().lowercase())) {
                    number++
                    unique = "$label · #$number"
                }
                unique
            }
        }
    }

    fun matchesLabel(label: String, query: String): Boolean {
        val term = query.trim()
        if (term.length > 1 && term.startsWith("#") && term.drop(1).all { it.isDigit() }) {
            var index = label.indexOf(term)
            while (index >= 0) {
                if (label.getOrNull(index + term.length)?.isDigit() != true) return true
                index = label.indexOf(term, index + term.length)
            }
            return false
        }
        return label.contains(term, ignoreCase = true)
    }

    fun accountMatches(groups: List<AccountGroup>, labels: Map<String, String>, query: String): List<AccountGroup> {
        val term = query.trim()
        return when {
            term.isEmpty() -> groups
            term.startsWith("@") -> emptyList()
            else -> groups.filter { matchesLabel(labels.getValue(it.id), term) }
        }
    }

    private fun <T> pickerLabels(
        rows: List<T>, id: (T) -> String, name: (T) -> String, section: (T) -> String?,
    ): Map<String, String> = buildMap {
        rows.distinctBy(id).groupBy { name(it).trim().lowercase() }.values.forEach { matches ->
            if (matches.size == 1) {
                val row = matches.single()
                put(id(row), name(row))
            } else {
                matches.sortedBy(id).forEachIndexed { index, row ->
                    val area = section(row)?.trim()?.takeIf { it.isNotEmpty() && it != name(row) }
                    put(id(row), listOfNotNull("#${index + 1}", name(row), area).joinToString(" · "))
                }
            }
        }
    }

    fun councilRooms(rooms: List<Room>) = rooms.filter { it.councilAvailable && it.dm != true }
}
