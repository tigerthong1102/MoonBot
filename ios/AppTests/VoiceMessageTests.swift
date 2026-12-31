import AVFoundation
import CompanionCore
import XCTest
@testable import StartupBot

final class VoiceMessageTests: XCTestCase {
    func testRecordingIsPlayableAndCarriesTheSameBoundedPCMAsTheCaption() throws {
        var clip = VoiceClip()
        XCTAssertNil(clip.attachment())
        let prefix = Data([0x01, 0x02, 0xFF, 0x7F])
        clip.append(prefix)
        clip.append(Data(repeating: 0, count: 60 * 32_000))
        clip.append(prefix)
        let audio = try XCTUnwrap(clip.attachment())
        XCTAssertEqual(audio.mime, "audio/wav")
        XCTAssertEqual(audio.kind, .file)
        XCTAssertTrue(audio.name.hasSuffix(".wav"))
        XCTAssertEqual(clip.pcm.count, 60 * 32_000)
        XCTAssertEqual(clip.pcm.prefix(4), prefix)
        XCTAssertEqual(audio.data.dropFirst(44), clip.pcm)
        let player = try AVAudioPlayer(data: audio.data)
        XCTAssertEqual(player.duration, 60, accuracy: 0.01)
        XCTAssertEqual(player.numberOfChannels, 1)
        XCTAssertNoThrow(try AttachmentPolicy.validate([audio]))
        XCTAssertThrowsError(try AttachmentPolicy.validate(Array(repeating: audio, count: 5)))
    }

    func testCaptionAppendsWithoutTrimmingTheOriginalDraft() {
        let draft = "  Giữ nguyên\n"
        XCTAssertEqual(VoiceClip.draft(draft, adding: "  \n"), draft)
        XCTAssertEqual(VoiceClip.draft(draft, adding: " Mở GitHub "), draft + "Mở GitHub")
        XCTAssertEqual(VoiceClip.draft("Gửi", adding: "báo cáo PDF"), "Gửi báo cáo PDF")
        XCTAssertEqual(VoiceClip.draft("", adding: "ChatGPT"), "ChatGPT")
    }

    @MainActor
    func testCaptionRejectsInvalidPCMIncludingTwoExtraBytesInTheLastBase64Group() {
        let caption = InboxVoiceCaption { _, _ in XCTFail("Unexpected decode"); return nil }
        for data in [Data(), Data([1]), Data(repeating: 0, count: 62 * 32_000 + 2)] {
            XCTAssertFalse(caption.start(language: "vi", pcm: data.base64EncodedString()) { _ in XCTFail() })
        }
        XCTAssertFalse(caption.start(language: "", pcm: "AAA=") { _ in XCTFail() })
        XCTAssertFalse(caption.start(language: "vi", pcm: "???") { _ in XCTFail() })
    }

    @MainActor
    func testCancelledCaptionCannotPublishIntoNewRequest() async {
        let samples = Data([0, 1, 2, 3])
        var caption: InboxVoiceCaption!
        let completed = expectation(description: "New result")
        var calls = 0
        caption = InboxVoiceCaption { _, pcm in
            XCTAssertEqual(pcm, samples)
            calls += 1
            if calls == 1 {
                caption.stop()
                XCTAssertTrue(caption.start(language: "vi", samples: samples) { text in
                    XCTAssertEqual(text, "Mở GitHub")
                    completed.fulfill()
                })
                return "stale"
            }
            return "  Mở GitHub  "
        }
        XCTAssertTrue(caption.start(language: "vi", pcm: samples.base64EncodedString()) { _ in XCTFail("Cancelled") })
        XCTAssertFalse(caption.start(language: "vi", samples: samples) { _ in XCTFail("Concurrent") })
        await fulfillment(of: [completed], timeout: 3)
        XCTAssertEqual(calls, 2)
        caption = nil
    }

    @MainActor
    func testDiscardDuringPermissionCannotStartRecording() async {
        let owner = VoiceMessage.Owner(connection: "test", revision: UUID(), conversation: "bot", thread: "thread",
                                       draft: Data(), attachments: [])
        let message = VoiceMessage(owner: owner)
        message.record(readiness: { .cancelled }, permission: { XCTFail(); return false })
        XCTAssertEqual(message.phase, .idle)
        let permission = expectation(description: "Cancelled while requesting")
        message.record(readiness: { .ready }, permission: {
            message.close()
            permission.fulfill()
            return true
        })
        await fulfillment(of: [permission], timeout: 3)
        XCTAssertFalse(message.requestingPermission)
        XCTAssertEqual(message.phase, .closed)
        XCTAssertNil(message.attachment)
        message.finish()
        XCTAssertNil(message.attachment)
    }
}
