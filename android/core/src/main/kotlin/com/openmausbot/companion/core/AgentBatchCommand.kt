package com.openmausbot.companion.core

import java.text.Normalizer
import java.util.UUID
import kotlinx.serialization.Serializable

/** Only a complete, direct instruction is actionable. Malformed attempts stay in the editor. */
data class AgentBatchCommand(val count: Int, val mascotBody: String?) {
    init {
        require(count in 2..100 && (mascotBody == null || mascotId.matches(mascotBody)))
    }

    companion object {
        private val mascotId = Regex("animal-[a-z0-9]+(?:-[a-z0-9]+)*")
        private val marks = Regex("\\p{M}+")
        private val spaces = Regex("[\\s\\p{Z}]+")
        private const val PREFIX = "(?:ken(?:[:,] ?| ))?(?:hay |please )?(?:tao(?: cho (?:toi|minh))?|create(?: me| for me)?) "
        private const val NOUN = "(?:(?:ai )?agents?(?: */ *bots?)?|bots?)"
        private val candidate = Regex("^$PREFIX[+-]?[0-9]+(?:[.,][0-9]+)? (?:ai[ -]?)?(?:bots?|agents?)\\b")
        private val instruction = Regex("$PREFIX([1-9][0-9]{0,2}) $NOUN(?: (.+?))?[.!]?")
        private const val ICON = "(?:hinh|icons?|bieu tuong|avatars?|mascots?)"
        private val leadingIcon = Regex("(?:(?:voi|with) )?$ICON (?:con )?([a-z -]{1,48}?)(?: het| tat ca)?")
        private val trailingIcon = Regex("(?:all )?with (?:(?:a|an) )?([a-z -]{1,48}) $ICON")

        private fun fold(text: String): String =
            Normalizer.normalize(text.trim().lowercase(), Normalizer.Form.NFD)
                .replace(marks, "").replace('đ', 'd').replace(spaces, " ")

        fun attempted(text: String): Boolean = candidate.containsMatchIn(fold(AccountAgentRules.trimText(text).take(256)))

        fun parse(text: String, exactAnimal: (String) -> String?): AgentBatchCommand? {
            val raw = AccountAgentRules.trimText(text)
            if (raw.length > 256 || raw.any { it in "\n\r\u000b\u000c\u0085\u2028\u2029" }) return null
            val match = instruction.matchEntire(fold(raw)) ?: return null
            val count = match.groupValues[1].toInt().takeIf { it in 2..100 } ?: return null
            val suffix = match.groupValues[2]
            if (suffix.isEmpty()) return AgentBatchCommand(count, null)
            val animal = (leadingIcon.matchEntire(suffix) ?: trailingIcon.matchEntire(suffix))
                ?.groupValues?.get(1) ?: return null
            val id = exactAnimal(animal)?.takeIf { mascotId.matches(it) } ?: return null
            return AgentBatchCommand(count, id)
        }
    }
}

@Serializable
internal data class AgentBatchReceipt(val createdCount: Int, val requestId: String) {
    fun confirms(command: AgentBatchCommand, request: UUID) =
        createdCount == command.count && requestId == request.toString()
}
