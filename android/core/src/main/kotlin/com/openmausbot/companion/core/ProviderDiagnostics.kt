package com.openmausbot.companion.core

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/** Versioned cached projection. Provider labels are fixed, never account or instance names. */
@Serializable
data class ProviderDiagnostics(val version: Int, val cachedAt: Double, val truncated: Boolean, val providers: List<ProviderDiagnostic>) {
    internal fun valid() = version == 1 && cachedAt.isFinite() && cachedAt > 0 && cachedAt <= 7_258_118_400_000.0 &&
        cachedAt % 1.0 == 0.0 && providers.size <= 100 &&
        providers.map { it.id }.toSet().size == providers.size && providers.all { it.valid(cachedAt) }
}
@Serializable
data class ProviderDiagnostic(
    val provider: String, val ordinal: Int, val healthState: Health, val healthAt: Double? = null,
    val usageState: Usage, val usageAt: Double? = null, val windows: List<Window>,
) {
    @Serializable enum class Health {
        @SerialName("available") AVAILABLE, @SerialName("unavailable") UNAVAILABLE,
        @SerialName("stale") STALE, @SerialName("unknown") UNKNOWN,
    }
    @Serializable enum class Usage { @SerialName("recorded") RECORDED, @SerialName("stale") STALE, @SerialName("unknown") UNKNOWN }
    @Serializable data class Window(val window: Kind, val usedPercent: Double, val resetsAt: Double? = null) {
        @Serializable enum class Kind { @SerialName("5-hour") FIVE_HOUR, @SerialName("weekly") WEEKLY, @SerialName("other") OTHER }
    }
    val id: String get() = "$provider-$ordinal"
    internal fun valid(cachedAt: Double) = provider in labels && ordinal in 1..100 &&
        listOfNotNull(healthAt, usageAt).all { it.isFinite() && it % 1.0 == 0.0 && it > 0 && it <= cachedAt } &&
        (healthState == Health.UNKNOWN || healthAt != null) && (usageState == Usage.UNKNOWN || usageAt != null) &&
        (if (usageState == Usage.RECORDED) windows.isNotEmpty() else windows.isEmpty()) && windows.size <= 3 &&
        windows.map { it.window }.toSet().size == windows.size && windows.all {
            it.usedPercent.isFinite() && it.usedPercent in 0.0..100.0 &&
                (it.resetsAt?.let { at -> at.isFinite() && at % 1.0 == 0.0 && at > cachedAt && at <= minOf(7_258_118_400_000.0, cachedAt + 366L * 86_400_000L) } ?: true)
        }
    private companion object {
        val labels = setOf("Claude", "Codex", "Grok", "Antigravity", "OpenCode", "Gemini", "Kimi", "Droid", "Qwen", "Hermes", "Cline", "Copilot", "Command Code", "MiniMax", "Qoder", "Kiro", "Devin", "OMP", "Mistral", "ACP", "Pi", "OpenAI-compatible", "Ollama", "Cerebras", "Groq", "Greenference", "ModelGo", "Meta", "Muse Code", "DeepSeek", "Other")
    }
}
