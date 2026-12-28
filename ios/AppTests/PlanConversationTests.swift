import CompanionCore
import Foundation
import XCTest
@testable import StartupBot

final class PlanConversationTests: XCTestCase {
    private func snapshot(account: String = "a", generation: Int = 1, period: String = "dec", available: Int = 10) throws
        -> ScopedAccountUsage {
        let data = try JSONSerialization.data(withJSONObject: [
            "account": account, "unit": "microUSD", "available": available, "expires": NSNull(),
            "byokTodayUTC": ["settled": 0, "pending": 0],
            "commercial": [
                "name": "Test", "models": ["test"], "period": period, "end": 100,
                "allowance": 10, "used": 0, "pending": 0, "remaining": 10, "active": true
            ] as [String: Any]
        ] as [String: Any])
        let usage = try JSONDecoder().decode(CompanionClient.AccountUsage.self, from: data)
        return ScopedAccountUsage(usage: usage, historyGeneration: generation)
    }

    func testDraftOnlySurvivesRefreshWithinTheSameHistoryAndPeriod() throws {
        let beforePause = try XCTUnwrap(snapshot().conversationID)
        XCTAssertEqual(beforePause, try snapshot(available: 8).conversationID)
        XCTAssertNotEqual(beforePause, try snapshot(generation: 2).conversationID)
        XCTAssertNotEqual(beforePause, try snapshot(account: "b").conversationID)
        XCTAssertNotEqual(beforePause, try snapshot(period: "jan").conversationID)
    }

    @MainActor
    func testDispatchChecksTheHistoryAgainAndRejectsAnApprovalRevokedDuringTheRead() async throws {
        let verification = PlanVerification()
        let original = try snapshot()
        verification.accept(original)
        let approval = try XCTUnwrap(verification.permit)
        let scope = try JSONDecoder().decode(CompanionClient.MobileHistoryScope.self,
                                             from: Data(#"{"account":"a","historyGeneration":1}"#.utf8))
        let generation = try await verification.check(approval) { scope }
        XCTAssertEqual(generation, 1)
        do {
            _ = try await verification.check(approval) {
                verification.invalidate()
                verification.accept(original)
                return scope
            }
            XCTFail("A recovered poll must not restore a previous approval")
        } catch is CancellationError {}
        let fresh = try XCTUnwrap(verification.permit)
        do {
            _ = try await verification.check(fresh) {
                try JSONDecoder().decode(CompanionClient.MobileHistoryScope.self,
                                         from: Data(#"{"account":"a","historyGeneration":2}"#.utf8))
            }
            XCTFail("Erased history must not be submitted")
        } catch is CancellationError {}
        XCTAssertNil(verification.snapshot)
        XCTAssertNil(verification.permit)
    }

    @MainActor
    func testFailedPollRevokesAutomaticStepsEvenAfterTheSamePlanRecovers() async throws {
        let verification = PlanVerification()
        XCTAssertFalse(verification.permits(nil))
        verification.accept(try snapshot())
        let approval = try XCTUnwrap(verification.permit)
        verification.accept(try snapshot(available: 8))
        XCTAssertTrue(verification.permits(approval))
        verification.invalidate()
        XCTAssertNotNil(verification.snapshot)
        XCTAssertFalse(verification.permits(approval))
        verification.accept(try snapshot(available: 7))
        XCTAssertFalse(verification.permits(approval))
        let renewed = try XCTUnwrap(verification.permit)
        XCTAssertTrue(verification.permits(renewed))
        verification.accept(try snapshot(generation: 2))
        XCTAssertFalse(verification.permits(renewed))
        verification.invalidate(clear: true)
        XCTAssertNil(verification.snapshot)
        XCTAssertNil(verification.permit)
    }
}
