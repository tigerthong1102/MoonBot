package com.openmausbot.companion.ui

import com.openmausbot.companion.core.MAX_KEN_TEAM_STEPS
import com.openmausbot.companion.core.PlanTeamReceipt
import com.openmausbot.companion.core.SavedTeam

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
    val total: Int = if (model.isEmpty()) MAX_KEN_TEAM_STEPS else 6,
    val departments: List<String?> = emptyList(),
    val usedModels: List<String> = emptyList(),
    val canCorrect: Boolean = false,
    val corrections: List<String> = emptyList(),
) {
    val adaptive get() = model.isEmpty()
    val limit get() = if (adaptive) 200000L else 50000L

    fun accept(receipt: PlanTeamReceipt, operation: String, correction: String? = null): PlanTeamState {
        require(receipt.task == task && receipt.account == account && receipt.commercial?.period == period)
        require(receipt.cost >= cost && receipt.pending >= 0 && receipt.steps in steps..total)
        val overBudget = receipt.cost > limit || receipt.pending > limit - receipt.cost
        if (operation == "step") {
            require(!uncertain && !done && receipt.steps == steps + 1)
            val roles = listOf("chief", "salesDesk", "finance", "growth", "operations", "coordinator")
            val count = if (adaptive) {
                require(!receipt.model.isNullOrBlank() && receipt.model in requireNotNull(receipt.commercial).models)
                if (receipt.stopped == true && receipt.done == true && receipt.continuation == null) {
                    return copy(steps = receipt.steps, cost = receipt.cost, pending = receipt.pending, done = true,
                        stopped = true, uncertain = overBudget, continuation = null)
                }
                val size = requireNotNull(receipt.total)
                require(size == 1 || size in 4..MAX_KEN_TEAM_STEPS)
                require((steps == 0 || size == total) && receipt.done == (receipt.steps == size))
                require(receipt.stopped == false && receipt.incomplete != true)
                val expected = when (steps) {
                    0 -> "chief"
                    size - 1 -> "coordinator"
                    size - 2 -> "audit"
                    else -> "specialist"
                }
                require(receipt.role == expected && (expected != "specialist" || !receipt.department.isNullOrBlank()))
                size
            } else {
                require(receipt.role == roles[steps])
                total
            }
            require(!receipt.reply.isNullOrBlank())
            require(receipt.done != null && (receipt.steps < count || receipt.done == true))
            require(if (receipt.done == true) receipt.continuation == null else !receipt.continuation.isNullOrBlank())
            return copy(
                canCorrect = adaptive && receipt.canCorrect == true && receipt.done != true,
                corrections = if (correction == null) corrections else corrections + correction,
                total = count, usedModels = usedModels + (receipt.model ?: model),
                departments = departments + receipt.department,
                steps = receipt.steps, continuation = receipt.continuation,
                replies = replies + (requireNotNull(receipt.role) to requireNotNull(receipt.reply)),
                cost = receipt.cost, pending = receipt.pending, done = receipt.done == true,
                uncertain = overBudget, stopped = receipt.done == true && receipt.steps < count,
            )
        }
        require(operation == "status" || operation == "stop" && receipt.stopped == true)
        require(receipt.stopped != null && receipt.steps in steps..minOf(total, steps + 1))
        return copy(
            steps = receipt.steps, cost = receipt.cost, pending = receipt.pending, done = done || receipt.stopped == true,
            stopped = stopped || receipt.stopped == true,
            uncertain = uncertain || receipt.steps != steps || overBudget,
            continuation = if (receipt.steps != steps || receipt.stopped == true) null else continuation,
        )
    }

    val needsResume: Boolean get() = uncertain || pending > 0 || (!done && !stopped)
    val canContinue: Boolean get() = !done && !uncertain && pending == 0L && cost < limit && steps in 1 until total && !continuation.isNullOrBlank()
}

internal fun restoreTeam(item: SavedTeam, r: PlanTeamReceipt, account: String, period: String, generation: Long): PlanTeamState {
    require(item.valid && r.task == item.task && r.account == account && r.commercial?.period == period)
    require(r.incomplete == false && r.cost in item.cost..item.budget && r.pending in 0..(item.budget - r.cost))
    val entries = requireNotNull(r.log)
    val count = entries.first().total
    val brief = requireNotNull(entries.first().question)
    require(brief.isNotBlank() && brief.toByteArray().size <= 6000)
    require((count == 1 || count in 4..MAX_KEN_TEAM_STEPS) && entries.size == r.steps && r.steps in item.steps..count)
    val stopped = requireNotNull(r.stopped)
    val done = requireNotNull(r.done)
    require(done == (stopped || r.steps == count))
    require(if (done) r.continuation == null else !r.continuation.isNullOrBlank())
    entries.forEachIndexed { i, turn ->
        val role = when (i) {
            0 -> "chief"
            count - 1 -> "coordinator"
            count - 2 -> "audit"
            else -> "specialist"
        }
        require(turn.role == role && turn.total == count && turn.reply.isNotBlank() && turn.model.isNotBlank())
        require(role != "specialist" || !turn.department.isNullOrBlank())
    }
    return PlanTeamState(item.task, account, period, generation, brief, "", steps = r.steps, continuation = r.continuation,
        cost = r.cost, pending = r.pending, total = count, done = done, stopped = stopped,
        replies = entries.map { it.role to it.reply }, departments = entries.map { it.department },
        usedModels = entries.map { it.model }, canCorrect = !done && r.canCorrect == true,
        corrections = entries.drop(1).mapNotNull { it.question })
}
