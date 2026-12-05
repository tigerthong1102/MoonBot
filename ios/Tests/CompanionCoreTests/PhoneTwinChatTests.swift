import XCTest
@testable import CompanionCore

final class PhoneTwinChatTests: XCTestCase {
    func testSensitiveContentIsRejectedBeforeSavingAndClearsPartialDraft() throws {
        let path = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).path
        defer { try? FileManager.default.removeItem(atPath: path) }
        let chat = try PhoneTwinChat(path: path)
        let samples = [#"{"password":"abc","other":"keep"}"#, "ＡＰＩ＿ＫＥＹ： abcdef", "Mật khẩu là private", "Bear" + "er fixture-12345678",
            "Basic ZGVtbzpwYXNz", "Authorization: Basic YTpi", "OTP ４２１３６９", "4111 1111 1111 1111", "sk-" + "fixture123456", "１２３４５６", "to\u{200B}ken=test"]
        for sample in samples {
            try chat.saveDraft("superseded-local-twin-draft", parent: nil)
            XCTAssertThrowsError(try chat.saveDraft(sample, parent: nil))
            XCTAssertTrue(try chat.draft().body.isEmpty)
            XCTAssertThrowsError(try chat.send(sample))
        }
        XCTAssertTrue(try chat.page().entries.isEmpty)
        let disk = try Data(contentsOf: URL(fileURLWithPath: path))
        XCTAssertNil(disk.range(of: Data("superseded-local-twin-draft".utf8)))
        XCTAssertFalse(FileManager.default.fileExists(atPath: path + "-wal"))
        XCTAssertFalse(FileManager.default.fileExists(atPath: path + "-journal"))
        let q = try chat.send("What is the password?")
        XCTAssertThrowsError(try chat.send("example", replyingTo: q))
        XCTAssertThrowsError(try chat.saveDraft("example", parent: q))
        _ = try chat.send("How do I change a password safely?")
        let reference = "Reference 41111111-1111-4111-8111-111111111111"
        XCTAssertThrowsError(try chat.send(reference + " card 4111 1111 1111 1111"))
        for policy in [reference, "What are the basic rules?", "We teach basic mathematics.", "Your password is case-sensitive.", "The API key is generated in Settings."] {
            try chat.saveDraft(policy, parent: nil)
            _ = try chat.send(policy)
            XCTAssertThrowsError(try chat.send(policy + "\nToken=fixture"))
        }
        _ = try chat.send("4432 1098 7654 3210")
    }

    func testReplyTracksApprovalAmbiguityAndSourceAcrossRestart() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let path = dir.appendingPathComponent("chat.sqlite").path
        var chat = try PhoneTwinChat(path: path)
        let source = try chat.send("Hỏi: Ở đâu?\nĐáp: Hà Nội")
        let query = try chat.send("Ở đâu?")
        func reply() throws -> String? { try chat.page().entries.first { $0.id == query }?.recalled }
        XCTAssertNil(try reply())
        try chat.approve(source, enabled: true)
        chat = try PhoneTwinChat(path: path)
        XCTAssertEqual(try reply(), "Hà Nội")
        let conflict = try chat.send("Q: Ở đâu?\nA: Khác")
        XCTAssertNil(try reply())
        try chat.remove(conflict)
        try chat.approve(source, enabled: false)
        XCTAssertNil(try reply())
        try chat.approve(source, enabled: true)
        try chat.remove(source)
        XCTAssertNil(try reply())
    }

    func testReplyUsesOnlySelectedQuestionAndWithdrawsWithSource() throws {
        let chat = try PhoneTwinChat(path: ":memory:")
        XCTAssertThrowsError(try chat.send("Here", replyingTo: 999))
        let text = "Dòng một\nDòng hai？"
        let question = try chat.send(text)
        let answer = try chat.send("Ở đây", replyingTo: question)
        XCTAssertThrowsError(try chat.send("Not another question", replyingTo: answer))
        _ = try chat.send(text)
        try chat.approve(answer, enabled: true)
        XCTAssertEqual(try chat.page().entries.last?.recalled, "Ở đây")
        try chat.remove(question)
        let page = try chat.page()
        XCTAssertEqual(page.entries.count, 2)
        XCTAssertFalse(page.entries[0].candidate)
        XCTAssertNil(page.entries.last?.recalled)
    }

    func testDraftSurvivesUnlockAndCannotAttachToDeletedQuestion() throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: file) }
        let first = try PhoneTwinChat(path: file.path)
        let id = try first.send("Where?")
        try first.saveDraft("Still typing", parent: id)
        let chat = try PhoneTwinChat(path: file.path)
        XCTAssertEqual(try chat.draft().prompt, "Where?")
        try chat.remove(id)
        let saved = try chat.draft()
        XCTAssertEqual(saved.body, "Still typing")
        XCTAssertNil(saved.prompt)
        XCTAssertThrowsError(try chat.send(saved.body, replyingTo: saved.parent))
        XCTAssertEqual(try chat.draft().body, saved.body)
        try chat.send(saved.body)
        XCTAssertEqual(try chat.draft().body, "")
    }

    func testPagesKeepOldEvidenceAndBoundReads() throws {
        let chat = try PhoneTwinChat(path: ":memory:")
        XCTAssertThrowsError(try chat.send(String(repeating: "a", count: 2001)))
        let source = try chat.send("Q: Project?\nA: One")
        try chat.approve(source, enabled: true)
        for index in 0..<1200 { try chat.send("Message \(index)") }
        try chat.send("Project?")
        var page = try chat.page()
        XCTAssertEqual(page.entries.last?.recalled, "One")
        var ids = Set<Int64>()
        while true {
            XCTAssertLessThanOrEqual(page.entries.count, PhoneTwinChat.pageSize)
            for entry in page.entries { XCTAssertTrue(ids.insert(entry.id).inserted) }
            guard page.hasOlder else { break }
            page = try chat.page(before: page.entries.first!.id)
        }
        XCTAssertEqual(ids.count, 1202)
    }
}
