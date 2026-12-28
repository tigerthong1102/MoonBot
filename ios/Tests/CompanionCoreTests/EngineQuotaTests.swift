import XCTest
@testable import CompanionCore

final class EngineQuotaTests: XCTestCase {
    func testActualBotModelsAndCoverage() throws {
        let json = """
        {"groupBy":"bot","splitBy":"model","total":{"input":10,"output":4,"turns":4,"unmeasuredTurns":1},
         "groups":[{"key":"bot:a","label":"Research","input":10,"output":4,"turns":4,"unmeasuredTurns":1,"segments":[
           {"key":"model:api/astra","label":"astra","input":10,"output":4,"turns":2},
           {"key":"model:api/zero","label":"zero","input":0,"output":0,"turns":1},
           {"key":"model:api/unknown","label":"unknown","input":0,"output":0,"turns":1,"unmeasuredTurns":1}]}]}
        """
        let daily = try JSONDecoder().decode(DailyTokens.self, from: Data(json.utf8))
        let bot = try XCTUnwrap(daily.bots.first)
        XCTAssertEqual(bot.label, "Research")
        XCTAssertEqual(bot.measuredSum, 14)
        XCTAssertTrue(bot.partial)
        XCTAssertEqual(bot.models.map { $0.label }, ["astra", "zero", "unknown"])
        XCTAssertEqual(bot.models.map { $0.measuredSum }, [14, 0, nil])
        let legacy = json.replacingOccurrences(of: "\"bot\"", with: "\"engine\"")
        XCTAssertTrue(try JSONDecoder().decode(DailyTokens.self, from: Data(legacy.utf8)).bots.isEmpty)
    }

    func testSettingsUsesVisibleThreadModelsEvenWhenTheSharedThreadIsLocal() {
        let profile = ModelSelection(instanceId: "codex", model: "default")
        let local = ModelSelection(instanceId: "codex", model: "ollama::qwen")
        let zen = ModelSelection(instanceId: "same", model: "opencode/big-pickle")
        let go = ModelSelection(instanceId: "same", model: "typed::opencode-go/kimi-k2")
        var bot = Bot(id: "bot", threadId: "current", name: "Bot", title: "", description: "",
                      notifications: false, color: "green", unread: false, modelSelection: profile, createdAt: 1)
        XCTAssertEqual(EngineQuota.visibleSelections([bot]), [profile])
        bot.tasks = []
        XCTAssertTrue(EngineQuota.visibleSelections([bot]).isEmpty)
        let current = BotTask(threadId: "current", title: "", createdAt: 1, modelSelection: local)
        let internalRun = BotTask(threadId: "run", title: "", createdAt: 1, routineRunId: "private")
        bot.tasks = [current, internalRun]
        XCTAssertTrue(EngineQuota.visibleSelections([bot]).isEmpty)
        bot.tasks = [current, internalRun,
                     BotTask(threadId: "a", title: "", createdAt: 1, modelSelection: zen),
                     BotTask(threadId: "b", title: "", createdAt: 1, modelSelection: go)]
        XCTAssertEqual(EngineQuota.visibleSelections([bot]), [zen, go])
        bot.tasks?.append(BotTask(threadId: "fallback", title: "", createdAt: 1))
        XCTAssertEqual(EngineQuota.visibleSelections([bot]), [zen, go, profile])
        bot.hidden = true
        XCTAssertTrue(EngineQuota.visibleSelections([bot]).isEmpty)
    }

