import Foundation
import XCTest
@testable import CompanionCore

final class PublishedPagePreviewTests: XCTestCase {
    private struct Vector: Decodable {
        let name: String, value: PublishedPagePreview, state: String, owner: Bool, url: String?
    }

    func testExplicitNullCannotExposeFallbackInTextOrAppRows() throws {
        for kind in ["text", "app"] {
            var wire: [String: Any] = ["id": "fixture", "kind": kind, "role": "bot", "at": 1, "text": "ordinary"]
            let plain = try JSONDecoder().decode(Message.self, from: JSONSerialization.data(withJSONObject: wire))
            XCTAssertNil(plain.publishedPage)
            XCTAssertEqual(plain.selectableText, "ordinary")
            wire["text"] = "/api/published-pages/private?omb_page_code=fixture"
            wire["publishedPage"] = NSNull()
            let invalid = try JSONDecoder().decode(Message.self, from: JSONSerialization.data(withJSONObject: wire))
            XCTAssertEqual(invalid.publishedPage?.state, .unavailable)
            XCTAssertEqual(invalid.selectableText, "")
            XCTAssertNil(invalid.publishedPage?.publicURL)
        }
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
        let plain = try message(receipt: nil)
        XCTAssertEqual(plain.selectableText, fallback)
        func hit(_ snippet: String) throws -> SearchHit {
            let json: [String: Any] = ["threadId": "t", "messageId": "m", "at": 1, "kind": "text", "role": "bot", "name": "Fixture",
                "snippet": snippet, "matchStart": 0, "matchLength": 0, "onActivePath": true]
            return try JSONDecoder().decode(SearchHit.self, from: JSONSerialization.data(withJSONObject: json))
        }
        XCTAssertEqual(try hit("clipped marker").displayedPublishedPageSnippet(knownMessage: owner), "Private note")
        XCTAssertEqual(try hit("/api/published-pages/private").displayedPublishedPageSnippet(knownMessage: nil), "")
        XCTAssertEqual(try hit("?omb_page_code=fixture").displayedPublishedPageSnippet(knownMessage: nil), "")
        XCTAssertEqual(try hit("Ordinary snippet").displayedPublishedPageSnippet(knownMessage: nil), "Ordinary snippet")
    }
}
