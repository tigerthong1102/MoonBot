import XCTest
@testable import StartupBot

final class SpeechDictationTests: XCTestCase {
    @MainActor
    func testLeavingIdleComposersDoesNotDeactivateSharedAudio() {
        var releases = 0
        let chat = SpeechDictation(deactivateAudio: { releases += 1 })
        let inbox = SpeechDictation(deactivateAudio: { releases += 1 })

        chat.stop()
        inbox.stop()
        chat.stop()

        XCTAssertEqual(releases, 0)
    }
}
