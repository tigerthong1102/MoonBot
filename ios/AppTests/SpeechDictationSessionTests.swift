import XCTest
@testable import StartupBot

final class SpeechDictationSessionTests: XCTestCase {
    @MainActor
    func testStopsReleaseOnlySuccessfulDictationActivation() throws {
        enum Failure: Error { case denied }
        var authorized = false
        var releases = 0
        let dictation = SpeechDictation(activateAudio: {
            if !authorized { throw Failure.denied }
        }, deactivateAudio: { releases += 1 })

        dictation.stop() // Sending a typed message before dictation starts.
        XCTAssertEqual(releases, 0)
        XCTAssertThrowsError(try dictation.activateRecordingSession())
        dictation.stop()
        XCTAssertEqual(releases, 0)

        authorized = true
        try dictation.activateRecordingSession()
        dictation.stop() // Includes startup failure after activation, before capture is listening.
        dictation.stop()
        XCTAssertEqual(releases, 1)
        try dictation.activateRecordingSession()
        dictation.stop()
        XCTAssertEqual(releases, 2)
    }
}
