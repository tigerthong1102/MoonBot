// Modified for StartupBot; original copyright and license retained.
import XCTest
import CompanionCore
@testable import StartupBot

final class VietnameseMessageTests: XCTestCase {
    @MainActor
    func testStandaloneCommandsHideDesktopActionsAndPreserveThreadSupport() {
        func ids(_ standalone: Bool, _ bot: Bool, _ tasks: Bool) -> [String] {
            CommandSkillHUDView.commands(standalone: standalone, bot: bot, supportsTasks: tasks).map(\.id)
        }
        for bot in [true, false] {
            XCTAssertEqual(ids(true, bot, true), ["tasks"])
            XCTAssertEqual(ids(true, bot, false), [])
            let withoutTasks = CommandSkillHUDView.commands(standalone: true, bot: bot, supportsTasks: false)
            XCTAssertTrue(CommandSkillHUDView.matching(withoutTasks, text: "/").isEmpty)
            let withTasks = CommandSkillHUDView.commands(standalone: true, bot: bot, supportsTasks: true)
            XCTAssertEqual(CommandSkillHUDView.matching(withTasks, text: "/thr").map(\.id), ["tasks"])
            XCTAssertTrue(CommandSkillHUDView.matching(withTasks, text: "/steer").isEmpty)
        }
        XCTAssertEqual(ids(false, true, false), CommandSkillHUDView.defaultCommands.map(\.id))
        XCTAssertEqual(ids(false, false, false), ["diff", "retry", "steer"])
    }

    @MainActor
    func testVariantWarningExplainsPersistentEffectsAndSharingInEachLanguage() {
        let defaults = UserDefaults.standard
        let previous = defaults.object(forKey: PrefKey.language)
        defer { defaults.set(previous, forKey: PrefKey.language) }
        for (language, persistence, sharing) in [
            ("en", "Changing models later does not restore", "can still send content elsewhere"),
            ("vi", "Đổi mô hình sau đó không khôi phục", "vẫn có thể gửi nội dung đến nơi khác"),
            ("pt-BR", "Mudar de modelo depois não restaura", "ainda podem enviar conteúdo a outros destinos")
        ] {
            defaults.set(language, forKey: PrefKey.language)
            XCTAssertTrue(AppLanguage.message(AgentProfileView.variantWarning).contains(persistence))
            XCTAssertTrue(AppLanguage.message(AgentProfileView.variantLimits).contains(sharing))
        }
    }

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
