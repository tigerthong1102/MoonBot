import CompanionCore
import XCTest
@testable import StartupBot

final class ZaloAttentionTargetTests: XCTestCase {
    private func notice(id: String, thread: String) throws -> ZaloConnection.Attention {
        let json = #"{"id":"\#(id)","thread":"\#(thread)","count":1,"kind":"question"}"#
        return try JSONDecoder().decode(ZaloConnection.Attention.self, from: Data(json.utf8))
    }

    private func owner(binding: String, threads: [String]) throws -> ZaloConnection {
        let accounts = threads.enumerated().map { index, thread in
            ["slot": "shop\(index)", "name": "Bếp", "phase": "active", "thread": thread]
        }
        let data = try JSONSerialization.data(withJSONObject: ["phase": "overview", "binding": binding, "accounts": accounts])
        return try JSONDecoder().decode(ZaloConnection.self, from: data)
    }

    func testPollBetweenTapAndOpeningCannotRedirectTheTappedConversation() throws {
        let revision = UUID()
        var banner = try notice(id: "YC-1", thread: "first")
        let tapped = ZaloAttentionTarget(banner, binding: "same", revision: revision)
        banner = try notice(id: "YC-2", thread: "second")
        let current = try owner(binding: "same", threads: [banner.thread, "first"])
        XCTAssertEqual(tapped.shop(in: current, currentRevision: revision)?.thread, "first")
        XCTAssertEqual(tapped.id, "YC-1")
        XCTAssertNotEqual(tapped, ZaloAttentionTarget(banner, binding: "same", revision: revision))
    }

    func testOpeningRequiresTheOriginalSessionAndOneMatchingShop() throws {
        let revision = UUID()
        let tapped = ZaloAttentionTarget(try notice(id: "YC-1", thread: "first"), binding: "same", revision: revision)
        let original = try owner(binding: "same", threads: ["first"])
        XCTAssertNil(tapped.shop(in: original, currentRevision: UUID()))
        XCTAssertNil(tapped.shop(in: try owner(binding: "new", threads: ["first"]), currentRevision: revision))
        for threads in [["second"], ["first", "first"]] {
            XCTAssertNil(tapped.shop(in: try owner(binding: "same", threads: threads), currentRevision: revision))
        }
    }
}
