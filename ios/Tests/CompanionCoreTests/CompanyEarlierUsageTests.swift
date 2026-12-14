import Foundation
import XCTest
@testable import CompanionCore

final class CompanyEarlierUsageTests: XCTestCase {
    private func record(_ usage: String? = nil) throws -> CompanyRecord {
        let suffix = usage.map { ",\"earlierUsage\":" + $0 } ?? ""
        return try JSONDecoder().decode(CompanyRecord.self, from: Data("""
        {"id":"studio","revision":1,"name":"Studio","paused":false,"revoked":false,
         "stale":false,"available":[],"tasks":[]\(suffix)}
        """.utf8))
    }

    func testEarlierFeesRetainMicroDollarPrecisionAndKnownZero() throws {
        let paid = try record(#"{"modelCalls":2,"providerCostMicros":4}"#)
        let measured = try XCTUnwrap(paid.earlierUsage?.measured)
        XCTAssertEqual(measured.calls, 2)
        XCTAssertEqual(measured.dollars, Decimal(4) / 1_000_000)
        let free = try record(#"{"modelCalls":0,"providerCostMicros":0}"#)
        XCTAssertEqual(free.earlierUsage?.measured?.dollars, 0)
        XCTAssertTrue(paid.tasks.isEmpty)
    }

    func testMissingLegacyOrContradictoryAmountsAreNotReportedAsFree() throws {
        XCTAssertNil(try record().earlierUsage)
        for usage in [
            #"{"modelCalls":1,"providerCostMicros":null}"#,
            #"{"modelCalls":null,"providerCostMicros":0}"#,
            #"{"modelCalls":1,"providerCostMicros":-1}"#,
            #"{"modelCalls":-1,"providerCostMicros":0}"#,
            #"{"modelCalls":0,"providerCostMicros":4}"#
        ] {
            let value = try XCTUnwrap(record(usage).earlierUsage)
            XCTAssertNil(value.measured)
        }
    }
}
