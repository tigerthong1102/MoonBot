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

    func testAnUnverifiedRenewalOnlyAllowsAnUpgradeOrANewPlanWithKnownStatus() {
        for tier in StartupBotPlanTier.allCases {
            let target = MobileBillingTarget.plan(tier)
            XCTAssertTrue(AIPlanStatus.available(nil).permits(target))
            XCTAssertFalse(AIPlanStatus.loading.permits(target))
            XCTAssertFalse(AIPlanStatus.unavailable.permits(target))
            XCTAssertFalse(AIPlanStatus.available("Legacy").permits(target))
            for current in StartupBotPlanTier.allCases {
                for name in [current.displayName, current.rawValue, "StartupBot " + current.rawValue.capitalized] {
                    XCTAssertEqual(AIPlanStatus.available(name).permits(target), tier.monthlyUSD > current.monthlyUSD)
                }
            }
        }
        for target in [MobileBillingTarget.credits, .billing] {
            XCTAssertTrue(AIPlanStatus.available("Startup AI Ultra").permits(target))
            XCTAssertTrue(AIPlanStatus.unavailable.permits(target))
        }
    }

    func testResumableCheckoutOnlyOffersTheExactPlanAndInvoices() {
        for tier in StartupBotPlanTier.allCases {
            let status = AIPlanStatus.resume(tier)
            XCTAssertNil(status.name)
            XCTAssertNil(status.tier)
            XCTAssertEqual(status.resumeTier, tier)
            XCTAssertTrue(status.permits(.billing))
            XCTAssertFalse(status.permits(.credits))
            for candidate in StartupBotPlanTier.allCases {
                XCTAssertEqual(status.permits(.plan(candidate)), candidate == tier)
            }
        }
    }

    func testPendingUpgradeRetainsCurrentPlusAndOnlyResumesPro() {
        let now = Date()
        let end = now.addingTimeInterval(60)
        let status = AIPlanStatus.managed("Startup AI Plus", ends: end, terms: .pendingUpgrade(.pro))
        XCTAssertEqual(status.name, "Startup AI Plus")
        XCTAssertEqual(status.tier, .plus)
        XCTAssertEqual(status.resumeTier, .pro)
        XCTAssertTrue(status.permits(.billing, now: now))
        XCTAssertFalse(status.permits(.credits, now: now))
        for tier in StartupBotPlanTier.allCases {
            XCTAssertEqual(status.permits(.plan(tier), now: now), tier == .pro)
        }
        XCTAssertFalse(status.permits(.plan(.pro), now: end))
        let confirmed = AIPlanStatus.managed("Startup AI Pro", ends: end, autoRenew: true)
        XCTAssertNil(confirmed.resumeTier)
        XCTAssertEqual(confirmed.tier, .pro)
    }

    func testOnlyVerifiedActiveAutoRenewalOffersLowerPlans() {
        let now = Date()
        let end = now.addingTimeInterval(60)
        let renewing = AIPlanStatus.managed("Startup AI Plus", ends: end, autoRenew: true)
        let single = AIPlanStatus.managed("Startup AI Plus", ends: end, autoRenew: false)
        XCTAssertTrue(renewing.permits(.plan(.starter), now: now))
        XCTAssertTrue(renewing.isLower(.plan(.starter)))
        XCTAssertTrue(renewing.permits(.plan(.plus), now: now))
        XCTAssertFalse(renewing.permits(.plan(.plus), now: end))
        XCTAssertFalse(single.permits(.plan(.plus), now: now))
        XCTAssertFalse(renewing.permits(.plan(.starter), now: end))
        XCTAssertFalse(single.permits(.plan(.starter), now: now))
        XCTAssertTrue(single.permits(.plan(.pro), now: now))
        XCTAssertFalse(AIPlanStatus.available("Plus").permits(.plan(.starter)))
    }

    #if DEBUG && targetEnvironment(simulator)
    @MainActor
    func testReplacingSessionDuringIssuerCheckCannotDispatchBilling() async throws {
        AccountWorkspaceFixture.reset()
        let origin = "https://account-workspace-fixture.example.invalid"
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [AccountWorkspaceFixture.self]
        let transport = URLSession(configuration: config)
        var connection = try XCTUnwrap(Connection.parse(origin))
        let connectionID = UUID().uuidString
        connection.id = connectionID
        connection.serverEnvironmentId = "startupbot-mobile:" + origin
        let client = CompanionClient(connection: connection, token: "sb_mobile_fixture_synthetic", session: transport)
        let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture_synthetic")
        addTeardownBlock {
            await session.disconnectFixtureAndWait()
            transport.invalidateAndCancel()
            AccountSharingPreference.forget(connectionID)
            AccountWorkspaceFixture.reset()
        }
        let scope = try XCTUnwrap(session.accountWorkspaceScope)
        AccountWorkspaceFixture.delayIdentityCheck()
        let result = Task { try await session.billingHandoff(.plan(.plus), locale: .current, scope: scope) }
        for _ in 0..<100 where !AccountWorkspaceFixture.identityPending() {
            try await Task.sleep(for: .milliseconds(20))
        }
        guard AccountWorkspaceFixture.identityPending() else {
            result.cancel()
            return XCTFail("Expected issuer validation")
        }
        session.replaceFixtureClient(client, restartRuntime: false)
        XCTAssertTrue(AccountWorkspaceFixture.releaseIdentityCheck())
        do { _ = try await result.value; XCTFail("A superseded session produced a handoff") }
        catch is CancellationError {}
        XCTAssertFalse(AccountWorkspaceFixture.captures().contains { $0.path == "/api/mobile-plan/handoff" })
    }
    #endif

    func testUSLocaleDoesNotOverrideUnknownOrChangedStorefront() async throws {
        let link = try XCTUnwrap(AIPlanLink("https://ai-plans.startupbot.ai"))
        let storefronts: [String?] = ["USA", "VNM", "CAN", nil, "US", "usa", ""]
        var sequence = storefronts.makeIterator()
        for code in storefronts {
            let eligible = await link.eligible { sequence.next() ?? nil }
            XCTAssertEqual(eligible, code == "USA")
        }
    }

    func testCancelledCheckCannotProduceALink() async throws {
        let link = try XCTUnwrap(AIPlanLink("https://ai-plans.startupbot.ai"))
        let result = await Task {
            await link.eligible {
                withUnsafeCurrentTask { $0?.cancel() }
                return "USA"
            }
        }.value
        XCTAssertFalse(result)
    }

    func testPlanPickerAndBillingActionsAreLocalized() throws {
        for language in AppLanguage.companyChoices where language != .english {
            let path = try XCTUnwrap(Bundle.main.path(forResource: language.rawValue, ofType: "lproj"))
            let bundle = try XCTUnwrap(Bundle(path: path))
            for key in ["Plan & billing", "Current plan", "No active plan", "Monthly plans (USD)",
                        "View invoices", "Buy Startup AI Credit", "Choose", "Upgrade", "Manage"] {
                let value = bundle.localizedString(forKey: key, value: nil, table: "StartupBotMobile")
                XCTAssertNotEqual(value, key, language.rawValue)
                XCTAssertFalse(value.isEmpty, language.rawValue)
            }
        }
    }
}
