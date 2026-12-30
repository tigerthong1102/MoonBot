package com.openmausbot.companion.core

object PlanModels {
    const val AUTO = "openrouter/auto"
    const val ATTRIBUTION = "OpenRouter Auto Router"
    const val TOP = "Startup AI Plan"
    private val tiers = mapOf(
        "starter" to "Starter", "plus" to "Plus", "pro" to "Pro",
        "super" to "Super", "max" to "Max", "ultra" to "Ultra",
    )

    fun tierName(id: String): String? = tiers[id]

    private val priority = linkedMapOf(
        "openai/gpt-6.3-astra" to "GPT-6.3 Astra",
        "openai/gpt-6.2-sol" to "GPT-6.2 Sol",
        "openai/gpt-6.1-terra" to "GPT-6.1 Terra",
        "anthropic/claude-opus-5.6" to "Claude Opus 5.6",
        "anthropic/claude-sonnet-5.6" to "Claude Sonnet 5.6",
        "anthropic/claude-fable-5.2" to "Claude Fable 5.2",
        "google/gemini-4-neon" to "Gemini 4 Neon",
        "google/gemini-4-carbon" to "Gemini 4 Carbon",
        "google/gemini-4-argon" to "Gemini 4 Argon",
        "deepseek/deepseek-v4.1-flash-1214" to "DeepSeek V4.1 Flash 1214",
        "qwen/qwen4-max" to "Qwen 4 Max",
        "x-ai/grok-4.7" to "Grok 4.7",
        "moonshotai/kimi-k3.2-flash" to "Kimi K3.2 Flash",
        "z-ai/glm-5.4" to "GLM 5.4",
        "minimax/minimax-m4" to "MiniMax M4",
        "tencent/hy4.1-flash" to "Tencent HY4.1 Flash",
    )
    private val labels = priority + mapOf(
        AUTO to "Smart Auto",
        "deepseek/deepseek-v4-flash" to "DeepSeek V4 Flash",
        "openai/gpt-6-luna" to "GPT-6 Luna",
    )

    fun initial(models: List<String>) = if (AUTO in models) AUTO else ""

    fun initial(models: List<String>, planName: String) =
        if (planName.lowercase().replaceFirst(Regex("^(startupbot|startup ai) "), "") in tiers) initial(models) else ""

    fun label(id: String) = labels[id] ?: id

    fun manualCount(models: List<String>) = models.toSet().count { it != AUTO }

    private val whitespace = Regex("[\\s\\p{Z}]+")
    private val punctuation = Regex("[\\p{P}\\s\\p{Z}]+")

    fun matching(models: List<String>, query: String): Map<String, List<String>> {
        val terms = query.trim().lowercase().split(whitespace).filter { it.isNotEmpty() }
            .map { it to punctuation.replace(it, "") }
        val matches = models.distinct().filter { id ->
            if (terms.isEmpty()) return@filter true
            val alias = when {
                id == AUTO -> ATTRIBUTION
                id.startsWith("openai/gpt-") -> "ChatGPT " + id.removePrefix("openai/gpt-")
                else -> ""
            }
            val fields = listOf(provider(id), label(id), id, alias).map { it.lowercase() }
            val compact = fields.map { punctuation.replace(it, "") }
            terms.all { (term, key) ->
                fields.any { term in it } || (key.isNotEmpty() && compact.any { key in it })
            }
        }
        val top = priority.keys.filter { it in matches }
        val providers = matches.filterNot { it == AUTO || it in priority }.groupBy(::provider)
            .toSortedMap(compareBy<String> { it != "OpenRouter" }.thenBy { it.lowercase() }.thenBy { it })
        return buildMap {
            // Smart Auto is a single leading row with its own icon and attribution.
            if (AUTO in matches) put("", listOf(AUTO))
            if (top.isNotEmpty()) put(TOP, top)
            putAll(providers)
        }
    }

    private fun provider(id: String): String = when (val prefix = id.substringBefore('/', "StartupBot")) {
        "openrouter" -> "OpenRouter"
        else -> prefix
    }
}
