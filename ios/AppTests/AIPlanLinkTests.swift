import CompanionCore
import SwiftUI
import UIKit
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

    func testMissingBillingRouteCannotOfferAnyHandoffAndDegradedStatusOnlyAllowsInvoices() {
        let inactive = AIPlanStatus.verified(.inactive)
        let unavailable = AIPlanStatus.verified(.unavailable)
        let degraded = AIPlanStatus.verified(.invoicesOnly)
        XCTAssertEqual(inactive, .available(nil))
        XCTAssertEqual(unavailable, .unavailable)
        XCTAssertNil(degraded.name)
        for target in StartupBotPlanTier.allCases.map(MobileBillingTarget.plan) + [.billing, .credits] {
            XCTAssertFalse(AIPlanStatus.loading.permits(target))
            XCTAssertFalse(unavailable.permits(target))
            XCTAssertEqual(degraded.permits(target), target == .billing)
            XCTAssertEqual(inactive.permits(target), target != .credits)
        }
    }

    func testAnActiveUsageSnapshotAloneOnlyAllowsUpgradesAndInvoices() {
        for tier in StartupBotPlanTier.allCases {
            let target = MobileBillingTarget.plan(tier)
            XCTAssertFalse(AIPlanStatus.available("Legacy").permits(target))
            for current in StartupBotPlanTier.allCases {
                for name in [current.displayName, current.rawValue, "StartupBot " + current.rawValue.capitalized] {
                    XCTAssertEqual(AIPlanStatus.available(name).permits(target), tier.monthlyUSD > current.monthlyUSD)
                }
            }
        }
        XCTAssertTrue(AIPlanStatus.available("Startup AI Ultra").permits(.billing))
        XCTAssertFalse(AIPlanStatus.available("Startup AI Ultra").permits(.credits))
    }

    func testOnlyExplicitPurchasesAndFreshUpgradesCarryCheckoutIntent() {
        let ends = Date(timeIntervalSince1970: 2_000_000_000.123)
        let current = AIPlanStatus.subscription("Startup AI Plus", ends: ends, autoRenew: true)
        XCTAssertEqual(AIPlanStatus.available(nil).checkoutIntent(for: .plan(.pro)), "buy")
        XCTAssertEqual(current.checkoutIntent(for: .plan(.max)), "upgrade:plus:2000000000123")
        XCTAssertNil(current.checkoutIntent(for: .plan(.plus)))
        XCTAssertNil(current.checkoutIntent(for: .plan(.starter)))
        XCTAssertNil(current.checkoutIntent(for: .billing))
        XCTAssertNil(AIPlanStatus.resume(.max).checkoutIntent(for: .plan(.max)))
        XCTAssertNil(AIPlanStatus.available("Plus").checkoutIntent(for: .plan(.max)))
    }

    func testPendingCancellationCannotBeInterpretedAsAPassOrVerifiedRenewal() {
        let now = Date()
        let end = now.addingTimeInterval(60)
        let unknown = AIPlanStatus.subscription("Startup AI Plus", ends: end, autoRenew: nil)
        let cancelled = AIPlanStatus.subscription("Startup AI Plus", ends: end, autoRenew: false)
        XCTAssertEqual(unknown.tier, .plus)
        XCTAssertTrue(unknown.permits(.billing, now: now))
        XCTAssertFalse(unknown.permits(.credits, now: now))
        XCTAssertTrue(cancelled.permits(.billing, now: now))
        XCTAssertTrue(cancelled.permits(.credits, now: now))
        XCTAssertFalse(cancelled.permits(.credits, now: end))
        for tier in StartupBotPlanTier.allCases {
            XCTAssertFalse(unknown.permits(.plan(tier), now: now))
            XCTAssertFalse(cancelled.permits(.plan(tier), now: now))
        }
    }

    func testPendingCancellationOnlyOpensVerifiedNonchargingManagement() {
        let end = Date().addingTimeInterval(120)
        for allowed in [nil, [], [.starter], [.pro], [.pro, .max]] as [[StartupBotPlanTier]?] {
            let status = AIPlanStatus.subscription("Startup AI Pro", ends: end, autoRenew: nil, allowedTiers: allowed)
            XCTAssertTrue(status.permits(.billing))
            XCTAssertFalse(status.permits(.credits))
            XCTAssertFalse(status.permits(.plan(.pro), now: end))
            for language in ["vi", "en", "de"] {
                let locale = Locale(identifier: language)
                let lang = language == "vi" ? "vi" : "en"
                XCTAssertNil(status.serviceURL(for: .billing, locale: locale))
                for tier in StartupBotPlanTier.allCases {
                    let manage = allowed == [.pro] && tier == .pro
                    XCTAssertEqual(status.permits(.plan(tier)), manage)
                    XCTAssertEqual(status.serviceURL(for: .plan(tier), locale: locale)?.absoluteString,
                                   manage ? "https://app.startupbot.ai/billing?lang=\(lang)&view=invoices&entry=service" : nil)
                }
            }
        }
    }

    func testScheduledDowngradeWaitingAndReconfirmationRestrictDifferentProActions() {
        let now = Date()
        let end = now.addingTimeInterval(60)
        let unrestricted = AIPlanStatus.subscription("Startup AI Pro", ends: end, autoRenew: true)
        let restrictions: [[StartupBotPlanTier]] = [[.pro], [], [.starter]]
        for allowed in restrictions {
            let monthly = AIPlanStatus.subscription("Startup AI Pro", ends: end, autoRenew: true, allowedTiers: allowed)
            XCTAssertNotEqual(monthly, unrestricted)
            XCTAssertEqual(monthly.tier, .pro)
            XCTAssertTrue(monthly.permits(.billing, now: now))
            XCTAssertTrue(monthly.permits(.credits, now: now))
            XCTAssertFalse(monthly.permits(.credits, now: end))
            for candidate in StartupBotPlanTier.allCases {
                XCTAssertTrue(unrestricted.permits(.plan(candidate), now: now))
                XCTAssertEqual(monthly.permits(.plan(candidate), now: now), allowed.contains(candidate))
                XCTAssertFalse(monthly.permits(.plan(candidate), now: end))
            }
        }
    }

    func testAllowedTiersCannotOverridePassRenewalOrPendingUpgradeRules() {
        let now = Date()
        let end = now.addingTimeInterval(60)
        for tier in [StartupBotPlanTier.plus, .pro] {
            let pass = AIPlanStatus.pass(tier.displayName, ends: end, allowedTiers: [], pendingUpgrade: nil)
            XCTAssertNil(pass.resumeTier)
            XCTAssertEqual(pass.tier, tier)
            XCTAssertTrue(pass.permits(.billing, now: now))
            XCTAssertFalse(pass.permits(.credits, now: now))
            let downgrade = AIPlanStatus.pass(tier.displayName, ends: end, allowedTiers: [.starter], pendingUpgrade: nil)
            let conflict = AIPlanStatus.pass(tier.displayName, ends: end, allowedTiers: [.max], pendingUpgrade: .ultra)
            XCTAssertNil(conflict.resumeTier)
            let cancelled = AIPlanStatus.subscription(tier.displayName, ends: end, autoRenew: false, allowedTiers: [tier])
            XCTAssertTrue(cancelled.permits(.credits, now: now))
            for candidate in StartupBotPlanTier.allCases {
                for status in [pass, downgrade, conflict, cancelled] {
                    XCTAssertFalse(status.permits(.plan(candidate), now: now))
                }
            }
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
        let status = AIPlanStatus.pass("Startup AI Plus", ends: end, pendingUpgrade: .pro)
        XCTAssertEqual(status.name, "Startup AI Plus")
        XCTAssertEqual(status.tier, .plus)
        XCTAssertEqual(status.resumeTier, .pro)
        XCTAssertTrue(status.permits(.billing, now: now))
        XCTAssertFalse(status.permits(.credits, now: now))
        for tier in StartupBotPlanTier.allCases {
            XCTAssertEqual(status.permits(.plan(tier), now: now), tier == .pro)
        }
        XCTAssertFalse(status.permits(.plan(.pro), now: end))
        let confirmed = AIPlanStatus.subscription("Startup AI Pro", ends: end, autoRenew: true)
        XCTAssertNil(confirmed.resumeTier)
        XCTAssertEqual(confirmed.tier, .pro)
    }

    func testOnlyVerifiedActiveAutoRenewalOffersLowerPlans() {
        let now = Date()
        let end = now.addingTimeInterval(60)
        let renewing = AIPlanStatus.subscription("Startup AI Plus", ends: end, autoRenew: true)
        let single = AIPlanStatus.managed("Startup AI Plus", ends: end, terms: .pass)
        XCTAssertTrue(renewing.permits(.credits, now: now))
        XCTAssertFalse(renewing.permits(.credits, now: end))
        XCTAssertFalse(single.permits(.credits, now: now))
        XCTAssertTrue(single.permits(.billing, now: now))
        XCTAssertTrue(renewing.permits(.plan(.starter), now: now))
        XCTAssertTrue(renewing.isLower(.plan(.starter)))
        XCTAssertTrue(renewing.permits(.plan(.plus), now: now))
        XCTAssertFalse(renewing.permits(.plan(.plus), now: end))
        XCTAssertFalse(single.permits(.plan(.plus), now: now))
        XCTAssertFalse(renewing.permits(.plan(.starter), now: end))
        XCTAssertFalse(single.permits(.plan(.starter), now: now))
        XCTAssertTrue(single.permits(.plan(.pro), now: now))
        XCTAssertFalse(single.permits(.plan(.pro), now: end))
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

    func testSmallBillingTextHasContrastOnBothAppearances() {
        for scheme in [ColorScheme.light, .dark] {
            var environment = EnvironmentValues()
            environment.colorScheme = scheme
            let palette = AIPlanPalette(scheme: scheme)
            func luminance(_ color: Color) -> Double {
                let rgb = color.resolve(in: environment)
                return 0.2126 * Double(rgb.linearRed) + 0.7152 * Double(rgb.linearGreen) + 0.0722 * Double(rgb.linearBlue)
            }
            let traits = UITraitCollection(userInterfaceStyle: scheme == .dark ? .dark : .light)
            let card = Color(uiColor: UIColor.secondarySystemGroupedBackground.resolvedColor(with: traits))
            let list = Color(uiColor: UIColor.systemGroupedBackground.resolvedColor(with: traits))
            for (text, surface) in [(palette.action, palette.capsule), (palette.action, card),
                                    (palette.caption, card), (palette.caption, list)] {
                let a = luminance(text)
                let b = luminance(surface)
                XCTAssertGreaterThanOrEqual((max(a, b) + 0.05) / (min(a, b) + 0.05), 4.5, "\(scheme)")
            }
        }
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
