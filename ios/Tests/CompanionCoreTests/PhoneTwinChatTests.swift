import XCTest
@testable import CompanionCore

final class PhoneTwinChatTests: XCTestCase {
    func testReplyTracksApprovalAndSourceAcrossRestart() throws {
        var chat = PhoneTwinChat()
        XCTAssertTrue(chat.send("Q: Where?\nA: Here"))
        XCTAssertTrue(chat.send("Where?"))
        let source = chat.entries[0], query = chat.entries[1]
        XCTAssertNil(chat.reply(to: query))
        chat.approve(source.id, enabled: true)
        chat = try JSONDecoder().decode(PhoneTwinChat.self, from: JSONEncoder().encode(chat))
        XCTAssertEqual(chat.reply(to: query), "Here")
        XCTAssertTrue(chat.send("Q: Where?\nA: Elsewhere"))
        XCTAssertNil(chat.reply(to: query))
        chat.remove(chat.entries[2].id)
        chat.approve(source.id, enabled: false)
        XCTAssertNil(chat.reply(to: query))
        chat.approve(source.id, enabled: true)
        chat.remove(source.id)
        XCTAssertNil(chat.reply(to: query))
    }

    func testReplyUsesOnlyTheSelectedQuestionAndDisappearsWithItsSource() {
        var chat = PhoneTwinChat()
        XCTAssertFalse(chat.send("Here", replyingTo: UUID()))
        XCTAssertTrue(chat.send("Where?"))
        let question = chat.entries[0]
        XCTAssertTrue(chat.send("Here", replyingTo: question.id))
        let answer = chat.entries[1]
        XCTAssertFalse(chat.send("Not another question", replyingTo: answer.id))
        XCTAssertTrue(chat.send("Where?"))
        let query = chat.entries[2]
        XCTAssertNil(chat.reply(to: query))
        chat.approve(answer.id, enabled: true)
        XCTAssertEqual(chat.reply(to: query), "Here")
        chat.remove(question.id)
        XCTAssertEqual(chat.entries.map(\.id), [answer.id, query.id])
        XCTAssertNil(chat.lesson(for: answer))
        XCTAssertNil(chat.reply(to: query))
    }

    func testMalformedEntryAndCapacity() {
        var chat = PhoneTwinChat()
        XCTAssertFalse(chat.send(String(repeating: "a", count: 2001)))
        XCTAssertTrue(chat.send("Q: One?\nA: Two\nA: Three"))
        XCTAssertNil(chat.lesson(for: chat.entries[0]))
        for _ in 1..<100 { XCTAssertTrue(chat.send("Hello")) }
        XCTAssertFalse(chat.send("Another"))
    }
}
