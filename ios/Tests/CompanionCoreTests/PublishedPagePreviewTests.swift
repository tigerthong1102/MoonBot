import Foundation
import XCTest
@testable import CompanionCore

final class PublishedPagePreviewTests: XCTestCase {
    private struct Vector: Decodable {
        let name: String, value: PublishedPagePreview, state: String, owner: Bool, url: String?
    }

    func testSharedReceiptVectorsAndSafePersistence() throws {
        let fixture = try XCTUnwrap(Bundle.module.url(forResource: "published-page-receipts", withExtension: "json", subdirectory: "Fixtures"))
        let cases = try JSONDecoder().decode([Vector].self, from: Data(contentsOf: fixture))
        XCTAssertGreaterThanOrEqual(cases.count, 20)
        for row in cases {
            XCTAssertEqual(row.value.state.rawValue, row.state, row.name)
            XCTAssertEqual(row.value.ownerOnly, row.owner, row.name)
            XCTAssertEqual(row.value.publicURL?.absoluteString, row.url, row.name)
            let safe = try JSONEncoder().encode(row.value)
            XCTAssertFalse(String(decoding: safe, as: UTF8.self).contains("private-fixture-marker"), row.name)
            XCTAssertEqual(try JSONDecoder().decode(PublishedPagePreview.self, from: safe), row.value, row.name)
        }
    }

    func testTypedReceiptReplacesFallbackButPlainMessagesStillWork() throws {
        let fallback = "/api/published-pages/private-fixture-marker"
        func message(receipt: Any?) throws -> Message {
            var json: [String: Any] = ["id": "m", "kind": "text", "role": "bot", "at": 1, "text": fallback]
            if let receipt { json["publishedPage"] = receipt }
            return try JSONDecoder().decode(Message.self, from: JSONSerialization.data(withJSONObject: json))
        }
        let owner = try message(receipt: ["state": "live", "visibility": "owner", "title": "Private note", "url": fallback])
        XCTAssertEqual(owner.publishedPage?.state, .live)
        XCTAssertNil(owner.publishedPage?.publicURL)
        XCTAssertEqual(owner.selectableText, "Private note")
        XCTAssertEqual(rosterPreview([owner], detail: .reduced), "Private note")
        let addressTitle = try message(receipt: ["state": "live", "visibility": "owner", "title": fallback])
        XCTAssertTrue(addressTitle.selectableText.isEmpty)
        XCTAssertTrue(rosterPreview([addressTitle], detail: .reduced).isEmpty)
        let unknown = try message(receipt: "unrecognized receipt")
        XCTAssertEqual(unknown.publishedPage?.state, .unavailable)
        XCTAssertEqual(unknown.selectableText, "")
        XCTAssertEqual(try message(receipt: nil).selectableText, fallback)
    }
}
