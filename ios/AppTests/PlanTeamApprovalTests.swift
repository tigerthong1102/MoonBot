import Foundation
import XCTest
@testable import StartupBot

final class PlanTeamApprovalTests: XCTestCase {
    func testCostLimitKeepsComparatorCurrencyAndLocalizedAmountTogether() {
        for locale in AppLanguage.allCases.compactMap(\.locale) {
            let tag = locale.identifier
            for micros: Int64 in [1, 180_000, 199_999] {
                let limit = approvalCostLimit(micros, locale: locale)
                let amount = usageAmount(micros, locale: locale)
                XCTAssertFalse(limit.contains(" "), tag)
                XCTAssertEqual(limit.replacingOccurrences(of: "\u{00A0}", with: " "), "\u{2066}≤ \(amount)\u{2069}", tag)
            }
        }
    }
}
