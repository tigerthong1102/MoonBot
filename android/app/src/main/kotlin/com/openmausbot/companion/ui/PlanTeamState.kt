package com.openmausbot.companion.ui

import com.openmausbot.companion.core.PlanTeamReceipt

internal data class PlanTeamState(
    val task: String,
    val account: String,
    val period: String,
    val historyGeneration: Long,
    val text: String,
    val model: String,
    val steps: Int = 0,
    val continuation: String? = null,
    val replies: List<Pair<String, String>> = emptyList(),
    val cost: Long = 0,
    val pending: Long = 0,
    val done: Boolean = false,
    val uncertain: Boolean = false,
    val stopped: Boolean = false,
) {
    fun accept(receipt: PlanTeamReceipt, operation: String): PlanTeamState {
        require(receipt.task == task && receipt.account == account && receipt.commercial?.period == period)
        require(receipt.cost >= 0 && receipt.pending >= 0 && receipt.steps in 0..6)
        val overBudget = receipt.cost > 50000 || receipt.pending > 50000 - receipt.cost
        if (operation == "step") {
            require(!uncertain && !done && receipt.steps == steps + 1)
            val roles = listOf("chief", "salesDesk", "finance", "growth", "operations", "coordinator")
            require(receipt.role == roles[steps] && !receipt.reply.isNullOrBlank())
            require(receipt.done != null && (receipt.steps < 6 || receipt.done == true))
            require(receipt.done == true || !receipt.continuation.isNullOrBlank())
            return copy(
                steps = receipt.steps, continuation = receipt.continuation,
                replies = replies + (requireNotNull(receipt.role) to requireNotNull(receipt.reply)),
                cost = receipt.cost, pending = receipt.pending, done = receipt.done == true,
                uncertain = overBudget, stopped = receipt.done == true && receipt.steps < 6,
            )
        }
        require(operation == "status" || operation == "stop" && receipt.stopped == true)
        require(receipt.stopped != null && receipt.steps in steps..minOf(6, steps + 1))
        return copy(
            steps = receipt.steps, cost = receipt.cost, pending = receipt.pending, done = done || receipt.stopped == true,
            stopped = stopped || receipt.stopped == true,
            uncertain = uncertain || receipt.steps != steps || overBudget,
            continuation = if (receipt.steps != steps || receipt.stopped == true) null else continuation,
        )
    }

    val canContinue: Boolean get() = !done && !uncertain && pending == 0L && cost < 50000 && steps in 1..5 && !continuation.isNullOrBlank()
}
