import Foundation
import XCTest
@testable import CompanionCore

final class PlanProgressTests: XCTestCase {
    typealias Plan = CompanionClient.PlanUsage

    func testWholePeriodUsageIncludesHoldsAndIgnoresRollingLimits() throws {
        let cases: [(Int64, Int, Plan.Notice?)] = [
            (0, 0, nil), (4999, 49, nil), (5000, 50, .half), (7999, 79, .half),
            (8000, 80, .low), (9499, 94, .low), (9500, 95, .critical),
            (9999, 99, .critical), (10000, 100, .full), (10001, 100, .full)
        ]
        for (amount, percent, notice) in cases {
            let pending = amount / 2
            let plan = Plan(period: "p", name: "Plus", models: ["model"], end: 10, allowance: 10000,
                            used: amount - pending, pending: pending, remaining: max(0, 10000 - amount),
                            active: true, windows: [], spendable: 0)
            XCTAssertTrue(plan.valid)
            XCTAssertEqual(plan.committedPercent, percent)
            XCTAssertEqual(plan.notice, notice)
        }
    }

    func testLastMicroIsNotExhaustion() {
        let plan = Plan(period: "p", name: "Ultra", models: ["model"], end: 10, allowance: .max,
                        used: Int64.max - 1, pending: 0, remaining: 1, active: true, windows: nil, spendable: 1)
        XCTAssertTrue(plan.valid)
        XCTAssertEqual(plan.committedPercent, 99)
        XCTAssertEqual(plan.notice, .critical)
    }
}
