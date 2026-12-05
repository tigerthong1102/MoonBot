package com.openmausbot.companion.core

import java.util.UUID
import kotlinx.serialization.Serializable

@Serializable
data class PhoneTwinChat(val entries: List<Entry> = emptyList()) {
    @Serializable
    data class Entry(val id: String, val text: String, val approved: Boolean = false, val replyTo: String? = null) {
        val isQuestion: Boolean get() = replyTo == null && !text.contains('\n') && text.endsWith("?")

        internal val inlineLesson: Pair<String, String>?
            get() {
                val lines = text.split('\n')
                if (lines.size != 2 || !lines[0].startsWith("Q:") || !lines[1].startsWith("A:")) return null
                val question = lines[0].drop(2).trim()
                val answer = lines[1].drop(2).trim()
                return if (question.isEmpty() || answer.isEmpty()) null else question to answer
            }
    }

    fun send(text: String, replyingTo: String? = null): PhoneTwinChat? {
        val content = text.trim()
        if (entries.size >= 100 || content.isEmpty() || content.length > 2000) return null
        if (replyingTo != null && entries.none { it.id == replyingTo && it.isQuestion }) return null
        return copy(entries = entries + Entry(UUID.randomUUID().toString(), content, replyTo = replyingTo))
    }

    fun approve(id: String, enabled: Boolean) = copy(entries = entries.map {
        if (it.id == id && lesson(it) != null) it.copy(approved = enabled) else it
    })

    fun remove(id: String) = copy(entries = entries.filterNot { it.id == id })

    fun lesson(entry: Entry): Pair<String, String>? {
        val id = entry.replyTo ?: return entry.inlineLesson
        val question = entries.firstOrNull { it.id == id && it.isQuestion } ?: return null
        return question.text to entry.text
    }

    fun reply(message: Entry): String? {
        val index = entries.indexOfFirst { it.id == message.id }
        if (index < 0) return null
        val source = entries.singleOrNull { lesson(it)?.first == message.text } ?: return null
        return if (source.approved && entries.take(index).any { it.id == source.id }) lesson(source)?.second else null
    }
}
