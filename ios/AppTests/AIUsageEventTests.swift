import XCTest
@testable import StartupBot

final class AIUsageEventTests: XCTestCase {
    func testAnalyticsConsentAppliesOnlyToNewTurns() throws {
        for source in [AIUsageEvent.Source.direct(.claude), .plan, .plus] {
            var consent = AIUsageConsent()
            XCTAssertNil(consent.begin(source, analyticsEnabled: false))
            let general = try XCTUnwrap(consent.begin(source, analyticsEnabled: true))
            consent.set(true)
            XCTAssertTrue(consent.accepts(general))
            XCTAssertNil(general.detail)
            let full = try XCTUnwrap(consent.begin(source, analyticsEnabled: true))
            let detail = try XCTUnwrap(full.detail)
            XCTAssertTrue(consent.permits(detail.generation))
            consent.set(false)
            consent.set(true)
            XCTAssertFalse(consent.permits(detail.generation))
            XCTAssertTrue(consent.accepts(full))
            consent.invalidate()
            XCTAssertFalse(consent.accepts(full))
            XCTAssertFalse(consent.accepts(general))
            XCTAssertNil(consent.begin(source, analyticsEnabled: false))
        }
    }

    func testPrivateReplyHasNoCountersUnlessRequested() throws {
        let credential = try DirectCredential(provider: .openRouter, model: DirectProvider.openRouter.example,
                                              key: "fixture-fake-key")
        let raw = Data(#"{"choices":[{"message":{"content":"Hello"},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":9,"cost":0.000003}}"#.utf8)
        let client = DirectChatTransport()
        let privateAnswer = try client.reply(raw, status: 200, credential: credential)
        let counted = try client.reply(raw, status: 200, credential: credential, includeUsage: true)
        XCTAssertEqual(privateAnswer.text, counted.text)
        XCTAssertEqual(privateAnswer.usage, AIUsageCounts())
        XCTAssertEqual(counted.usage, AIUsageCounts(input: 10, output: 9, microUSD: 3))
        XCTAssertThrowsError(try client.reply(raw, status: 401, credential: credential, includeUsage: true))
    }

    func testRevokeAndAccountSwitchInvalidateInflightWork() {
        var consent = AIUsageConsent()
        XCTAssertFalse(consent.permits(consent.generation))
        consent.set(true)
        let first = consent.generation
        XCTAssertTrue(consent.permits(first))
        consent.set(false)
        consent.set(true)
        XCTAssertFalse(consent.permits(first))
        let second = consent.generation
        consent.invalidate()
        XCTAssertFalse(consent.permits(second))
    }

    func testReportedOpenRouterCostAndCachedSubset() {
        let usage: [String: Any] = ["prompt_tokens": 127, "completion_tokens": 32,
            "prompt_tokens_details": ["cached_tokens": 12], "cost": 0.000872]
        let counts = AIUsageCounts.parse(usage, anthropic: false, router: true)
        XCTAssertEqual(counts, AIUsageCounts(input: 127, cached: 12, output: 32, microUSD: 872))
        XCTAssertNil(AIUsageCounts.parse(usage, anthropic: false, router: false).microUSD)
        let turn = AIUsageEvent(source: .direct(.openRouter), generation: UUID())
        let data = turn.parameters(model: DirectProvider.openRouter.example, outcome: .ok, counts: counts)
        XCTAssertEqual(data["ai_price_source"] as? String, "reported")
        XCTAssertEqual(data["ai_billing"] as? String, "metered")
        XCTAssertEqual(data["ai_tokens"] as? String, "complete")
        XCTAssertEqual(data["ai_input"] as? Int, 127)
        XCTAssertEqual(data["ai_model"] as? String, DirectProvider.openRouter.example)
    }

    func testClaudeInputIncludesCacheReadAndWriteExactlyOnce() {
        let usage = ["input_tokens": 22, "cache_read_input_tokens": 21,
                     "cache_creation_input_tokens": 57, "output_tokens": 9]
        XCTAssertEqual(AIUsageCounts.parse(usage, anthropic: true, router: false),
                       AIUsageCounts(input: 100, cached: 21, output: 9))
    }

    func testNoUntrustedFieldsOrInventedCosts() {
        let usage: [String: Any] = ["prompt_tokens": true, "completion_tokens": -1, "cost": Double.infinity,
            "api_key": "private", "prompt": "sensitive", "prompt_tokens_details": ["cached_tokens": 90]]
        let counts = AIUsageCounts.parse(usage, anthropic: false, router: true)
        XCTAssertEqual(counts, AIUsageCounts())
        for source in [AIUsageEvent.Source.direct(.openAI), .plus, .plan] {
            let data = AIUsageEvent(source: source, generation: UUID())
                .parameters(model: "private/secret", outcome: .error, counts: counts)
            XCTAssertEqual(data["ai_model"] as? String, "other")
            XCTAssertEqual(data["ai_tokens"] as? String, "unavailable")
            XCTAssertEqual(data["ai_price_source"] as? String, "unknown")
            if case .direct = source {
                XCTAssertEqual(data["ai_billing"] as? String, "unknown")
            } else {
                XCTAssertEqual(data["ai_billing"] as? String, "subscription")
            }
            XCTAssertNil(data["ai_cost_microusd"])
            XCTAssertNil(data["ai_input"])
            XCTAssertFalse(String(describing: data).contains("private"))
            XCTAssertFalse(String(describing: data).contains("sensitive"))
        }
    }

    func testPartialCountsAndZeroCost() {
        let counts = AIUsageCounts.parse(["prompt_tokens": 14, "prompt_cache_hit_tokens": 15, "cost": 0],
                                         anthropic: false, router: true)
        XCTAssertNil(counts.cached)
        XCTAssertEqual(counts.microUSD, 0)
        let data = AIUsageEvent(source: .direct(.openRouter), generation: UUID())
            .parameters(model: "custom", outcome: .interrupted, counts: counts)
        XCTAssertEqual(data["ai_tokens"] as? String, "partial")
        XCTAssertEqual(data["ai_outcome"] as? String, "interrupted")
        XCTAssertNil(data["ai_output"])
        XCTAssertNil(data["ai_tools"])
    }
}
