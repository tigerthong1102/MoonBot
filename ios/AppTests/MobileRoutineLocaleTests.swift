import Foundation
import XCTest
@testable import StartupBot

final class MobileRoutineLocaleTests: XCTestCase {
    @MainActor
    func testStandaloneRoutineNoticeInEnglishAndVietnamese() {
        let defaults = UserDefaults.standard
        let previous = defaults.object(forKey: PrefKey.language)
        defer { defaults.set(previous, forKey: PrefKey.language) }

        defaults.set("en", forKey: PrefKey.language)
        XCTAssertEqual(
            AppLanguage.message(LocalizedStringResource("AI Routines need a connected workspace", table: "StartupBotMobile")),
            "AI Routines need a connected workspace"
        )
        defaults.set("vi", forKey: PrefKey.language)
        XCTAssertEqual(
            AppLanguage.message(LocalizedStringResource("AI Routines need a connected workspace", table: "StartupBotMobile")),
            "Lịch AI cần kết nối với không gian làm việc"
        )
        XCTAssertEqual(
            AppLanguage.message(LocalizedStringResource("AI routine reminders and results are unavailable in standalone chat.", table: "StartupBotMobile")),
            "Chat độc lập chưa có thông báo nhắc lịch hoặc kết quả từ Lịch AI."
        )
    }
}
