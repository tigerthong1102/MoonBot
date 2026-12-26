// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import android.content.res.Configuration
import androidx.compose.runtime.saveable.SaverScope
import com.openmausbot.companion.R
import com.openmausbot.companion.core.ConfigFlag
import com.openmausbot.companion.core.ConfigStatus
import com.openmausbot.companion.core.Instance
import com.openmausbot.companion.core.ModelCatalog
import com.openmausbot.companion.core.ProviderSnapshot
import com.openmausbot.companion.core.Routine
import com.openmausbot.companion.core.RoutineRun
import com.openmausbot.companion.core.RoutineRunAvailability
import com.openmausbot.companion.core.RoutineRunLocation
import com.openmausbot.companion.core.RoutineSchedule
import java.time.LocalDate
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import java.util.Locale
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "en-rUS")
class RoutineRulesTest {
    private val utc = ZoneId.of("UTC")
    private val context get() = RuntimeEnvironment.getApplication()
    private val formatting get() = RoutineFormatting(context, utc)

    @Test
    fun `routine copy distinguishes fresh context from the shared results thread`() {
        assertEquals("Routine = scheduled work with one results thread", RoutineRules.HEADER_ROUTINE)
        for (footer in listOf(RoutineRules.SCHEDULE_FOOTER, RoutineRules.INTERVAL_SCHEDULE_FOOTER)) {
            assertTrue(footer.contains("fresh context"))
            assertTrue(footer.contains("Results collect in one thread"))
            assertTrue(footer.contains("full run logs remain available"))
        }
        assertTrue(RoutineRules.INTERVAL_SCHEDULE_FOOTER.contains("skipped instead of queued"))
    }

    @Test
    fun `routines sort by next run, and one with none sorts last`() {
        val soon = routine(id = "soon", nextRunAt = 1_000.0)
        val later = routine(id = "later", nextRunAt = 9_000.0)
        val never = routine(id = "never", nextRunAt = null)

        assertEquals(
            listOf("soon", "later", "never"),
            RoutineRules.sorted(listOf(never, later, soon)).map { it.id },
        )
    }

    @Test
    fun `receipts are newest first and stop at fifty`() {
        val runs = (1..60).map { run(id = "run-$it", scheduledFor = it.toDouble()) }

        val shown = RoutineRules.receipts(runs)

        assertEquals(50, shown.size)
        assertEquals("run-60", shown.first().id)
        assertEquals("run-11", shown.last().id)
    }

    @Test
    fun `a one-time schedule reads as its instant`() {











        val summary = formatting.scheduleSummary(
            RoutineSchedule.once(1_700_000_000_000.0),
        )

        assertEquals("Nov 14, 2023, 10:13 PM", spacesNormalized(summary))
    }

    @Test
    fun `localized summaries keep the paired time and do not assume Monday through Friday are workdays`() {
        val schedule = RoutineSchedule.daily("09:05", listOf(0, 1, 3))
        for (tag in listOf("vi-VN", "fr-FR", "de-DE", "fa-IR", "ja-JP", "pt-BR", "th-TH")) {
            val locale = Locale.forLanguageTag(tag)
            val config = Configuration(context.resources.configuration).apply { setLocale(locale) }
            val local = RoutineFormatting(context.createConfigurationContext(config), utc)
            val daily = local.scheduleSummary(schedule)
            val duration = local.scheduleSummary(RoutineSchedule.interval(75, 1_700_000_000_000L))
            assertTrue(daily.endsWith(local.clock(LocalTime.of(9, 5))), tag)
            assertEquals("09:05", schedule.time)
            assertTrue(duration.contains(local.duration(75)), tag)
            assertFalse(duration.contains("Every ") || duration.contains("Starting "), tag)
            assertFalse(local.runStatusLabel("waiting") == "Needs you", tag)
        }
    }

    @Test
    fun `a one-time schedule with no instant says so`() {
        val schedule = RoutineSchedule(RoutineSchedule.Kind.ONCE, at = null)

        assertEquals(
            "One time · date unavailable",
            formatting.scheduleSummary(schedule),
        )
    }

    @Test
    fun `an unknown schedule stays visible as a newer one`() {
        val schedule = RoutineSchedule(RoutineSchedule.Kind.UNKNOWN)

        assertEquals("Newer schedule", formatting.scheduleSummary(schedule))
    }

