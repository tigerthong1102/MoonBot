package com.openmausbot.companion.core

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import kotlin.test.*
import kotlinx.serialization.decodeFromString

class RoutineCalendarTest {
    private val la = ZoneId.of("America/Los_Angeles")
    private fun ms(raw: String) = Instant.parse(raw).toEpochMilli()
    @Test fun civilDaysAndMondayWeekUseExactDstBoundaries() {
        val spring = assertNotNull(RoutineCalendarPeriod.covering(LocalDate.of(2026, 3, 8), false, la))
        assertEquals(ms("2026-03-08T08:00:00Z"), spring.range.from); assertEquals(ms("2026-03-09T07:00:00Z"), spring.range.endExclusive)
        assertEquals(23L*3_600_000, spring.range.endExclusive - spring.range.from); assertEquals(spring.range.endExclusive - 1, spring.range.toInclusive)
        assertFalse(spring.range.contains(spring.range.endExclusive)); assertEquals(spring.range.endExclusive, spring.moving(1)?.range?.from)
        assertEquals(spring.range.from, spring.moving(-1)?.range?.endExclusive)
        val fall = assertNotNull(RoutineCalendarPeriod.covering(LocalDate.of(2026, 11, 1), false, la))
        assertEquals(ms("2026-11-01T07:00:00Z"), fall.range.from); assertEquals(ms("2026-11-02T08:00:00Z"), fall.range.endExclusive)
        assertEquals(25L*3_600_000, fall.range.endExclusive - fall.range.from)
        assertTrue(fall.range.contains(ms("2026-11-01T08:30:00Z"))); assertTrue(fall.range.contains(ms("2026-11-01T09:30:00Z")))
        val week = assertNotNull(RoutineCalendarPeriod.covering(LocalDate.of(2026, 3, 8), true, la))
        assertEquals(ms("2026-03-02T08:00:00Z"), week.range.from); assertEquals(7, week.days.size)
        assertEquals(167L*3_600_000, week.range.endExclusive-week.range.from)
        week.days.zipWithNext().forEach { (a,b) -> assertEquals(a.endExclusive,b.from) }
        assertEquals(week.range.endExclusive, week.moving(1)?.range?.from)
        assertFailsWith<IllegalArgumentException> { RoutineCalendarRange(0,9L*86_400_000) }
        assertFailsWith<IllegalArgumentException> { RoutineCalendarRange(20,10) }
    }
    @Test fun onlyReportedNextAndActualReceiptsNoPredictionsOrBoundaryDupes() {
        val range = RoutineCalendarRange(1000,10_000)
        val wire = """{"routines":[
          {"id":"next","name":"Reported","enabled":true,"nextRunAt":5000,"schedule":{"type":"daily","time":"05:00"},"prompt":"never retained"},
          {"id":"disabled","name":"Disabled","enabled":false,"nextRunAt":8000},
          {"id":"unknown","name":"Cron","enabled":true,"nextRunAt":6000,"schedule":{"type":"cron"}},
          {"id":"none","name":"No next","enabled":true,"nextRunAt":null,"schedule":{"type":"once","at":2000}},
          {"id":"actual","name":"Already recorded","enabled":true,"nextRunAt":2000},
          {"id":"manual","name":"Scheduled as well","enabled":true,"nextRunAt":3000},
          {"id":"outside","name":"Tomorrow","enabled":true,"nextRunAt":10000}],
          "runs":[
          {"id":"a","routineId":"actual","routineName":"Actual","scheduledFor":2000,"status":"completed","manual":false,"output":"never retained"},
          {"id":"m","routineId":"manual","routineName":"Manual","scheduledFor":3000,"status":"running","manual":true},
          {"id":"boundary","routineId":"else","routineName":"End","scheduledFor":9999,"status":"private invalid status","manual":false},
          {"id":"outside","routineId":"else","routineName":"Outside","scheduledFor":10000,"status":"completed","manual":false},
          {"id":"before","routineId":"else","routineName":"Before","scheduledFor":999,"status":"completed","manual":false}]}"""
        val snapshot = CompanionJson.decodeFromString<RoutineCalendarWire>(wire).snapshot(range)
        assertEquals(listOf("receipt-a","next-manual","receipt-m","next-next","next-unknown","receipt-boundary"),snapshot.entries.map { it.id })
        assertEquals(RoutineCalendarEntry.Status.UNKNOWN,snapshot.entries.last().status)
        assertEquals(listOf(3000L,5000L,6000L),snapshot.entries.filter { it.kind == RoutineCalendarEntry.Kind.NEXT }.map { it.at })
        assertFalse(snapshot.truncated); assertTrue(snapshot.entriesOn(RoutineCalendarRange(10_000,20_000)).isEmpty())
    }
    @Test fun projectionBoundAndInvalidOrDuplicateRecords() {
        val range = RoutineCalendarRange(1000,10_000)
        val runs=(0..1001).map { i -> RoutineCalendarWire.Receipt("r$i","a","Title",(2000+i).toDouble(),"completed",false) }
        val other=listOf(RoutineCalendarWire.Receipt("r0","a","duplicate",2000.0,"failed",false),RoutineCalendarWire.Receipt("invalid","a","invalid",Double.POSITIVE_INFINITY,"completed",false))
        val snapshot=RoutineCalendarWire(emptyList(),runs+other).snapshot(range)
        assertEquals(1000,snapshot.entries.size); assertEquals(1000,snapshot.entries.map { it.id }.toSet().size); assertTrue(snapshot.truncated)
    }
}
