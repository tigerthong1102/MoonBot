package com.openmausbot.companion.core

enum class PlanNotice { HALF, LOW, CRITICAL, FULL, CUSTOM }

val CompanionClient.PlanUsage.committedPercent: Int
    get() = ((allowance - remaining).toBigInteger() * 100.toBigInteger() / allowance.toBigInteger()).toInt()

val CompanionClient.PlanUsage.notice: PlanNotice?
    get() {
        val percent = committedPercent
        return when {
            percent == 100 -> PlanNotice.FULL
            noticeAt == 0 -> null
            noticeAt != null && noticeAt in 1..percent -> PlanNotice.CUSTOM
            percent >= 95 -> PlanNotice.CRITICAL
            percent >= 80 -> PlanNotice.LOW
            percent >= 50 -> PlanNotice.HALF
            else -> null
        }
    }
