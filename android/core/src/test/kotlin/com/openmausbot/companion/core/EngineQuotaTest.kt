package com.openmausbot.companion.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class EngineQuotaTest {
    @Test fun actualBotModelsAndCoverage() {
        val json = """
        {"groupBy":"bot","splitBy":"model","total":{"input":10,"output":4,"turns":4,"unmeasuredTurns":1},
         "groups":[{"key":"bot:a","label":"Research","input":10,"output":4,"turns":4,"unmeasuredTurns":1,"segments":[
           {"key":"model:api/astra","label":"astra","input":10,"output":4,"turns":2},
           {"key":"model:api/zero","label":"zero","input":0,"output":0,"turns":1},
           {"key":"model:api/unknown","label":"unknown","input":0,"output":0,"turns":1,"unmeasuredTurns":1}]}]}
        """
        val daily = kotlinx.serialization.json.Json.decodeFromString<DailyTokens>(json)
        val bot = daily.bots.single()
        assertEquals("Research", bot.label)
        assertEquals(14L, bot.measuredSum)
        assertEquals(true, bot.partial)
        assertEquals(listOf("astra", "zero", "unknown"), bot.models.map { it.label })
        assertEquals(listOf(14L, 0L, null), bot.models.map { it.measuredSum })
        val legacy = json.replace("\"bot\"", "\"engine\"")
        assertEquals(emptyList(), kotlinx.serialization.json.Json.decodeFromString<DailyTokens>(legacy).bots)
    }

    @Test fun settingsUsesVisibleThreadModelsEvenWhenTheSharedThreadIsLocal() {
        val profile = ModelSelection("codex", "default")
        val local = ModelSelection("codex", "ollama::qwen")
        val zen = ModelSelection("same", "opencode/big-pickle")
        val go = ModelSelection("same", "typed::opencode-go/kimi-k2")
        val bot = Bot("bot", "current", "Bot", "", "", false, "green", false, profile, 1.0)
        assertEquals(setOf(profile), EngineQuota.visibleSelections(listOf(bot)))
        assertEquals(emptySet(), EngineQuota.visibleSelections(listOf(bot.copy(tasks = emptyList()))))
        val localOnly = listOf(
            BotTask("current", "", 1.0, modelSelection = local),
            BotTask("run", "", 1.0, routineRunId = "private"),
        )
        assertEquals(emptySet(), EngineQuota.visibleSelections(listOf(bot.copy(tasks = localOnly))))
        val mixed = localOnly + listOf(
            BotTask("a", "", 1.0, modelSelection = zen),
            BotTask("b", "", 1.0, modelSelection = go),
        )
        assertEquals(setOf(zen, go), EngineQuota.visibleSelections(listOf(bot.copy(tasks = mixed))))
        val fallback = bot.copy(tasks = mixed + BotTask("fallback", "", 1.0))
        assertEquals(setOf(zen, go, profile), EngineQuota.visibleSelections(listOf(fallback)))
        assertEquals(emptySet(), EngineQuota.visibleSelections(listOf(fallback.copy(hidden = true))))
    }

    @Test fun byokPartialZeroAndMissingMeasurementsStayDistinct() {
        val engines = kotlinx.serialization.json.Json.decodeFromString<EngineQuota>("""
            {"checkedAt":100,"engines":[
              {"engine":"one","driver":"byok","name":"API","blocked":false,"input":800,"output":200,"partial":true},
              {"engine":"two","driver":"byok","name":"API","blocked":false,"input":0,"output":0,"partial":false},
              {"engine":"old","driver":"byok","name":"API","blocked":false,"input":null,"output":null}
            ]}
        """).engines
        assertEquals(true, engines[0].partial)
        assertEquals(800L, engines[0].input)
        assertEquals(200L, engines[0].output)
        assertEquals(false, engines[1].partial)
        assertEquals(0L, engines[1].input)
        assertEquals(0L, engines[1].output)
        assertEquals(false, engines[2].partial)
        assertNull(engines[2].input)
        assertNull(engines[2].output)
    }

    @Test fun localModelsNeverBorrowTheSubscription() {
        for (host in listOf("omlx", "ollama", "local_ollama", "exo", "lmstudio", "unsloth", "unsloth_api", "rapid_mlx")) {
            assertEquals(true, EngineQuota.isLocalModel("$host::qwen3:8b"))
        }
        assertEquals(false, EngineQuota.isLocalModel("typed::opencode-go/kimi-k2"))
        assertEquals(false, EngineQuota.isLocalModel("ollama-cloud"))
        assertEquals(false, EngineQuota.isLocalModel("ollama::"))
    }

    @Test fun directModelsHeldScopesAndPartialReports() {
        assertEquals(true, EngineQuota.isLocalModel("qwen", "desktopOllama"))
        assertEquals(true, EngineQuota.isLocalModel("qwen", "desktopLmstudio"))
        assertEquals(false, EngineQuota.isLocalModel("qwen", "desktopOllamaCloud"))
        val held = EngineQuota.Engine("same", "Go", "opencode", true, held = true)
        assertEquals(true, held.covers("opencode/big-pickle"))
        assertEquals(false, held.meterCovers("opencode/big-pickle"))
        assertEquals(true, listOf("opencode/big-pickle", "typed::opencode-go/kimi-k2").any(held::meterCovers))
        assertEquals(true, held.meterCovers("opencode-go/kimi-k2"))
        val codex = held.copy(driver = "codex")
        assertEquals(false, codex.meterCovers("magpie::m1"))
        assertEquals(true, codex.covers("magpie::m1"))
        assertEquals(true, codex.meterCovers("openai::gpt"))
        assertEquals(true, codex.meterCovers("gpt"))
        val toolLoop = DailyTokens.Counts(10, 2, 1, 1)
        assertEquals(12L, toolLoop.measuredSum)
        assertEquals(true, toolLoop.hasReportedTokens)
        assertEquals(true, toolLoop.partial)
        val zero = DailyTokens.Counts(0, 0, 1, 1, hasPartialTokens = true)
        assertEquals(0L, zero.measuredSum)
        assertEquals(true, zero.hasReportedTokens)
        assertEquals(true, zero.partial)
        assertEquals(null, DailyTokens.Counts(10, 2, 1, 2).measuredSum)
        assertEquals(true, DailyTokens.Counts(0, 0, 1, 0).hasReportedTokens)
        assertEquals(false, DailyTokens.Counts(0, 0, 1, 1).hasReportedTokens)
        assertEquals(false, DailyTokens.Counts(0, 0, 1).hasReportedTokens)
        assertEquals(true, DailyTokens.Counts(12, 4, 2, 1).hasReportedTokens)
        assertEquals(true, DailyTokens.Counts(12, 4, 2, 1).partial)
        assertEquals(true, DailyTokens.Counts(12, 4, 2).partial)
        assertEquals(false, DailyTokens.Counts(12, 4, 2, 0).partial)
    }

    @Test fun subscriptionScopeAndTokenPeriod() {
        val go = EngineQuota.Engine("same", "Go", "opencode", true)
        assertEquals(true, go.covers("opencode-go/kimi-k2"))
        assertEquals(true, go.covers("typed::opencode-go/kimi-k2"))
        assertEquals(false, go.covers("opencode/big-pickle"))
        assertEquals(true, go.copy(held = true).covers("opencode/big-pickle"))
        val daily = kotlinx.serialization.json.Json.decodeFromString<DailyTokens>("""
            {"total":{"input":5,"output":2,"turns":1},"caps":{"stops":"unattended","caps":[
              {"id":"c","scope":"server","period":"month","unit":"tokens","used":12,"limit":50,"resetsAt":20}
            ]}}
        """)
        val caps = requireNotNull(daily.caps)
        assertEquals("unattended", caps.stops)
        assertEquals("month", caps.caps.single().period)
        assertEquals(38L, caps.caps.single().tokensLeft(10))
    }

    @Test fun capsAreScopedAndExpiring() {
        val cap = DailyTokens.Limit("today", "server", "tokens", 120.0, 800.0, 20)
        assertEquals(680L, cap.tokensLeft(10))
        assertNull(cap.copy(scope = "bot").tokensLeft(10))
        assertNull(cap.copy(unit = "usd").tokensLeft(10))
        assertNull(cap.tokensLeft(20))
    }

    @Test fun expiresAndNeverRoundsToEmptyOrFull() {
        val e = EngineQuota.Engine("qa", "QA", "codex", false, "weekly", 99.5, 1_500_000)
        val report = EngineQuota(1_000_000, listOf(e))
        assertEquals("<1%", EngineQuota.percent(report.left(e, 1_010_000)!!))
        assertEquals(">99%", EngineQuota.percent(99.1))
        assertEquals(0.0, report.left(e.copy(blocked = true), 1_010_000))
        assertNull(report.left(e, 1_360_000))
        assertNull(report.left(e.copy(resetsAt = 1_010_000), 1_010_000))
        assertNull(report.left(e.copy(checkedAt = 1_000_000), 1_010_000))
        assertNull(report.left(e.copy(usedPercent = Double.NaN), 1_010_000))
        assertNull(report.left(e.copy(driver = "claude"), 1_010_000))
    }
}
