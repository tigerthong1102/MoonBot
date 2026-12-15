package com.openmausbot.companion.core

import kotlin.test.Test
import kotlin.test.assertEquals

class PlanProgressTest {
    @Test
    fun wholePeriodUsageIncludesHoldsAndIgnoresRollingLimits() {
        for ((amount, percent, notice) in listOf(
            Triple(0L, 0, null), Triple(4999L, 49, null), Triple(5000L, 50, PlanNotice.HALF),
            Triple(7999L, 79, PlanNotice.HALF), Triple(8000L, 80, PlanNotice.LOW),
            Triple(9499L, 94, PlanNotice.LOW), Triple(9500L, 95, PlanNotice.CRITICAL),
            Triple(9999L, 99, PlanNotice.CRITICAL), Triple(10000L, 100, PlanNotice.FULL),
            Triple(10001L, 100, PlanNotice.FULL),
        )) {
            val pending = amount / 2
            val plan = CompanionClient.PlanUsage("p", "Plus", 10L, 10000L, amount - pending, pending,
                (10000L - amount).coerceAtLeast(0L), true, listOf("model"), spendable = 0L)
            assertEquals(percent, plan.committedPercent)
            assertEquals(notice, plan.notice)
        }
    }

    @Test
    fun refreshChangesOnlyAlertAndKeepsExhaustion() {
        val json = """{"period":"p","name":"Plus","models":["m"],"allowance":100,"end":10,"used":79,"pending":1,
            "remaining":20,"active":true,"spendable":0,"noticeAt":25}"""
        val plan = CompanionJson.decodeFromString<CompanionClient.PlanUsage>(json)
        assertEquals(80, plan.committedPercent)
        assertEquals(25, plan.noticeAt)
        assertEquals(PlanNotice.CUSTOM, plan.notice)
        assertEquals(null, plan.copy(noticeAt = 0).notice)
        assertEquals(PlanNotice.LOW, plan.copy(noticeAt = null).notice)
        assertEquals(PlanNotice.LOW, plan.copy(noticeAt = 81).notice)
        assertEquals(PlanNotice.LOW, plan.copy(noticeAt = -1).notice)
        assertEquals(PlanNotice.FULL, plan.copy(pending = 21, remaining = 0, noticeAt = 0).notice)
    }

    @Test
    fun lastMicroIsNotExhaustion() {
        val plan = CompanionClient.PlanUsage("p", "Plus", 10L, Long.MAX_VALUE,
            Long.MAX_VALUE - 1, 0, 1, true, listOf("model"))
        assertEquals(99, plan.committedPercent)
        assertEquals(PlanNotice.CRITICAL, plan.notice)
    }
}
