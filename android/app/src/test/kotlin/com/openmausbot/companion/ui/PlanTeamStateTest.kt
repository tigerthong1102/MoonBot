package com.openmausbot.companion.ui

import com.openmausbot.companion.core.CompanionClient
import com.openmausbot.companion.core.PlanTeamReceipt
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class PlanTeamStateTest {
    private val plan = CompanionClient.PlanUsage("p", "Plus", 10, 100, 0, 0, 100, true, listOf("m"))
    private val initial = PlanTeamState("task", "account", "p", 0, "brief", "m")
    private val first = PlanTeamReceipt("account", "task", 1, 100, 0, plan,
        "reply", "chief", "sealed", false)

    @Test
    fun onlyVerifiedSequentialRepliesCanAdvance() {
        val next = initial.accept(first, "step")
        assertTrue(next.canContinue)
        assertEquals(listOf("chief" to "reply"), next.replies)
        assertFailsWith<IllegalArgumentException> { initial.accept(first.copy(account = "other"), "step") }
        assertFailsWith<IllegalArgumentException> { initial.accept(first.copy(role = "finance"), "step") }
        assertFailsWith<IllegalArgumentException> { next.accept(first, "step") }
        assertFalse(initial.accept(first.copy(cost = 50000, pending = 1), "step").canContinue)
    }

    @Test
    fun uncertainDeliveryCannotBeRetriedEvenAfterStatus() {
        val uncertain = initial.copy(uncertain = true)
        val checked = uncertain.accept(first.copy(stopped = false), "status")
        assertTrue(checked.uncertain)
        assertFalse(checked.canContinue)
        val stopped = checked.accept(first.copy(stopped = true), "stop")
        assertTrue(stopped.stopped)
        assertFalse(stopped.canContinue)
    }

    @Test
    fun automaticTeamsRequireVerifiedRoleAndModel() {
        val start = initial.copy(model = "", total = 7)
        val receipt = first.copy(model = "m", total = 4, stopped = false)
        val planned = start.accept(receipt, "step")
        assertEquals(4, planned.total)
        val role = receipt.copy(steps = 2, role = "specialist", department = "Supply")
        assertFailsWith<IllegalArgumentException> { planned.accept(role.copy(department = null), "step") }
        assertFailsWith<IllegalArgumentException> { planned.accept(role.copy(model = "other"), "step") }
        assertFailsWith<IllegalArgumentException> { planned.accept(role.copy(total = 7), "step") }
        val produced = planned.accept(role, "step")
        val audited = produced.accept(receipt.copy(steps = 3, role = "audit"), "step")
        val done = audited.accept(receipt.copy(steps = 4, role = "coordinator", done = true, continuation = null), "step")
        assertTrue(done.done)
        assertFalse(done.stopped)
        assertFalse(done.canContinue)
        assertEquals("Supply", done.departments[1])
    }
}
