// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.core

enum class RoomCouncilMode {
    OFF,
    INDEPENDENT,
    CRITIQUE,
    BOARD,
    TWIN;

    companion object {
        fun question(text: String): String {
            for (mode in listOf(BOARD, TWIN)) {
                val prefix = mode.message("")
                if (text.startsWith(prefix) && text.length > prefix.length) return text.removePrefix(prefix)
            }
            return text
        }
    }

    fun message(question: String): String = when (this) {
        OFF -> question
        INDEPENDENT -> "/council $question"
        CRITIQUE -> "/council --critique $question"
        BOARD -> "/council --board $question"
        TWIN -> "/twin $question"
    }
}
