// Modified for StartupBot; original copyright and license retained.
import XCTest
import CompanionCore
@testable import StartupBot

final class VietnameseMessageTests: XCTestCase {
    @MainActor
    func testPairingErrorsUseTheLanguageChosenInTheApp() {
        let defaults = UserDefaults.standard
        let previous = defaults.object(forKey: PrefKey.language)
        defer {
            if let previous {
                defaults.set(previous, forKey: PrefKey.language)
            } else {
                defaults.removeObject(forKey: PrefKey.language)
            }
        }
        defaults.set("vi", forKey: PrefKey.language)
        XCTAssertEqual(AppLanguage.message("This computer is offline."), "Máy tính này đang ngoại tuyến.")
        XCTAssertEqual(CommandSkillHUDView.defaultCommands.first { $0.title == "/retry" }?.command, "Hãy thử lại lượt vừa rồi")
        XCTAssertEqual(AppLanguage.message(MobileAuthFailure.unverifiedCode.loginMessage), "Không xác minh được mã. Hãy kiểm tra lại mã hoặc yêu cầu mã mới.")
        defaults.set("pt-BR", forKey: PrefKey.language)
        XCTAssertEqual(AppLanguage.message(MobileAuthFailure.rateLimited.loginMessage), "Houve muitas tentativas de login. Aguarde antes de tentar novamente.")
        defaults.set("en", forKey: PrefKey.language)
        XCTAssertEqual(AppLanguage.message(MobileAuthFailure.unavailable.loginMessage), "The sign-in service is unavailable. Try again later.")
        XCTAssertEqual(AppLanguage.message("This computer is offline."), "This computer is offline.")
    }
}
