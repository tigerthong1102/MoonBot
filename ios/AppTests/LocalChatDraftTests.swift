import XCTest
import CompanionCore
@testable import StartupBot

final class LocalChatDraftTests: XCTestCase {
    func testTemporaryTextNeverOverwritesRecoveryOrMovesAcrossThreadsOrInstances() throws {
        func scope() throws -> CompanionClient.DraftScope {
            let data = try JSONSerialization.data(withJSONObject: [
                "account": "alice", "historyGeneration": 1, "threadInstance": UUID().uuidString
            ])
            return try JSONDecoder().decode(CompanionClient.DraftScope.self, from: data)
        }
        let original = try scope(), replaced = try scope()
        let store = LocalChatDrafts(connection: "same", origin: "https://qa.invalid", session: "alice")
        let other = LocalChatDrafts(connection: "same", origin: "https://qa.invalid", session: "bob")
        let revision = UUID()
        let a = TemporaryChatText.Key(store: store, revision: revision, thread: "a")
        let b = TemporaryChatText.Key(store: store, revision: revision, thread: "b")
        var temporary = TemporaryChatText()
        temporary.edit("offline", key: a, original: original)
        temporary.edit("other", key: b, original: nil)
        XCTAssertNil(temporary.take(key: a, verified: nil, composer: ""))
        XCTAssertNil(temporary.take(key: a, verified: original, composer: "saved"))
        temporary.edit("edited", key: a, original: replaced)
        XCTAssertNil(temporary.take(key: a, verified: replaced, composer: ""))
        XCTAssertEqual(temporary.text(for: a), "edited")
        XCTAssertEqual(temporary.take(key: a, verified: original, composer: ""), "edited")
        XCTAssertNil(temporary.take(key: a, verified: original, composer: ""))
        XCTAssertEqual(temporary.text(for: b), "other")
        XCTAssertNil(temporary.take(key: b, verified: replaced, composer: ""))
        XCTAssertEqual(temporary.text(for: b), "other")
        temporary.edit("old", key: a, original: original)
        temporary.revalidate(a, scope: replaced)
        XCTAssertEqual(temporary.text(for: a), "")
        for next in [TemporaryChatText.Key(store: other, revision: revision, thread: "a"),
                     TemporaryChatText.Key(store: store, revision: UUID(), thread: "a")] {
            temporary.edit("private", key: a, original: original)
            XCTAssertEqual(temporary.text(for: next), "")
            XCTAssertNil(temporary.take(key: next, verified: original, composer: ""))
            temporary.retainSession(of: next)
            XCTAssertEqual(temporary.text(for: a), "")
            XCTAssertEqual(temporary.text(for: b), "")
        }
    }

    func testRestartIsolationExpiryAndPreDispatchRemoval() throws {
        let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        let id = UUID().uuidString
        defer {
            LocalChatDrafts.forget(id, root: root)
            try? FileManager.default.removeItem(at: root)
        }
        func store(_ session: String = "one", origin: String = "https://qa.invalid") -> LocalChatDrafts {
            LocalChatDrafts(connection: id, origin: origin, session: session, root: root)
        }
        let instance = UUID()
        func scope(_ account: String = "alice", generation: Int = 1, thread: UUID? = nil) throws -> CompanionClient.DraftScope {
            let data = try JSONSerialization.data(withJSONObject: [
                "account": account, "historyGeneration": generation, "threadInstance": (thread ?? instance).uuidString
            ])
            return try JSONDecoder().decode(CompanionClient.DraftScope.self, from: data)
        }
        let a = try scope()
        let text = "Nháp 🐈"
        XCTAssertFalse(store().enabled)
        XCTAssertThrowsError(try store().save(text, thread: "a", scope: a))
        try store().setEnabled(true)
        try store().save(text, thread: "a", scope: a)
        XCTAssertEqual(try store().restore("a", scope: a), text)
        XCTAssertNil(try store().restore("b", scope: a))
        XCTAssertNil(try store("two").restore("a", scope: a))
        XCTAssertNil(try store(origin: "https://other.invalid").restore("a", scope: a))
        for other in [try scope("bob"), try scope(generation: 2), try scope(thread: UUID())] {
            try store().save(text, thread: "a", scope: a)
            XCTAssertNil(try store().restore("a", scope: other))
            XCTAssertNil(try store().restore("a", scope: a))
        }
        try store().save(text, thread: "a", scope: a)
        XCTAssertNil(try store().restore("a", scope: a, now: Date().addingTimeInterval(86401)))
        try store().save(text, thread: "a", scope: a)
        try store().clear("a")
        XCTAssertNil(try store().restore("a", scope: a))
        try store().save(text, thread: "a", scope: a)
        XCTAssertThrowsError(try store().save(String(repeating: "x", count: 32769), thread: "a", scope: a))
        XCTAssertNil(try store().restore("a", scope: a))
        try store().save(text, thread: "a", scope: a)
        try store().setEnabled(false)
        try store().setEnabled(true)
        XCTAssertNil(try store().restore("a", scope: a))
        LocalChatDrafts.forget(id, root: root)
        XCTAssertFalse(store().enabled)
    }
}
