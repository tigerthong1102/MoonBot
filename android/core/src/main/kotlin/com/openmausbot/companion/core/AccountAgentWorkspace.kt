package com.openmausbot.companion.core

import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.Serializable

/** Server-advertised standalone contract only. Never inferred from mobile login or legacy fleet. */
@Serializable
data class AccountAgentCapabilities(
    val contractVersion: Int,
    val bots: List<Bot>,
    val separateAgentCreation: Boolean,
    val groupConversationSupported: Boolean = false,
    val groupResponderModes: List<String> = emptyList(),
    val legacyFleetGroups: Boolean = false,
    val durableGroupTurnState: Boolean = false,
    val groupConsentVersion: String? = null,
    val groupConsentScope: String? = null,
) {
    // Agent creation and dedicated group conversation are independent capabilities.
    val supported: Boolean get() = contractVersion == 1 &&
        bots.all { AccountAgentRules.id(it.id) } && bots.map { it.id }.distinct().size == bots.size
    val agentCreationSupported: Boolean get() = supported && separateAgentCreation
    val groupStateSupported: Boolean get() = supported && groupConversationSupported &&
        groupResponderModes == listOf("member") && !legacyFleetGroups && durableGroupTurnState &&
        groupConsentScope == "group" && groupConsentVersion == AccountGroupConsent.VERSION
}

@Serializable
data class AccountGroups(
    val contractVersion: Int,
    val groups: List<AccountGroup>,
    val conversationSupported: Boolean,
    val responderModes: List<String>,
    val legacyFleetGroups: Boolean,
    val durableGroupTurnState: Boolean = false,
    val groupConsentVersion: String? = null,
    val groupConsentScope: String? = null,
) {
    val supported: Boolean get() = contractVersion == 1 && conversationSupported &&
        responderModes == listOf("member") && !legacyFleetGroups &&
        groupConsentScope == "group" && groupConsentVersion == AccountGroupConsent.VERSION && groups.all { it.supported } && groups.map { it.id }.distinct().size == groups.size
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
    val durableGroupTurnState: Boolean = false,
    val groupConsentVersion: String? = null,
    val groupConsentScope: String? = null,
) {
    val supported: Boolean get() = AccountAgentRules.id(id) && AccountAgentRules.id(threadId) &&
        AccountAgentRules.name(name) == name && AccountAgentRules.members(memberIds) && conversationSupported &&
        groupConsentScope == "group" && groupConsentVersion == AccountGroupConsent.VERSION &&
        responderModes == listOf("member") && defaultResponder.kind == "member" &&
        defaultResponder.botId in memberIds && (busyBotId == null || busyBotId in memberIds) &&
        (mobileTurnId == null || busy && AccountAgentRules.id(mobileTurnId))
}

/** The authenticated, session-owned server decision. No unversioned or malformed grant is actionable. */
@Serializable
data class AccountGroupConsent(
    val account: String,
    val version: String,
    val revision: String,
    val accepted: Boolean,
    val groupId: String,
    val grantId: String? = null,
) {
    fun matches(expectedAccount: String, expectedGroup: String): Boolean =
        groupId == expectedGroup && AccountAgentRules.id(groupId) &&
        account == expectedAccount && account.isNotBlank() && version == VERSION &&
            AccountAgentRules.id(revision) &&
            if (accepted) grantId?.let(AccountAgentRules::id) == true else grantId == null

    fun grant(expectedAccount: String, expectedGroup: String): AccountGroupConsentGrant? =
        if (matches(expectedAccount, expectedGroup) && accepted) AccountGroupConsentGrant(version, requireNotNull(grantId)) else null

    companion object { const val VERSION = "group-managed-ai-v2" }
}

@Serializable
data class AccountGroupConsentGrant(val version: String, val grantId: String) {
    fun valid(): Boolean = version == AccountGroupConsent.VERSION && AccountAgentRules.id(grantId)
}

/**
 * Volatile capability for one exact live account/workspace and authenticated revision.
 * A displayed decision may be consumed only once; never re-read and replay approval.
 */
