package com.openmausbot.companion.ui

import com.openmausbot.companion.core.RoutineCalendarRange
import com.openmausbot.companion.core.Session
import kotlin.test.*

class RoutineCalendarPresentationTest {
    @Test fun oldLoadingErrorAndSnapshotKeysCannotDescribeNewPeriodOrGreeting() {
        val day = RoutineCalendarRange(1000, 2000)
        val next = RoutineCalendarRange(2000, 3000)
        val greeting = Session.RoutineRunScope("fixture", 1, "initial")
        val renewed = greeting.copy(streamEpoch = "renewed")
        val old = RoutineCalendarReadKey(greeting, day)
        assertTrue(old.matches(old))
        assertFalse(RoutineCalendarReadKey(greeting, next).matches(old))
        assertFalse(RoutineCalendarReadKey(renewed, day).matches(old))
        assertFalse(RoutineCalendarReadKey(null, day).matches(old))
        assertFalse(RoutineCalendarReadKey(greeting, null).matches(old))
        assertFalse(old.matches(null))
    }
}
