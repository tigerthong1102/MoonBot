package com.openmausbot.companion.core

import java.util.UUID
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

const val MAX_KEN_TEAM_STEPS = 11

data class PlanTeamRequest(
    val account: String,
    val period: String,
    val task: String,
    val operation: String,
    val step: Int? = null,
    val model: String? = null,
    val text: String? = null,
    val continuation: String? = null,
    val adaptive: Boolean = false,
    val correction: String? = null,
    val saveProgress: Boolean = false,
) {
    internal val maxSteps get() = if (adaptive) MAX_KEN_TEAM_STEPS else 6

    init {
        require(account.isNotBlank() && period.isNotBlank() && UUID.fromString(task).toString() == task)
        require(operation in setOf("step", "status", "stop"))
        if (saveProgress) require(adaptive && operation == "step" && step == 0)
        if (correction != null) require(operation == "step" && adaptive && step != null && step > 0 &&
            correction.isNotBlank() && correction.toByteArray().size <= 600)
        if (operation == "step") {
            require(step != null && step in 0 until maxSteps)
            require(if (adaptive) model == null else !model.isNullOrBlank())
            require(if (step == 0) !text.isNullOrBlank() && text.toByteArray().size <= 6000 && continuation == null
                else text == null && !continuation.isNullOrBlank())
        }
    }

    internal fun toJson() = buildJsonObject {
        put("account", account)
        put("period", period)
        put("task", task)
        put("kind", if (adaptive) "kenTeam" else "team")
        put("budget", if (adaptive) 200000 else 50000)
        put("operation", operation)
        if (operation == "step") {
            put("step", step)
            if (adaptive && step == 0) put("maxTeamSteps", MAX_KEN_TEAM_STEPS)
            if (!adaptive) put("model", model)
            if (step == 0) put("text", text)
            correction?.let { put("correction", it) }
            continuation?.let { put("continuation", it) }
            put("saveProgress", saveProgress)
            put("parallel", false)
        }
    }
}

@Serializable
data class PlanTeamReceipt(
    val account: String,
    val task: String,
    val steps: Int,
    val cost: Long,
    val pending: Long,
    val commercial: CompanionClient.PlanUsage? = null,
    val reply: String? = null,
    val role: String? = null,
    val continuation: String? = null,
    val done: Boolean? = null,
    val stopped: Boolean? = null,
    val model: String? = null,
    val department: String? = null,
    val total: Int? = null,
    val incomplete: Boolean? = null,
    val canCorrect: Boolean? = null,
    val log: List<SavedTeamEntry>? = null,
)

@Serializable
data class SavedTeamEntry(
    val role: String, val model: String, val reply: String, val total: Int,
    val question: String? = null, val department: String? = null,
)

@Serializable
data class SavedTeam(
    val task: String, val kind: String, val steps: Int, val cost: Long, val budget: Long, val expires: Long,
    val preview: String? = null,
) {
    val valid get() = kind == "kenTeam" && budget == 200000L && cost in 0..budget && expires > 0 &&
        steps in 0..MAX_KEN_TEAM_STEPS && runCatching { UUID.fromString(task).toString() == task }.getOrDefault(false)
}

@Serializable
internal data class SavedTeams(
    val account: String, val commercial: CompanionClient.PlanUsage, val jobs: List<SavedTeam>? = null,
    val task: String? = null, val stopped: Boolean? = null,
)
