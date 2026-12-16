// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.util.Locale
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class RelativeStampTest {
    private val zone: ZoneId = ZoneOffset.UTC
    private val locale = Locale.US

    private val now = LocalDateTime.of(2026, 8, 20, 15, 0).toInstant(ZoneOffset.UTC).toEpochMilli()

    private fun at(year: Int, month: Int, day: Int, hour: Int, minute: Int): Double =
        LocalDateTime.of(year, month, day, hour, minute)
            .toInstant(ZoneOffset.UTC)
            .toEpochMilli()
            .toDouble()

    @Test
    fun `an update stamp is the local date and time, and a missing one is blank`() {
        val stamp = at(2026, 8, 20, 9, 30)
        assertEquals("", RelativeStamp.updated(0.0, zone, locale))
        assertEquals("", RelativeStamp.updated(-1.0, zone, locale))
        val tokyo = ZoneId.of("Asia/Tokyo")
        val newYork = ZoneId.of("America/New_York")
        assertTrue(RelativeStamp.updated(stamp, tokyo, locale) != RelativeStamp.updated(stamp, newYork, locale))
        assertEquals(
            RelativeStamp.updated(stamp, ZoneId.systemDefault(), Locale.getDefault()),
            RelativeStamp.updated(stamp),
        )
    }

    @Test
    fun `a thread that never moved has no stamp`() {
        assertEquals("", RelativeStamp.list(0.0, now, zone, locale))
        assertEquals("", RelativeStamp.list(-1.0, now, zone, locale))
    }

    @Test
    fun `app language controls the day name and month order near midnight`() {
        val yesterday = at(2026, 8, 19, 23, 55)
        val stamp = at(2026, 8, 2, 23, 55)
        val french = Locale.FRANCE
        val japanese = Locale.JAPAN
        assertEquals("Hier", RelativeStamp.list(yesterday, now, zone, french))
        assertTrue(RelativeStamp.separator(yesterday, now, zone, french).startsWith("Hier "))
        assertTrue(RelativeStamp.list(stamp, now, zone, french).startsWith("2 "))
        assertEquals("8月3日", RelativeStamp.list(stamp, now, ZoneId.of("Asia/Tokyo"), japanese))
        assertEquals("", RelativeStamp.separator(Double.NaN, now, zone, japanese))
    }

    @Test
    fun `today shows the time`() {
        val stamp = at(2026, 8, 20, 9, 30)
        assertEquals(RelativeStamp.time(stamp, zone, locale), RelativeStamp.list(stamp, now, zone, locale))
    }

    @Test
    fun `yesterday says so`() {
        assertEquals("Yesterday", RelativeStamp.list(at(2026, 8, 19, 23, 59), now, zone, locale))
    }

    @Test
    fun `earlier in the week is the weekday`() {
        assertEquals("Sunday", RelativeStamp.list(at(2026, 8, 16, 12, 0), now, zone, locale))
    }

    @Test
    fun `beyond a week is a date`() {
        assertEquals("Aug 2", RelativeStamp.list(at(2026, 8, 2, 12, 0), now, zone, locale))
    }

    @Test
    fun `the weekday window is six days, not seven`() {
        assertTrue(RelativeStamp.list(at(2026, 8, 14, 16, 0), now, zone, locale).isNotEmpty())
        assertEquals("Aug 13", RelativeStamp.list(at(2026, 8, 13, 12, 0), now, zone, locale))
    }

    @Test
    fun `transcript separators name the day and the time`() {
        val clock = RelativeStamp.time(at(2026, 8, 20, 9, 30), zone, locale)
        assertEquals("Today $clock", RelativeStamp.separator(at(2026, 8, 20, 9, 30), now, zone, locale))
        assertEquals(
            "Yesterday ${RelativeStamp.time(at(2026, 8, 19, 9, 30), zone, locale)}",
            RelativeStamp.separator(at(2026, 8, 19, 9, 30), now, zone, locale),
        )
        assertTrue(
            RelativeStamp.separator(at(2026, 7, 4, 9, 30), now, zone, locale).startsWith("Jul 4 "),
        )
    }
}
