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
