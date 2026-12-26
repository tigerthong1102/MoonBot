package com.openmausbot.companion.core

/** Volatile, account-owned intents survive presentation/client reconnect, never sign-out or owner/history rotation. */
data class AccountGroupIntent(
    val threadId: String,
    val draft: String,
    val responder: String,
    val attempt: AccountGroupSend? = null,
    val admitted: Boolean = false,
    val prepared: AccountGroupSend? = null,
) {
    val sendCandidate: AccountGroupSend? get() = attempt ?: prepared
}

internal class AccountOperationIntents {
    private data class Identity(val owner: PhoneTwinOwner, val account: String, val generation: Long)
    private var identity: Identity? = null
    private var agent: AccountCreateAgent? = null
    private var group: AccountCreateGroup? = null
    private val chats = mutableMapOf<String, AccountGroupIntent>()

    private fun identity(workspace: AccountAgentWorkspace) =
        Identity(workspace.scope.owner, workspace.account, workspace.historyGeneration)

    private fun matches(workspace: AccountAgentWorkspace): Boolean = identity == identity(workspace)

    fun activate(workspace: AccountAgentWorkspace) {
        val next = identity(workspace)
        if (identity != next) { clear(); identity = next }
    }

    fun keepOnlyOwner(owner: PhoneTwinOwner?) { if (identity?.owner != owner) clear() }

    fun clear() { identity = null; agent = null; group = null; chats.clear() }

    fun agent(workspace: AccountAgentWorkspace): AccountCreateAgent? = agent.takeIf { matches(workspace) }
    fun group(workspace: AccountAgentWorkspace): AccountCreateGroup? = group.takeIf { matches(workspace) }

    fun beginAgent(workspace: AccountAgentWorkspace, name: String): AccountCreateAgent? {
        if (!matches(workspace) || AccountAgentRules.name(name) != name) return null
        return agent?.takeIf { it.name == name } ?: if (agent == null) AccountCreateAgent(name).also { agent = it } else null
    }

    fun beginGroup(workspace: AccountAgentWorkspace, name: String, members: List<String>, responder: String): AccountCreateGroup? {
        if (!matches(workspace) || AccountAgentRules.name(name) != name ||
            !AccountAgentRules.members(members) || responder !in members) return null
        return group?.takeIf { it.name == name && it.memberIds == members && it.responderId == responder }
            ?: if (group == null) AccountCreateGroup(name, members.toList(), responder).also { group = it } else null
    }

    fun finishAgent(workspace: AccountAgentWorkspace, input: AccountCreateAgent) {
        if (matches(workspace) && agent == input) agent = null
    }

    fun finishGroup(workspace: AccountAgentWorkspace, input: AccountCreateGroup) {
        if (matches(workspace) && group == input) group = null
    }

    fun clearRotatedThread(workspace: AccountAgentWorkspace, groupId: String, oldThread: String) {
        if (matches(workspace) && chats[groupId]?.threadId == oldThread) chats.remove(groupId)
    }

    /** Only call with a fresh authenticated newest page and its checked account history generation. */
    fun observe(workspace: AccountAgentWorkspace, page: AccountGroupPage): AccountGroupIntent? {
        if (!matches(workspace) || !workspace.durableGroupTurnState || !page.group.supported || !page.group.durableGroupTurnState) return null
        val room = page.group
        var state = chats[room.id]?.takeIf { it.threadId == room.threadId }
            ?: AccountGroupIntent(room.threadId, "", room.defaultResponder.botId.orEmpty())
        val pending = state.attempt
        if (pending != null) {
            val rowPresent = pending.admitted(page)
            // A running native turn can disappear after a retryable, no-charge
            // provider failure. A 200 or a transient user row is not settlement.
            // Only a fresh idle page containing our exact, terminal ledger row retires
            // the intent; a restarted gateway may say idle while the DB says running.
            state = if (rowPresent && pending.terminal(page) && !room.busy) {
                state.copy(draft = "", attempt = null, admitted = false)
            } else {
                state.copy(admitted = pending.canStop(page))
            }
        } else if (state.responder !in room.memberIds) {
            state = state.copy(responder = room.defaultResponder.botId.orEmpty(), prepared = null)
        }
        chats[room.id] = state
        return state
    }

    fun chat(workspace: AccountAgentWorkspace, group: AccountGroup): AccountGroupIntent? =
        chats[group.id]?.takeIf { matches(workspace) && it.threadId == group.threadId }

    fun edit(workspace: AccountAgentWorkspace, group: AccountGroup, draft: String, responder: String): AccountGroupIntent? {
        val current = chat(workspace,group) ?: return null
        if (current.attempt != null || responder !in group.memberIds || draft.toByteArray(Charsets.UTF_8).size > 8192) return null
        return current.copy(draft = draft,responder = responder,
            prepared = current.prepared?.takeIf { it.text == draft.trim() && it.responderId == responder }).also { chats[group.id] = it }
    }

    fun beginSend(workspace: AccountAgentWorkspace, group: AccountGroup, text: String, responder: String): AccountGroupSend? {
        val current = chat(workspace,group) ?: return null
        val existing = current.sendCandidate
        if (existing != null) return existing.takeIf { it.text == text && it.responderId == responder }
        if (!AccountAgentRules.text(text) || responder !in group.memberIds ||
            current.draft.trim() != text || current.responder != responder) return null
        val input = AccountGroupSend(group.id,group.threadId,text,responder)
        chats[group.id] = current.copy(prepared = input, admitted = false)
        return input
    }

    /** Promote only immediately before a network dispatch or verified admission. */
    fun markDispatch(workspace: AccountAgentWorkspace, group: AccountGroup, input: AccountGroupSend): Boolean {
        val current = chat(workspace,group) ?: return false
        if (current.sendCandidate != input) return false
        if (current.attempt == null) chats[group.id] = current.copy(attempt = input, prepared = null)
        return true
    }

    fun rejectSend(workspace: AccountAgentWorkspace, group: AccountGroup, input: AccountGroupSend) {
        val current = chat(workspace,group) ?: return
        if (current.attempt == input && !current.admitted) chats[group.id] = current.copy(attempt = null)
    }
}
