import CompanionCore
import Foundation
import XCTest
@testable import StartupBot

final class PlanConversationTests: XCTestCase {
    func testDraftOnlySurvivesRefreshWithinTheSameHistoryAndPeriod() throws {
        func identity(account: String = "a", generation: Int = 1, period: String = "dec", available: Int = 10) throws
            -> ScopedAccountUsage.ConversationID {
            let data = try JSONSerialization.data(withJSONObject: [
                "account": account, "unit": "microUSD", "available": available, "expires": NSNull(),
                "byokTodayUTC": ["settled": 0, "pending": 0],
                "commercial": [
                    "name": "Test", "models": ["test"], "period": period, "end": 100,
                    "allowance": 10, "used": 0, "pending": 0, "remaining": 10, "active": true
                ] as [String: Any]
            ] as [String: Any])
            let usage = try JSONDecoder().decode(CompanionClient.AccountUsage.self, from: data)
            return try XCTUnwrap(ScopedAccountUsage(usage: usage, historyGeneration: generation).conversationID)
        }

        let beforePause = try identity()
        XCTAssertEqual(beforePause, try identity(available: 8))
        XCTAssertNotEqual(beforePause, try identity(generation: 2))
        XCTAssertNotEqual(beforePause, try identity(account: "b"))
        XCTAssertNotEqual(beforePause, try identity(period: "jan"))
    }
}
