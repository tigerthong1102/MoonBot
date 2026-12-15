package com.openmausbot.companion.core

import java.util.UUID
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

data class PlanTeamRequest(
    val account: String,
    val period: String,
    val task: String,
    val operation: String,
    val step: Int? = null,
    val model: String? = null,
    val text: String? = null,
    val continuation: String? = null,
) {
    init {
        require(account.isNotBlank() && period.isNotBlank() && UUID.fromString(task).toString() == task)
        require(operation in setOf("step", "status", "stop"))
        if (operation == "step") {
            require(step != null && step in 0..5 && !model.isNullOrBlank())
            require(if (step == 0) !text.isNullOrBlank() && text.toByteArray().size <= 6000 && continuation == null
                else text == null && !continuation.isNullOrBlank())
        }
    }

    internal fun toJson() = buildJsonObject {
        put("account", account)
        put("period", period)
        put("task", task)
        put("kind", "team")
        put("budget", 50000)
        put("operation", operation)
        if (operation == "step") {
            put("step", step)
            put("model", model)
            if (step == 0) put("text", text)
            continuation?.let { put("continuation", it) }
            put("saveProgress", false)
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
)
