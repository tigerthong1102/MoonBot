import XCTest
@testable import CompanionCore

final class PlanModelsTests: XCTestCase {
    private let auto = PlanModelGroup.auto
    private func plan(_ models: [String], active: Bool = true, name: String = "Plus") -> CompanionClient.PlanUsage {
        .init(period: "p", name: name, models: models, end: 10, allowance: 100,
              used: 0, pending: 0, remaining: 100, active: active, windows: [], spendable: 100)
    }

    func testSmartAutoDefaultsOnlyForAnActivePlanOfferAndRespectsManualChoice() {
        for tier in ["Starter", "Plus", "Pro", "Super", "Max", "Ultra"] {
            for name in [tier, "StartupBot " + tier, "Startup AI " + tier] {
                let offered = plan(["a/model", auto], name: name)
                XCTAssertEqual(offered.displayName, "Startup AI " + tier)
                XCTAssertEqual(offered.chatModel(nil), auto)
                XCTAssertEqual(offered.chatModel("a/model"), "a/model")
                XCTAssertEqual(plan(["a/model"], name: name).chatModel(nil), "")
            }
        }
        XCTAssertEqual(plan([auto], name: "Trial").chatModel(nil), "")
        let current = plan(["a/model", auto])
        XCTAssertEqual(PlanModelGroup.label(auto), "Smart Auto")
        XCTAssertEqual(PlanModelGroup.label("openrouter/auto:free"), "openrouter/auto:free")
        XCTAssertEqual(current.chatModel(nil), auto)
        XCTAssertEqual(current.chatModel("a/model"), "a/model")
        XCTAssertEqual(current.chatModel("retired/model"), "")
        XCTAssertEqual(current.chatModel(""), "")
        XCTAssertEqual(plan(["a/model", "openrouter/auto:free"]).chatModel(nil), "")
        XCTAssertEqual(plan([auto], active: false).chatModel(nil), "")
        XCTAssertEqual(PlanModelGroup.spokenLabel(auto), "Smart Auto, OpenRouter Auto Router")
        XCTAssertEqual(current.selectedModel(auto), "openrouter/auto")
        XCTAssertEqual(current.selectedModel("a/model"), "a/model")
        XCTAssertEqual(current.selectedModel("retired/model"), "")
        XCTAssertEqual(current.selectedModel(""), "")
        XCTAssertEqual(plan(["a/model", "openrouter/auto:free"]).selectedModel(auto), "")
        XCTAssertEqual(plan([auto], active: false).selectedModel(auto), "")
    }

    func testFeaturedModelsShareOneOrderedSectionWithoutPhantomsOrDuplicates() {
        let ordered = [
            "openai/gpt-6.3-astra", "openai/gpt-6.2-sol", "openai/gpt-6.1-terra",
            "anthropic/claude-opus-5.6", "anthropic/claude-sonnet-5.6", "anthropic/claude-fable-5.2",
            "google/gemini-4-neon", "google/gemini-4-carbon", "google/gemini-4-argon",
            "deepseek/deepseek-v4.1-flash-1214", "qwen/qwen4-max", "x-ai/grok-4.7",
            "moonshotai/kimi-k3.2-flash", "z-ai/glm-5.4", "minimax/minimax-m4",
            "tencent/hy4.1-flash"
        ]
        let labels = [
            "GPT-6.3 Astra", "GPT-6.2 Sol", "GPT-6.1 Terra",
            "Claude Opus 5.6", "Claude Sonnet 5.6", "Claude Fable 5.2",
            "Gemini 4 Neon", "Gemini 4 Carbon", "Gemini 4 Argon",
            "DeepSeek V4.1 Flash 1214", "Qwen 4 Max", "Grok 4.7",
            "Kimi K3.2 Flash", "GLM 5.4", "MiniMax M4",
            "Tencent HY4.1 Flash"
        ]
        let others = ["openai/other", "non-openai/gpt-6", "qwen/small", "deepseek/deepseek-v4-flash", "openai/gpt-6-luna"]
        let offered = others + Array(ordered.reversed()) + [auto, ordered[3], auto, others[0]]
        let groups = PlanModelGroup.matching(offered, query: "")
        XCTAssertEqual(groups.first?.models, [auto])
        XCTAssertEqual(groups.dropFirst().first?.models, ordered)
        XCTAssertEqual(ordered.map(PlanModelGroup.label), labels)
        XCTAssertEqual(Set(ordered.map { $0.split(separator: "/")[0] }).count, 10)
        XCTAssertEqual(groups.flatMap(\.models).count, Set(offered).count)
        XCTAssertEqual(Set(groups.dropFirst(2).flatMap(\.models)), Set(others))
        let subset = [ordered[9], ordered[5], ordered[5], "openai/other"]
        XCTAssertEqual(PlanModelGroup.matching(subset, query: "").first?.models, [ordered[5], ordered[9]])
        XCTAssertEqual(PlanModelGroup.matching(offered, query: "claude 5.6").flatMap(\.models), [ordered[3], ordered[4]])
        XCTAssertEqual(PlanModelGroup.matching(offered, query: "ChatGPT").flatMap(\.models),
                       [ordered[0], ordered[1], ordered[2], others[4]])
        XCTAssertEqual(PlanModelGroup.matching(offered, query: "chatgpt SOL").flatMap(\.models), [ordered[1]])
        XCTAssertEqual(PlanModelGroup.matching(offered, query: "qwen4 max").flatMap(\.models), [ordered[10]])
        XCTAssertEqual(PlanModelGroup.matching(offered, query: "deepseek 1214").flatMap(\.models), [ordered[9]])
        XCTAssertEqual(PlanModelGroup.matching(offered, query: "GPT Luna").flatMap(\.models), [others[4]])
        XCTAssertEqual(PlanModelGroup.matching([others[3]], query: "").first?.id, "deepseek")
    }

