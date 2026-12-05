import Foundation
import XCTest
@testable import StartupBot

final class MobileRoutineLocaleTests: XCTestCase {
    func testAccountUsagePreservesSignedMicros() {
        XCTAssertEqual(usageAmount(-1, locale: Locale(identifier: "vi_VN")), "USD -0,000001")
        XCTAssertEqual(usageAmount(1234567, locale: Locale(identifier: "en_US")), "USD 1.234567")
    }

    @MainActor
    func testStandaloneRoutineNoticeInEnglishAndVietnamese() {
        let defaults = UserDefaults.standard
        let previous = defaults.object(forKey: PrefKey.language)
        defer { defaults.set(previous, forKey: PrefKey.language) }

        defaults.set("en", forKey: PrefKey.language)
        XCTAssertEqual(
            AppLanguage.message(LocalizedStringResource("Workspace routines need a connected workspace", table: "StartupBotMobile")),
            "Workspace routines need a connected workspace"
        )
        defaults.set("vi", forKey: PrefKey.language)
        XCTAssertEqual(
            AppLanguage.message(LocalizedStringResource("Pending reservation", table: "StartupBotMobile")),
            "Khoản tạm giữ đang chờ"
        )
        XCTAssertEqual(
            AppLanguage.message(LocalizedStringResource("Workspace routines need a connected workspace", table: "StartupBotMobile")),
            "Lịch của không gian làm việc cần kết nối với không gian đó"
        )
        XCTAssertEqual(
            AppLanguage.message(LocalizedStringResource("View personal AI results in Scheduled AI. Push notifications for these runs are unavailable.", table: "StartupBotMobile")),
            "Xem kết quả AI cá nhân trong AI theo lịch. Hiện chưa có thông báo đẩy cho các lượt chạy này."
        )
    }
}