class AccountGroupConsentCapture internal constructor(
    val workspace: AccountAgentWorkspace,
    private val group: AccountGroup,
    val state: AccountGroupConsent,
    internal val sharingChoice: MobileChatSharing.Choice,
) {
    private val consumed = java.util.concurrent.atomic.AtomicBoolean(false)
    fun matches(current: AccountAgentWorkspace, target: AccountGroup, choice: MobileChatSharing.Choice?): Boolean =
        group.id == target.id && group.threadId == target.threadId && target.supported && target.durableGroupTurnState &&
        current.agents.groupStateSupported &&
        workspace.scope == current.scope && workspace.account == current.account &&
            workspace.historyGeneration == current.historyGeneration && current.durableGroupTurnState &&
            state.matches(current.account, target.id) && choice === sharingChoice
    val generalSharingAllowed: Boolean get() = sharingChoice.allowed
    val readyToSend: Boolean get() = generalSharingAllowed && state.grant(workspace.account, group.id) != null && canDispatch()
    internal fun claimDecision(): Boolean = consumed.compareAndSet(false, true)
    internal fun canDispatch(): Boolean = !consumed.get()
}

sealed interface AccountGroupConsentDecision {
    data class Applied(val capture: AccountGroupConsentCapture) : AccountGroupConsentDecision
    data class Changed(val current: AccountGroupConsent?) : AccountGroupConsentDecision
    data object Unavailable : AccountGroupConsentDecision
}

/** Dedicated native group message; the optional persisted ledger state is never inferred from legacy chat fields. */
@Serializable
data class AccountGroupMessage(
    val id: String,
    val role: Message.Role,
    val kind: Message.Kind,
    val at: Double,
    val text: String? = null,
    val from: Sender? = null,
    val mobileTurnState: String? = null,
)

/** A navigation target retains no group content, consent or server capability. */
data class AccountGroupTarget(
    private val connectionId: String,
    private val owner: PhoneTwinOwner,
    private val clientEpoch: Long,
    private val account: String,
    private val historyGeneration: Long,
    private val groupId: String,
    private val threadId: String,
) {
    constructor(workspace: AccountAgentWorkspace, group: AccountGroup) : this(
        workspace.scope.connectionId, workspace.scope.owner, workspace.scope.clientEpoch, workspace.account,
        workspace.historyGeneration, group.id, group.threadId,
    )

    fun resolve(workspace: AccountAgentWorkspace): AccountGroup? {
        if (connectionId != workspace.scope.connectionId || owner != workspace.scope.owner ||
            clientEpoch != workspace.scope.clientEpoch || account != workspace.account ||
            historyGeneration != workspace.historyGeneration || !workspace.durableGroupTurnState ||
            !workspace.agents.groupStateSupported) return null
        val room = workspace.groups.singleOrNull { it.id == groupId } ?: return null
        return room.takeIf { it.supported && it.durableGroupTurnState && it.threadId == threadId &&
            workspace.agents.bots.filter { bot -> bot.hidden != true }.map { bot -> bot.id }.containsAll(it.memberIds) }
    }
}

@Serializable
data class AccountGroupPage(
    val group: AccountGroup,
    val messages: List<AccountGroupMessage>,
    val activeLeafId: String? = null,
    val hasMore: Boolean = false,
    // Local receipt evidence only. Never trust an extra wire field or insert it into displayed history.
    @kotlinx.serialization.Transient internal val receipt: AccountGroupMessage? = null,
) {
    internal suspend fun resolvingReceipt(
        pending: AccountGroupSend?, probe: suspend (String) -> AccountGroupPage,
    ): AccountGroupPage {
        if (pending == null) return this
        check(pending.groupId == group.id && pending.threadId == group.threadId)
        if (messages.any { it.id == pending.sendId }) {
            check(messages.count { it.id == pending.sendId } == 1 && pending.admitted(this))
            return this
        }
        if (group.busy || !hasMore) return this
        val older = try { probe(pending.sendId) } catch (error: APIError.Status) {
            // An explicit lookup miss can result from a no-charge failure. Other failures are ambiguous.
            if (error.code == 404 && error.serverMessage == "message_not_found") return this
            throw error
        }
        check(older.group == group && older.matches(group) && pending.admitted(older))
        val row = older.messages.single { it.id == pending.sendId }
        return copy(receipt = row)
    }

    fun matches(expected: AccountGroup): Boolean = group.supported && group.durableGroupTurnState &&
        expected.supported && expected.durableGroupTurnState && group.id == expected.id && group.threadId == expected.threadId
}

@Serializable
internal data class AccountCreatedGroup(val group: AccountGroup)
@Serializable
internal data class AccountGroupReceipt(val ok: Boolean, val threadId: String)
@Serializable
internal data class AccountInterruptReceipt(val ok: Boolean)

/** A fresh authenticated history read is required after every presentation or foreground transition. */
class AccountGroupPresentationGate {
    private var revision = 0L
    private var active: Long? = null

    fun begin(): Long = (++revision).also { active = it }
    fun end() { active = null }
    fun permits(captured: Long?): Boolean = captured != null && active == captured
}

