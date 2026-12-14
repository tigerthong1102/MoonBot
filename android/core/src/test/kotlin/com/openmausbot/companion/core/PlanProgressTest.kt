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
    fun lastMicroIsNotExhaustion() {
        val plan = CompanionClient.PlanUsage("p", "Plus", 10L, Long.MAX_VALUE,
            Long.MAX_VALUE - 1, 0, 1, true, listOf("model"))
        assertEquals(99, plan.committedPercent)
        assertEquals(PlanNotice.CRITICAL, plan.notice)
    }
}
