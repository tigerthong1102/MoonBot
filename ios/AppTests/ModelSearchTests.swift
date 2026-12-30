import UIKit
import XCTest
import CompanionCore
@testable import StartupBot

final class ModelSearchTests: XCTestCase {
    func testEffortChoicesAreScopedToTheSelectedModelAndAccount() throws {
        let json = #"{"instanceId":"provider","driverKind":"codex","access":"api","snapshot":{"state":"available","authenticated":true},"capabilities":{"effortLevels":["low","high"]},"models":{"default":"fast","options":[{"id":"fast","label":"Fast","effortLevels":["low","low"]},{"id":"off","label":"Off","effortLevels":[]},{"id":"normal","label":"Normal"},{"id":"malformed","label":"Malformed","effortLevels":[true]}]}}"#
        var instance = try JSONDecoder().decode(Instance.self, from: Data(json.utf8))
        XCTAssertEqual(instance.offeredEfforts(for: "fast"), ["low"])
        XCTAssertEqual(instance.offeredEfforts(for: "normal"), ["low", "high"])
        XCTAssertEqual(instance.offeredEfforts(for: "off"), [])
        XCTAssertEqual(instance.offeredEfforts(for: "malformed"), [])
        instance.snapshot.authenticated = false
        XCTAssertFalse(instance.hasConfirmedModelCatalog)
        XCTAssertEqual(instance.offeredEfforts(for: "fast"), [])
    }