    @Test
    fun `an interval schedule reads as its cadence`() {
        assertEquals(
            "Every 5 min · Starting Nov 14, 2023, 10:13 PM",
            spacesNormalized(
                formatting.scheduleSummary(
                    RoutineSchedule.interval(5, 1_700_000_000_000L),
                ),
            ),
        )
        assertEquals(
            "Interval unavailable",
            formatting.scheduleSummary(RoutineSchedule(RoutineSchedule.Kind.INTERVAL)),
        )
    }

    @Test
    fun `a full week is distinct from Monday through Friday`() {
        assertEquals(
            "Every day · 9:00 AM",
            formatting.scheduleSummary(
                RoutineSchedule.daily("09:00", listOf(0, 1, 2, 3, 4, 5, 6)),
            ),
        )
        assertEquals(
            "Mon, Tue, Wed, Thu, and Fri · 7:30 AM",
            formatting.scheduleSummary(RoutineSchedule.daily("07:30", listOf(1, 2, 3, 4, 5))),
        )
    }

    @Test
    fun `a subset follows the local week order`() {
        assertEquals(
            "Sun and Sat · 10:00 AM",
            formatting.scheduleSummary(RoutineSchedule.daily("10:00", listOf(0, 6))),
        )
    }

    @Test
    fun `out-of-range weekdays are dropped from the summary`() {
        assertEquals(
            "Mon · 10:00 AM",
            formatting.scheduleSummary(RoutineSchedule.daily("10:00", listOf(1, 9))),
        )
    }

    @Test
    fun `duplicate days never imply the entire week and reversed lists follow local order`() {
        assertEquals(
            "Wed · 8:00 AM",
            formatting.scheduleSummary(
                RoutineSchedule.daily("08:00", listOf(3, 3, 3, 3, 3, 3, 3)),
            ),
        )
        assertEquals(
            "Mon, Tue, Wed, Thu, and Fri · 8:00 AM",
            formatting.scheduleSummary(
                RoutineSchedule.daily("08:00", listOf(5, 4, 3, 2, 1)),
            ),
        )
    }

    @Test
    fun `a missing time falls back to an em dash`() {
        val schedule = RoutineSchedule(RoutineSchedule.Kind.DAILY, weekdays = listOf(1))

        assertEquals("Mon · —", formatting.scheduleSummary(schedule))
    }

    @Test
    fun `a routine subtitle names the agent, the schedule and where it runs`() {
        val routine = routine(schedule = RoutineSchedule.daily("09:00", listOf(1, 2, 3, 4, 5)))

        assertEquals(
            "Scout · Mon, Tue, Wed, Thu, and Fri · 9:00 AM · This computer",
            formatting.routineSubtitle(routine, "Scout"),
        )
        assertEquals(
            "Deleted agent · Mon, Tue, Wed, Thu, and Fri · 9:00 AM · This computer",
            formatting.routineSubtitle(routine, null),
        )
    }

    @Test
    fun `an unrecognised run location falls back to the computer`() {
        assertEquals(
            "This computer",
            formatting.locationLabel(routine(runOn = "moon").runLocation),
        )
        assertEquals(
            "Cloud VM",
            formatting.locationLabel(routine(runOn = "cloud").runLocation),
        )
    }

    @Test
    fun `a paused daily routine can resume, a spent one-time routine cannot`() {
        val now = 5_000.0
        val daily = routine(enabled = false, schedule = RoutineSchedule.daily("09:00", listOf(1)))
        val past = routine(enabled = false, schedule = RoutineSchedule.once(1_000.0))
        val future = routine(enabled = false, schedule = RoutineSchedule.once(9_000.0))

        assertEquals(RoutineRules.PausedBadge.PAUSED, RoutineRules.pausedBadge(daily, now))
        assertEquals(RoutineRules.PausedBadge.COMPLETED, RoutineRules.pausedBadge(past, now))
        assertEquals(RoutineRules.PausedBadge.PAUSED, RoutineRules.pausedBadge(future, now))
        assertNull(
            RoutineRules.pausedBadge(routine(enabled = true), now),
            "a running routine wears no badge",
        )
    }

    @Test
    fun `a paused cron report stays read only and is not completed`() {
        val report = routine(enabled = false, schedule = RoutineSchedule(RoutineSchedule.Kind.UNKNOWN, expression = "5 8 * * 1-5"))
        assertFalse(report.canToggle(0.0))
        assertEquals(RoutineRules.PausedBadge.PAUSED, RoutineRules.pausedBadge(report, 0.0))
        assertNull(RoutineRules.pausedBadge(report.copy(enabled = true), 0.0))
    }

