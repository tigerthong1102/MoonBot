import Foundation
import XCTest
@testable import StartupBot

final class MobileRoutineLocaleTests: XCTestCase {
    @MainActor
    func testStandaloneRoutineNoticeInSupportedLanguages() {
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

        defaults.set("pt-BR", forKey: PrefKey.language)
        XCTAssertEqual(
            AppLanguage.message(LocalizedStringResource("AI Routines need a connected workspace", table: "StartupBotMobile")),
            "Conecte um espaço de trabalho para usar as rotinas de IA"
        )
        XCTAssertEqual(
            AppLanguage.message(LocalizedStringResource("In Settings, connect to StartupBot Desktop or a StartupBot Cloud workspace you can access, then select that connection.", table: "StartupBotMobile")),
            "Em Ajustes, conecte-se ao StartupBot Desktop ou a um espaço de trabalho do StartupBot Cloud ao qual você tenha acesso. Depois, selecione essa conexão."
        )
        XCTAssertEqual(
            AppLanguage.message(LocalizedStringResource("AI routine reminders and results are unavailable in standalone chat.", table: "StartupBotMobile")),
            "Os lembretes e resultados das rotinas de IA não estão disponíveis no chat independente."
        )
    }
}
