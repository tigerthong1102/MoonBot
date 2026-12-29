package com.openmausbot.companion.core

import java.util.UUID

internal class PendingChatSends<Key>(private val connectionId: (Key) -> String) {
    sealed interface Reservation
    data object Full : Reservation
    data object ModelChanged : Reservation
    class Send(val id: String, val model: ModelSelection?) : Reservation

    private class Entry(val send: Send, var attempts: Int = 0, var dispatched: Boolean = false)

    private val byConnection = mutableMapOf<String, MutableMap<Key, Entry>>()

    @Synchronized
    fun reserve(key: Key, model: ModelSelection?): Reservation {
        val entries = byConnection.getOrPut(connectionId(key)) { mutableMapOf() }
        val entry = entries[key] ?: run {
            if (entries.size >= 20) return Full
            Entry(Send(UUID.randomUUID().toString(), model)).also { entries[key] = it }
        }
        if (entry.send.model != model) return ModelChanged
        entry.attempts++
        return entry.send
    }

    @Synchronized
    fun finish(key: Key, send: Send, dispatched: Boolean) {
        val entries = byConnection[connectionId(key)] ?: return
        val entry = entries[key]?.takeIf { it.send === send } ?: return
        entry.attempts--
        if (dispatched) entry.dispatched = true
        if (entry.attempts == 0 && !entry.dispatched) entries.remove(key)
    }

    @Synchronized
    fun acknowledge(key: Key, send: Send) {
        val entries = byConnection[connectionId(key)] ?: return
        if (entries[key]?.send === send) entries.remove(key)
    }

    @Synchronized
    fun forget(id: String) {
        byConnection.remove(id)
    }
}