    @Test
    fun `an unknown schedule can never be toggled`() {
        val unknown = routine(
            enabled = false,
            schedule = RoutineSchedule(RoutineSchedule.Kind.UNKNOWN),
        )

        assertFalse(unknown.canToggle(0.0))
        assertEquals(RoutineRules.PausedBadge.COMPLETED, RoutineRules.pausedBadge(unknown, 0.0))
    }

    @Test
    fun `every run status maps to the Swift's symbol group`() {
        assertEquals(RoutineRules.RunStatus.RUNNING, RoutineRules.runStatus("running"))
        assertEquals(RoutineRules.RunStatus.COMPLETED, RoutineRules.runStatus("completed"))
        assertEquals(RoutineRules.RunStatus.WAITING, RoutineRules.runStatus("waiting"))
        assertEquals(RoutineRules.RunStatus.FAILED, RoutineRules.runStatus("failed"))
        assertEquals(RoutineRules.RunStatus.FAILED, RoutineRules.runStatus("missed"))
        assertEquals(RoutineRules.RunStatus.CANCELLED, RoutineRules.runStatus("cancelled"))
        assertEquals(RoutineRules.RunStatus.PENDING, RoutineRules.runStatus("pending"))
        assertEquals(RoutineRules.RunStatus.PENDING, RoutineRules.runStatus("something-newer"))
    }

    @Test
    fun `known statuses use localized labels and unknown values are preserved`() {
        assertEquals("Needs you", formatting.runStatusLabel("waiting"))
        assertEquals("Completed", formatting.runStatusLabel("completed"))
        assertEquals("Failed", formatting.runStatusLabel("FAILED"))
        assertEquals("something newer", formatting.runStatusLabel("something newer"))
    }

    @Test
    fun `Cloud VM needs both the credential and an available agent`() {
        val ready = RoutineRunAvailability(cloudConfigured = true, cloudInstanceAvailable = true)
        val noAgent = RoutineRunAvailability(cloudConfigured = true, cloudInstanceAvailable = false)

        assertTrue(RoutineRules.cloudSelectable(ready, RoutineRunLocation.MAUS))
        assertFalse(RoutineRules.cloudSelectable(noAgent, RoutineRunLocation.MAUS))
    }

    @Test
    fun `an existing cloud routine keeps its choice while the VM is away`() {
        val noAgent = RoutineRunAvailability(cloudConfigured = false, cloudInstanceAvailable = false)

        assertTrue(RoutineRules.cloudSelectable(noAgent, RoutineRunLocation.CLOUD))
        assertTrue(
            RoutineRules.cloudSelectable(null, RoutineRunLocation.CLOUD),
            "status not loaded yet must not move an existing cloud routine",
        )
        assertFalse(RoutineRules.cloudSelectable(null, RoutineRunLocation.MAUS))
    }

    @Test
    fun `the run-location footer says what the choice actually means`() {
        val ready = RoutineRunAvailability(cloudConfigured = true, cloudInstanceAvailable = true)
        val blocked = RoutineRunAvailability(cloudConfigured = true, cloudInstanceAvailable = false)

        assertEquals(
            context.getString(R.string.ui_run_maus_note),
            formatting.locationFooter(RoutineRunLocation.MAUS, blocked),
        )
        assertEquals(
            context.getString(R.string.ui_run_cloud_note),
            formatting.locationFooter(RoutineRunLocation.CLOUD, ready),
        )
        assertEquals(
            context.getString(R.string.ui_run_blocked_note),
            formatting.locationFooter(RoutineRunLocation.CLOUD, blocked),
        )
        assertEquals(
            context.getString(R.string.ui_run_blocked_note),
            formatting.locationFooter(RoutineRunLocation.CLOUD, null),
        )
    }

    @Test
    fun `Cloud VM availability is derived from the paired-safe status only`() {
        val instances = listOf(
            instance(driverKind = "boxAgent", state = "available"),
            instance(driverKind = "local", state = "available"),
        )
        val configured = ConfigStatus(box = ConfigFlag(configured = true))

        assertTrue(RoutineRunAvailability(configured, instances).cloudReady)
        assertFalse(RoutineRunAvailability(configured, emptyList()).cloudReady)
        assertFalse(RoutineRunAvailability(null, instances).cloudReady)
        assertFalse(
            RoutineRunAvailability(
                configured,
                listOf(instance(driverKind = "boxAgent", state = "unavailable")),
            ).cloudReady,
            "a Box agent that is not available is not a Cloud VM to run on",
        )
    }

