package com.openmausbot.companion.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class PlanModelsTest {
    @Test
    fun smartAutoOnlyAppearsForTheExactServerOffer() {
        val legacy = listOf("a/model", "openrouter/auto:free")
        assertEquals("Smart Auto", PlanModels.label(PlanModels.AUTO))
        assertEquals("openrouter/auto:free", PlanModels.label("openrouter/auto:free"))
        assertTrue(PlanModels.matching(legacy, "Smart Auto").isEmpty())
        assertEquals(legacy.toSet(), PlanModels.matching(legacy, "").values.flatten().toSet())
    }

    @Test
    fun searchIncludesEveryUniqueRouteAndBothAutoNames() {
        val auto = PlanModels.AUTO
        val models = listOf("z/example", "openrouter/free", "a/Mini:free", auto, "a/Mini:free", "legacy") +
            (0 until 500).map { "z/model-$it" }
        val groups = PlanModels.matching(models, "")
        assertEquals(listOf("", "OpenRouter", "a", "StartupBot", "z"), groups.keys.toList())
        assertEquals(listOf(auto), groups[""])
        assertEquals(listOf("openrouter/free"), groups["OpenRouter"])
        assertEquals(models.toSet().size, groups.values.flatten().size)
        assertEquals(models.toSet(), groups.values.flatten().toSet())
        for (term in listOf(" Smart Auto ", "OpenRouter Auto Router", "openrouter/auto")) {
            assertEquals(listOf(auto), PlanModels.matching(models, term).values.flatten())
        }
        assertEquals(listOf("z/model-499"), PlanModels.matching(models, "Z/ 499").values.flatten())
        assertEquals(listOf("a/Mini:free"), PlanModels.matching(models, "MINI:FREE").values.flatten())
        assertTrue(PlanModels.matching(models, "missing").isEmpty())
    }

    @Test
    fun manualCountsAndCompactSearchUseTheUnfilteredOfferAndPreserveUnicode() {
        val sol = "openai/gpt-6.2-sol"
        val gemini = "google/gemini-4-neon"
        val sonnet = "anthropic/claude-sonnet-5.6"
        val unicode = "group/模型-2"
        val offered = listOf(PlanModels.AUTO, sol, PlanModels.AUTO, gemini, sonnet, sol, unicode)
        assertEquals(4, PlanModels.manualCount(offered))
        assertEquals(0, PlanModels.manualCount(listOf(PlanModels.AUTO, PlanModels.AUTO)))
        assertEquals(293, PlanModels.manualCount((1..293).map { "test/$it" } + PlanModels.AUTO + "test/1"))
        for ((term, id) in listOf(
            "GPT62" to sol, "ChatGPT 62" to sol, "Gemini4 Neon" to gemini, "Claude Sonnet56" to sonnet,
            "anthropic / SONNET.5_6" to sonnet, "模型2" to unicode,
        )) assertEquals(listOf(id), PlanModels.matching(offered, term).values.flatten(), term)
        for (term in listOf("語", "GPT62 未", "🚀", "é", "GPT62。猫")) assertTrue(PlanModels.matching(offered, term).isEmpty())
    }

    @Test
    fun defaultOnlyForExactOfferAndRankedChoicesAreUniqueSearchableAndServerFiltered() {
        assertEquals("", PlanModels.initial(listOf("openrouter/auto:free", "test/small")))
        assertEquals(PlanModels.AUTO, PlanModels.initial(listOf("test/small", PlanModels.AUTO)))
        for (tier in listOf("Starter", "Plus", "Pro", "Super", "Max", "Ultra")) {
            assertEquals(PlanModels.AUTO, PlanModels.initial(listOf(PlanModels.AUTO), "StartupBot $tier"))
            assertEquals(PlanModels.AUTO, PlanModels.initial(listOf(PlanModels.AUTO), "Startup AI $tier"))
            assertEquals(PlanModels.AUTO, PlanModels.initial(listOf(PlanModels.AUTO), tier))
        }
        assertEquals("", PlanModels.initial(listOf(PlanModels.AUTO), "Unrelated"))
        val priority = listOf(
            "openai/gpt-6.3-astra", "openai/gpt-6.2-sol", "openai/gpt-6.1-terra",
            "anthropic/claude-opus-5.6", "anthropic/claude-sonnet-5.6", "anthropic/claude-fable-5.2",
            "google/gemini-4-neon", "google/gemini-4-carbon", "google/gemini-4-argon",
            "deepseek/deepseek-v4.1-flash-1214", "qwen/qwen4-max", "x-ai/grok-4.7",
            "moonshotai/kimi-k3.2-flash", "z-ai/glm-5.4", "minimax/minimax-m4",
            "tencent/hy4.1-flash",
        )
        val labels = listOf(
            "GPT-6.3 Astra", "GPT-6.2 Sol", "GPT-6.1 Terra",
            "Claude Opus 5.6", "Claude Sonnet 5.6", "Claude Fable 5.2",
            "Gemini 4 Neon", "Gemini 4 Carbon", "Gemini 4 Argon",
            "DeepSeek V4.1 Flash 1214", "Qwen 4 Max", "Grok 4.7",
            "Kimi K3.2 Flash", "GLM 5.4", "MiniMax M4",
            "Tencent HY4.1 Flash",
        )
        assertEquals(labels, priority.map(PlanModels::label))
        val other = listOf("openai/gpt-6-luna", "openai/other")
        val offered = priority.reversed() + priority + other + listOf(PlanModels.AUTO, "openai/other", PlanModels.AUTO)
        val groups = PlanModels.matching(offered, "")
        assertEquals(listOf(PlanModels.AUTO) + priority + other, groups.values.flatten())
        assertEquals(priority, groups[PlanModels.TOP])
        assertEquals(other, groups["openai"])
        assertEquals(offered.distinct().size, groups.values.flatten().size)
        for ((index, name) in labels.withIndex()) {
            assertEquals(listOf(priority[index]), PlanModels.matching(offered, name)[PlanModels.TOP])
            assertEquals(listOf(priority[index]), PlanModels.matching(offered, priority[index])[PlanModels.TOP])
        }
        assertEquals(listOf("openai/gpt-6-luna"), PlanModels.matching(offered, "GPT-6 Luna")["openai"])
        assertEquals(listOf(priority[0], priority[1], priority[2], other.first()),
            PlanModels.matching(offered, "ChatGPT").values.flatten())
        assertEquals(listOf(priority[1]), PlanModels.matching(offered, "cHaTgPt 6.2")[PlanModels.TOP])
        assertEquals(listOf(priority.last()), PlanModels.matching(listOf(priority.last()), "")[PlanModels.TOP])
        assertTrue(PlanModels.TOP !in PlanModels.matching(offered, "other"))
    }
}
