import XCTest
@testable import StartupBot

final class InboxDeliveryTests: XCTestCase {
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
