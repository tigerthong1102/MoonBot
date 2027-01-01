import XCTest
import CompanionCore
@testable import StartupBot

final class FriendInvitationTests: XCTestCase {
    func testInvitationHeadingIsOptionalAndCannotChangeTheLink() throws {
        for title in [nil, "Build together"] as [String?] {
            var payload = ["sender": "alex@example.test", "code": "K7N3Q8TX52"]
            payload["title"] = title
            let data = try JSONEncoder().encode(payload)
            let profile = try JSONDecoder().decode(CompanionClient.InvitationProfile.self, from: data)
            XCTAssertEqual(profile.title, title)
            XCTAssertEqual(FriendInvitation.resolve("en")?.link(profile.code), "https://app.startupbot.ai/K7N3Q8TX52")
        }
    }

    func testAllLanguagesShareOnlyThePublicReferralLink() throws {
        XCTAssertEqual(Set(FriendInvitation.all.map(\.id)).count, 69)
        for row in FriendInvitation.all {
            XCTAssertEqual(FriendInvitation.resolve(row.tag)?.id, row.id)
            XCTAssertEqual(row.displayTitle.replacingOccurrences(of: "\u{00a0}", with: " "),
                           row["title"].replacingOccurrences(of: "\u{00a0}", with: " "))
            XCTAssertFalse(row["draftSubject"].isEmpty)
            XCTAssertFalse(row["lookupFailed"].isEmpty)
            XCTAssertNotEqual(row["lookupFailed"], row["failed"])
            XCTAssertFalse(row["dashboard"].isEmpty)
            XCTAssertTrue(row.link(nil).isEmpty)
            let code = "K7N3Q8TX52"
            XCTAssertEqual(row.link(code), "https://app.startupbot.ai/\(code)")
            XCTAssertTrue(row.link(code + "?x").isEmpty)
            XCTAssertFalse(row.link(code).contains("@"))
            XCTAssertFalse(row.link(code).contains("{"))
        }
        let vi = try XCTUnwrap(FriendInvitation.resolve("vi_VN"))
        XCTAssertEqual(vi["copy"], "Sao chép liên kết")
        XCTAssertEqual(vi.displayTitle, "Mời bạn bè sử\u{00a0}dụng StartupBot")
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

    func testEmailFormAdaptsToDynamicTypeAndLocalizedSendWidth() {
        let phone = FriendInviteEmailLayout(width: 314, typeSize: .large, send: "Send")
        XCTAssertFalse(phone.stacked)
        XCTAssertEqual(phone.placeholder, "alex@example.com")
        let large = FriendInviteEmailLayout(width: 314, typeSize: .xxxLarge, send: "Versturen")
        XCTAssertTrue(large.stacked)
        XCTAssertEqual(large.placeholder, phone.placeholder)
        XCTAssertFalse(FriendInviteEmailLayout(width: 440, typeSize: .xxxLarge, send: "Gửi").stacked)
        XCTAssertTrue(FriendInviteEmailLayout(width: 264, typeSize: .large, send: "Отправить").stacked)
        let narrow = FriendInviteEmailLayout(width: 264, typeSize: .accessibility5, send: "Gửi")
        XCTAssertTrue(narrow.stacked)
        XCTAssertEqual(narrow.placeholder, "a@x.test")
    }

    func testOnlyOneRecipient() {
        XCTAssertTrue(FriendInvitation.valid("friend+1@example.test"))
        for bad in ["a@b", "a@example.test\nbcc:b@example.test", "a@example.test,b@example.test", "a..b@c.test"] {
            XCTAssertFalse(FriendInvitation.valid(bad))
        }
    }
}
