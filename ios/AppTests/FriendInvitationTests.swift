import XCTest
@testable import StartupBot

final class FriendInvitationTests: XCTestCase {
    func testAllLanguagesShareOnlyThePublicReferralLink() throws {
        XCTAssertEqual(Set(FriendInvitation.all.map(\.id)).count, 69)
        for row in FriendInvitation.all {
            XCTAssertEqual(FriendInvitation.resolve(row.tag)?.id, row.id)
            XCTAssertFalse(row["draftSubject"].isEmpty)
            XCTAssertFalse(row["lookupFailed"].isEmpty)
            XCTAssertNotEqual(row["lookupFailed"], row["failed"])
            XCTAssertFalse(row["dashboard"].isEmpty)
            XCTAssertTrue(row.link(nil).isEmpty)
            let code = "1234567890abcdef01234567"
            XCTAssertEqual(row.link(code), "https://app.startupbot.ai/invite/\(code)/\(row.id)")
            XCTAssertTrue(row.link(code + "?x").isEmpty)
            XCTAssertFalse(row.link(code).contains("@"))
            XCTAssertFalse(row.link(code).contains("{"))
        }
        let vi = try XCTUnwrap(FriendInvitation.resolve("vi_VN"))
        XCTAssertEqual(vi["copy"], "Sao chép liên kết")
        XCTAssertEqual(FriendInvitation.resolve("en")?["copy"], "Copy link")
        XCTAssertEqual(vi["subject"], "Bạn {sender} mời bạn tham gia StartupBot")
        XCTAssertEqual(FriendInvitation.resolve("zh-Hant-TW")?.id, "zh-tw")
        XCTAssertEqual(FriendInvitation.resolve("ps")?.dir, "rtl")
    }

    func testEmailUsesTheInterfaceLanguageUntilOverridden() throws {
        let vi = try XCTUnwrap(FriendInvitation.resolve("vi"))
        XCTAssertEqual(vi["language"], "Ngôn ngữ của người nhận")
        XCTAssertEqual(FriendInvitation.recipient(selection: nil, ui: vi).id, "vi")
        XCTAssertEqual(FriendInvitation.recipient(selection: "en", ui: vi).id, "en")
        XCTAssertEqual(FriendInvitation.recipient(selection: "ko", ui: vi).id, "ko")
    }

    func testOnlyOneRecipient() {
        XCTAssertTrue(FriendInvitation.valid("friend+1@example.test"))
        for bad in ["a@b", "a@example.test\nbcc:b@example.test", "a@example.test,b@example.test", "a..b@c.test"] {
            XCTAssertFalse(FriendInvitation.valid(bad))
        }
    }
}