    func testProviderChangeNeedsAnOfferedChatModel() throws {
        let data = Data(#"{"default":"","options":[{"id":"chat","label":"Chat"}],"otherModels":[{"id":"vector","label":"Vector"}]}"#.utf8)
        var models = try JSONDecoder().decode(ModelCatalog.self, from: data)
        for id in ["", "  ", "vector"] {
            models.default = id
            XCTAssertEqual(models.chatChoices(includeDefault: true), ["chat"])
        }
        models.default = "external"
        XCTAssertEqual(models.chatChoices(includeDefault: false), ["chat"])
        XCTAssertEqual(models.chatChoices(includeDefault: true), ["chat", "external"])
    }

    func testUnconfirmedProviderOrModelListDoesNotOfferChoicesOrPrices() throws {
        let model = #"{"default":"chat","options":[{"id":"chat","label":"Chat","priceApplicable":true,"tokenRates":{"inputUsdPerMillion":1,"outputUsdPerMillion":2,"expiresAt":2000}}]}"#
        let snapshot = #""snapshot":{"state":"available","authenticated":true,"billing":"metered"}"#
        let baseline = #"{"instanceId":"openai","driverKind":"codex","access":"api","# + snapshot + #","models":"# + model + "}"
        let cases = [
            baseline.replacingOccurrences(of: #""state":"available""#, with: #""state":"available","unverified":true"#),
            baseline.replacingOccurrences(of: #""driverKind":"codex""#, with: #""driverKind":"codex","modelsUnconfirmed":true"#)
        ]
        for payload in cases {
            let instance = try JSONDecoder().decode(Instance.self, from: Data(payload.utf8))
            XCTAssertFalse(instance.hasConfirmedModelCatalog)
            XCTAssertEqual(instance.models.default, "chat") // keep the person's existing identity, not a new choice
            XCTAssertTrue(instance.chatChoices(includeDefault: true).isEmpty)
            XCTAssertNil(instance.displayTokenRates(instance.models.options.first))
        }
        let verified = try JSONDecoder().decode(Instance.self, from: Data(baseline.utf8))
        XCTAssertTrue(verified.hasConfirmedModelCatalog)
        XCTAssertEqual(verified.chatChoices(includeDefault: true), ["chat"])
        XCTAssertNotNil(verified.displayTokenRates(verified.models.options.first))
    }

    @MainActor
    func testDesktopCatalogAndDirectAPIChoicesRemainSeparate() throws {
        let catalog = AIProviderCatalog.current
        XCTAssertEqual(catalog.registrationKeys.compactMap(\.api),
                       [.openAI, .claude, .gemini, .openRouter, .grok, .deepSeek])
        XCTAssertEqual(catalog.registrationKeys.compactMap { $0.logo },
                       ["chatgpt", "claude", "gemini", "openrouter", "grok", "deepseek"])
        for logo in Set(catalog.providers.compactMap({ $0.logo })) {
            XCTAssertNotNil(UIImage(named: "provider_" + logo))
        }
        XCTAssertEqual(catalog.shortcuts.map(\.name), ["ChatGPT", "Claude", "Gemini", "OpenRouter", "Grok", "DeepSeek"])
        XCTAssertEqual(Set(catalog.providers.map(\.id)).count, catalog.providers.count)
        XCTAssertEqual(Set(catalog.keys.compactMap(\.api)), Set(DirectProvider.allCases))
        XCTAssertEqual(catalog.keys.count, DirectProvider.allCases.count)
        XCTAssertNil(try XCTUnwrap(catalog.providers.first { $0.id == "chatgpt" }).api)
        XCTAssertEqual(catalog.providers.first { $0.id == "openai" }?.api, .openAI)
        XCTAssertEqual(catalog.keys.first { $0.matches("Z.ai") }?.api, .glm)
    }

    func testFullProviderCatalogSearch() {
        let models = (1...512).map { ModelChoice(id: "provider/route-\($0)", label: "Model \($0)") }
        XCTAssertEqual(models.filter { $0.matches(" ") }.count, 512)
        XCTAssertEqual(models.filter { $0.matches(" ROUTE-512 ") }.map(\.id), ["provider/route-512"])
        XCTAssertEqual(models.filter { $0.matches("model 512") }.map(\.id), ["provider/route-512"])
        XCTAssertTrue(models.filter { $0.matches("unlisted") }.isEmpty)
    }
    func testModelPriceDisplayPreservesScopeAndFreshness() throws {
        let now = Date(timeIntervalSince1970: 1000)
        let quote = try JSONDecoder().decode(ModelTokenRates.self, from: Data(#"{"inputUsdPerMillion":0.35,"outputUsdPerMillion":0.75,"expiresAt":1001000,"maxContextExclusive":32768,"estimated":true,"maxInputUsdPerMillion":1.25,"maxOutputUsdPerMillion":2.5}"#.utf8))
        let en = ModelPriceDisplay(rates: quote, locale: Locale(identifier: "en_US"), now: now)
        XCTAssertEqual(en.input, "≈0.35–1.25")
        XCTAssertEqual(en.output, "≈0.75–2.5")
        XCTAssertEqual(en.contextLimit, 32768)
        let vi = ModelPriceDisplay(rates: quote, locale: Locale(identifier: "vi_VN"), now: now)
        XCTAssertEqual(vi.input, "≈0,35–1,25")
        XCTAssertNil(ModelPriceDisplay(rates: quote, locale: .current, now: now.addingTimeInterval(1)).input)
        XCTAssertNil(ModelPriceDisplay(rates: nil, locale: .current, now: now).output)
    }
    func testBlockedOptionsCannotBecomeChatDefaultAndSubscriptionDoesNotShowRates() throws {
        let json = #"{"instanceId":"provider","driverKind":"codex","access":"subscription","snapshot":{"state":"available","billing":"subscription"},"models":{"default":"blocked","options":[{"id":"blocked","label":"Blocked","orgBlocked":true},{"id":"cli","label":"CLI","needsCliUpdate":"9"},{"id":"vector","label":"Vector","unavailableInChat":true},{"id":"ok","label":"Chat","priceApplicable":true,"tokenRates":{"inputUsdPerMillion":1,"outputUsdPerMillion":3,"expiresAt":2000}}]}}"#
        var instance = try JSONDecoder().decode(Instance.self, from: Data(json.utf8))
        XCTAssertEqual(instance.models.chatChoices(includeDefault: true), ["ok"])
        XCTAssertNil(instance.displayTokenRates(instance.models.options.last))
        instance.access = "api"
        instance.snapshot.billing = "metered"
        XCTAssertNotNil(instance.displayTokenRates(instance.models.options.last))
        instance.models.options[3].priceApplicable = nil
        XCTAssertNil(instance.displayTokenRates(instance.models.options.last))
    }

    func testBoundedFormattingAndExpiry() throws {
        let now = Date(timeIntervalSince1970: 1)
        func rates(_ amount: String, expiry: String) throws -> ModelTokenRates {
            try JSONDecoder().decode(ModelTokenRates.self, from: Data(("{" + "\"inputUsdPerMillion\":" + amount + ",\"outputUsdPerMillion\":" + amount + ",\"expiresAt\":" + expiry + "}").utf8))
        }
        let tiny = ModelPriceDisplay(rates: try rates("1e-300", expiry: "2000"), locale: Locale(identifier: "en_US"), now: now)
        XCTAssertNotNil(tiny.input)
        XCTAssertLessThan(tiny.input!.count, 24)
        XCTAssertNil(ModelPriceDisplay(rates: try rates("1e300", expiry: "2000"), locale: .current, now: now).input)
        XCTAssertNil(ModelPriceDisplay(rates: try rates("1", expiry: "1e300"), locale: .current, now: now).input)
    }
}
