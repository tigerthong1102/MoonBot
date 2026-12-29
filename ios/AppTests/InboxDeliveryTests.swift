import XCTest
@testable import StartupBot

final class InboxDeliveryTests: XCTestCase {
    @MainActor func testSoundRefreshAfterColdStartUsesOnlyTheLastInboxSenderForThatOrigin() throws {
        let suite = "InboxDeliveryTests." + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let origin = try XCTUnwrap(URL(string: "https://inbox.example.test"))
        let other = try XCTUnwrap(URL(string: "https://other.example.test"))
        func coldStart() -> InboxPushSender { InboxPushSender(origin: origin, defaults: defaults) }
        XCTAssertNil(coldStart().resolve())
        XCTAssertNil(coldStart().resolve("bad\nheader"))
        XCTAssertEqual(coldStart().resolve("sender-1"), "sender-1")
        XCTAssertNil(InboxPushSender(origin: other, defaults: defaults).resolve())
        coldStart().received(503, for: "sender-1")
        var request = URLRequest(url: origin.appendingPathComponent("api/push-device"))
        request.setValue(coldStart().resolve(), forHTTPHeaderField: "X-Inbox-Sender")
        defaults.set(false, forKey: "companion.prefs.messageSound")
        InboxDelivery.setMessageSound(on: &request, defaults: defaults)
        XCTAssertEqual(request.value(forHTTPHeaderField: "X-Inbox-Sender"), "sender-1")
        XCTAssertEqual(request.value(forHTTPHeaderField: "X-Inbox-Message-Sound"), "0")
        XCTAssertEqual(coldStart().resolve("sender-2"), "sender-2")
        coldStart().received(401, for: "sender-1")
        XCTAssertEqual(coldStart().resolve(), "sender-2")
        coldStart().received(403, for: "sender-2")
        XCTAssertNil(coldStart().resolve())
    }

    @MainActor func testInboxSoundDefaultsToSilentAndReadsTheLatestDeviceChoice() throws {
        let suite = "InboxDeliveryTests." + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        var request = URLRequest(url: try XCTUnwrap(URL(string: "https://inbox.example.test/api/push-device")))
        let body = Data(#"{"v":1,"platform":"apns"}"#.utf8)
        request.httpBody = body
        for (value, expected) in [(nil as Bool?, "0"), (true, "1"), (false, "0")] {
            if let value { defaults.set(value, forKey: "companion.prefs.messageSound") }
            InboxDelivery.setMessageSound(on: &request, defaults: defaults)
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-Inbox-Message-Sound"), expected)
            XCTAssertEqual(request.httpBody, body)
        }
    }

    @MainActor func testLinksOnlyCarryARoomToTheConfiguredInbox() throws {
        let id = UUID().uuidString.lowercased()
        guard let origin = PersonalInboxView.origin else {
            XCTAssertNil(InboxDestination(room: id))
            return
        }
        for url in ["startupbot://messages/" + id, origin.appendingPathComponent("conversation/" + id).absoluteString + "?lang=en"] {
            let target = try XCTUnwrap(InboxDestination(link: XCTUnwrap(URL(string: url))))
            XCTAssertEqual(target.url.host, origin.host)
            XCTAssertEqual(target.url.fragment, "room=" + id)
            XCTAssertNil(target.url.query)
        }
        for bad in ["startupbot://messages/bad", "startupbot://messages/" + id + "?accept=1",
                    "https://other.invalid/conversation/" + id, "startupbot://messages/" + id + "#join=bad"] {
            XCTAssertNil(InboxDestination(link: try XCTUnwrap(URL(string: bad))))
        }
        XCTAssertNil(InboxDestination(room: id + "&join=bad"))
    }
}