/** Live session scope; a disconnect/reconnect or credential rotation invalidates pending operations. */
data class AccountWorkspaceScope(val connectionId: String, val owner: PhoneTwinOwner, val clientEpoch: Long, val liveEpoch: Long)

data class AccountAgentWorkspace(
    val scope: AccountWorkspaceScope,
    val account: String,
    val historyGeneration: Long,
    val agents: AccountAgentCapabilities,
    val groups: List<AccountGroup>,
    val durableGroupTurnState: Boolean = false,
) {
    fun matches(history: CompanionClient.MobileHistoryScope): Boolean =
        account == history.account && historyGeneration == history.historyGeneration

    companion object {
        fun discovered(scope: AccountWorkspaceScope, history: CompanionClient.MobileHistoryScope,
                       agents: AccountAgentCapabilities, groups: AccountGroups?): AccountAgentWorkspace? {
            if (!agents.supported || history.account.isBlank() || history.historyGeneration < 0) return null
            val validGroups = groups?.takeIf { agents.groupStateSupported && it.supported &&
                it.durableGroupTurnState && it.groups.all { group -> group.durableGroupTurnState } }
            return AccountAgentWorkspace(scope,history.account,history.historyGeneration,agents,
                validGroups?.groups.orEmpty(),validGroups != null)
        }
    }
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
    private fun ownRow(page: AccountGroupPage): AccountGroupMessage? =
        if (!page.group.durableGroupTurnState || page.group.id != groupId || page.group.threadId != threadId) null else
            (page.receipt?.takeIf { !page.group.busy && it.id == sendId }
                ?: page.messages.singleOrNull { it.id == sendId })?.takeIf { it.role == Message.Role.USER && it.text == text }

    fun admitted(page: AccountGroupPage): Boolean = ownRow(page) != null

    /** Gateway process-local busy state cannot prove durable ledger settlement. */
    fun terminal(page: AccountGroupPage): Boolean =
        ownRow(page)?.mobileTurnState in setOf("complete","limited","stopped","interrupted")

    fun awaitingLedger(page: AccountGroupPage): Boolean = admitted(page) && !terminal(page)

    fun ledgerRunning(page: AccountGroupPage): Boolean =
        ownRow(page)?.mobileTurnState in setOf("running","stopping")

    /** Only our own admitted, newest live ledger turn can be interrupted; never another device's run. */
    fun canStop(page: AccountGroupPage): Boolean = ownRow(page)?.mobileTurnState in setOf("running","stopping") &&
        page.group.busy && page.group.busyBotId == responderId && page.group.mobileTurnId == sendId &&
        page.messages.lastOrNull { it.role == Message.Role.USER }?.id == sendId
}

object AccountAgentRules {
    private val uuid = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
    private val forbidden = Regex("[\\p{Cc}\\u202a-\\u202e\\u2066-\\u2069]")
    fun id(value: String): Boolean = uuid.matches(value)
    fun name(value: String): String? = value.trim().takeIf { it.isNotEmpty() && it.length <= 80 && !forbidden.containsMatchIn(it) }
    fun members(ids: List<String>): Boolean = ids.size in 2..12 && ids.distinct().size == ids.size && ids.all(::id)
    fun text(value: String): Boolean = value.isNotBlank() && value.toByteArray(Charsets.UTF_8).size <= 8192
    fun validCreatedAgent(bot: Bot, input: AccountCreateAgent, known: List<Bot>): Boolean =
        id(bot.id) && id(bot.threadId) && bot.chiefOfStaff == false && bot.name == input.name &&
            known.none { it.chiefOfStaff == true && (it.id == bot.id || it.id == bot.threadId ||
                it.threadId == bot.threadId || it.tasks.orEmpty().any { task -> task.threadId == bot.threadId }) }

    fun senderName(message: AccountGroupMessage, group: AccountGroup): String? =
        message.from?.takeIf { it.botId in group.memberIds && it.name.isNotBlank() }?.name

    /** Optional independent group discovery must not hide agents; revoked auth still fails the entire scope. */
    suspend fun optionalGroups(fetch: suspend () -> AccountGroups): AccountGroups? =
        try { fetch() }
        catch (cancel: CancellationException) { throw cancel }
        catch (error: APIError.Status) { if (error.isUnauthorized) throw error else null }
        catch (_: Exception) { null }

    fun verifiedGroupTitle(page: AccountGroupPage?, expected: AccountGroup, presentationAllowed: Boolean): String? =
        page?.takeIf { presentationAllowed && it.matches(expected) }?.group?.name

}
