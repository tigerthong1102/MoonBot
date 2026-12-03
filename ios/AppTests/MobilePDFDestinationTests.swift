import XCTest
@testable import StartupBot

final class MobilePDFDestinationTests: XCTestCase {
    @MainActor func testPreparedPageCanOnlyBeAddedToItsOriginalPresentationAndAccount() {
        let target = ChatView.TextImportTarget(connectionID: "alice", threadID: "thread")
        XCTAssertTrue(target.matches(presentation: target.id, connection: "alice", thread: "thread"))
        XCTAssertFalse(target.matches(presentation: target.id, connection: "bob", thread: "thread"))
        XCTAssertFalse(target.matches(presentation: target.id, connection: "alice", thread: "other"))
        XCTAssertFalse(target.matches(presentation: nil, connection: "alice", thread: "thread"))
        XCTAssertFalse(target.matches(presentation: UUID(), connection: "alice", thread: "thread"))
    }
}