    @Test
    fun `Save needs a name, a prompt, an agent, and days when it repeats`() {
        val ok = { kind: RoutineSchedule.Kind, days: Set<Int> ->
            RoutineRules.canSave(false, kind, "Nightly", "Do the thing", "bot-1", days)
        }

        assertTrue(ok(RoutineSchedule.Kind.DAILY, setOf(1)))
        assertFalse(ok(RoutineSchedule.Kind.DAILY, emptySet()))
        assertTrue(ok(RoutineSchedule.Kind.ONCE, emptySet()), "one-time needs no weekdays")
        assertFalse(ok(RoutineSchedule.Kind.INTERVAL, emptySet()), "an interval needs its cadence")
        assertTrue(
            RoutineRules.canSave(
                false,
                RoutineSchedule.Kind.INTERVAL,
                "n",
                "p",
                "b",
                emptySet(),
                everyMinutes = 5,
            ),
        )
        assertFalse(
            RoutineRules.canSave(
                false,
                RoutineSchedule.Kind.INTERVAL,
                "n",
                "p",
                "b",
                emptySet(),
                everyMinutes = 4,
            ),
        )
        assertFalse(ok(RoutineSchedule.Kind.UNKNOWN, setOf(1)))

        assertFalse(RoutineRules.canSave(true, RoutineSchedule.Kind.ONCE, "n", "p", "b", setOf(1)))
        assertFalse(RoutineRules.canSave(false, RoutineSchedule.Kind.ONCE, " ", "p", "b", setOf(1)))
        assertFalse(RoutineRules.canSave(false, RoutineSchedule.Kind.ONCE, "n", "\t", "b", setOf(1)))
        assertFalse(RoutineRules.canSave(false, RoutineSchedule.Kind.ONCE, "n", "p", "", setOf(1)))
    }

    @Test
    fun `the input is trimmed and capped at the wire's limits`() {
        val input = RoutineRules.input(
            name = "  " + "n".repeat(200) + "  ",
            prompt = "\n" + "p".repeat(30_000),
            botId = "bot-1",
            runOn = RoutineRunLocation.CLOUD,
            enabled = false,
            schedule = RoutineSchedule.daily("09:00", listOf(1)),
            durationMinutes = 5,
            timeoutMinutes = 45,
        )

        assertEquals(80, input.name.length)
        assertEquals(20_000, input.prompt.length)
        assertEquals("cloud", input.runOn)
        assertEquals(false, input.enabled)
        assertEquals(5, input.durationMinutes)
        assertEquals(45, input.timeoutMinutes)
        assertFalse(input.clearTimeout)
    }

    @Test
    fun `a new routine sends no enabled flag at all`() {
        val input = RoutineRules.input(
            name = "Nightly",
            prompt = "Do the thing",
            botId = "bot-1",
            runOn = RoutineRunLocation.MAUS,
            enabled = null,
            schedule = RoutineSchedule.daily("09:00", listOf(1)),
            durationMinutes = RoutineRules.LEGACY_DURATION_MINUTES,
        )

        assertNull(input.enabled)
        assertEquals(30, input.durationMinutes)
        assertNull(input.timeoutMinutes)
        assertTrue(input.clearTimeout)
    }

    @Test
    fun `on today, selection is bounded by the instant, not the wall clock`() {
        val now = Instant.parse("2026-03-03T10:30:45Z")
        val today = LocalDate.of(2026, 3, 3)

        assertFalse(RoutineRules.onceInstantSelectable(today, 10, 30, now, utc))
        assertFalse(RoutineRules.onceInstantSelectable(today, 10, 29, now, utc))
        assertFalse(RoutineRules.onceInstantSelectable(today, 0, 0, now, utc))
        assertTrue(RoutineRules.onceInstantSelectable(today, 10, 31, now, utc))
        assertTrue(RoutineRules.onceInstantSelectable(today, 23, 59, now, utc))
    }

    @Test
    fun `exactly on the minute, that minute is still inside the range`() {
        val now = Instant.parse("2026-03-03T10:30:00Z")
        val today = LocalDate.of(2026, 3, 3)

        assertTrue(RoutineRules.onceInstantSelectable(today, 10, 30, now, utc))
        assertFalse(RoutineRules.onceInstantSelectable(today, 10, 29, now, utc))
    }