    func testBYOKPartialZeroAndMissingMeasurementsStayDistinct() throws {
        let json = """
        {"checkedAt":100,"engines":[
          {"engine":"one","driver":"byok","name":"API","blocked":false,"input":800,"output":200,"partial":true},
          {"engine":"two","driver":"byok","name":"API","blocked":false,"input":0,"output":0,"partial":false},
          {"engine":"old","driver":"byok","name":"API","blocked":false,"input":null,"output":null}
        ]}
        """
        let engines = try JSONDecoder().decode(EngineQuota.self, from: Data(json.utf8)).engines
        XCTAssertEqual(engines[0].partial, true)
        XCTAssertEqual(engines[0].input, 800)
        XCTAssertEqual(engines[0].output, 200)
        XCTAssertEqual(engines[1].partial, false)
        XCTAssertEqual(engines[1].input, 0)
        XCTAssertEqual(engines[1].output, 0)
        XCTAssertNil(engines[2].partial)
        XCTAssertNil(engines[2].input)
        XCTAssertNil(engines[2].output)
    }

    func testLocalModelsNeverBorrowTheSubscription() {
        for host in ["omlx", "ollama", "local_ollama", "exo", "lmstudio", "unsloth", "unsloth_api", "rapid_mlx"] {
            XCTAssertTrue(EngineQuota.isLocalModel(host + "::qwen3:8b"))
        }
        XCTAssertFalse(EngineQuota.isLocalModel("typed::opencode-go/kimi-k2"))
        XCTAssertFalse(EngineQuota.isLocalModel("ollama-cloud"))
        XCTAssertFalse(EngineQuota.isLocalModel("ollama::"))
    }

    func testDirectModelsHeldScopesAndPartialDailyReports() throws {
        XCTAssertTrue(EngineQuota.isLocalModel("qwen", instanceId: "desktopOllama"))
        XCTAssertTrue(EngineQuota.isLocalModel("qwen", instanceId: "desktopLmstudio"))
        XCTAssertFalse(EngineQuota.isLocalModel("qwen", instanceId: "desktopOllamaCloud"))
        let json = """
        {"checkedAt":100,"engines":[{"engine":"same","driver":"opencode","name":"Go","blocked":true,"held":true,
          "windows":[{"window":"weekly","usedPercent":85}]}]}
        """
        let report = try JSONDecoder().decode(EngineQuota.self, from: Data(json.utf8))
        let held = try XCTUnwrap(report.engines.first)
        XCTAssertTrue(held.covers("opencode/big-pickle"))
        XCTAssertFalse(held.meterCovers("opencode/big-pickle"))
        XCTAssertTrue(["opencode/big-pickle", "typed::opencode-go/kimi-k2"].contains(where: held.meterCovers))
        XCTAssertTrue(held.meterCovers("opencode-go/kimi-k2"))
        let codexJSON = json.replacingOccurrences(of: "opencode", with: "codex")
        let codex = try XCTUnwrap(JSONDecoder().decode(EngineQuota.self, from: Data(codexJSON.utf8)).engines.first)
        XCTAssertFalse(codex.meterCovers("magpie::m1"))
        XCTAssertTrue(codex.covers("magpie::m1"))
        XCTAssertTrue(codex.meterCovers("openai::gpt"))
        XCTAssertTrue(codex.meterCovers("gpt"))
        let usage = """
        [{"input":0,"output":0,"turns":1},{"input":5,"output":2,"turns":2,"unmeasuredTurns":1},
         {"input":5,"output":2,"turns":2},{"input":5,"output":2,"turns":2,"unmeasuredTurns":0},
         {"input":0,"output":0,"turns":1,"unmeasuredTurns":0},{"input":0,"output":0,"turns":1,"unmeasuredTurns":1}]
        """
        let daily = try JSONDecoder().decode([DailyTokens.Counts].self, from: Data(usage.utf8))
        XCTAssertFalse(daily[0].hasReportedTokens)
        XCTAssertTrue(daily[1].hasReportedTokens)
        XCTAssertTrue(daily[1].partial)
        XCTAssertTrue(daily[2].partial)
        XCTAssertFalse(daily[3].partial)
        XCTAssertTrue(daily[4].hasReportedTokens)
        XCTAssertFalse(daily[5].hasReportedTokens)
    }

