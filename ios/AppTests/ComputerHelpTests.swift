import XCTest
import CompanionCore
@testable import StartupBot

final class ComputerHelpTests: XCTestCase {
    func testOnlyComputerNoticesOfferTheFixedLink() throws {
        let fixture = #"{"id":"q-answer","parentId":"q","role":"bot","kind":"text","at":1,"text":"This task needs a computer."}"#
        var message = try JSONDecoder().decode(Message.self, from: Data(fixture.utf8))
        XCTAssertTrue(message.needsComputerHelp)
        message.computerNeeded = false
        XCTAssertFalse(message.needsComputerHelp)
        message.text = "Other locale"
        message.computerNeeded = true
        XCTAssertTrue(message.needsComputerHelp)
        message.role = .user
        XCTAssertFalse(message.needsComputerHelp)
    }

    @MainActor
    func testOnlyTheOfficialDownloadAddressIsShared() {
        XCTAssertEqual(ComputerHelp.download.absoluteString, "https://startupbot.ai/en/download/")
    }
}
