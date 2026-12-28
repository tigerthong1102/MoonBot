package com.openmausbot.companion.core

import kotlinx.serialization.Serializable
import kotlin.math.roundToInt

@Serializable
data class EngineQuota(
    val checkedAt: Long, val engines: List<Engine>,
    val account: String? = null, val unit: String? = null,
) {
    @Serializable data class Window(val window: String, val usedPercent: Double, val resetsAt: Long? = null)

    @Serializable data class Engine(
        val engine: String, val name: String, val driver: String, val blocked: Boolean,
        val window: String? = null, val usedPercent: Double? = null, val resetsAt: Long? = null,
        val checkedAt: Long? = null, val held: Boolean = false, val meter: String? = null,
        val windows: List<Window>? = null, val available: Long? = null, val cap: Long? = null,
        val reserved: Long? = null, val input: Long? = null, val output: Long? = null,
        val partial: Boolean = false,
    ) {
        fun covers(model: String) = held || meterCovers(model)
        fun meterCovers(model: String): Boolean = when (driver) {
            "codex" -> !model.contains("::") || model.startsWith("openai::")
            "opencode" -> model.removePrefix("typed::").startsWith("opencode-go/")
            else -> true
        }
    }

    fun left(engine: Engine, now: Long, row: Window? = null): Double? {
        if (engine.driver == "claude" || engine.checkedAt != null || checkedAt <= 0 ||
            checkedAt > now + 60_000 || checkedAt <= now - 360_000 ||
            listOfNotNull(engine.resetsAt, row?.resetsAt).any { it <= now || it > 8_640_000_000_000_000L }) return null
        if (engine.blocked && (row == null || (!engine.held && row.window == engine.window))) return 0.0
        val used = row?.usedPercent ?: engine.usedPercent ?: return null
        return if (used in 0.0..100.0) 100.0 - used else null
    }

    companion object {
        // Match the explicit host IDs from shared/local-inject-id.ts, never a display name.
        private val localHosts = setOf("omlx", "ollama", "local_ollama", "exo", "lmstudio", "unsloth", "unsloth_api", "rapid_mlx")
        private val directInstances = localHosts.map { "desktop" + it.replaceFirstChar(Char::uppercaseChar) }.toSet()
        fun isLocalModel(id: String, instanceId: String = ""): Boolean =
            instanceId in directInstances || (id.substringBefore("::") in localHosts && id.substringAfter("::", "").isNotEmpty())

        // A phone can open a different thread from the one in the shared bot snapshot.
        fun visibleSelections(bots: List<Bot>): Set<ModelSelection> = buildSet {
            for (bot in bots) {
                if (bot.hidden == true) continue
                val models = if (bot.tasks == null) listOf(bot.modelSelection)
                    else bot.visibleTasks.map { it.modelSelection ?: bot.modelSelection }
                models.filterNotTo(this) { isLocalModel(it.model, it.instanceId) }
            }
        }

        fun percent(value: Double) = when {
            value > 0 && value < 1 -> "<1%"
            value > 99 && value < 100 -> ">99%"
            else -> value.roundToInt().toString() + "%"
        }
    }
}

@Serializable data class DailyTokens(
    val total: Counts, val caps: Caps? = null,
    private val groupBy: String? = null, private val splitBy: String? = null, private val groups: List<Counts>? = null,
) {
    // Only the total always carries the coverage marker. Complete groups omit zero.
    val bots get() = if (groupBy == "bot" && splitBy == "model" && total.unmeasuredTurns != null)
        groups.orEmpty().filter { it.key?.startsWith("bot:") == true && !it.label.isNullOrEmpty() } else emptyList()
    @Serializable data class Caps(val caps: List<Limit>, val stops: String? = null)
    @Serializable data class Limit(val id: String, val scope: String, val unit: String, val used: Double, val limit: Double, val resetsAt: Long, val period: String? = null) {
        fun tokensLeft(now: Long): Long? {
            if (scope != "server" || unit != "tokens" || resetsAt <= now || resetsAt > 8_640_000_000_000_000L ||
                used !in 0.0..9_007_199_254_740_991.0 || limit !in 1.0..9_007_199_254_740_991.0 ||
                used % 1 != 0.0 || limit % 1 != 0.0) return null
            return (limit.toLong() - used.toLong()).coerceAtLeast(0L)
        }
    }
    @Serializable data class Counts(
        val input: Long, val output: Long, val turns: Long, val unmeasuredTurns: Long? = null,
        val key: String? = null, val label: String? = null, private val segments: List<Counts>? = null,
        val hasPartialTokens: Boolean = false,
    ) {
        val models: List<Counts> get() = segments.orEmpty().filter { it.key?.startsWith("model:") == true && !it.label.isNullOrEmpty() }
        val measuredSum: Long? get() {
            if (turns <= 0 || input < 0 || output < 0 || input > Long.MAX_VALUE - output) return null
            val missing = unmeasuredTurns ?: 0
            if (missing !in 0L..turns || (missing == turns && !hasPartialTokens && input + output == 0L)) return null
            return input + output
        }
        val partial get() = unmeasuredTurns?.let { it > 0 } ?: (turns > 1)
        val hasReportedTokens get() = measuredSum != null && (unmeasuredTurns != null || input > 0 || output > 0)
    }
}
