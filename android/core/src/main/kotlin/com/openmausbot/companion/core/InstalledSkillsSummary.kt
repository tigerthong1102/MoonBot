// Modified for StartupBot.
package com.openmausbot.companion.core

import kotlinx.serialization.Serializable

@Serializable
data class InstalledSkillSummary(val name: String, val enabled: Boolean) {
    internal fun validName(): Boolean = name.length in 1..64 && name.matches(Regex("[a-z0-9]+(?:-[a-z0-9]+)*"))
}

@Serializable
data class InstalledSkillsSummary(val botId: String, val skills: List<InstalledSkillSummary>, val truncated: Boolean) {
    fun validated(forBotId: String): InstalledSkillsSummary? = takeIf {
        botId == forBotId && skills.size <= 500 && skills.all(InstalledSkillSummary::validName) &&
            skills.map { it.name }.toSet().size == skills.size
    }
}

data class InstalledSkillsScope(val botId: String, val connectionId: String, val clientEpoch: Long, val streamEpoch: Long)
