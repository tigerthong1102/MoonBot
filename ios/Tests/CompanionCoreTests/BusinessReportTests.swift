import Foundation
import XCTest
@testable import CompanionCore

final class BusinessReportTests: XCTestCase {
    func testReportDestinationExcludesClosedArchivedAndInternalChats() throws {
        let json = """
        [
            {"threadId":"open","title":"Open","createdAt":1},
            {"threadId":"closed","title":"Closed","createdAt":1,"closedBy":{"name":"Ken","at":5}},
            {"threadId":"room","title":"Room","createdAt":1,"closedAt":5},
            {"threadId":"archive","title":"Archive","createdAt":1,"archivedAt":0},
            {"threadId":"run","title":"Run","createdAt":1,"routineRunId":"execution"}
        ]
        """
        let tasks = try JSONDecoder().decode([BotTask].self, from: Data(json.utf8))
        XCTAssertEqual(tasks.filter(\.canReceiveBusinessReport).map(\.threadId), ["open"])
    }

    func testPayloadAlwaysPausedAndReadOnly() throws {
        func draft(source: String = "Gmail", days: Int = 7, thread: String? = nil) -> BusinessReportDraft {
            BusinessReportDraft(offer: .init(key: "business-offer:test", source: source, template: "invoices"),
                botID: "bot", name: "Invoices", prompt: "Review", days: days, hour: 8, minute: 5,
                week: "1-5", zone: "Asia/Ho_Chi_Minh", thread: thread)
        }
        let payload = try draft().body()
        XCTAssertTrue(JSONSerialization.isValidJSONObject(payload))
        XCTAssertEqual(payload["enabled"] as? Bool, false)
        XCTAssertEqual(payload["access"] as? String, "read-gmail")
        XCTAssertEqual(payload["fromBusinessOffer"] as? Bool, true)
        XCTAssertTrue(payload["resultsThreadId"] is NSNull)
        XCTAssertEqual((payload["schedule"] as? [String: String])?["expression"], "5 8 * * 1-5")
        XCTAssertEqual(try draft(source: "Outlook", thread: "here").body()["resultsThreadId"] as? String, "here")
        XCTAssertThrowsError(try draft(source: "Google Calendar").body())
        XCTAssertThrowsError(try draft(days: 365).body())
    }

    func testOnlyOptionsSurviveEquivalentQuestionSnapshots() throws {
        let input = #"{"version":1,"questions":[{"question":"Which?","options":[{"label":"A"}]},{"question":"Other?"}]}"#
        func decode() throws -> QuestionRequestCardData {
            try JSONDecoder().decode(QuestionRequestCardData.self, from: Data(input.utf8))
        }
        let key = QuestionSelections.Key(revision: UUID(), thread: "t", message: "m", at: 1)
        var cache = QuestionSelections()
        var form = QuestionAnswerForm()
        let request = try decode()
        form.choose("A", at: 0, in: request)
        form.setCustom("Never retain", at: 1, in: request)
        cache.remember(form, key: key, id: "one", request: request)
        let restored = try cache.restored(key: key, id: "one", request: decode())
        XCTAssertEqual(restored.selected[0], ["A"])
        XCTAssertTrue(restored.custom.isEmpty)
        var changed = request
        changed.questions[0].question = "Different?"
        XCTAssertTrue(cache.restored(key: key, id: "one", request: changed).selected.isEmpty)
        XCTAssertTrue(cache.restored(key: key, id: "one", request: request).selected.isEmpty)
        cache.remember(form, key: key, id: "one", request: request)
        XCTAssertTrue(cache.restored(key: key, id: "two", request: request).selected.isEmpty)
    }
}
