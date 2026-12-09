import XCTest
@testable import StartupBot

final class ReminderEditDraftTests: XCTestCase {
    func testSwipeAfterFailedSaveRetainsLatestFieldsUntilExplicitDiscard() {
        var drafts = ReminderEditDrafts()
        let key = ReminderEditDrafts.Key(account: "alice", id: "one")
        let original = ReminderEditDrafts.Value(title: "Original", time: "09:00", zone: "UTC")
        drafts.open(key, original: original)
        drafts.current.title = "First attempt"
        drafts.close(discard: false)
        drafts.open(key, original: original)
        XCTAssertEqual(drafts.current.title, "First attempt")
        let latest = ReminderEditDrafts.Value(title: "Revised", time: "18:30", zone: "Asia/Tokyo")
        drafts.current = latest
        drafts.close(discard: false)
        drafts.open(key, original: original)
        XCTAssertEqual(drafts.current, latest)
        drafts.close(discard: true)
        drafts.open(key, original: original)
        XCTAssertEqual(drafts.current, original)
    }

    func testChangingAccountOrRemovingTheScheduleClearsPrivateDrafts() {
        var drafts = ReminderEditDrafts()
        let key = ReminderEditDrafts.Key(account: "alice", id: "one")
        let value = ReminderEditDrafts.Value(title: "Private", time: "09:00", zone: "UTC")
        drafts.open(key, original: value)
        drafts.close(discard: false)
        drafts.open(key, original: value)
        drafts.retain(account: "bob", ids: ["one"])
        XCTAssertTrue(drafts.saved.isEmpty)
        XCTAssertNil(drafts.key)
        XCTAssertTrue(drafts.current.title.isEmpty)
        drafts.open(key, original: value)
        drafts.retain(account: "alice", ids: [])
        XCTAssertNil(drafts.key)
    }
}
