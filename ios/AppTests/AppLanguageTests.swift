// Modified for StartupBot; original copyright and license retained.
import SwiftUI
import XCTest
@testable import StartupBot

final class AppLanguageTests: XCTestCase {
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

    func testLanguageOverrideCanChangeWritingDirection() {
        XCTAssertEqual(AppLanguage.persian.layoutDirection(preferredLanguage: "en"), .rightToLeft)
        XCTAssertEqual(AppLanguage.english.layoutDirection(preferredLanguage: "fa"), .leftToRight)
        XCTAssertEqual(AppLanguage.system.layoutDirection(preferredLanguage: "fa"), .rightToLeft)
    }

    @MainActor
    func testWelcomeAndSignInUseAppLanguageIndependentlyOfSystem() {
        let defaults = UserDefaults.standard
        let previous = defaults.object(forKey: PrefKey.language)
        defer { defaults.set(previous, forKey: PrefKey.language) }
        for language in AppLanguage.allCases where language != .system && language != .english {
            defaults.set(language.rawValue, forKey: PrefKey.language)
            let welcome = AppLanguage.message("Welcome to StartupBot")
            XCTAssertTrue(welcome.contains("StartupBot"), language.rawValue)
            XCTAssertNotEqual(welcome, "Welcome to StartupBot", language.rawValue)
            XCTAssertNotEqual(
                AppLanguage.message(LocalizedStringResource("Send email code", table: "StartupBotMobile")),
                "Send email code", language.rawValue
            )
        }
    }
}