    func testManualCountUsesTheFullOfferAndExcludesOnlySmartAuto() {
        let manual = (0..<293).map { "sample/model-\($0)" }
        let offered = manual + [auto, auto, manual[0]]
        XCTAssertEqual(PlanModelGroup.manualCount([]), 0)
        XCTAssertEqual(PlanModelGroup.manualCount([auto, auto]), 0)
        XCTAssertEqual(PlanModelGroup.manualCount([auto, "openrouter/auto:free"]), 1)
        XCTAssertEqual(PlanModelGroup.manualCount(offered), 293)
        XCTAssertEqual(PlanModelGroup.matching(offered, query: "model292").flatMap(\.models), [manual[292]])
        XCTAssertEqual(PlanModelGroup.manualCount(offered), 293)
        XCTAssertEqual(PlanModelGroup.manualCount(offered + ["sample/new"]), 294)
    }

    func testCompactModelSearchPreservesUnicodeAndMatchesEveryTerm() {
        let gpt = "openai/gpt-6.2-sol", gemini = "google/gemini-4-neon", sonnet = "anthropic/claude-sonnet-5.6"
        let offered = [auto, gpt, gemini, sonnet, "openai/gpt-6.3-astra", "openai/o3", "sample/模型"]
        func matches(_ query: String) -> [String] { PlanModelGroup.matching(offered, query: query).flatMap(\.models) }
        XCTAssertEqual(matches("GPT62"), [gpt])
        XCTAssertEqual(matches("ChatGPT 6.2"), [gpt])
        XCTAssertEqual(matches("ChatGPT-6.2"), [gpt])
        XCTAssertEqual(matches("chatgpt62sol"), [gpt])
        XCTAssertTrue(matches("ChatGPT-6.1").isEmpty)
        XCTAssertEqual(matches("Gemini4"), [gemini])
        XCTAssertEqual(matches("Sonnet56"), [sonnet])
        XCTAssertEqual(matches("claude Sonnet-5.6"), [sonnet])
        XCTAssertEqual(matches("模型"), ["sample/模型"])
        for query in ["検索", "tìm", "GPT62 未知", "🤖", "..."] {
            XCTAssertTrue(matches(query).isEmpty, query)
        }
    }

    func testSearchIncludesEveryUniqueRouteAndBothAutoNames() {
        let models = ["z/example", "openrouter/free", "a/Mini:free", auto, "a/Mini:free", "legacy"]
            + (0..<500).map { "z/model-\($0)" }
        let groups = PlanModelGroup.matching(models, query: "")
        XCTAssertEqual(groups.map(\.id), ["Smart Auto", "OpenRouter", "a", "StartupBot", "z"])
        XCTAssertEqual(groups.first?.models, [auto])
        XCTAssertEqual(groups.dropFirst().first?.models, ["openrouter/free"])
        XCTAssertEqual(groups.flatMap(\.models).count, Set(models).count)
        XCTAssertEqual(Set(groups.flatMap(\.models)), Set(models))
        for term in [" Smart Auto ", "OpenRouter Auto Router", "openrouter/auto"] {
            XCTAssertEqual(PlanModelGroup.matching(models, query: term).flatMap(\.models), [auto])
        }
        XCTAssertEqual(PlanModelGroup.matching(models, query: "Z/ 499").flatMap(\.models), ["z/model-499"])
        XCTAssertEqual(PlanModelGroup.matching(models, query: "MINI:FREE").flatMap(\.models), ["a/Mini:free"])
        XCTAssertTrue(PlanModelGroup.matching(models, query: "missing").isEmpty)
    }
}