    @Test
    fun `on any later day, every minute is selectable`() {
        val now = Instant.parse("2026-03-03T10:30:45Z")

        assertTrue(RoutineRules.onceInstantSelectable(LocalDate.of(2026, 3, 4), 0, 0, now, utc))
        assertTrue(RoutineRules.onceInstantSelectable(LocalDate.of(2026, 3, 4), 10, 29, now, utc))
        assertTrue(RoutineRules.onceInstantSelectable(LocalDate.of(2027, 1, 1), 3, 15, now, utc))
    }

    @Test
    fun `a day already gone offers no minute at all`() {
        val now = Instant.parse("2026-03-03T10:30:45Z")

        assertFalse(
            RoutineRules.onceInstantSelectable(LocalDate.of(2026, 3, 2), 23, 59, now, utc),
        )
    }

    @Test
    fun `the bound is read in the picker's own zone`() {
        val now = Instant.parse("2026-03-03T23:30:00Z")
        val tokyo = ZoneId.of("Asia/Tokyo")

        assertFalse(
            RoutineRules.onceInstantSelectable(LocalDate.of(2026, 3, 4), 0, 0, now, tokyo),
        )
        assertTrue(
            RoutineRules.onceInstantSelectable(LocalDate.of(2026, 3, 4), 9, 0, now, tokyo),
        )
        assertTrue(
            RoutineRules.onceInstantSelectable(LocalDate.of(2026, 3, 4), 0, 0, now, utc),
            "the same wall clock is still ahead in UTC",
        )
    }

    @Test
    fun `the first minute still inside the range is the one after a partial one`() {
        val today = LocalDate.of(2026, 3, 3)

        assertEquals(
            LocalTime.of(10, 31),
            RoutineRules.earliestSelectableMinute(today, Instant.parse("2026-03-03T10:30:45Z"), utc),
        )
        assertEquals(
            LocalTime.of(10, 30),
            RoutineRules.earliestSelectableMinute(today, Instant.parse("2026-03-03T10:30:00Z"), utc),
            "a whole minute has not started to pass yet",
        )
        assertEquals(
            LocalTime.MIN,
            RoutineRules.earliestSelectableMinute(
                LocalDate.of(2026, 3, 4),
                Instant.parse("2026-03-03T10:30:45Z"),
                utc,
            ),
            "a later day starts at midnight",
        )
    }

    @Test
    fun `a day with no minute left answers with none`() {
        assertNull(
            RoutineRules.earliestSelectableMinute(
                LocalDate.of(2026, 3, 3),
                Instant.parse("2026-03-03T23:59:30Z"),
                utc,
            ),
        )
        assertNull(
            RoutineRules.earliestSelectableMinute(
                LocalDate.of(2026, 3, 2),
                Instant.parse("2026-03-03T10:30:45Z"),
                utc,
            ),
            "yesterday has nothing left either",
        )
    }

    @Test
    fun `the time picker opens inside the range, never below it`() {
        val now = Instant.parse("2026-03-03T10:30:45Z")
        val today = LocalDate.of(2026, 3, 3)
        val tomorrow = LocalDate.of(2026, 3, 4)

        assertEquals(
            LocalTime.of(10, 31),
            RoutineRules.onceTimeStart(today, LocalTime.of(8, 15), now, utc),
        )
        assertEquals(
            LocalTime.of(10, 31),
            RoutineRules.onceTimeStart(today, LocalTime.of(10, 30), now, utc),
            "10:30 is exactly the minute the instant comparison rejects",
        )
        assertEquals(
            LocalTime.of(18, 45),
            RoutineRules.onceTimeStart(today, LocalTime.of(18, 45), now, utc),
        )
        assertEquals(
            LocalTime.of(2, 0),
            RoutineRules.onceTimeStart(tomorrow, LocalTime.of(2, 0), now, utc),
            "a later day is unbounded, so nothing moves",
        )
    }

    @Test
    fun `with no minute left in the day the picker stays where it was`() {
        val now = Instant.parse("2026-03-03T23:59:30Z")
        val today = LocalDate.of(2026, 3, 3)

        assertEquals(
            LocalTime.of(8, 15),
            RoutineRules.onceTimeStart(today, LocalTime.of(8, 15), now, utc),
        )
        assertFalse(RoutineRules.onceInstantSelectable(today, 8, 15, now, utc))
    }

