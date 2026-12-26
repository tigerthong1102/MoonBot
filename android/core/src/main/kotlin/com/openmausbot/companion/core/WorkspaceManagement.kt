package com.openmausbot.companion.core

import kotlinx.serialization.Serializable

@Serializable data class WorkspaceSkills(val skills: List<Entry>) {
    @Serializable data class Entry(val name: String, val enabled: Boolean)
}
@Serializable data class WorkspaceMemoryCapacity(val index: Index) {
    @Serializable data class Index(val lines: Int, val maxLines: Int, val bytes: Long, val maxBytes: Long)
}
@Serializable data class WorkspaceVaultIndex(val secrets: List<Item>, val logins: List<Item>) {
    @Serializable data class Item(val id: String)
}

/** A resource result is valid only for one live client lifetime and a visible bot. */
data class WorkspaceResourceScope(val connectionId: String, val clientEpoch: Long, val liveEpoch: Long) {
    fun permits(current: WorkspaceResourceScope?, botId: String? = null, visibleBotIds: Set<String> = emptySet()): Boolean =
        this == current && (botId == null || (botId.matches(Regex("[A-Za-z0-9_-]+")) && botId in visibleBotIds))
}
