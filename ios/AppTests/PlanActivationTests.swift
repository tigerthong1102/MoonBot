import XCTest
@testable import StartupBot

final class PlanActivationTests: XCTestCase {
    @MainActor func testSetupSuggestionRequiresACompletedCheckForTheCurrentWorkspace() {
        let identity = AccountWorkspaceIdentity(connectionID: "account", clientRevision: UUID(), historyRevision: UUID())
        let scope = AccountWorkspaceScope(identity: identity, liveRevision: UUID())
        let previous = AccountWorkspaceScope(identity: identity, liveRevision: UUID())
        XCTAssertTrue(ManagedPlanCheck.suggestSetup(in: nil, after: nil))
        XCTAssertFalse(ManagedPlanCheck.suggestSetup(in: scope, after: nil))
        XCTAssertFalse(ManagedPlanCheck.suggestSetup(in: scope, after: .init(scope: previous, name: nil)))
        XCTAssertFalse(ManagedPlanCheck.suggestSetup(in: scope, after: .init(scope: scope, name: "Team")))
        XCTAssertTrue(ManagedPlanCheck.suggestSetup(in: scope, after: .init(scope: scope, name: nil)))
    }

    @MainActor func testTinyPositiveBalanceRemainsDistinctFromZero() {
        let locale = Locale(identifier: "en_US")
        XCTAssertEqual(MobilePlusBalance.percentage(0, locale: locale), "0%")
        XCTAssertTrue(MobilePlusBalance.percentage(0.00455, locale: locale).contains("<0.01%"))
        XCTAssertEqual(MobilePlusBalance.percentage(0.01, locale: locale), "0.01%")
    }

    @MainActor func testStopsAsSoonAsTheGrantChanges() async {
        for tier in ["Starter", "Plus", "Pro", "Super", "Max", "Ultra"] {
            var waits: [Duration] = []
            var displayed: String?
            await PlanActivation.observe(while: { true }, read: {
                waits.count == 2 ? tier : nil
            }, needsRetry: { result in
                displayed = result
                return result == nil
            }, sleep: { waits.append($0) })
            XCTAssertEqual(displayed, tier)
            XCTAssertEqual(waits, [.seconds(5), .seconds(15)])
        }
    }

    @MainActor func testConcludesAnInactiveCheckAfterFourRetries() async {
        var waits: [Duration] = []
        var reads = 0
        await PlanActivation.observe(while: { true }, read: { reads += 1 }, needsRetry: { _ in true },
                                     sleep: { waits.append($0) })
        XCTAssertEqual(waits, [.seconds(5), .seconds(15), .seconds(40), .seconds(60)])
        XCTAssertEqual(reads, 5)
    }

    @MainActor func testRejectsAnOldOwnerAndStopsWhenSuspended() async {
        var current = true
        await PlanActivation.observe(while: { current }, read: {
            current = false
            return "Plus"
        }, needsRetry: { _ in XCTFail("Stale account"); return false })
        current = true
        var reads = 0
        await PlanActivation.observe(while: { current }, read: { reads += 1 }, needsRetry: { _ in true },
                                     sleep: { _ in current = false })
        XCTAssertEqual(reads, 1)
    }
}