    @Test
    fun `Next then cancelling the time leaves a routine that fired earlier today alone`() {
        val now = Instant.parse("2026-03-03T10:30:45Z")
        val firedThisMorning = Instant.parse("2026-03-03T08:00:00Z").toEpochMilli()
        val draft = OnceDraft(firedThisMorning)
        val today = draft.date(utc)
        assertEquals(LocalDate.of(2026, 3, 3), today)

        assertEquals(
            LocalTime.of(10, 31),
            RoutineRules.onceTimeStart(today, draft.time(utc), now, utc),
        )

        val staged = draft.stage(today)
        assertEquals(firedThisMorning, staged.millis, "Next must not write")
        assertEquals(today, staged.stagedDate)

        val cancelled = staged.discard()
        assertEquals(firedThisMorning, cancelled.millis)
        assertNull(cancelled.stagedDate)
    }

    @Test
    fun `cancelling after choosing a different day writes nothing either`() {
        val fired = Instant.parse("2026-03-01T08:00:00Z").toEpochMilli()
        val draft = OnceDraft(fired)

        val staged = draft.stage(LocalDate.of(2026, 6, 9))
        assertEquals(fired, staged.millis)
        assertEquals(LocalDate.of(2026, 6, 9), staged.date(utc), "the clock is bounded by the new day")

        assertEquals(fired, staged.discard().millis)
    }

    @Test
    fun `only OK writes, and it writes the staged day at the confirmed time`() {
        val draft = OnceDraft(Instant.parse("2026-03-01T08:00:00Z").toEpochMilli())

        val confirmed = draft.stage(LocalDate.of(2026, 6, 9)).confirm(9, 30, utc)

        assertEquals(
            Instant.parse("2026-06-09T09:30:00Z").toEpochMilli(),
            confirmed.millis,
        )
        assertNull(confirmed.stagedDate, "the staged half is spent")
    }

    @Test
    fun `confirming without staging keeps the day the routine already had`() {
        val draft = OnceDraft(Instant.parse("2026-03-01T08:00:00Z").toEpochMilli())

        assertEquals(
            Instant.parse("2026-03-01T23:15:00Z").toEpochMilli(),
            draft.confirm(23, 15, utc).millis,
        )
    }

    @Test
    fun `the confirmed instant is built in the picker's zone`() {
        val draft = OnceDraft(Instant.parse("2026-03-01T08:00:00Z").toEpochMilli())
        val tokyo = ZoneId.of("Asia/Tokyo")

        assertEquals(
            Instant.parse("2026-03-01T00:30:00Z").toEpochMilli(),
            draft.stage(LocalDate.of(2026, 3, 1)).confirm(9, 30, tokyo).millis,
        )
    }

    @Test
    fun `the committed time is what the clock opens near, staged day or not`() {
        val draft = OnceDraft(Instant.parse("2026-03-01T08:45:00Z").toEpochMilli())

        assertEquals(LocalTime.of(8, 45), draft.time(utc))
        assertEquals(
            LocalTime.of(8, 45),
            draft.stage(LocalDate.of(2026, 6, 9)).time(utc),
            "staging a day does not move the time",
        )
    }

    @Test
    fun `choosing no agent survives a recreation instead of taking the first one`() {
        val chosen = AgentChoice("").withDefault("bot-1").choose("")

        assertEquals("", chosen.botId)
        assertTrue(chosen.applied)

        val restored = rotate(chosen)
        assertEquals(chosen, restored, "the distinction has to be in what is saved")
        assertEquals(
            "",
            restored.withDefault("bot-1").botId,
            "the effect runs again after the recreation and must do nothing",
        )
    }

    @Test
    fun `a new routine takes the first agent, once`() {
        val fresh = AgentChoice("")
        assertFalse(fresh.applied)

        val seeded = fresh.withDefault("bot-1")
        assertEquals("bot-1", seeded.botId)
        assertTrue(seeded.applied)

        assertEquals("bot-2", seeded.choose("bot-2").withDefault("bot-1").botId)
        assertEquals("bot-1", rotate(seeded).withDefault("bot-9").botId)
    }

    @Test
    fun `an edit keeps the agent the routine already had`() {
        val editing = AgentChoice("bot-9")

        assertEquals("bot-9", editing.withDefault("bot-1").botId)
        assertEquals("bot-9", rotate(editing.withDefault("bot-1")).botId)
    }

