// Modified for StartupBot; original copyright and license retained.
import SwiftUI
import XCTest
@testable import StartupBot

final class AppLanguageTests: XCTestCase {
    func testReportLanguageAndBundledResources() throws {
        let cases = [
            "zh-Hans-HK": "zh", "zh-Hant-CN": "zh-tw", "zh-MO": "zh-tw", "zh": "zh",
            "pt-BR": "pt-br", "in-ID": "id", "iw-IL": "he", "tl-PH": "fil", "no-NO": "nb",
            "vi-VN": "vi", "yo-NG": "yo",
        ]
        let english = try XCTUnwrap(ReportText.load(Locale(identifier: "en")))
        for (tag, expected) in cases {
            let locale = Locale(identifier: tag)
            XCTAssertEqual(ReportText.catalogCode(locale), expected, tag)
            let labels = try XCTUnwrap(ReportText.load(locale))
            XCTAssertEqual(Set(labels.desktop.keys), Set(english.desktop.keys), tag)
            XCTAssertNotEqual(labels.desktop, english.desktop, tag)
        }
    }

    func testLocalizedWeekdaysKeepScheduleIndices() {
        let us = RoutineDayPicker.days(Locale(identifier: "en_US"))
        let germany = RoutineDayPicker.days(Locale(identifier: "de_DE"))
        let iran = RoutineDayPicker.days(Locale(identifier: "fa_IR"))
        XCTAssertEqual(us.map(\.id), Array(0...6))
        XCTAssertEqual(germany.map(\.id), [1, 2, 3, 4, 5, 6, 0])
        XCTAssertEqual(germany.first?.name, "Montag")
        XCTAssertEqual(iran.first?.id, 6)
        for language in AppLanguage.companyChoices {
            let days = RoutineDayPicker.days(language.locale!)
            XCTAssertEqual(Set(days.map(\.id)), Set(0...6), language.rawValue)
            XCTAssertTrue(days.allSatisfy { !$0.name.isEmpty && !$0.letter.isEmpty }, language.rawValue)
        }
    }

    func testLanguagePickerAndBundleExposeDesktopPacks() {
        let supported = [
            "en", "de", "es", "fr", "hi", "ja", "pt-BR", "zh-Hans", "zh-Hant",
            "uk", "vi", "tr", "pl", "ru", "it", "ko", "id", "th", "fa",
        ]
        XCTAssertEqual(AppLanguage.allCases.map(\.id), ["system"] + supported)
        XCTAssertEqual(Bundle.main.developmentLocalization, "en")
        XCTAssertTrue(Set(supported).isSubset(of: Set(Bundle.main.localizations)))
        for tag in supported {
            XCTAssertEqual(AppLanguage.resolved(tag).locale?.identifier, tag)
        }
        XCTAssertNil(AppLanguage.resolved("unsupported").locale)
    }

    func testCompanyLanguagesRoundTripAndRespectAppLocale() {
        let choices = AppLanguage.companyChoices
        XCTAssertEqual(choices, AppLanguage.allCases.filter { $0 != .system })
        XCTAssertEqual(Set(choices.map(\.companyCode)).count, choices.count)
        for language in choices {
            XCTAssertEqual(AppLanguage.companyDefault(for: language.locale!), language)
            XCTAssertEqual(AppLanguage.companyDefault(for: Locale(identifier: language.companyCode)), language)
        }
        for (tag, code) in [("zh_HK", "zh-tw"), ("zh-Hant-TW", "zh-tw"), ("zh-Hans-TW", "zh"),
                            ("pt_BR", "pt-br"), ("vi_VN", "vi"), ("ja-JP", "ja"), ("xx", "en")] {
            XCTAssertEqual(AppLanguage.companyDefault(for: Locale(identifier: tag)).companyCode, code)
        }
    }

