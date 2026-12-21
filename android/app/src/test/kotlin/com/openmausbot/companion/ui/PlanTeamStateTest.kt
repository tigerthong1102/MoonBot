package com.openmausbot.companion.ui

import com.openmausbot.companion.core.CompanionClient
import com.openmausbot.companion.core.PlanTeamReceipt
import com.openmausbot.companion.core.SavedTeam
import com.openmausbot.companion.core.SavedTeamEntry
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

    @Test
    fun layeredDepartmentsPreserveTheConfirmedTotalAndFinalReview() {
        val start = initial.copy(model = "")
        val receipt = first.copy(model = "m", total = 11, stopped = false)
        assertFailsWith<IllegalArgumentException> { start.accept(receipt.copy(total = 12), "step") }
        var job = start.accept(receipt, "step")
        for (step in 2..9) {
            job = job.accept(receipt.copy(steps = step, role = "specialist",
                department = if (step % 2 == 0) "Unit › Analyst" else "Unit"), "step")
        }
        assertFailsWith<IllegalArgumentException> { job.accept(receipt.copy(steps = 10, role = "coordinator"), "step") }
        job = job.accept(receipt.copy(steps = 10, role = "audit"), "step")
        job = job.accept(receipt.copy(steps = 11, role = "coordinator", done = true, continuation = null), "step")
        assertTrue(job.done)
        assertEquals("Unit › Analyst", job.departments[7])
        assertEquals("Unit", job.departments[8])
    }

    @Test
    fun recoveryKeepsTheBriefAndCorrectionWithoutReplaying() {
        val item = SavedTeam("00000000-0000-4000-8000-000000000001", "kenTeam", 2, 100, 200000, 1000)
        val receipt = first.copy(task = item.task, steps = 2, stopped = false, incomplete = false, canCorrect = true, log = listOf(
            SavedTeamEntry("chief", "m", "Plan", 4, "Order"),
            SavedTeamEntry("specialist", "m", "76", 4, "Use 76", "Capacity"),
        ))
        val job = restoreTeam(item, receipt, "account", "p", 2)
        assertEquals("Order", job.text)
        assertEquals(listOf("Use 76"), job.corrections)
        assertEquals("Capacity", job.departments.last())
        assertEquals(2, job.steps)
        assertEquals("sealed", job.continuation)
        assertTrue(job.canContinue && job.canCorrect)
        assertFailsWith<IllegalArgumentException> { restoreTeam(item, receipt, "bob", "p", 2) }
        assertFailsWith<IllegalArgumentException> { restoreTeam(item, receipt.copy(incomplete = true), "account", "p", 2) }
    }

    @Test
    fun reportSeparatesParagraphsAndKeepsUnitsAndLinksLiteral() {
        val start = "Chi phí: " + "tính cả phí ".repeat(10) + "0,25 USD."
        val parts = kenParagraphs("$start Giữ trần 1.25 USD.\n\n**Kết luận** giữ nguyên.\nhttps://example.test")
        assertEquals(listOf(start, "Giữ trần 1.25 USD.", "Kết luận giữ nguyên.", "https://example.test"),
            parts.map { it.label + it.body })
        assertEquals(listOf("Chi phí:", "", "Kết luận", ""), parts.map { it.label })
    }

    @Test
    fun reportSeparatesTablesAndKeepsEmptyValues() {
        val list = "- **Risk:** " + "review the numbers ".repeat(7) + ". Compare again."
        assertEquals(list.drop(11), kenParagraphs(list).single().body)
        val report = kenParagraphs("## Budget\n- **Risk:** 10%\n|A|B|C|\n|:---|---|---:|\n|X||−30|\n|Y|8|1.25|\nEnd")
        assertEquals(listOf("Budget", "• Risk:", "", ""), report.map { it.label })
        assertEquals(listOf(listOf("A", "B", "C"), listOf("X", "", "−30"), listOf("Y", "8", "1.25")), report[2].rows)
        assertEquals("End", report[3].body)
        assertEquals("Talk | sales", kenParagraphs("Talk | sales\nweeks | peak | average").first().body)
    }
}
