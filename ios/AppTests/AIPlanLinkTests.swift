import CompanionCore
import XCTest
@testable import StartupBot

final class AIPlanLinkTests: XCTestCase {
    func testBillingOriginRequiresAnExplicitSingleDNSLabel() {
        let valid = "https://ai-plans.startupbot.ai"
        let invalid: [String?] = [
            nil, "", "$(STARTUPBOT_AI_BILLING_ORIGIN)", "http://ai.startupbot.ai",
            "https://startupbot.ai", "https://test.ai.startupbot.ai", "https://xn--test.startupbot.ai",
            "https://AI.startupbot.ai", "https://-ai.startupbot.ai", "https://ai-.startupbot.ai",
            "https://a_i.startupbot.ai", "https://á.startupbot.ai", "https://%61i.startupbot.ai",
            "https://user:pass@ai.startupbot.ai", "https://x@ai.startupbot.ai",
            valid + ".evil.invalid", valid + "@evil.invalid", valid + ":443",
            valid + "/", valid + "/plans", valid + "?email=x", valid + "#plans",
            " " + valid, valid + "\n", "https://" + String(repeating: "a", count: 64) + ".startupbot.ai"
        ]
        for value in invalid { XCTAssertNil(AIPlanLink(value), String(describing: value)) }
        XCTAssertNotNil(AIPlanLink(valid))
        XCTAssertNotNil(AIPlanLink("https://a.startupbot.ai"))
        XCTAssertNotNil(AIPlanLink("https://" + String(repeating: "a", count: 63) + ".startupbot.ai"))
    }

    func testRequiresTheSameMobileGatewayAndSessionOrigin() throws {
        let origin = "https://mobile.example.invalid"
        let other = "https://other.example.invalid"
        var connection = try XCTUnwrap(Connection.parse(origin))
        XCTAssertFalse(AIPlanLink.matchesGateway(connection, origin: origin))
        connection.serverEnvironmentId = "startupbot-mobile:" + other
        XCTAssertFalse(AIPlanLink.matchesGateway(connection, origin: origin))
        connection.serverEnvironmentId = "startupbot-mobile:" + origin
        XCTAssertTrue(AIPlanLink.matchesGateway(connection, origin: origin))
        XCTAssertFalse(AIPlanLink.matchesGateway(connection, origin: nil))
        XCTAssertFalse(AIPlanLink.matchesGateway(connection, origin: other))
        connection.activeEndpoint = Connection.parse(other)?.activeEndpoint
        XCTAssertFalse(AIPlanLink.matchesGateway(connection, origin: origin))
    }

    func testDestinationOnlyContainsLanguageAndPlansAnchor() async throws {
        let link = try XCTUnwrap(AIPlanLink("https://ai-plans.startupbot.ai"))
        for (locale, language) in [("vi_VN", "vi"), ("vi", "vi"), ("en_US", "en"), ("de", "en")] {
            let url = await link.destination(locale: .init(identifier: locale)) { "USA" }
            XCTAssertEqual(url?.absoluteString, "https://ai-plans.startupbot.ai/?lang=" + language + "#plans")
        }
    }

    func testBillingHasAnIndependentDestinationAndRequiresTheSameStorefront() async throws {
        let link = try XCTUnwrap(AIPlanLink("https://ai-plans.startupbot.ai"))
        for store in ["USA", "VNM", nil] {
            let url = await link.destination(locale: .init(identifier: "vi"), section: .billing) { store }
            XCTAssertEqual(url?.absoluteString, store == "USA" ? "https://ai-plans.startupbot.ai/?lang=vi#billing" : nil)
        }
    }

    func testAppBillingSectionsRequireTheSameStorefrontAndOnlyPassTheLanguage() async throws {
        for origin in ["https://billing.startupbot.ai", "https://app.startupbot.ai"] {
            let link = try XCTUnwrap(AIPlanLink(origin))
            for (locale, language) in [("vi_VN", "vi"), ("de_DE", "en")] {
                for store in ["USA", "VNM", nil] {
                    for section in [AIPlanLink.Section.plans, .billing, .credits] {
                        let url = await link.destination(locale: .init(identifier: locale), section: section) { store }
                        let address = "https://app.startupbot.ai/billing?lang=" + language + "#" + section.rawValue
                        XCTAssertEqual(url?.absoluteString, store == "USA" ? address : nil)
                    }
                }
            }
        }
    }

    func testUSLocaleDoesNotOverrideUnknownOrChangedStorefront() async throws {
        let link = try XCTUnwrap(AIPlanLink("https://ai-plans.startupbot.ai"))
        let locale = Locale(identifier: "en_US")
        let storefronts: [String?] = ["USA", "VNM", "CAN", nil, "US", "usa", ""]
        var sequence = storefronts.makeIterator()
        for code in storefronts {
            let url = await link.destination(locale: locale) { sequence.next() ?? nil }
            XCTAssertEqual(url != nil, code == "USA")
        }
    }

    func testCancelledCheckCannotProduceALink() async throws {
        let link = try XCTUnwrap(AIPlanLink("https://ai-plans.startupbot.ai"))
        let result = await Task {
            await link.destination(locale: Locale(identifier: "en_US")) {
                withUnsafeCurrentTask { $0?.cancel() }
                return "USA"
            }
        }.value
        XCTAssertNil(result)
    }

    func testPlanLabelAndAccountReminderAreLocalized() throws {
        for language in AppLanguage.companyChoices where language != .english {
            let path = try XCTUnwrap(Bundle.main.path(forResource: language.rawValue, ofType: "lproj"))
            let bundle = try XCTUnwrap(Bundle(path: path))
            for key in ["See Startup AI Plan", "Billing", "Buy Startup AI Credit", "Use the same account in your browser."] {
                let value = bundle.localizedString(forKey: key, value: nil, table: "StartupBotMobile")
                XCTAssertNotEqual(value, key, language.rawValue)
                XCTAssertFalse(value.isEmpty, language.rawValue)
            }
        }
    }
}
