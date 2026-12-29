// Modified for StartupBot.
import XCTest
@testable import CompanionCore

final class NativeFileReviewTests: XCTestCase {
    let source = "prefix\r\nTiếng Việt 🌍\r\nLast"

    func testExactUTF16AnchorAndSharedHashVector() throws {
        let target = try XCTUnwrap(NativeFileReviewTarget(botId: "bot-a", threadId: "thread-a", messageId: "source-a", path: "/workspace/article.md"))
        let snapshot = try XCTUnwrap(NativeFileReviewSnapshot(target: target, data: Data(source.utf8), filename: "article.md", contentType: "text/markdown"))
        let review = try XCTUnwrap(snapshot.stage(start: 8, end: 21, note: "Sửa lại ✓", nonce: "0123456789abcdef"))
        XCTAssertEqual(review.sendId, "nfc1_0123456789abcdef_CvD6FWnKw-XilQV3Xbg7U9fB_q4a-O2g3-F1X9mManI")
        XCTAssertEqual(review.quote, "Tiếng Việt 🌍")
        XCTAssertEqual(review.before, "prefix\r\n")
        XCTAssertEqual(review.after, "\r\nLast")
        XCTAssertEqual(review.startLine, 2)
        XCTAssertEqual(review.endLine, 2)
        XCTAssertNil(snapshot.stage(start: 8, end: 20, note: "split"))
        XCTAssertNil(snapshot.stage(start: 8, end: 21, note: " "))
        XCTAssertNil(NativeFileReviewSnapshot(target: target, data: Data([0xFF, 0xFE]), filename: "article.md", contentType: "text/markdown"))
        XCTAssertNil(NativeFileReviewSnapshot(target: target, data: Data([0xEF, 0xBB, 0xBF]) + Data(source.utf8), filename: "article.md", contentType: "text/markdown"))
        XCTAssertNil(NativeFileReviewSnapshot(target: target, data: Data(source.utf8), filename: "article.pdf", contentType: "text/markdown"))
        let reopened = try XCTUnwrap(snapshot.stage(start: 8, end: 21, note: "Sửa lại ✓", nonce: "1234567890abcdef"))
        XCTAssertEqual(reopened.reusingSendID(review.sendId), review)
        let altered = try XCTUnwrap(snapshot.stage(start: 8, end: 21, note: "Different"))
        XCTAssertNil(altered.reusingSendID(review.sendId))
    }

    func testStrictReceiptRefusesOldOrUnrelatedSuccess() throws {
        let target = try XCTUnwrap(NativeFileReviewTarget(botId: "bot-a", threadId: "thread-a", messageId: "source-a", path: "/workspace/article.md"))
        let snapshot = try XCTUnwrap(NativeFileReviewSnapshot(target: target, data: Data(source.utf8), filename: "article.md", contentType: "text/markdown"))
        let review = try XCTUnwrap(snapshot.stage(start: 8, end: 21, note: "Sửa lại ✓", nonce: "0123456789abcdef"))
        func receipt(_ json: String) -> SendReceipt? { (try? JSONDecoder().decode(NativeFileReviewAck.self, from: Data(json.utf8)))?.receipt(for: review) }
        XCTAssertNil(receipt(#"{"ok":true}"#))
        XCTAssertNil(receipt(#"{"ok":true,"threadId":"other","queued":true,"queueId":"q1"}"#))
        XCTAssertNil(receipt(#"{"ok":true,"threadId":"thread-a","transferred":true,"queueId":"q1"}"#))
        XCTAssertNil(receipt(#"{"ok":true,"threadId":"thread-a","queued":true,"queueId":"../q1"}"#))
        XCTAssertEqual(receipt(#"{"ok":true,"threadId":"thread-a","queued":true,"queueId":"q1"}"#), .queued(queueId: "q1", threadId: "thread-a"))
        let ack = """
        {"ok":true,"threadId":"thread-a","message":{"id":"m1","role":"user","kind":"text","at":1,"text":"","sendId":"\(review.sendId)","pointed":[{"appId":"","label":"Review"}]}}
        """
        XCTAssertEqual(receipt(ack), .sent(threadId: "thread-a", steered: false))
        XCTAssertNil(receipt(ack.replacingOccurrences(of: review.sendId, with: "wrong")))
        XCTAssertNil(receipt(ack.replacingOccurrences(of: "\"appId\":\"\"", with: "\"appId\":\"other\"")))
    }
}
