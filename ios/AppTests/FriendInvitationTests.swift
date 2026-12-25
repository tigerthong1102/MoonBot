import XCTest
@testable import StartupBot

final class FriendInvitationTests: XCTestCase {
    func testAllLanguagesShareOnlyThePublicLinkAndShortInvitation() throws {
        XCTAssertEqual(Set(FriendInvitation.all.map(\.id)).count, 69)
        for row in FriendInvitation.all {
            XCTAssertEqual(FriendInvitation.resolve(row.tag)?.id, row.id)
            XCTAssertFalse(row["draftSubject"].isEmpty)
            XCTAssertTrue(row.message.hasSuffix(row.download))
            XCTAssertFalse(row.message.contains("@"))
            XCTAssertFalse(row.message.contains("{"))
        }
        let vi = try XCTUnwrap(FriendInvitation.resolve("vi_VN"))
        XCTAssertEqual(vi.apps.first, "Zalo")
        XCTAssertEqual(vi["subject"], "Bạn {sender} mời bạn tham gia StartupBot")
        XCTAssertEqual(FriendInvitation.resolve("zh-Hant-TW")?.download, "https://startupbot.ai/zh-tw/download/")
        XCTAssertEqual(FriendInvitation.resolve("ps")?.dir, "rtl")
    }

    func testOnlyOneRecipient() {
        XCTAssertTrue(FriendInvitation.valid("friend+1@example.test"))
        for bad in ["a@b", "a@example.test\nbcc:b@example.test", "a@example.test,b@example.test", "a..b@c.test"] {
            XCTAssertFalse(FriendInvitation.valid(bad))
        }
    }
}
