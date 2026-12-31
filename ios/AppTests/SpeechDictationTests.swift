import XCTest
import Combine
import Speech
import UIKit
import SwiftUI
import CompanionCore
@testable import StartupBot

final class SpeechDictationTests: XCTestCase {
    func testInboxOnlyKeepsAPendingPermissionWhenTheSceneTemporarilyLosesFocus() {
        for pending in [true, false] {
            for phase in [ScenePhase.active, .inactive, .background] {
                XCTAssertEqual(InboxVoiceVisibility.resolve(visible: false, phase: phase, requestingPermission: pending), .covered)
                let expected: InboxVoiceVisibility = phase == .active ? .active :
                    phase == .inactive && pending ? .permission : .covered
                XCTAssertEqual(InboxVoiceVisibility.resolve(visible: true, phase: phase, requestingPermission: pending), expected)
            }
        }
    }

    func testLocalDictationResourcesAreBundledWithLicensesAndVietnameseRoute() throws {
        func resource(_ name: String) throws -> Data {
            let url = try XCTUnwrap(Bundle.main.url(forResource: name, withExtension: nil, subdirectory: "tinyasr"))
            let data = try Data(contentsOf: url, options: .mappedIfSafe)
            XCTAssertFalse(data.isEmpty, name)
            return data
        }
        for file in ["engine.js", "worker.js", "tinyasr.wasm", "vad.bin", "NOTICE.txt", "Apache-2.0.txt", "Silero-MIT.txt"] {
            _ = try resource(file)
        }
        let data = try resource("tinyasr-catalog.json")
        let catalog = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let routes = try XCTUnwrap(catalog["routes"] as? [String: [String: String]])
        XCTAssertEqual(routes["vi"]?["language"], "vi")
        let pack = try XCTUnwrap(routes["vi"]?["model"])
        let models = try XCTUnwrap(catalog["models"] as? [String: [String: Any]])
        XCTAssertNotNil(models[pack])
    }

    @MainActor
    func testTinyLanguageChoiceIsIndependentOfDeviceLocale() {
        XCTAssertGreaterThanOrEqual(TinyDictation.languages.count, 106)
        XCTAssertEqual(TinyDictation.selectedTag(device: "vi-VN", choice: "ca"), "ca")
        XCTAssertEqual(TinyDictation.systemTag("ar-x-gulf"), "ar-AE")
        XCTAssertEqual(TinyDictation.systemTag("ar-x-levant"), "ar-LB")
        XCTAssertEqual(TinyDictation.systemTag("ja-kana"), "ja-JP")
        XCTAssertEqual(TinyDictation.selectedTag(device: "vi-VN", choice: "ckb"), "ckb")
        XCTAssertEqual(TinyDictation.selectedTag(device: "vi-VN", choice: "ar-x-gulf"), "ar-x-gulf")
        XCTAssertEqual(TinyDictation.selectedTag(device: "vi-VN", choice: "invalid"), "vi-VN")
        XCTAssertEqual(TinyDictation.selectedTag(device: "vi-VN", choice: nil), "vi-VN")
    }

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
    func testDeniedMicrophonePublishesFailureBeforeInboxFinishes() async {
        let recorder = SpeechDictation(requestMicrophone: { false })
        let ended = expectation(description: "Inbox received a terminal snapshot")
        var failures: [Bool] = []
        recorder.toggle(capturing: "keep")
        let subscription = recorder.$transcript.combineLatest(recorder.$isStarting, recorder.$isListening, recorder.$error)
            .receive(on: RunLoop.main)
            .sink { _, starting, listening, error in
                guard !starting, !listening else { return }
                failures.append(error != nil)
                ended.fulfill()
            }
        defer { subscription.cancel() }
        await fulfillment(of: [ended], timeout: 5)
        XCTAssertEqual(failures, [true])
        XCTAssertEqual(recorder.base, "keep")
        XCTAssertTrue(recorder.transcript.isEmpty)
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
