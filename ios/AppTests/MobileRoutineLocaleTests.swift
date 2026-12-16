import CompanionCore
import Foundation
import XCTest
@testable import StartupBot

final class MobileRoutineLocaleTests: XCTestCase {
    @MainActor
    func testConversationStampsTrackInAppLanguageChanges() throws {
        let defaults = UserDefaults.standard
        let previous = defaults.object(forKey: PrefKey.language)
        defer { defaults.set(previous, forKey: PrefKey.language) }
        let past = try XCTUnwrap(Calendar.current.date(byAdding: .day, value: -20, to: Date()))
        for tag in ["vi", "ja", "fr", "fa", "en"] {
            defaults.set(tag, forKey: PrefKey.language)
            let expected = past.formatted(.dateTime.day().month(.abbreviated).locale(Locale(identifier: tag)))
            XCTAssertEqual(RelativeStamp.list(past.timeIntervalSince1970 * 1000), expected, tag)
            XCTAssertTrue(RelativeStamp.separator(past).hasPrefix(expected), tag)
        }
        XCTAssertEqual(RelativeStamp.list(.nan), "")
    }

    @MainActor
    func testScheduleFormattingPreservesPairedWallTimeAndLocalizesDurations() {
        let defaults = UserDefaults.standard
        let previous = defaults.object(forKey: PrefKey.language)
        defer { defaults.set(previous, forKey: PrefKey.language) }
        let schedule = RoutineSchedule.daily(time: "09:05", weekdays: [1, 3, 5])
        let recurring = RoutineSchedule.interval(everyMinutes: 75, anchorAt: Date(timeIntervalSince1970: 1700000000))
        for choice in AppLanguage.companyChoices {
            defaults.set(choice.rawValue, forKey: PrefKey.language)
            let locale = AppLanguage.currentLocale
            let time = RoutineFormatting.clock("09:05", locale: locale)
            XCTAssertTrue(schedule.summary(locale: locale).hasSuffix(time), choice.rawValue)
            XCTAssertEqual(schedule.time, "09:05")
            let duration = RoutineFormatting.duration(75, locale: locale)
            let label = recurring.summary(locale: locale)
            XCTAssertTrue(label.contains(duration), choice.rawValue)
            if choice != .english {
                XCTAssertFalse(label.contains("Starting "), choice.rawValue)
                XCTAssertFalse(label.contains("Every "), choice.rawValue)
            }
        }
        XCTAssertEqual(RoutineFormatting.clock("09:05", locale: Locale(identifier: "vi_VN")), "09:05")
        XCTAssertEqual(RoutineFormatting.clock(nil, locale: .current), "—")
    }

    @MainActor
    func testStandaloneRoutineNoticeInSupportedLanguages() {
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
            AppLanguage.message(LocalizedStringResource("Workspace routines need a connected workspace", table: "StartupBotMobile")),
            "Cần kết nối với không gian làm việc để dùng các tác vụ định kỳ ở đó"
        )
        XCTAssertEqual(
            AppLanguage.message(LocalizedStringResource("View personal AI results in Scheduled AI. Push notifications for these runs are unavailable.", table: "StartupBotMobile")),
            "Xem kết quả AI cá nhân trong AI theo lịch. Hiện chưa có thông báo đẩy cho các lượt chạy này."
        )

        defaults.set("pt-BR", forKey: PrefKey.language)
        XCTAssertEqual(
            AppLanguage.message(LocalizedStringResource("Workspace routines need a connected workspace", table: "StartupBotMobile")),
            "As rotinas do espaço de trabalho precisam de uma conexão com esse espaço"
        )
        XCTAssertEqual(
            AppLanguage.message(LocalizedStringResource("In Settings, connect to StartupBot Desktop or a StartupBot Cloud workspace you can access, then select that connection.", table: "StartupBotMobile")),
            "Em Ajustes, conecte-se ao StartupBot Desktop ou a um espaço de trabalho do StartupBot Cloud ao qual você tenha acesso. Depois, selecione essa conexão."
        )
        XCTAssertEqual(
            AppLanguage.message(LocalizedStringResource("View personal AI results in Scheduled AI. Push notifications for these runs are unavailable.", table: "StartupBotMobile")),
            "Veja os resultados pessoais em IA agendada. As notificações push dessas execuções não estão disponíveis."
        )
    }
}
