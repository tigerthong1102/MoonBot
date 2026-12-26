package com.openmausbot.companion.core

/** Bounded to a single session. No custom answers or text typed by the user. */
class QuestionSelections {
    data class Key(val epoch: Long, val thread: String, val message: String, val at: Double)
    private data class Entry(val id: String, val request: QuestionRequestCardData, val picks: List<List<Int>>)
    private val entries = linkedMapOf<Key, Entry>()

    @Synchronized fun clear() = entries.clear()
    @Synchronized fun clear(key: Key) { entries.remove(key) }

    @Synchronized fun remember(key: Key, id: String?, request: QuestionRequestCardData, choices: Map<Int, Set<String>>) {
        clear(key)
        if (id.isNullOrEmpty() || request.version != 1 || request.questions.size < 2) return
        val picks = request.questions.mapIndexed { index, question ->
            question.options.indices.filter { question.options[it].label in choices[index].orEmpty() }
        }
        if (picks.all { it.isEmpty() }) return
        if (entries.size >= 32) entries.remove(entries.keys.first())
        entries[key] = Entry(id, request, picks)
    }

    @Synchronized fun restore(key: Key, id: String?, request: QuestionRequestCardData): Map<Int, Set<String>> {
        val entry = entries[key] ?: return emptyMap()
        if (entry.id != id || entry.request != request) {
            clear(key)
            return emptyMap()
        }
        return entry.picks.mapIndexedNotNull { index, positions ->
            if (positions.isEmpty()) null
            else index to positions.map { request.questions[index].options[it].label }.toSet()
        }.toMap()
    }
}