    @Test
    fun `appearing with an empty fleet still counts as having run`() {
        val none = AgentChoice("").withDefault(null)

        assertEquals("", none.botId)
        assertTrue(none.applied)
        assertEquals("", none.withDefault("bot-1").botId)
    }

    @Test
    fun `an already-fired routine still saves its past instant untouched`() {
        val past = 1_600_000_000_000.0
        val schedule = RoutineRules.schedule(
            RoutineSchedule.Kind.ONCE,
            onceAtMillis = past,
            hour = 9,
            minute = 0,
            weekdays = emptySet(),
        )

        assertEquals(past, schedule.at)
        assertTrue(
            RoutineRules.canSave(
                saving = false,
                kind = RoutineSchedule.Kind.ONCE,
                name = "Nightly",
                prompt = "Do the thing",
                botId = "bot-1",
                weekdays = emptySet(),
            ),
        )
        assertEquals(
            past,
            RoutineRules.input(
                name = "Nightly",
                prompt = "Do the thing",
                botId = "bot-1",
                runOn = RoutineRunLocation.MAUS,
                enabled = true,
                schedule = schedule,
                durationMinutes = 30,
            ).schedule.at,
        )
    }

    @Test
    fun `the built schedule carries only the fields its kind uses`() {
        val once = RoutineRules.schedule(
            RoutineSchedule.Kind.ONCE,
            onceAtMillis = 1_700_000_000_000.0,
            hour = 9,
            minute = 30,
            weekdays = setOf(1, 2),
        )
        assertEquals(1_700_000_000_000.0, once.at)
        assertNull(once.time)
        assertNull(once.weekdays)

        val daily = RoutineRules.schedule(
            RoutineSchedule.Kind.DAILY,
            onceAtMillis = 1_700_000_000_000.0,
            hour = 7,
            minute = 5,
            weekdays = setOf(3, 1),
        )
        assertNull(daily.at)
        assertEquals("07:05", daily.time)
        assertEquals(listOf(1, 3), daily.weekdays, "weekdays go out sorted")

        val interval = RoutineRules.schedule(
            RoutineSchedule.Kind.INTERVAL,
            onceAtMillis = 1_700_000_000_000.0,
            hour = 7,
            minute = 5,
            weekdays = setOf(1),
            everyMinutes = 15,
        )
        assertNull(interval.at)
        assertNull(interval.time)
        assertNull(interval.weekdays)
        assertEquals(15, interval.everyMinutes)
        assertEquals(1_700_000_000_000L, interval.anchorAt)
    }

    @Test
    fun `interval minutes accept five minutes through one day`() {
        assertEquals(listOf(5, 10, 15, 30, 60), RoutineRules.INTERVAL_PRESETS)
        assertEquals(15, RoutineRules.DEFAULT_INTERVAL)
        assertEquals(5, RoutineRules.intervalMinutes("5"))
        assertEquals(1_440, RoutineRules.intervalMinutes(" 1440 "))
        assertNull(RoutineRules.intervalMinutes(""))
        assertNull(RoutineRules.intervalMinutes("4"))
        assertNull(RoutineRules.intervalMinutes("1441"))
        assertNull(RoutineRules.intervalMinutes("five"))
    }

    @Test
    fun `a new interval starts one default cadence from now and gets one timeout default`() {
        val now = 1_700_000_000_000L

        assertEquals(
            now + 15 * 60_000L,
            RoutineRules.defaultIntervalAnchor(now),
        )
        assertEquals(
            30,
            RoutineRules.intervalTimeoutOnFirstSelection(null, defaultAlreadyApplied = false),
        )
        assertNull(
            RoutineRules.intervalTimeoutOnFirstSelection(null, defaultAlreadyApplied = true),
            "an existing routine with no timeout must stay at No limit",
        )
        assertEquals(
            45,
            RoutineRules.intervalTimeoutOnFirstSelection(45, defaultAlreadyApplied = true),
        )
    }

    @Test
    fun `a wall-clock time is written zero padded, in 24 hours`() {
        assertEquals("00:00", RoutineRules.timeText(0, 0))
        assertEquals("09:05", RoutineRules.timeText(9, 5))
        assertEquals("23:59", RoutineRules.timeText(23, 59))
    }