    func testRegionChoosesAvailablePackAndReevaluatesAfterUpgrade() {
        let expected = ["US":"en", "VN":"vi", "JP":"ja", "KR":"ko", "TW":"zh-Hant", "HK":"zh-Hant",
                        "CN":"zh-Hans", "ID":"id", "TH":"th", "IN":"hi", "DE":"de", "FR":"fr", "ES":"es",
                        "BR":"pt-BR", "PT":"pt-BR", "IT":"it", "PL":"pl", "RU":"ru", "TR":"tr", "UA":"uk",
                        "IR":"fa", "MX":"es", "NL":"en"]
        for (region, tag) in expected {
            XCTAssertEqual(AppLanguage.system.displayLocale(region: region).identifier, tag, region)
        }
        XCTAssertEqual(AppLanguage.english.displayLocale(region: "VN").identifier, "en")
        XCTAssertEqual(AppLanguage.vietnamese.displayLocale(region: "JP").identifier, "vi")
        XCTAssertEqual(AppLanguage.system.displayLocale(region: nil).identifier, "en")
        XCTAssertEqual(AppLanguage.automaticTag(region: "NL", supported: ["en", "nl"]), "nl")
        XCTAssertEqual(AppLanguage.automaticTag(region: "PT", supported: ["pt-BR", "pt-PT"]), "pt-PT")
    }

    func testLanguageOverrideCanChangeWritingDirection() {
        XCTAssertEqual(AppLanguage.persian.layoutDirection(preferredLanguage: "en"), .rightToLeft)
        XCTAssertEqual(AppLanguage.english.layoutDirection(preferredLanguage: "fa"), .leftToRight)
        for tag in ["fa", "fa-IR", "fa_IR", "ar-EG", "ur-PK", "he-IL", "ps-AF"] {
            XCTAssertEqual(AppLanguage.system.layoutDirection(preferredLanguage: tag), .rightToLeft, tag)
        }
        XCTAssertEqual(AppLanguage.system.layoutDirection(preferredLanguage: nil), .leftToRight)
    }

    @MainActor
    func testDestructiveDialogAndPairingRetryPreserveDynamicTextInEveryLanguage() {
        let defaults = UserDefaults.standard
        let previous = defaults.object(forKey: PrefKey.language)
        defer { defaults.set(previous, forKey: PrefKey.language) }
        let title = "Release 100% (42)"
        let reason = "E-100"
        for language in AppLanguage.companyChoices {
            defaults.set(language.rawValue, forKey: PrefKey.language)
            let deletion = AppLanguage.message("Delete “\(title)” and its conversation? This cannot be undone.")
            let retry = AppLanguage.message("\(reason) Start pairing again on your computer, then scan the new QR code.")
            let header = AppLanguage.message("Switch thread: \(title)")
            let count = 3
            let expanded = AppLanguage.message("Expanded, \(count) threads")
            let collapsed = AppLanguage.message("Collapsed, \(count) threads")
            XCTAssertEqual(header.components(separatedBy: title).count, 2, language.rawValue)
            XCTAssertNotEqual(expanded, collapsed, language.rawValue)
            XCTAssertTrue(expanded.contains(where: \.isNumber), language.rawValue)
            XCTAssertEqual(deletion.components(separatedBy: title).count, 2, language.rawValue)
            XCTAssertEqual(retry.components(separatedBy: reason).count, 2, language.rawValue)
            if language != .english {
                XCTAssertFalse(deletion.contains("This cannot be undone."), language.rawValue)
                XCTAssertFalse(retry.contains("Start pairing again on your computer"), language.rawValue)
                XCTAssertNotEqual(AppLanguage.message("Untitled thread"), "Untitled thread", language.rawValue)
            }
        }
    }

    @MainActor
    func testWelcomeAndSignInUseAppLanguageIndependentlyOfSystem() {
        let defaults = UserDefaults.standard
        let previous = defaults.object(forKey: PrefKey.language)
        defer { defaults.set(previous, forKey: PrefKey.language) }
        for language in AppLanguage.allCases where language != .system && language != .english {
            defaults.set(language.rawValue, forKey: PrefKey.language)
            let welcome = AppLanguage.message("Build Your AI Team")
            XCTAssertFalse(welcome.isEmpty, language.rawValue)
            XCTAssertNotEqual(welcome, "Build Your AI Team", language.rawValue)
            XCTAssertNotEqual(
                AppLanguage.message(LocalizedStringResource("Send email code", table: "StartupBotMobile")),
                "Send email code", language.rawValue
            )
        }
    }
}
