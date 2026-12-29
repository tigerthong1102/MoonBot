// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import com.openmausbot.companion.core.CompanionState
import com.openmausbot.companion.core.CompanyIndex
import com.openmausbot.companion.core.AccountAgentCapabilities
import com.openmausbot.companion.core.AccountAgentRules
import com.openmausbot.companion.core.AccountAgentWorkspace
import com.openmausbot.companion.core.AccountGroup
import com.openmausbot.companion.core.AccountGroupConsent
import com.openmausbot.companion.core.AccountGroupMessage
import com.openmausbot.companion.core.AccountWorkspaceScope
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.GroupResponder
import com.openmausbot.companion.core.Message
import com.openmausbot.companion.core.PhoneTwinOwner
import com.openmausbot.companion.core.Sender
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class NewGroupRulesTest {
    private val fleet = CompanionState(
        bots = listOf(
            bot(id = "bot-1", name = "Scout"),
            bot(id = "bot-2", name = "Ada").copy(hidden = true),
            bot(id = "bot-3", name = "Iris"),
            bot(id = "bot-4", name = "Mo"),
        ),
    )

    @Test
    fun `the picker offers every bot that is not hidden, in roster order`() {
        assertEquals(listOf("bot-1", "bot-3", "bot-4"), NewGroupRules.selectable(fleet).map { it.id })
    }

    @Test
    fun `a fleet of only hidden bots offers nobody`() {
        val hidden = CompanionState(bots = listOf(bot(id = "bot-1").copy(hidden = true)))
        assertEquals(emptyList(), NewGroupRules.selectable(hidden))
    }

    @Test
    fun `members go out in the order they were listed, not the order they were tapped`() {
        val bots = NewGroupRules.selectable(fleet)
        val tapped = linkedSetOf("bot-4", "bot-1")
        assertEquals(listOf("bot-1", "bot-4"), NewGroupRules.members(bots, tapped))
    }

    @Test
    fun `a selection the picker never offered is not sent`() {
        val bots = NewGroupRules.selectable(fleet)
        assertEquals(listOf("bot-3"), NewGroupRules.members(bots, setOf("bot-2", "bot-3")))
    }

    @Test
    fun `nothing selected sends nothing`() {
        assertEquals(emptyList(), NewGroupRules.members(NewGroupRules.selectable(fleet), emptySet()))
    }

    @Test
    fun `paired groups accept one member while standalone groups require two distinct agents`() {
        assertFalse(NewGroupRules.canCreate(emptySet(), creating = false))
        assertFalse(NewGroupRules.canCreate(setOf(" "), creating = false))
        assertTrue(NewGroupRules.canCreate(setOf("bot-1"), creating = false))
        assertTrue(NewGroupRules.canCreate(setOf("bot-1", "bot-3"), creating = false))
        val ken = "00000000-0000-4000-8000-000000000001"
        val other = "00000000-0000-4000-8000-000000000002"
        assertFalse(AccountAgentRules.members(listOf(ken)))
        assertFalse(AccountAgentRules.members(listOf(ken, ken)))
        assertTrue(AccountAgentRules.members(listOf(ken, other)))
    }

    @Test
    fun `create goes quiet while a room is already being made`() {
        assertFalse(NewGroupRules.canCreate(setOf("bot-1", "bot-3"), creating = true))
    }

    @Test
    fun `a hidden or removed bot cannot count as the one paired member`() {
        val bots = NewGroupRules.selectable(fleet)
        assertEquals(emptyList(), NewGroupRules.members(bots, setOf("bot-2")))
        assertFalse(NewGroupRules.canCreate(NewGroupRules.members(bots, setOf("bot-2", "gone")), creating = false))
        assertTrue(NewGroupRules.canCreate(NewGroupRules.members(bots, setOf("bot-1", "bot-2", "gone")), creating = false))
    }

    @Test
    fun `only duplicate names receive stable qualifiers while requests keep roster order and original IDs`() {
        val bots = listOf(bot("z", "Ken").copy(section = "Sales"), bot("a", "ken"), bot("b", "Ada"))
        val labels = NewGroupRules.agentLabels(bots)
        assertEquals(labels, NewGroupRules.agentLabels(bots.reversed()))
        assertEquals(mapOf("z" to "#2 · Ken · Sales", "a" to "#1 · ken", "b" to "Ada"), labels)
        assertEquals(listOf("z", "a"), NewGroupRules.members(bots, setOf("a", "z")))
        val rooms = listOf(room("z"), room("a"), room("b").copy(name = "Planning"))
        assertEquals(mapOf("z" to "#2 · Standup", "a" to "#1 · Standup", "b" to "Planning"), NewGroupRules.roomLabels(rooms))
    }

    @Test
    fun `standalone group labels use group ID independently of thread and roster order`() {
        val base = AccountGroup("z", "Planning", 0.0, listOf("bot-1", "bot-2"), "thread-a",
            GroupResponder("member", "bot-1"), true, listOf("member"), false)
        val groups = listOf(base, base.copy(id = "a", threadId = "thread-z"), base.copy(id = "b", name = "Daily", threadId = "thread-b"))
        val labels = mapOf("z" to "#2 · Planning", "a" to "#1 · Planning", "b" to "Daily")
        assertEquals(labels, NewGroupRules.accountGroupLabels(groups))
        assertEquals(labels, NewGroupRules.accountGroupLabels(groups.reversed()))
        assertEquals(groups.take(2), NewGroupRules.accountMatches(groups, labels, "  PLANN  "))
        assertEquals(listOf(base), NewGroupRules.accountMatches(groups, labels, "#2 · Planning"))
        assertEquals(emptyList(), NewGroupRules.accountMatches(groups, labels, "@Planning"))
        assertEquals(emptyList(), NewGroupRules.accountMatches(groups, labels, "thread-a"))
    }

    @Test
    fun `same named companies have stable numbers without publishing their IDs`() {
        val companies = listOf(CompanyIndex.Entry("id-z", "Delta"), CompanyIndex.Entry("id-a", "DELTA"), CompanyIndex.Entry("id-b", "Solo"))
        val labels = NewGroupRules.companyLabels(companies)
        assertEquals(mapOf("id-z" to "#2 · Delta", "id-a" to "#1 · DELTA", "id-b" to "Solo"), labels)
        assertEquals(labels, NewGroupRules.companyLabels(companies.reversed()))
        assertTrue(labels.values.none { "id-" in it })
    }

    @Test
    fun `a number query matches only that complete group or company number`() {
        val companies = (1..125).map { CompanyIndex.Entry(it.toString().padStart(3, '0'), "Delta") }
        val names = NewGroupRules.companyLabels(companies)
        assertEquals(listOf("#12 · Delta"), names.values.filter { NewGroupRules.matchesLabel(it, " #12 ") })
        assertEquals(true, NewGroupRules.matchesLabel("Sprint #12", "#12"))
        assertEquals(true, NewGroupRules.matchesLabel("#120 · Sprint #12", "#12"))
        assertEquals(false, NewGroupRules.matchesLabel("Sprint #120", "#12"))
        assertEquals(125, names.values.count { NewGroupRules.matchesLabel(it, "DELTa") })
        val groups = companies.map { row ->
            AccountGroup(row.id, row.name, 0.0, listOf("a", "b"), "thread-${row.id}",
                GroupResponder("member", "a"), true, listOf("member"), false)
        }
        val labels = NewGroupRules.accountGroupLabels(groups)
        assertEquals(listOf(groups[11]), NewGroupRules.accountMatches(groups, labels, "#12"))
        assertEquals(listOf(groups[119]), NewGroupRules.accountMatches(groups, labels, "#120"))
    }

    @Test
    fun `a group with a missing or hidden member cannot appear in a search or change visible numbers`() {
        val connection = requireNotNull(Connection.parse("https://qa.invalid")).copy(
            id = "mobile-" + "a".repeat(64), serverEnvironmentId = "startupbot-mobile:https://qa.invalid",
        )
        val scope = AccountWorkspaceScope(connection.id, requireNotNull(PhoneTwinOwner.from(connection)), 1, 1)
        fun id(n: Int) = "00000000-0000-4000-8000-" + n.toString().padStart(12, '0')
        val agents = listOf(bot(id(1)), bot(id(2)), bot(id(3)).copy(hidden = true))
        val capabilities = AccountAgentCapabilities(1, agents, true, groupConversationSupported = true,
            groupResponderModes = listOf("member"), durableGroupTurnState = true, groupConsentScope = "group",
            groupConsentVersion = AccountGroupConsent.VERSION)
        val allowed = AccountGroup(id(13), "Review", 0.0, listOf(id(1), id(2)), id(23),
            GroupResponder("member", id(1)), true, listOf("member"), false, durableGroupTurnState = true,
            groupConsentScope = "group", groupConsentVersion = AccountGroupConsent.VERSION)
        val hidden = allowed.copy(id = id(11), threadId = id(21), memberIds = listOf(id(1), id(3)))
        val missing = allowed.copy(id = id(12), threadId = id(22), memberIds = listOf(id(1), id(4)))
        val workspace = AccountAgentWorkspace(scope, "alice", 1, capabilities, listOf(hidden, missing, allowed), true)
        val visible = NewGroupRules.openableGroups(workspace)
        assertEquals(listOf(allowed), visible)
        val labels = NewGroupRules.accountGroupLabels(visible)
        assertEquals(mapOf(allowed.id to "Review"), labels)
        assertEquals(visible, NewGroupRules.accountMatches(visible, labels, "review"))
        assertEquals(emptyList(), NewGroupRules.openableGroups(workspace.copy(durableGroupTurnState = false)))
        assertEquals(emptyList(), NewGroupRules.openableGroups(null))
    }

    @Test
    fun `account draft survives a new greeting only for the same owner client and history and visible members`() {
        val connection = requireNotNull(Connection.parse("https://qa.invalid")).copy(
            id = "mobile-" + "a".repeat(64), serverEnvironmentId = "startupbot-mobile:https://qa.invalid",
        )
        val scope = AccountWorkspaceScope(connection.id, requireNotNull(PhoneTwinOwner.from(connection)), 1, 1)
        val workspace = AccountAgentWorkspace(scope, "alice", 1, AccountAgentCapabilities(1, fleet.bots, true), emptyList())
        val draft = AccountCreationDraft(workspace)
        draft.groupName = "Plan"
        draft.memberIds = listOf("gone", "bot-2", "bot-3", "bot-1")
        assertTrue(draft.matches(workspace.copy(scope = scope.copy(liveEpoch = 3))))
        assertEquals(listOf("bot-3", "bot-1"), draft.visibleMembers(fleet.bots))
        assertFalse(draft.matches(workspace.copy(account = "bob")))
        assertFalse(draft.matches(workspace.copy(historyGeneration = 2)))
        assertFalse(draft.matches(workspace.copy(scope = scope.copy(clientEpoch = 2))))
        assertFalse(draft.matches(workspace.copy(scope = scope.copy(connectionId = "other"))))
        val otherOwner = requireNotNull(PhoneTwinOwner.from(connection.copy(id = "mobile-" + "b".repeat(64))))
        assertFalse(draft.matches(workspace.copy(scope = scope.copy(owner = otherOwner))))
    }

    @Test
    fun `received replies use a qualifier only for an exact member ID and recorded name match`() {
        val a = "00000000-0000-4000-8000-000000000001"
        val b = "00000000-0000-4000-8000-000000000002"
        val outsider = "00000000-0000-4000-8000-000000000003"
        val group = AccountGroup("group", "Review", 0.0, listOf(a, b), "thread",
            GroupResponder("member", a), true, listOf("member"), false)
        val labels = AccountGroupAgentLabels(listOf(bot(b, "Ken"), bot(a, "Ken")))
        val reply = AccountGroupMessage("reply", Message.Role.BOT, Message.Kind.TEXT, 0.0, from = Sender(b, "Ken", "green"))
        assertEquals("#2 · Ken", labels.sender(reply, group))
        assertEquals("#1 · Ken", labels.sender(reply.copy(from = Sender(a, "Ken", "green")), group))
        assertEquals("Previous", labels.sender(reply.copy(from = Sender(b, "Previous", "green")), group))
        assertEquals("ken", labels.sender(reply.copy(from = Sender(b, "ken", "green")), group))
        assertEquals("Ken", labels.sender(reply.copy(role = Message.Role.UNKNOWN), group))
        assertNull(labels.sender(reply.copy(from = Sender(outsider, "Ken", "green")), group))
        assertNull(labels.sender(reply.copy(from = null), group))
    }

    @Test
    fun `a verified account with only Ken can open the group form while an unsupported account cannot`() {
        val connection = requireNotNull(Connection.parse("https://qa.invalid")).copy(
            id = "mobile-" + "a".repeat(64), serverEnvironmentId = "startupbot-mobile:https://qa.invalid",
        )
        val scope = AccountWorkspaceScope(connection.id, requireNotNull(PhoneTwinOwner.from(connection)), 1, 1)
        val ken = bot(id = "00000000-0000-4000-8000-000000000001", name = "Ken").copy(chiefOfStaff = true)
        val capabilities = AccountAgentCapabilities(1, listOf(ken), true, groupConversationSupported = true,
            groupResponderModes = listOf("member"), durableGroupTurnState = true, groupConsentScope = "group",
            groupConsentVersion = AccountGroupConsent.VERSION)
        val workspace = AccountAgentWorkspace(scope, "alice", 1, capabilities, emptyList(), durableGroupTurnState = true)
        assertTrue(NewGroupRules.accountFormAvailable(workspace))
        assertFalse(NewGroupRules.accountFormAvailable(workspace.copy(durableGroupTurnState = false)))
        assertFalse(NewGroupRules.accountFormAvailable(workspace.copy(agents = capabilities.copy(groupConversationSupported = false))))
        assertFalse(NewGroupRules.accountFormAvailable(null))
    }

    @Test
    fun `council picker includes only eligible non direct conversations across sections`() {
        val allowed = room().copy(councilAvailable = true, section = "Research")
        val denied = allowed.copy(id = "closed", councilAvailable = false)
        val direct = allowed.copy(id = "direct", dm = true)
        assertEquals(listOf(allowed), NewGroupRules.councilRooms(listOf(denied, allowed, direct)))
        assertEquals(emptyList(), NewGroupRules.councilRooms(listOf(denied, direct)))
    }
}
