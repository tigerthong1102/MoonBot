import XCTest
@testable import StartupBot

final class MobilePDFDestinationTests: XCTestCase {
    @MainActor func testPreparedPageCanOnlyBeAddedToItsOriginalPresentationAndAccount() {
        let revision = UUID()
        let target = ChatView.TextImportTarget(connectionID: "alice", revision: revision, threadID: "thread")
        XCTAssertTrue(target.matches(presentation: target.id, connection: "alice", revision: revision, thread: "thread"))
        XCTAssertFalse(target.matches(presentation: target.id, connection: "bob", revision: revision, thread: "thread"))
        XCTAssertFalse(target.matches(presentation: target.id, connection: "alice", revision: UUID(), thread: "thread"))
        XCTAssertFalse(target.matches(presentation: target.id, connection: "alice", revision: revision, thread: "other"))
        XCTAssertFalse(target.matches(presentation: nil, connection: "alice", revision: revision, thread: "thread"))
        XCTAssertFalse(target.matches(presentation: UUID(), connection: "alice", revision: revision, thread: "thread"))
    }
}
