package com.openmausbot.companion.core

import kotlinx.serialization.Serializable

@Serializable
data class AccountTranscript(
    val threads: List<Conversation>? = null,
    val messages: List<Line>? = null,
    val before: String? = null,
    val jpeg: String? = null,
    val title: String? = null,
) {
    @Serializable data class Conversation(val id: String, val title: String, val updated: Long)
    @Serializable data class Line(
        val id: String, val role: String, val text: String, val at: Long,
        val name: String? = null, val photos: List<String> = emptyList(),
    )
}