    @Test
    fun `a stored time is read back, and a broken one falls back like the Swift`() {
        val now = LocalTime.of(13, 37)

        assertEquals(LocalTime.of(9, 0), RoutineRules.parseTime("09:00", now))
        assertEquals(LocalTime.of(9, 5), RoutineRules.parseTime("9:5", now))
        assertEquals(LocalTime.of(9, 0), RoutineRules.parseTime(null, now), "the default is 09:00")
        assertEquals(LocalTime.of(9, 0), RoutineRules.parseTime("nine", now), "no numbers means 9:00")
        assertEquals(now, RoutineRules.parseTime("99:00", now), "an impossible hour falls to now")
        assertEquals(now, RoutineRules.parseTime("09:88", now))
    }

    @Test
    fun `timeout is optional and only offers valid five-minute choices`() {
        assertEquals(30, RoutineRules.LEGACY_DURATION_MINUTES)
        assertEquals(30, RoutineRules.DEFAULT_INTERVAL_TIMEOUT)
        assertEquals(5, RoutineRules.TIMEOUT_RANGE.first)
        assertEquals(240, RoutineRules.TIMEOUT_RANGE.last)
        assertEquals(5, RoutineRules.TIMEOUT_OPTIONS.first())
        assertEquals(240, RoutineRules.TIMEOUT_OPTIONS.last())
        assertEquals(48, RoutineRules.TIMEOUT_OPTIONS.size)
        assertTrue(RoutineRules.validTimeout(null))
        assertTrue(RoutineRules.validTimeout(5))
        assertTrue(RoutineRules.validTimeout(240))
        assertFalse(RoutineRules.validTimeout(4))
        assertFalse(RoutineRules.validTimeout(241))

        assertFailsWith<IllegalArgumentException> {
            RoutineRules.input(
                name = "Nightly",
                prompt = "Do the thing",
                botId = "bot-1",
                runOn = RoutineRunLocation.MAUS,
                enabled = null,
                schedule = RoutineSchedule.daily("09:00", listOf(1)),
                durationMinutes = RoutineRules.LEGACY_DURATION_MINUTES,
                timeoutMinutes = 4,
            )
        }
    }

    @Test
    fun `localized weekday order keeps the wire index of every day`() {
        val us = RoutineRules.displayDays(Locale.US)
        assertEquals(listOf("S", "M", "T", "W", "T", "F", "S"), us.map { it.letter })
        assertEquals("Sunday", us.first().name)
        assertEquals("Saturday", us.last().name)
        assertEquals((0..6).toList(), us.map { it.index })
        val de = RoutineRules.displayDays(Locale.GERMANY)
        assertEquals(listOf(1, 2, 3, 4, 5, 6, 0), de.map { it.index })
        assertEquals("Montag", de.first().name)
        val fa = RoutineRules.displayDays(Locale.forLanguageTag("fa-IR"))
        assertEquals(6, fa.first().index)
        assertEquals((0..6).toSet(), fa.map { it.index }.toSet())
        assertTrue(fa.all { it.name.isNotBlank() && it.letter.isNotBlank() })
    }

    private fun rotate(choice: AgentChoice): AgentChoice {
        val saved = with(AgentChoiceSaver) { SaverScope { true }.save(choice) }
        return requireNotNull(AgentChoiceSaver.restore(requireNotNull(saved)))
    }


    private fun spacesNormalized(text: String): String = buildString {
        text.forEach {
            append(if (Character.getType(it) == Character.SPACE_SEPARATOR.toInt()) ' ' else it)
        }
    }

    private fun routine(
        id: String = "routine-1",
        enabled: Boolean = true,
        runOn: String = "maus",
        nextRunAt: Double? = null,
        schedule: RoutineSchedule = RoutineSchedule.daily("09:00", listOf(1)),
    ) = Routine(
        id = id,
        name = "Nightly",
        prompt = "Do the thing",
        botId = "bot-1",
        runOn = runOn,
        enabled = enabled,
        schedule = schedule,
        durationMinutes = 30,
        nextRunAt = nextRunAt,
        createdAt = 0.0,
        updatedAt = 0.0,
    )

    private fun run(id: String, scheduledFor: Double) = RoutineRun(
        id = id,
        routineId = "routine-1",
        routineName = "Nightly",
        botId = "bot-1",
        runOn = "maus",
        scheduledFor = scheduledFor,
        status = "completed",
        manual = false,
        createdAt = 0.0,
    )

    private fun instance(driverKind: String, state: String) = Instance(
        instanceId = "instance-$driverKind",
        driverKind = driverKind,
        snapshot = ProviderSnapshot(state = state),
        models = ModelCatalog(defaultModel = "model-1", options = emptyList()),
    )
}
