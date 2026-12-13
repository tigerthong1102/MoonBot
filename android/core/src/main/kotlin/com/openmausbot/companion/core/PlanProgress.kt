package com.openmausbot.companion.core

enum class PlanNotice { HALF, LOW, CRITICAL, FULL }

val CompanionClient.PlanUsage.committedPercent: Int
    get() = ((allowance - remaining).toBigInteger() * 100.toBigInteger() / allowance.toBigInteger()).toInt()

val CompanionClient.PlanUsage.notice: PlanNotice?
    get() = when (committedPercent) {
        100 -> PlanNotice.FULL
        in 95..99 -> PlanNotice.CRITICAL
        in 80..94 -> PlanNotice.LOW
        in 50..79 -> PlanNotice.HALF
        else -> null
    }
