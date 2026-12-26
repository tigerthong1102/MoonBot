package com.openmausbot.companion.core

import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.TemporalAdjusters
import kotlinx.serialization.Serializable

/** Bounded half-open epoch window; the existing endpoint's upper bound is inclusive. */
data class RoutineCalendarRange(val from: Long, val endExclusive: Long) {
    init { require(from >= 0 && endExclusive > from && endExclusive <= 7_258_118_400_000L && endExclusive - from <= 8L * 86_400_000L) }
    val toInclusive: Long get() = endExclusive - 1
    fun contains(at: Long) = at >= from && at < endExclusive
}
/** Start-of-day via the chosen device civil calendar, not elapsed 24-hour arithmetic. */
data class RoutineCalendarPeriod(val range: RoutineCalendarRange, val days: List<RoutineCalendarRange>, val zone: ZoneId, val week: Boolean) {
    companion object {
        fun covering(anchor: LocalDate, week: Boolean, zone: ZoneId): RoutineCalendarPeriod? = runCatching {
            val first = if (week) anchor.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY)) else anchor
            val count = if (week) 7 else 1
            fun start(date: LocalDate) = date.atStartOfDay(zone).toInstant().toEpochMilli()
            val range = RoutineCalendarRange(start(first), start(first.plusDays(count.toLong())))
            val days = (0 until count).mapNotNull { i ->
                val day = first.plusDays(i.toLong())
                val a = start(day); val b = start(day.plusDays(1))
                if (a == b) null else RoutineCalendarRange(a, b) // a skipped civil date has no real instants.
            }
            require(days.isNotEmpty() && days.first().from == range.from && days.last().endExclusive == range.endExclusive)
            RoutineCalendarPeriod(range, days, zone, week)
        }.getOrNull()
    }
    fun moving(direction: Int): RoutineCalendarPeriod? {
        if (direction != -1 && direction != 1) return null
        val target = if (direction == -1) range.from - 1 else range.endExclusive
        return covering(Instant.ofEpochMilli(target).atZone(zone).toLocalDate(), week, zone)
    }
}
data class RoutineCalendarEntry(val id: String, val at: Long, val title: String, val kind: Kind, val status: Status?, val manual: Boolean) {
    enum class Kind { NEXT, RECEIPT }
    enum class Status { QUEUED, RUNNING, WAITING, COMPLETED, FAILED, CANCELLED, MISSED, UNKNOWN }
}
data class RoutineCalendarSnapshot(val range: RoutineCalendarRange, val capturedAt: Long, val entries: List<RoutineCalendarEntry>, val truncated: Boolean) {
    fun entriesOn(day: RoutineCalendarRange) = entries.filter { day.contains(it.at) }
}
/** Only calendar metadata is decoded; no prompt, output, credential or results thread is retained. */
@Serializable
internal data class RoutineCalendarWire(val routines: List<Schedule>, val runs: List<Receipt>) {
    @Serializable data class Schedule(val id: String, val name: String, val enabled: Boolean, val nextRunAt: Double? = null)
    @Serializable data class Receipt(val id: String, val routineId: String, val routineName: String, val scheduledFor: Double, val status: String, val manual: Boolean)
    private data class ScheduledKey(val routine: String, val at: Long)
    fun snapshot(range: RoutineCalendarRange, capturedAt: Long = System.currentTimeMillis()): RoutineCalendarSnapshot {
        val entries = mutableListOf<RoutineCalendarEntry>()
        val actual = mutableSetOf<ScheduledKey>(); val ids = mutableSetOf<String>()
        var omitted = false
        fun stamp(value: Double): Long? = if (value.isFinite() && value >= 0 && value <= 7_258_118_400_000.0 && value % 1.0 == 0.0) value.toLong() else null
        for (run in runs) {
            val at = stamp(run.scheduledFor)
            if (at == null) { omitted = true; continue }
            if (!range.contains(at)) continue
            if (run.id.isEmpty() || run.id.length > 128 || !ids.add("receipt-${run.id}")) { omitted = true; continue }
            if (!run.manual) actual.add(ScheduledKey(run.routineId, at))
            val status = RoutineCalendarEntry.Status.entries.firstOrNull { it.name.lowercase() == run.status } ?: RoutineCalendarEntry.Status.UNKNOWN
            entries.add(RoutineCalendarEntry("receipt-${run.id}", at, run.routineName.take(160), RoutineCalendarEntry.Kind.RECEIPT, status, run.manual))
        }
        for (routine in routines) {
            // Never expand a schedule locally; the host's explicit nextRunAt is authoritative at snapshot time.
            if (!routine.enabled || routine.nextRunAt == null) continue
            val at = stamp(routine.nextRunAt)
            if (at == null) { omitted = true; continue }
            if (!range.contains(at) || ScheduledKey(routine.id, at) in actual) continue
            if (routine.id.isEmpty() || routine.id.length > 128 || !ids.add("next-${routine.id}")) { omitted = true; continue }
            entries.add(RoutineCalendarEntry("next-${routine.id}", at, routine.name.take(160), RoutineCalendarEntry.Kind.NEXT, null, false))
        }
        return RoutineCalendarSnapshot(range, capturedAt, entries.sortedWith(compareBy<RoutineCalendarEntry> { it.at }.thenBy { it.id }).take(1000), omitted || entries.size > 1000)
    }
}
