import Foundation
import XCTest
@testable import CompanionCore

final class CompanyCompetitorTests: XCTestCase {
    func testAppendingMarketDetailsPreservesDraftAndRejectsRepeatedOrOversizeLines() {
        let line = "? Tên | Bến Tre, VN | bằng chứng"
        let brief = "Sỉ cho quán\nVựa Mận giao trước 7h"
        let draft = brief + "\n" + line
        XCTAssertEqual(CompanyAction.appendingMarketLine(line, to: ""), line)
        XCTAssertEqual(CompanyAction.appendingMarketLine(line, to: brief), draft)
        XCTAssertEqual(CompanyAction.appendingMarketLine(line, to: brief + "\n"), draft)
        XCTAssertNil(CompanyAction.appendingMarketLine(line, to: draft + "  \nThêm thông tin"))
        XCTAssertNil(CompanyAction.appendingMarketLine("Two\nlines", to: brief))
        let border = String(repeating: "x", count: 599 - line.utf16.count)
        XCTAssertEqual(CompanyAction.appendingMarketLine(line, to: border)?.utf16.count, 600)
        XCTAssertNil(CompanyAction.appendingMarketLine(line, to: border + "x"))
    }

    private func record(_ revision: Int, _ items: String?, id: String = "company") throws -> CompanyRecord {
        let list = items.map { ",\"competitors\":\($0)" } ?? ""
        return try JSONDecoder().decode(CompanyRecord.self, from: Data("""
        {"id":"\(id)","revision":\(revision),"name":"Studio","paused":false,"revoked":false,
         "stale":false,"available":[],"tasks":[]\(list)}
        """.utf8))
    }

    private let one = #"[{"id":"e","name":"Café","observations":[],"due":true}]"#

    func testServiceAreaRequiresExactRecordAndConfirmation() throws {
        let action = CompanyAction.serviceArea(try record(1, "[]"), area: "  Bến Tre, VN ")
        let body = try action.body(account: "owner")
        XCTAssertEqual(body["action"] as? String, "competitorArea")
        XCTAssertEqual(body["area"] as? String, "Bến Tre, VN")
        XCTAssertThrowsError(try action.verifyMarketChange(record(2, "[]")))
        try action.verifyMarketChange(record(2, #"[],"marketArea":"Bến Tre, VN""#))
        XCTAssertNil(CompanyAction.validArea("A|B"))
        XCTAssertNil(CompanyAction.validArea("A\nB"))
        XCTAssertNil(CompanyAction.validArea(String(repeating: "a", count: 91)))
    }

    func testTrackRequiresSupportAndChecksTheResponse() throws {
        let track = CompanyAction.track(try record(3, "[]"), name: " Café ")
        XCTAssertEqual(try track.body(account: "owner")["name"] as? String, "Café")
        try track.verifyMarketChange(record(4, one))
        XCTAssertThrowsError(try track.verifyMarketChange(record(3, one)))
        XCTAssertThrowsError(try track.verifyMarketChange(record(4, one, id: "different")))
        XCTAssertThrowsError(try track.verifyMarketChange(record(4, nil)))
        XCTAssertThrowsError(try CompanyAction.track(record(3, nil), name: "Test").body(account: "owner"))
        XCTAssertNil(CompanyAction.marketField("a\nb", 80))
        XCTAssertNil(CompanyAction.marketField(String(repeating: "é", count: 81), 80))
    }

    func testSourceRequiredAndRemovalScopedToOneEntry() throws {
        let first = try record(4, one)
        let note = CompanyAction.observe(first, entry: "e", note: "New hours", source: "Board")
        let body = try note.body(account: "owner")
        XCTAssertEqual(body["revision"] as? Int, 4)
        XCTAssertEqual(body["action"] as? String, "competitorNote")
        let saved = try record(5, #"[{"id":"e","name":"Café","observations":[{"note":"New hours","source":"Board","at":123}],"due":false}]"#)
        try note.verifyMarketChange(saved)
        XCTAssertThrowsError(try note.verifyMarketChange(record(5, one)))
        XCTAssertThrowsError(try CompanyAction.observe(first, entry: "e", note: "Price", source: " ").body(account: "owner"))
        XCTAssertThrowsError(try CompanyAction.removeCompetitor(first, entry: "other").body(account: "owner"))
        let remove = CompanyAction.removeCompetitor(saved, entry: "e")
        XCTAssertEqual(try remove.body(account: "owner")["confirm"] as? String, "e")
        try remove.verifyMarketChange(record(6, "[]"))
        XCTAssertThrowsError(try remove.verifyMarketChange(record(6, one)))
    }
}
