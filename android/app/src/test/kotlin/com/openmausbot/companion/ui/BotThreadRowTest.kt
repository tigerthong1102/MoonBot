// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import com.openmausbot.companion.R
import com.openmausbot.companion.core.BotTask
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class BotThreadRowTest {
    private fun task(id: String, activity: String? = null, busy: Boolean? = null, waiting: Boolean? = null) =
        BotTask(threadId = id, title = id, createdAt = 0.0, activity = activity, busy = busy, waitingOnTeammate = waiting)

    @Test
    fun teammateWaitIsLabeledAsWaitingNeverAsWork() {
        assertEquals(R.string.ui_thread_teammate, task("dispatch", activity = "idle", waiting = true).runtimeLabel())
    }

    @Test
    fun aTeammateWaitOutranksThePaintedWorkingStatus() {
        assertEquals(R.string.ui_thread_teammate, task("run", activity = "working", busy = true, waiting = true).runtimeLabel())
        assertEquals(R.string.ui_attention_working, task("run", busy = true).runtimeLabel())
    }

    @Test
    fun onlyWorkShowsWorkAndUnknownActivitiesStayQuiet() {
        assertEquals(R.string.ui_attention_working, task("run", activity = "working").runtimeLabel())
        assertEquals(R.string.ui_attention_working, task("run", activity = "running").runtimeLabel(), "a running thread is work, exactly as its row labels it")
        assertEquals(R.string.ui_waiting_on_you, task("ask", activity = "waiting-on-you").runtimeLabel())
        assertEquals(R.string.ui_attention_queued, task("later", activity = "queued").runtimeLabel())
        assertEquals(R.string.ui_attention_queued, task("held").runtimeLabel(queued = true), "a client-held send labels the row Queued without wire activity")
        assertNull(task("idle", activity = "idle").runtimeLabel())
        assertNull(task("idle").runtimeLabel())
    }
}
