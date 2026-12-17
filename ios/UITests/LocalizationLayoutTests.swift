// Modified for StartupBot; original copyright and license retained.
import XCTest

#if MOBILE_CHAT_FIXTURE
final class LocalizationLayoutTests: XCTestCase {
    @MainActor
    func testWelcomeAndEmailAtLargeType() throws {
        let samples = [
            ("en", "Build Your AI Team", "Chat without a computer"),
            ("de", "Stell dein KI-Team zusammen", "Ohne Computer chatten"),
            ("es", "Crea tu equipo de IA", "Chatear sin ordenador"),
            ("fr", "Créez votre équipe d’IA", "Discuter sans ordinateur"),
            ("hi", "अपनी AI टीम बनाएँ", "कंप्यूटर के बिना चैट करें"),
            ("ja", "自分だけのAIチームをつくろう", "パソコンなしでチャット"),
            ("pt-BR", "Crie sua equipe de IA", "Conversar sem computador"),
            ("zh-Hans", "打造你的 AI 团队", "无需电脑即可聊天"),
            ("zh-Hant", "打造你的 AI 團隊", "不用電腦也能聊天"),
            ("uk", "Створіть свою команду ШІ", "Чат без комп’ютера"),
            ("vi", "Xây dựng đội ngũ AI của bạn", "Trò chuyện không cần máy tính"),
            ("tr", "Kendi yapay zekâ ekibini kur", "Bilgisayarsız sohbet et"),
            ("pl", "Zbuduj swój zespół AI", "Czat bez komputera"),
            ("ru", "Создайте свою команду ИИ", "Чат без компьютера"),
            ("it", "Crea il tuo team di IA", "Chatta senza computer"),
            ("ko", "나만의 AI 팀을 만드세요", "컴퓨터 없이 채팅"),
            ("id", "Bangun tim AI Anda", "Mengobrol tanpa komputer"),
            ("th", "สร้างทีม AI ของคุณ", "แชตโดยไม่ใช้คอมพิวเตอร์"),
            ("fa", "تیم هوش مصنوعی خود را بسازید", "گفت‌وگو بدون رایانه"),
        ]
        for (tag, slogan, chat) in samples {
            let app = XCUIApplication()
            app.launchArguments = [
                "-AppleLanguages", "(\(tag))", "-companion.prefs.language", tag,
                "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryXXXL",
                "--startupbot-test-fresh-welcome"
            ]
            app.launch()
            defer { app.terminate() }
            let welcome = app.staticTexts[slogan]
            XCTAssertTrue(welcome.waitForExistence(timeout: 12), tag)
            let screen = app.frame
            XCTAssertFalse(app.buttons[chat].exists, tag)
            XCTAssertFalse(app.buttons["welcome-skip"].exists, tag)
            XCTAssertFalse(app.buttons["direct-chat-open"].exists, tag)
            let connect = app.buttons["welcome-connect"]
            XCTAssertTrue(connect.exists, tag)
            snapshot(app, "\(tag)-welcome")
            let email = app.textFields["mobile-login-email"]
            XCTAssertTrue(email.waitForExistence(timeout: 6), tag)
            XCTAssertFalse(email.label.isEmpty, tag)
            XCTAssertGreaterThanOrEqual(email.frame.minX, screen.minX + 12, tag)
            XCTAssertEqual(email.frame.midX, screen.midX, accuracy: 2, tag)
            let send = app.buttons["mobile-login-send"]
            XCTAssertTrue(send.waitForExistence(timeout: 3), tag)
            XCTAssertFalse(send.isEnabled, tag)
            XCTAssertFalse(send.label.isEmpty, tag)
            XCTAssertGreaterThanOrEqual(send.frame.minX, screen.minX, tag)
            XCTAssertLessThanOrEqual(send.frame.maxX, screen.maxX, tag)
            XCTAssertLessThanOrEqual(welcome.frame.maxY, email.frame.minY, tag)
            XCTAssertLessThanOrEqual(email.frame.maxY, send.frame.minY, tag)
            XCTAssertLessThanOrEqual(send.frame.maxY, connect.frame.minY, tag)
            if !connect.isHittable { app.swipeUp() }
            XCTAssertTrue(connect.isHittable, tag)
            XCTAssertGreaterThanOrEqual(connect.frame.minX, screen.minX, tag)
            XCTAssertLessThanOrEqual(connect.frame.maxX, screen.maxX, tag)
            snapshot(app, "\(tag)-email")
        }
    }

    @MainActor
    private func snapshot(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
#endif
