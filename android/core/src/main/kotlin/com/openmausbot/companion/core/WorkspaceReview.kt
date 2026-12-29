package com.openmausbot.companion.core

import kotlinx.serialization.Serializable

@Serializable
data class WorkspaceReview(
    val revision: String,
    val pins: List<Pin>,
    val folded: Boolean,
    val notes: List<Note>,
) {
    @Serializable data class Pin(val key: String, val label: String)
    @Serializable data class Note(val id: String, val text: String, val done: Boolean)

    fun moving(pin: Pin, by: Int): WorkspaceReview {
        val i = pins.indexOf(pin)
        if (i < 0 || (by != -1 && by != 1) || i + by !in pins.indices) return this
        return copy(pins = pins.toMutableList().apply { add(i + by, removeAt(i)) })
    }

    fun choices(state: CompanionState): List<Pin> {
        val existing = pins.map { it.key }.toSet()
        val bots = state.bots.filter { it.hidden != true }.map { Pin("bot:" + it.id, it.name) }
        val rooms = state.rooms.map { Pin("group:" + it.id, it.name) }
        return (bots + rooms + state.sidebarSections.map { Pin("folder:" + it.name, it.name) })
            .filterNot { it.key in existing }
    }
}

/** Keep the first background thread per bot or room. Ungrouped requests stay visible. */
fun <T> reviewOverview(rows: List<T>, group: (T) -> String?): List<T> {
    val seen = mutableSetOf<String>()
    return rows.filter { row -> group(row)?.let(seen::add) ?: true }
}
