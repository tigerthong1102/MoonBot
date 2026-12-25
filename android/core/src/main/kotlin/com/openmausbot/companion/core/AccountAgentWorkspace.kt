package com.openmausbot.companion.core

import java.util.UUID
import kotlinx.serialization.Serializable

/** Server-advertised standalone contract only. Never inferred from mobile login or legacy fleet. */
@Serializable
data class AccountAgentCapabilities(
    val contractVersion: Int,
    val bots: List<Bot>,
    val separateAgentCreation: Boolean,
    val groupConversationSupported: Boolean,
    val groupResponderModes: List<String>,
    val legacyFleetGroups: Boolean,
) {
    val supported: Boolean get() = contractVersion == 1 && groupConversationSupported &&
        groupResponderModes == listOf("member") && !legacyFleetGroups &&
        bots.all { AccountAgentRules.id(it.id) } && bots.map { it.id }.distinct().size == bots.size
}

@Serializable
data class AccountGroups(
    val contractVersion: Int,
    val groups: List<AccountGroup>,
    val conversationSupported: Boolean,
    val responderModes: List<String>,
    val legacyFleetGroups: Boolean,
) {
    val supported: Boolean get() = contractVersion == 1 && conversationSupported &&
        responderModes == listOf("member") && !legacyFleetGroups &&
        groups.all { it.supported } && groups.map { it.id }.distinct().size == groups.size
}

@Serializable
data class AccountGroup(
    val id: String,
    val name: String,
    val createdAt: Double,
    val memberIds: List<String>,
    val threadId: String,
    val defaultResponder: GroupResponder,
    val conversationSupported: Boolean,
    val responderModes: List<String>,
    val busy: Boolean,
    val busyBotId: String? = null,
    val mobileTurnId: String? = null,
) {
    val supported: Boolean get() = AccountAgentRules.id(id) && AccountAgentRules.id(threadId) &&
        AccountAgentRules.name(name) == name && AccountAgentRules.members(memberIds) && conversationSupported &&
        responderModes == listOf("member") && defaultResponder.kind == "member" &&
        defaultResponder.botId in memberIds && (busyBotId == null || busyBotId in memberIds) &&
        (mobileTurnId == null || busy && AccountAgentRules.id(mobileTurnId))
}

@Serializable
data class AccountGroupPage(
    val group: AccountGroup,
    val messages: List<Message>,
    val activeLeafId: String? = null,
    val hasMore: Boolean = false,
) {
    fun matches(expected: AccountGroup): Boolean = group.supported &&
        group.id == expected.id && group.threadId == expected.threadId
}

@Serializable
internal data class AccountCreatedGroup(val group: AccountGroup)
@Serializable
internal data class AccountGroupReceipt(val ok: Boolean, val threadId: String)
@Serializable
internal data class AccountInterruptReceipt(val ok: Boolean)

/** Live session scope; a disconnect/reconnect or credential rotation invalidates pending operations. */
data class AccountWorkspaceScope(val connectionId: String, val owner: PhoneTwinOwner, val clientEpoch: Long, val liveEpoch: Long)

data class AccountAgentWorkspace(
    val scope: AccountWorkspaceScope,
    val account: String,
    val historyGeneration: Long,
    val agents: AccountAgentCapabilities,
    val groups: List<AccountGroup>,
) {
    fun matches(history: CompanionClient.MobileHistoryScope): Boolean =
        account == history.account && historyGeneration == history.historyGeneration
}

data class AccountCreateAgent(val name: String, val requestId: String = UUID.randomUUID().toString())
data class AccountCreateGroup(
    val name: String, val memberIds: List<String>, val responderId: String,
    val requestId: String = UUID.randomUUID().toString(),
)
data class AccountGroupSend(
    val groupId: String, val threadId: String, val text: String, val responderId: String,
    val sendId: String = UUID.randomUUID().toString(),
) {
    fun admitted(page: AccountGroupPage): Boolean = page.group.id == groupId && page.group.threadId == threadId &&
        page.messages.any { it.role == Message.Role.USER && it.id == sendId && it.text == text }

    /** Only our own admitted, newest turn can be interrupted; never another device's run. */
    fun canStop(page: AccountGroupPage): Boolean = admitted(page) && page.group.busy &&
        page.group.busyBotId == responderId && page.group.mobileTurnId == sendId &&
        page.messages.lastOrNull { it.role == Message.Role.USER }?.id == sendId
}

object AccountAgentRules {
    private val uuid = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
    private val forbidden = Regex("[\\p{Cc}\\u202a-\\u202e\\u2066-\\u2069]")
    fun id(value: String): Boolean = uuid.matches(value)
    fun name(value: String): String? = value.trim().takeIf { it.isNotEmpty() && it.length <= 80 && !forbidden.containsMatchIn(it) }
    fun members(ids: List<String>): Boolean = ids.size in 2..12 && ids.distinct().size == ids.size && ids.all(::id)
    fun text(value: String): Boolean = value.isNotBlank() && value.toByteArray(Charsets.UTF_8).size <= 8192
}
