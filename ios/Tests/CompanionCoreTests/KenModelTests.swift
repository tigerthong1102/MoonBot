import Foundation
import XCTest
@testable import CompanionCore

final class KenModelTests: XCTestCase {
    func testSelectionStaysWithinTheCurrentOfferAndRequiresANewDecisionForRetries() throws {
        func offer(_ decision: String, retry: Bool = false) throws -> CompanyRecord.KenOffer {
            let raw = """
            {"period":"p","models":["think","write","premium"],"limit":10000,
             "available":180000,"windows":[],"modelLimits":{"think":9000,"write":500,"premium":120000},
             "recommended":{"decision":"\(decision)","draft":"write"},"retryOf":\(retry ? "\"prior\"" : "null")}
            """
            return try JSONDecoder().decode(CompanyRecord.KenOffer.self, from: Data(raw.utf8))
        }
        let quote = try offer("think")
        XCTAssertEqual(quote.automaticModel(question: nil, sharing: false), "think")
        XCTAssertEqual(quote.automaticModel(question: "Rút gọn lời chào", sharing: false), "write")
        XCTAssertEqual(quote.automaticModel(question: "Rewrite the intro", sharing: true), "think")
        XCTAssertEqual(quote.automaticModel(question: "Rewrite the 20% offer", sharing: false), "think")
        XCTAssertNil(try offer("other").automaticModel(question: nil, sharing: false))
        XCTAssertEqual(try offer("premium").automaticModel(question: nil, sharing: false), "premium")
        XCTAssertNil(try offer("think", retry: true).automaticModel(question: nil, sharing: false))
        XCTAssertEqual(quote.ceiling(for: "premium"), 120000)
    }
}
