// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import com.openmausbot.companion.R
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class ComputerPolicyTest {

    @Test
    fun `only a cloud bot offers the live desktop`() {
        assertTrue(ComputerPolicy.showsCloudDesktop(bot(id = "b").copy(computer = "cloud")))
        assertFalse(ComputerPolicy.showsCloudDesktop(bot(id = "b").copy(computer = "local")))
        assertFalse(ComputerPolicy.showsCloudDesktop(bot(id = "b").copy(computer = "mac")))
        assertFalse(ComputerPolicy.showsCloudDesktop(bot(id = "b").copy(computer = null)))
    }

    @Test
    fun `a VPS-backed cloud bot gets no button, because the server would refuse`() {
        assertFalse(
            ComputerPolicy.showsCloudDesktop(
                bot(id = "b").copy(computer = "cloud", cloudBackend = "vps"),
            ),
        )
    }

    @Test
    fun `an older harness that never sends cloudBackend keeps the button`() {
        assertTrue(
            ComputerPolicy.showsCloudDesktop(
                bot(id = "b").copy(computer = "cloud", cloudBackend = null),
            ),
        )
    }

    @Test
    fun `a non-vps backend keeps the button`() {
        assertTrue(
            ComputerPolicy.showsCloudDesktop(
                bot(id = "b").copy(computer = "cloud", cloudBackend = "fly"),
            ),
        )
    }

    @Test
    fun `the status label says whether the picture is still arriving`() {
        assertEquals(R.string.ui_desktop_preview, ComputerPolicy.statusLabel(bot(id = "b", busy = true)))
        assertEquals(R.string.ui_desktop_idle, ComputerPolicy.statusLabel(bot(id = "b", busy = false)))
        assertEquals(R.string.ui_desktop_idle, ComputerPolicy.statusLabel(bot(id = "b", busy = null)))
    }

    @Test
    fun `an idle bot explains why there is nothing to watch`() {
        assertTrue(ComputerPolicy.explainsIdle(bot(id = "b", busy = false)))
        assertFalse(ComputerPolicy.explainsIdle(bot(id = "b", busy = true)))
        assertEquals(R.string.ui_desktop_empty, ComputerPolicy.waitingHeadline(bot(id = "b")))
        assertEquals(
            R.string.ui_desktop_wait,
            ComputerPolicy.waitingHeadline(bot(id = "b", busy = true)),
        )
    }
}

class ScreenWatchTest {

    @Test
    fun `watching then leaving starts and stops once`() {
        val started = mutableListOf<String>()
        val stopped = mutableListOf<String>()
        val watch = ScreenWatch(start = { started += it }, stop = { stopped += it })

        watch.watch("bot-1")
        watch.release()
        watch.release()

        assertEquals(listOf("bot-1"), started)
        assertEquals(listOf("bot-1"), stopped)
    }

    @Test
    fun `releasing without watching stops nothing`() {
        val stopped = mutableListOf<String>()
        ScreenWatch(start = {}, stop = { stopped += it }).release()
        assertEquals(emptyList(), stopped)
    }

    @Test
    fun `watching the same bot twice does not double-count`() {
        val started = mutableListOf<String>()
        val stopped = mutableListOf<String>()
        val watch = ScreenWatch(start = { started += it }, stop = { stopped += it })

        watch.watch("bot-1")
        watch.watch("bot-1")

        assertEquals(listOf("bot-1"), started)
        assertEquals(emptyList(), stopped)
    }

    @Test
    fun `switching bots releases the first before taking the second`() {
        val calls = mutableListOf<String>()
        val watch = ScreenWatch(start = { calls += "start:$it" }, stop = { calls += "stop:$it" })

        watch.watch("bot-1")
        watch.watch("bot-2")
        watch.release()

        assertEquals(
            listOf("start:bot-1", "stop:bot-1", "start:bot-2", "stop:bot-2"),
            calls,
        )
    }

    @Test
    fun `every start is matched by exactly one stop`() {
        var balance = 0
        val watch = ScreenWatch(start = { balance += 1 }, stop = { balance -= 1 })

        watch.watch("bot-1")
        watch.watch("bot-2")
        watch.watch("bot-2")
        watch.watch("bot-3")
        watch.release()
        watch.release()

        assertEquals(0, balance)
    }
}


@org.junit.runner.RunWith(org.robolectric.RobolectricTestRunner::class)
@org.robolectric.annotation.Config(sdk = [34], qualifiers = "en-rUS")
class CloudDesktopCopyTest {
    @Test
    fun `the VNC notice directs the user to Devices and explains account access`() {
        val context = org.robolectric.RuntimeEnvironment.getApplication()
        val notice = context.getString(R.string.ui_desktop_access)
        assertTrue(notice.contains("Settings” → “Devices"), notice)
        val control = context.getString(R.string.ui_desktop_control)
        assertTrue(control.contains("full control") && control.contains("accounts"), control)
    }
}
