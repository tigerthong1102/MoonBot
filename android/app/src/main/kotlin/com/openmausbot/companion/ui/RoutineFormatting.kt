// Modified for StartupBot.
package com.openmausbot.companion.ui

import android.content.Context
import android.icu.text.ListFormatter
import android.icu.text.MeasureFormat
import android.icu.util.Measure
import android.icu.util.MeasureUnit
import com.openmausbot.companion.R
import com.openmausbot.companion.core.Routine
import com.openmausbot.companion.core.RoutineRun
import com.openmausbot.companion.core.RoutineRunAvailability
import com.openmausbot.companion.core.RoutineRunLocation
import com.openmausbot.companion.core.RoutineSchedule
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.DecimalStyle
import java.time.format.FormatStyle
import java.time.format.TextStyle
import java.time.temporal.WeekFields

internal class RoutineFormatting(
    private val context: Context,
    private val zone: ZoneId = ZoneId.systemDefault(),
) {
    private val locale = context.resources.configuration.locales[0]

    fun locationLabel(location: RoutineRunLocation): String = context.getString(
        if (location == RoutineRunLocation.CLOUD) R.string.ui_run_cloud else R.string.ui_run_maus,
    )

    fun locationFooter(runOn: RoutineRunLocation, availability: RoutineRunAvailability?): String =
        context.getString(when {
            runOn == RoutineRunLocation.MAUS -> R.string.ui_run_maus_note
            availability?.cloudReady == true -> R.string.ui_run_cloud_note
            else -> R.string.ui_run_blocked_note
        })

    fun duration(minutes: Int): String {
        val formatter = MeasureFormat.getInstance(locale, MeasureFormat.FormatWidth.SHORT)
        val hours = minutes / 60
        val rest = minutes % 60
        val units = listOfNotNull(
            if (hours > 0) Measure(hours, MeasureUnit.HOUR) else null,
            if (rest > 0 || hours == 0) Measure(rest, MeasureUnit.MINUTE) else null,
        )
        return formatter.formatMeasures(*units.toTypedArray())
    }

    fun cadence(minutes: Int): String = context.getString(R.string.ui_interval_every, duration(minutes))

    fun clock(time: LocalTime): String = DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT)
        .withLocale(locale)
        .withDecimalStyle(DecimalStyle.of(locale))
        .format(time)

    fun date(millis: Double): String = RelativeStamp.dateAndTime(millis, zone, locale)

    fun scheduleSummary(schedule: RoutineSchedule): String {
        when (schedule.type) {
            RoutineSchedule.Kind.ONCE -> return schedule.at?.let(::date) ?: context.getString(R.string.ui_once_missing)
            RoutineSchedule.Kind.INTERVAL -> {
                val minutes = schedule.everyMinutes?.takeIf { it in RoutineRules.INTERVAL_RANGE }
                    ?: return context.getString(R.string.ui_interval_missing)
                val anchor = schedule.anchorAt ?: return cadence(minutes)
                val start = context.getString(R.string.ui_interval_from, date(anchor.toDouble()))
                return "${cadence(minutes)} · $start"
            }
            RoutineSchedule.Kind.UNKNOWN -> {
                // Only display the three report presets. Never enable editing of an unknown schedule.
                val fallback = context.getString(R.string.ui_newer_schedule)
                val parts = schedule.expression?.split(" ") ?: return fallback
                if (parts.size != 5 || parts[2] != "*" || parts[3] != "*") return fallback
                val zoneId = schedule.timeZone?.let { runCatching { ZoneId.of(it) }.getOrNull() } ?: return fallback
                val days = when (parts[4]) {
                    "*" -> (0..6).toList()
                    "1-5" -> (1..5).toList()
                    "0,6" -> listOf(0, 6)
                    else -> return fallback
                }
                val time = runCatching { LocalTime.of(parts[1].toInt(), parts[0].toInt()) }.getOrNull() ?: return fallback
                return scheduleSummary(RoutineSchedule.daily(time.toString(), days)) + " · " + zoneId.id
            }
            RoutineSchedule.Kind.DAILY -> Unit
        }
        val days = schedule.weekdays.orEmpty().toSet()
        val first = WeekFields.of(locale).firstDayOfWeek
        val selected = (0..6).map { first.plus(it.toLong()) }.filter { it.value % 7 in days }
        val dayText = if (selected.size == 7) context.getString(R.string.ui_all_days) else {
            val names = selected.map { it.getDisplayName(TextStyle.SHORT_STANDALONE, locale) }
            ListFormatter.getInstance(locale).format(names)
        }
        val time = schedule.time?.let { raw -> runCatching { clock(LocalTime.parse(raw)) }.getOrDefault(raw) } ?: "—"
        return if (dayText.isBlank()) time else "$dayText · $time"
    }

    fun routineSubtitle(routine: Routine, botName: String?): String = listOf(
        botName ?: context.getString(R.string.ui_run_deleted),
        scheduleSummary(routine.schedule),
        locationLabel(routine.runLocation),
    ).joinToString(" · ")

    fun runSubtitle(run: RoutineRun, botName: String?): String =
        "${botName ?: context.getString(R.string.ui_run_deleted)} · ${date(run.scheduledFor)}"

    fun runStatusLabel(status: String): String {
        val label = when (status.lowercase()) {
            "waiting" -> R.string.ui_run_needs_you
            "completed" -> R.string.ui_run_completed
            "failed" -> R.string.ui_run_failed
            "missed" -> R.string.ui_run_missed
            "cancelled" -> R.string.ui_run_cancelled
            "running" -> R.string.ui_run_running
            "pending" -> R.string.ui_pending
            else -> return status
        }
        return context.getString(label)
    }
}
