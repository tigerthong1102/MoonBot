// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import android.icu.text.DateFormat
import android.icu.text.DisplayContext
import android.icu.text.RelativeDateTimeFormatter
import android.icu.util.TimeZone
import android.icu.util.ULocale
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

object RelativeStamp {

    fun list(
        atMillis: Double,
        nowMillis: Long,
        zone: ZoneId = ZoneId.systemDefault(),
        locale: Locale = Locale.getDefault(),
    ): String {
        if (atMillis <= 0 || !atMillis.isFinite()) return ""
        val at = zoned(atMillis, zone)
        val now = zoned(nowMillis.toDouble(), zone)
        return when {
            at.toLocalDate() == now.toLocalDate() -> time(atMillis, zone, locale)
            at.toLocalDate() == now.toLocalDate().minusDays(1) -> dayLabel(locale, RelativeDateTimeFormatter.Direction.LAST)
            at.isAfter(now.minusDays(6)) -> weekdayFormatter(locale).format(at)
            else -> shortDate(at, locale)
        }
    }

    fun separator(
        atMillis: Double,
        nowMillis: Long,
        zone: ZoneId = ZoneId.systemDefault(),
        locale: Locale = Locale.getDefault(),
    ): String {
        if (atMillis <= 0 || !atMillis.isFinite()) return ""
        val at = zoned(atMillis, zone)
        val now = zoned(nowMillis.toDouble(), zone)
        val clock = time(atMillis, zone, locale)
        return when {
            at.toLocalDate() == now.toLocalDate() -> "${dayLabel(locale, RelativeDateTimeFormatter.Direction.THIS)} $clock"
            at.toLocalDate() == now.toLocalDate().minusDays(1) -> "${dayLabel(locale, RelativeDateTimeFormatter.Direction.LAST)} $clock"
            else -> "${shortDate(at, locale)} $clock"
        }
    }

    fun updated(
        atMillis: Double,
        zone: ZoneId = ZoneId.systemDefault(),
        locale: Locale = Locale.getDefault(),
    ): String {
        if (atMillis <= 0.0 || !atMillis.isFinite()) return ""
        return DateTimeFormatter.ofLocalizedDateTime(FormatStyle.SHORT, FormatStyle.SHORT)
            .withLocale(locale)
            .format(zoned(atMillis, zone))
    }

    fun time(
        atMillis: Double,
        zone: ZoneId = ZoneId.systemDefault(),
        locale: Locale = Locale.getDefault(),
    ): String = DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT)
        .withLocale(locale)
        .format(zoned(atMillis, zone))

    fun dateAndTime(
        atMillis: Double,
        zone: ZoneId = ZoneId.systemDefault(),
        locale: Locale = Locale.getDefault(),
    ): String = DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT)
        .withLocale(locale)
        .format(zoned(atMillis, zone))

    private fun zoned(millis: Double, zone: ZoneId): ZonedDateTime =
        ZonedDateTime.ofInstant(Instant.ofEpochMilli(millis.toLong()), zone)

    private fun weekdayFormatter(locale: Locale) = DateTimeFormatter.ofPattern("EEEE", locale)

    private fun dayLabel(locale: Locale, direction: RelativeDateTimeFormatter.Direction): String =
        RelativeDateTimeFormatter.getInstance(
            ULocale.forLocale(locale),
            null,
            RelativeDateTimeFormatter.Style.LONG,
            DisplayContext.CAPITALIZATION_FOR_BEGINNING_OF_SENTENCE,
        ).format(direction, RelativeDateTimeFormatter.AbsoluteUnit.DAY)

    private fun shortDate(at: ZonedDateTime, locale: Locale): String =
        DateFormat.getInstanceForSkeleton("MMMd", locale).apply {
            timeZone = TimeZone.getTimeZone(java.util.TimeZone.getTimeZone(at.zone).id)
        }.format(java.util.Date.from(at.toInstant()))
}
