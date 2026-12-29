package com.openmausbot.companion.ui

import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.buildAnnotatedString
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
    private fun AnnotatedString.original() = kenOriginal(text, spanStyles.map { it.start until it.end })

    private fun readableKenFormula(text: String) = kenDisplay("", text).text
        .replace("\u2066\u202d", "").replace("\u202c\u2069", "").replace('\u2005', ' ')

    @Test fun wrapFormulaAtOperatorsWithoutChangingEvidence() {
        val raw = "120−20−20%×90%×200−10%×300=34 USD"
        val part = kenParagraphs(raw).single()
        assertEquals("120 − 20 − 20% × 90% × 200 − 10% × 300 = 34 USD", readableKenFormula(part.body))
        assertEquals(raw, part.body)
        assertEquals("  3,75% × 1.200 = 45  ۱۰٪ × ۳۰۰", readableKenFormula("  3,75%×1.200=45  ۱۰٪×۳۰۰"))
        val text = "https://a.test/?n=10+20 2026-02-01 ABC=42 -8 1/2 −35 +84"
        assertEquals(text, readableKenFormula(text))
    }

    @Test fun isolatedCalculationsKeepVisualOrderAndMapSelectionsBackToTheSource() {
        for (expression in listOf("120−20", "١٢٠−٢٠", "1\u202f200−20", "١\u00a0٢٠٠−٢٠")) {
            val source = "💰 לפני " + expression + " אחרי (300)×(450)=135000\u00a0EUR"
            val format = kenDisplay("", source)
            val display = format.text
            val formula = expression.replace("−", "\u2005−\u2005")
            assertEquals("💰 לפני \u2066\u202d" + formula +
                "\u202c\u2069 אחרי \u2066\u202d(300)\u2005×\u2005(450)\u2005=\u2005135000\u202c\u2069\u00a0EUR", display)
            assertEquals(source, format.original())
            val bidi = java.text.Bidi(display, java.text.Bidi.DIRECTION_RIGHT_TO_LEFT)
            val start = display.indexOf(formula)
            for (index in start until start + formula.length) {
                assertEquals(bidi.getLevelAt(start), bidi.getLevelAt(index))
                assertEquals(0, bidi.getLevelAt(index) % 2)
            }
        }
    }

    @Test fun copyAcrossParagraphsKeepsCalculationsAndSourceWhitespace() {
        val source = "First\u2005\u2066line\u2069\n\n120−20\n\nLast line"
        val selected = buildAnnotatedString {
            kenParagraphs(source).forEachIndexed { i, part ->
                if (i > 0) append('\n')
                append(kenDisplay(part.label, part.body))
            }
        }
        assertEquals("st\u2005\u2066line\u2069\n120−20\nLast", selected.subSequence(3, selected.length - 5).original())
        assertTrue(selected.text.contains("\u2066\u202d120\u2005−\u200520\u202c\u2069"))
        val middle = selected.subSequence(selected.text.indexOf("12") + 2, selected.text.indexOf("\nLast"))
        assertEquals("0−20", middle.original())
        val authored = "123\u2066 − 80\u2069"
        assertEquals(authored, kenDisplay(authored, "").original())
    }

    @Test fun identicalLookingSelectionsKeepTheirOwnSpacing() {
        val authored = "1\u2005+\u20052"
        for (report in listOf(kenDisplay("1+2 $authored", ""), kenDisplay("", "1+2 $authored"))) {
            val start = report.text.indexOf(authored)
            val last = report.text.lastIndexOf(authored)
            assertTrue(start < last)
            assertEquals("1+2", report.subSequence(start, start + authored.length).original())
            assertEquals(authored, report.subSequence(last, last + authored.length).original())
        }
    }

    @Test fun localizedPercentAndExplicitArithmetic() {
        for ((input, spaced) in listOf("20\u00a0%×300=60" to "20\u00a0% × 300 = 60",
            "٢٠\u202f٪×٣٠٠=٦٠" to "٢٠\u202f٪ × ٣٠٠ = ٦٠",
            "7-2=8" to "7 - 2 = 8", "4*5=7" to "4 * 5 = 7", "30/3=10" to "30 / 3 = 10")) {
            val formula = kenDisplay("", input)
            assertEquals("\u2066\u202d" + spaced.replace(' ', '\u2005') + "\u202c\u2069", formula.text)
            assertEquals(input, formula.original())
        }
    }

    @Test fun leavePunctuationOutsideTheCalculation() {
        for (mark in listOf(",", ".", "?", "،", "؟", "。")) {
            val source = "לפני “120−20”$mark 120−20$mark"
            val format = kenDisplay("", source)
            val formula = "\u2066\u202d120\u2005−\u200520\u202c\u2069"
            val display = format.text
            assertEquals("לפני “$formula”$mark $formula$mark", display)
            assertEquals(source, format.original())
        }
    }

    @Test fun preserveSourceSpacingSignsAndLocaleMarks() {
        for ((input, expected) in listOf(
            "120−20 = 100" to "120\u2005−\u200520 = 100",
            "120 − 20" to "120 − 20",
            "٢٠٪\u061c×٣٠٠=٦٠" to "٢٠٪\u061c\u2005×\u2005٣٠٠\u2005=\u2005٦٠",
            "10÷−2" to "10\u2005÷\u2005−2",
            "10−20=−10" to "10\u2005−\u200520\u2005=\u2005−10",
            "10÷-2" to "10\u2005÷\u2005-2",
        )) {
            val report = kenDisplay("", "לפני $input אחרי")
            assertEquals("לפני \u2066\u202d" + expected + "\u202c\u2069 אחרי", report.text)
            assertEquals("לפני $input אחרי", report.original())
        }
    }

    @Test fun signedOperandsAndOuterPunctuation() {
        val raw = "المجموع (بعد ٣×\u061c-١٢) اليوم"
        val report = kenDisplay("", raw)
        assertEquals("المجموع (بعد \u2066\u202d٣\u2005×\u2005\u061c-١٢\u202c\u2069) اليوم", report.text)
        assertEquals(raw, report.original())
        for (amount in listOf("10÷2=5,000USD", "10÷2=5.000USD")) assertEquals(amount, kenDisplay("", amount).text)
    }

    @Test fun balancedOperandsAfterAnOuterDelimiter() {
        val raw = "Cost (net 3×2) + (4×5) and 20%×30%\u00a010%×50%"
        val line = kenDisplay("", raw)
        val runs = Regex("\u2066\u202d(.*?)\u202c\u2069").findAll(line.text)
        assertEquals(listOf("3×2", "(4×5)", "20%×30%", "10%×50%"), runs.map { it.groupValues[1].replace("\u2005", "") }.toList())
        assertEquals(raw, line.original())
    }

    @Test fun connectorsAfterClosingProseDoNotBecomeUnarySigns() {
        val loss = kenDisplay("", "Net loss (FY 2025) −4×5=−20")
        assertEquals("Net loss (FY 2025) \u2066\u202d−4\u2005×\u20055\u2005=\u2005−20\u202c\u2069", loss.text)
        for (op in listOf("+", "×", "−", "÷", " + ", "× ", " ×")) {
            val source = "Cost (net 3×2)" + op + "(4×5)"
            val line = kenDisplay("", source)
            assertEquals("Cost (net \u2066\u202d3\u2005×\u20052\u202c\u2069)" + op +
                "\u2066\u202d(4\u2005×\u20055)\u202c\u2069", line.text)
            assertEquals(source, line.original())
        }
    }

    private val plan = CompanionClient.PlanUsage("p", "Plus", 10, 100, 0, 0, 100, true, listOf("m"))
    private val initial = PlanTeamState("task", "account", "p", 0, "brief", "m")

    @Test
    fun closingTheSheetKeepsUnfinishedAndUnsettledJobs() {
        assertTrue(initial.copy(steps = 1, continuation = "more").needsResume)
        assertTrue(initial.copy(done = true, uncertain = true).needsResume)
        assertTrue(initial.copy(done = true, pending = 1).needsResume)
        assertFalse(initial.copy(done = true).needsResume)
    }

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