    func testSinglePartlyMeasuredTurn() throws {
        let json = #"{"input":10,"output":2,"turns":1,"unmeasuredTurns":1}"#
        let row = try JSONDecoder().decode(DailyTokens.Counts.self, from: Data(json.utf8))
        XCTAssertEqual(row.measuredSum, 12)
        let zero = #"{"input":0,"output":0,"turns":1,"unmeasuredTurns":1,"hasPartialTokens":true}"#
        let partialZero = try JSONDecoder().decode(DailyTokens.Counts.self, from: Data(zero.utf8))
        XCTAssertEqual(partialZero.measuredSum, 0)
        XCTAssertTrue(partialZero.hasReportedTokens)
        XCTAssertTrue(partialZero.partial)
        XCTAssertTrue(row.hasReportedTokens)
        XCTAssertTrue(row.partial)
    }

    func testSubscriptionScopeAndTokenPeriod() throws {
        let json = """
        {"checkedAt":100,"engines":[{"engine":"same","driver":"opencode","name":"Go","blocked":true}]}
        """
        let report = try JSONDecoder().decode(EngineQuota.self, from: Data(json.utf8))
        let go = try XCTUnwrap(report.engines.first)
        XCTAssertTrue(go.covers("opencode-go/kimi-k2"))
        XCTAssertTrue(go.covers("typed::opencode-go/kimi-k2"))
        XCTAssertFalse(go.covers("opencode/big-pickle"))
        let usage = """
        {"total":{"input":5,"output":2,"turns":1},"caps":{"stops":"unattended","caps":[
          {"id":"c","scope":"server","period":"month","unit":"tokens","used":12,"limit":50,"resetsAt":20}
        ]}}
        """
        let daily = try JSONDecoder().decode(DailyTokens.self, from: Data(usage.utf8))
        XCTAssertEqual(daily.caps?.stops, "unattended")
        XCTAssertEqual(daily.caps?.caps.first?.period, "month")
        XCTAssertEqual(daily.caps?.caps.first?.tokensLeft(now: 10), 38)
    }

    func testOnlyFreshServerTokenCaps() {
        typealias Cap = DailyTokens.Caps.Limit
        XCTAssertEqual(Cap(id: "1", scope: "server", unit: "tokens", limit: 800, used: 120, resetsAt: 20).tokensLeft(now: 10), 680)
        XCTAssertNil(Cap(id: "2", scope: "bot", unit: "tokens", limit: 800, used: 120, resetsAt: 20).tokensLeft(now: 10))
        XCTAssertNil(Cap(id: "3", scope: "server", unit: "usd", limit: 1, used: 0, resetsAt: 20).tokensLeft(now: 10))
    }

    func testFreshnessAndRounding() throws {
        let json = """
        {"checkedAt":1000000,"engines":[
          {"engine":"one","driver":"codex","name":"Codex","window":"weekly","usedPercent":99.5,"blocked":false,"resetsAt":1500000},
          {"engine":"two","driver":"codex","name":"Codex","usedPercent":1,"blocked":true,"held":true,"resetsAt":1010000},
          {"engine":"old","driver":"codex","name":"Codex","usedPercent":1,"blocked":false,"checkedAt":999999},
          {"engine":"bad","driver":"byok","name":"API","usedPercent":-1,"blocked":false}
        ]}
        """
        let report = try JSONDecoder().decode(EngineQuota.self, from: Data(json.utf8))
        XCTAssertEqual(EngineQuota.percent(try XCTUnwrap(report.left(report.engines[0], now: 1010000))), "<1%")
        XCTAssertEqual(EngineQuota.percent(99.8), ">99%")
        XCTAssertNil(report.left(report.engines[0], now: 1360000))
        XCTAssertNil(report.left(report.engines[0], now: 939999))
        XCTAssertEqual(report.left(report.engines[1], now: 1000000), 0)
        XCTAssertNil(report.left(report.engines[1], now: 1010000))
        XCTAssertNil(report.left(report.engines[2], now: 1000000))
        XCTAssertNil(report.left(report.engines[3], now: 1000000))
    }
}
