package com.openmausbot.companion.core

private val localModel = Regex("^(?:local|omlx|ollama|local_ollama|exo|lmstudio|unsloth|unsloth_api|rapid_mlx)[-:/]", RegexOption.IGNORE_CASE)

/** Retain only fixed labels from the current instance snapshot, never arbitrary names or URLs. */
internal fun List<Instance>.confirmedRecipients(): Map<Pair<String, String>, String> =
    groupBy { it.instanceId }.mapNotNull { (id, matches) ->
        val source = matches.singleOrNull() ?: return@mapNotNull null
        if (id.isBlank() || source.readOnly == true || source.policy != null ||
            !source.snapshot.isAvailable || source.snapshot.authenticated == false || source.snapshot.freeFallback == true ||
            source.snapshot.unverified || source.modelsUnconfirmed || source.access == "custom" || source.customHeaders != null ||
            source.managed != null || source.managedModels != null || source.claudeBedrock != null ||
            source.codexEndpoint != null || source.claudeEndpoint != null || source.placeholderKey) return@mapNotNull null
        val label = when {
            source.url != null -> when (source.url.removeSuffix("/")) {
                "https://openrouter.ai/api/v1" -> "OpenRouter"
                "https://api.openai.com/v1" -> "OpenAI"
                "https://api.anthropic.com/v1" -> "Claude"
                "https://api.deepseek.com", "https://api.deepseek.com/v1" -> "DeepSeek"
                "https://generativelanguage.googleapis.com/v1beta/openai" -> "Gemini"
                "https://api.x.ai/v1" -> "Grok"
                else -> return@mapNotNull null
            }
            else -> when (source.driverKind) {
                "claudeAgent" -> "Claude"
                "antigravityAgent", "geminiAgent" -> "Gemini"
                "deepseekAgent" -> "DeepSeek"
                "kimiAgent" -> "Kimi"
                "grokAgent", "grokBuild", "grok" -> "Grok"
                "codex" -> when {
                    source.snapshot.chatgptPlan == true && source.snapshot.authenticated == true -> "ChatGPT"
                    source.snapshot.chatgptPlan == true -> return@mapNotNull null
                    source.snapshot.billing == "subscription" -> return@mapNotNull null
                    else -> "OpenAI"
                }
                "mistral", "mistralVibeAgent" -> "Mistral"
                "qwenAgent" -> "Qwen"
                "minimax", "minimaxCodeAgent" -> "MiniMax"
                "groq" -> "Groq"
                else -> return@mapNotNull null
            }
        }
        source to label
    }.flatMap { (source, label) ->
        (source.models.options + source.models.otherModels).groupBy { it.id }.mapNotNull { (model, options) ->
            if (model.isBlank() || model != model.trim() || "::" in model || localModel.containsMatchIn(model) ||
                options.any { it.custom == true || !it.canChat }) return@mapNotNull null
            (source.instanceId to model) to label
        }
    }.toMap()
