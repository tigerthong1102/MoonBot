import XCTest
import Speech
import UIKit
import CompanionCore
@testable import StartupBot

final class SpeechDictationTests: XCTestCase {
    func testReleaseLanguagesResolveOnlyToMatchingDeviceRecognizers() {
        let supported = SFSpeechRecognizer.supportedLocales()
        for language in AppLanguage.companyChoices {
            let locales = Dictation.speechLocales(device: nil, app: language.displayLocale(), supported: supported)
            for locale in locales {
                XCTAssertEqual(locale.language.languageCode, language.displayLocale().language.languageCode)
                XCTAssertEqual(locale.language.script, language.displayLocale().language.script)
            }
            let match = locales.first.flatMap { SFSpeechRecognizer(locale: $0) }
            print("QA-SPEECH-ROUTE", language.rawValue, match?.locale.identifier ?? "unsupported", match?.isAvailable == true, match?.supportsOnDeviceRecognition == true)
        }
        print("QA-SPEECH-AUTH", SFSpeechRecognizer.authorizationStatus().rawValue)
    }

    @MainActor
    func testPaidPermissionWaitsForForegroundButStopsOnBackgroundOrCancellation() async {
        var phases: [UIApplication.State] = [.inactive, .inactive, .active]
        let resumed = await SpeechDictation.permissionReturnedToForeground(state: { phases.removeFirst() }, pause: {})
        XCTAssertTrue(resumed)
        let background = await SpeechDictation.permissionReturnedToForeground(state: { .background }, pause: { XCTFail() })
        XCTAssertFalse(background)
        let cancelled = await SpeechDictation.permissionReturnedToForeground(state: { .inactive }, pause: { throw CancellationError() })
        XCTAssertFalse(cancelled)
        let timedOut = await SpeechDictation.permissionReturnedToForeground(state: { .inactive }, pause: {})
        XCTAssertFalse(timedOut)
    }

    @MainActor
    func testCoveringDirectHomeCancelsPendingMicrophoneStart() async {
        let recorder = SpeechDictation()
        recorder.toggle(capturing: "private draft")
        XCTAssertTrue(recorder.isStarting)
        recorder.stop()
        await Task.yield()
        XCTAssertFalse(recorder.isStarting)
        XCTAssertFalse(recorder.isListening)
        XCTAssertEqual(recorder.base, "private draft")
        XCTAssertTrue(recorder.transcript.isEmpty)
    }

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
