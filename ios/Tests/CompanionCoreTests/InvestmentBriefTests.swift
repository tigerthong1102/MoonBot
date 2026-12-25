import Foundation
import XCTest
@testable import CompanionCore

final class InvestmentBriefTests: XCTestCase {
    func testOptInOverrideAndReuse() {
        var brief = InvestmentBrief()
        let label: (String) -> String = { $0 }
        func request() -> String { brief.composed("Portfolio", region: "Việt Nam", label: label) }
        XCTAssertEqual(request(), "Portfolio")
        brief.enabled = true
        XCTAssertEqual(request(), "Portfolio\ntitle\nregion · Việt Nam")
        XCTAssertTrue(InvestmentBrief.previous(request(), label: label).isEmpty)
        brief.answers = ["market": "日本", "goal": "Hưu trí", "assets": "ETF", "style": "Dài hạn", "risk": "≤ 5%"]
        XCTAssertFalse(request().contains("Việt Nam"))
        let saved = InvestmentBrief.previous(request(), label: label)
        XCTAssertEqual(saved, brief.answers)
        brief.answers["market"] = "France"
        XCTAssertTrue(request().contains("France"))
        XCTAssertFalse(request().contains("日本"))
        brief.enabled = false
        XCTAssertEqual(request(), "Portfolio")
        XCTAssertTrue(InvestmentBrief.previous(nil, label: label).isEmpty)
        XCTAssertEqual(InvestmentBrief().answers, [:])
    }

    func testReusesTheOriginalAnswersAfterChangingLanguage() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("shared/localization/ken-investment.json")
        let rows = try JSONDecoder().decode([String: [String: String]].self, from: Data(contentsOf: url))
        let values = Array(rows.values)
        XCTAssertGreaterThanOrEqual(values.count, 69)
        for row in values {
            var brief = InvestmentBrief()
            brief.enabled = true
            brief.answers = ["market": "日本", "assets": "ETF", "goal": "5 năm", "style": "A · B", "risk": "2%"]
            let message = brief.composed("Plan", region: "DE", label: { row[$0]! })
            XCTAssertTrue(CompanyAction.validQuestion(message))
            XCTAssertEqual(InvestmentBrief.previous(message, translations: values, label: { $0 }), brief.answers)
        }
    }

    func testNoRegionAndNoTruncation() {
        var brief = InvestmentBrief()
        brief.enabled = true
        XCTAssertEqual(brief.composed("", region: nil, label: { $0 }), "title")
        brief.answers = ["market": "   ", "risk": "Không vay"]
        let text = brief.composed(String(repeating: "📈", count: 300), region: "France", label: { $0 })
        XCTAssertTrue(text.hasSuffix("region · France\nrisk · Không vay"))
        XCTAssertFalse(CompanyAction.validQuestion(text))
    }
}
