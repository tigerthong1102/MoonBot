package com.openmausbot.companion.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse

class PlanTeamRequestTest {
    private val task = "00000000-0000-4000-8000-000000000001"

    @Test
    fun onlyFirstStepSendsTheBriefAndEveryStepHasTheSameCap() {
        val first = PlanTeamRequest("a", "p", task, "step", 0, "m", "brief").toJson()
        val next = PlanTeamRequest("a", "p", task, "step", 1, "m", continuation = "sealed").toJson()
        val status = PlanTeamRequest("a", "p", task, "status").toJson()
        assertEquals(first["budget"], next["budget"])
        assertEquals(first["task"], status["task"])
        assertEquals("50000", first["budget"].toString())
        assertFalse("text" in next)
        assertFalse("step" in status)
        assertFalse("maxTeamSteps" in first)
        assertFailsWith<IllegalArgumentException> {
            PlanTeamRequest("a", "p", task, "step", 1, "m", "brief", "sealed")
        }
    }

    @Test
    fun automaticTeamKeepsItsBudgetWithoutOverridingAPin() {
        val input = PlanTeamRequest("a", "p", task, "step", 0, text = "brief", adaptive = true)
        val status = PlanTeamRequest("a", "p", task, "status", adaptive = true)
        assertEquals(input.toJson()["budget"], status.toJson()["budget"])
        assertEquals("200000", input.toJson()["budget"].toString())
        assertEquals("kenTeam", input.toJson()["kind"].toString().trim('"'))
        assertFalse("model" in input.toJson())
        assertEquals("11", input.toJson()["maxTeamSteps"].toString())
        assertEquals("false", input.toJson()["saveProgress"].toString())
        assertEquals("true", input.copy(saveProgress = true).toJson()["saveProgress"].toString())
        val next = input.copy(step = 1, continuation = "sealed", text = null, correction = "Capacity changed")
        assertEquals("Capacity changed", next.toJson()["correction"].toString().trim('"'))
        assertFalse("maxTeamSteps" in next.copy(step = 10).toJson())
        assertFailsWith<IllegalArgumentException> { next.copy(step = 11) }
        assertFailsWith<IllegalArgumentException> { input.copy(correction = "no first-step update") }
        assertFailsWith<IllegalArgumentException> { next.copy(saveProgress = true) }
        assertFailsWith<IllegalArgumentException> { next.copy(correction = "à".repeat(301)) }
        assertFailsWith<IllegalArgumentException> { input.copy(model = "m") }
    }
}
