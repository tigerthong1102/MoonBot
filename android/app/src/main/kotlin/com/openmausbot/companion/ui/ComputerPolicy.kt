// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import com.openmausbot.companion.R
import com.openmausbot.companion.core.Bot

object ComputerPolicy {
    fun showsCloudDesktop(bot: Bot): Boolean =
        bot.computer == "cloud" && bot.cloudBackend != "vps"

    fun statusLabel(bot: Bot): Int = if (bot.busy == true) R.string.ui_desktop_preview else R.string.ui_desktop_idle

    fun waitingHeadline(bot: Bot): Int =
        if (bot.busy == true) R.string.ui_desktop_wait else R.string.ui_desktop_empty

    fun explainsIdle(bot: Bot): Boolean = bot.busy != true
}

internal class ScreenWatch(
    private val start: (String) -> Unit,
    private val stop: (String) -> Unit,
) {
    private var watching: String? = null

    fun watch(botId: String) {
        if (watching == botId) return
        release()
        watching = botId
        start(botId)
    }

    fun release() {
        val current = watching ?: return
        watching = null
        stop(current)
    }
}
