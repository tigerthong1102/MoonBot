// Modified for StartupBot; original copyright and license retained.
import XCTest
@testable import CompanionCore

final class DictationTests: XCTestCase {
    func testEmptyComposerTakesTheTranscript() {
        XCTAssertEqual(Dictation.draft(base: "", transcript: "hello"), "hello")
    }

    func testEmptyTranscriptLeavesTheBase() {
        XCTAssertEqual(Dictation.draft(base: "please look", transcript: ""), "please look")
        XCTAssertEqual(Dictation.draft(base: "please look", transcript: "   "), "please look")
    }

    func testSpokenTextAppendsAfterTypedText() {
        XCTAssertEqual(Dictation.draft(base: "please", transcript: "look at the logs"), "please look at the logs")
    }

    func testWhitespaceAroundEitherSideIsTrimmed() {
        XCTAssertEqual(Dictation.draft(base: "  please  ", transcript: "  look  "), "please look")
    }

    func testALaterPartialReplacesAnEarlierOne() {
        let base = "please"
        XCTAssertEqual(Dictation.draft(base: base, transcript: "look"), "please look")
        XCTAssertEqual(Dictation.draft(base: base, transcript: "look at the logs"), "please look at the logs")
    }

    func testBothEmptyStaysEmpty() {
        XCTAssertEqual(Dictation.draft(base: "", transcript: ""), "")
        XCTAssertEqual(Dictation.draft(base: "  ", transcript: "\n"), "")
    }


    func testEmptyTranscriptTakesTheNewPartial() {
        XCTAssertEqual(Dictation.updateTranscript("", new: "hello"), "hello")
    }

    func testEmptyPartialLeavesTheTranscript() {
        XCTAssertEqual(Dictation.updateTranscript("hello", new: ""), "hello")
        XCTAssertEqual(Dictation.updateTranscript("hello", new: "   "), "hello")
    }

    func testALongerPartialReplacesTheCurrentOne() {
        XCTAssertEqual(
            Dictation.updateTranscript("first sent", new: "first sentence"),
            "first sentence"
        )
        XCTAssertEqual(
            Dictation.updateTranscript("first sentence", new: "first sentence."),
            "first sentence."
        )
    }

    func testAFreshSegmentIsAppendedAfterThePreviousText() {
        XCTAssertEqual(
            Dictation.updateTranscript("first sentence.", new: "second sentence."),
            "first sentence. second sentence."
        )
    }

    func testAWordLevelRevisionReplacesInPlace() {
        XCTAssertEqual(
            Dictation.updateTranscript("I walked to the store", new: "I walked to a store"),
            "I walked to a store"
        )
    }

    func testABacktrackKeepsTheLongerTranscript() {
        XCTAssertEqual(
            Dictation.updateTranscript("first sentence", new: "first"),
            "first sentence"
        )
    }

    func testASharedFirstWordIsNotEnoughToMergeAcrossSegments() {
        XCTAssertEqual(
            Dictation.updateTranscript("first sentence", new: "first word"),
            "first sentence first word"
        )
    }


    func testPhoneLanguageFirstAndMatchingAppLanguageFallbackForAllReleasedLocales() {
        let cases = ["en":"en-US","de":"de-DE","es":"es-ES","fr":"fr-FR","hi":"hi-IN","ja":"ja-JP","pt-BR":"pt-BR",
                     "zh-Hans":"zh-CN","zh-Hant":"zh-TW","uk":"uk-UA","vi":"vi-VN","tr":"tr-TR","pl":"pl-PL",
                     "ru":"ru-RU","it":"it-IT","ko":"ko-KR","id":"id-ID","th":"th-TH","fa":"fa-IR"]
        let offered = Set(cases.values.map { Locale(identifier: $0) })
        for (app, device) in cases {
            let expected = Locale(identifier: device)
            let match = Dictation.speechLocales(device: device, app: Locale(identifier: "en"), supported: offered)
            XCTAssertEqual(match.first, expected)
            XCTAssertEqual(Dictation.speechLocales(device: "xx-ZZ", app: Locale(identifier: app), supported: offered), [expected])
        }
        let pair = Dictation.speechLocales(device: "ja-JP", app: Locale(identifier: "vi"), supported: offered)
        XCTAssertEqual(pair.map(Dictation.canonicalIdentifier), ["ja_jp", "vi_vn"])
        XCTAssertTrue(Dictation.speechLocales(device: "zh-Hant-TW", app: Locale(identifier: "ja"), supported: [Locale(identifier: "zh-CN")]).isEmpty)
        XCTAssertEqual(Dictation.speechLocales(device: "en-GB", app: Locale(identifier: "ja"),
                supported: offered.union([Locale(identifier: "en-GB")])).first?.region?.identifier, "GB")
    }

    func testOneUtteranceReplacesInterimWordsEvenWhenTheFirstWordOrScriptChanges() {
        XCTAssertEqual(Dictation.revisedTranscript("Hùng sẽ gọi", hypothesis: "Hương sẽ gọi."), "Hương sẽ gọi.")
        XCTAssertEqual(Dictation.revisedTranscript("今日わ", hypothesis: "今日は会議です。"), "今日は会議です。")
        XCTAssertEqual(Dictation.revisedTranscript("hẹn lúc tám giờ", hypothesis: "hẹn lúc tám"), "hẹn lúc tám")
        XCTAssertEqual(Dictation.revisedTranscript("cảm ơn", hypothesis: " "), "cảm ơn")
    }

    func testPreferredLanguageComesFirst() {
        let locales = Dictation.localeCandidates(
            preferredLanguages: ["fr-FR", "de-DE"],
            current: Locale(identifier: "en-US")
        )
        XCTAssertEqual(Dictation.canonicalIdentifier(locales[0]), "fr_fr")
        XCTAssertTrue(locales.map(Dictation.canonicalIdentifier).contains("en_us"))
    }

    func testEnglishIsNotDuplicatedWhenItIsAlreadyPreferred() {
        let locales = Dictation.localeCandidates(
            preferredLanguages: ["en-US"],
            current: Locale(identifier: "en-US")
        )
        let keys = locales.map(Dictation.canonicalIdentifier)
        XCTAssertEqual(keys, ["en_us"])
    }

    func testHyphenAndUnderscoreAreTheSameCandidate() {
        let locales = Dictation.localeCandidates(
            preferredLanguages: ["en-US"],
            current: Locale(identifier: "en_US")
        )
        XCTAssertEqual(locales.map(Dictation.canonicalIdentifier), ["en_us"])
    }

    func testEnglishIsTheLastResortWhenNothingElseIsOffered() {
        let locales = Dictation.localeCandidates(
            preferredLanguages: [],
            current: Locale(identifier: "ja-JP")
        )
        XCTAssertEqual(Dictation.canonicalIdentifier(locales[0]), "ja_jp")
        XCTAssertEqual(locales.last.map(Dictation.canonicalIdentifier), "en_us")
    }

    func testPreferredLanguageProbingIsBounded() {
        let locales = Dictation.localeCandidates(
            preferredLanguages: ["fr-FR", "de-DE", "it-IT", "es-ES", "pt-BR"],
            current: Locale(identifier: "ja-JP")
        )
        let keys = locales.map(Dictation.canonicalIdentifier)
        XCTAssertEqual(Array(keys.prefix(3)), ["fr_fr", "de_de", "it_it"])
        XCTAssertFalse(keys.contains("es_es"))
        XCTAssertFalse(keys.contains("pt_br"))
        XCTAssertEqual(Array(keys.suffix(2)), ["ja_jp", "en_us"])
    }
}
