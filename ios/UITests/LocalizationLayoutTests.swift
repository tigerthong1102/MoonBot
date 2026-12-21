// Modified for StartupBot; original copyright and license retained.
import XCTest

#if MOBILE_CHAT_FIXTURE
final class LocalizationLayoutTests: XCTestCase {
    @MainActor
    func testWelcomeAndEmailAtLargeType() async throws {
        let samples = [
            ("en", "Build Your AI Team", "Chat without a computer"),
            ("de", "Stell dein KI-Team zusammen", "Ohne Computer chatten"),
            ("es", "Crea tu equipo de IA", "Chatear sin conectar un equipo"),
            ("fr", "Créez votre équipe d’IA", "Discuter sans ordinateur"),
            ("hi", "अपनी AI टीम बनाएँ", "कंप्यूटर के बिना चैट करें"),
            ("ja", "自分だけのAIチームをつくろう", "パソコンなしでチャット"),
            ("pt-BR", "Crie sua equipe de IA", "Conversar sem computador"),
            ("zh-Hans", "打造你的 AI 团队", "无需电脑即可聊天"),
            ("zh-Hant", "打造你的 AI 團隊", "不用電腦也能聊天"),
            ("uk", "Створіть свою команду ШІ", "Чат без комп’ютера"),
            ("vi", "Xây dựng đội ngũ AI của bạn", "Trò chuyện không cần máy tính"),
            ("tr", "Kendi yapay zekâ ekibinizi kurun", "Bilgisayarsız sohbet et"),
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
                "-startupbot.ga4.optIn", "NO",
                "-AppleLanguages", "(\(tag))", "-companion.prefs.language", tag,
                "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryXXXL",
                "--startupbot-test-fresh-welcome"
            ]
            app.launch()
            defer { app.terminate() }
            let welcome = app.staticTexts[slogan]
            XCTAssertTrue(welcome.waitForExistence(timeout: 12), tag)
            let entry = app.buttons[chat]
            guard entry.waitForExistence(timeout: 5) else {
                XCTFail("Missing standalone action \(tag)")
                continue
            }
            let screen = app.frame
            let intro = app.staticTexts["welcome-account-intro"]
            XCTAssertTrue(intro.exists, tag)
            XCTAssertLessThanOrEqual(intro.frame.maxY, entry.frame.minY - 8, tag)
            XCTAssertGreaterThanOrEqual(intro.frame.minX, screen.minX + 12, tag)
            XCTAssertLessThanOrEqual(intro.frame.maxX, screen.maxX - 12, tag)
            XCTAssertTrue(entry.isHittable, tag)
            XCTAssertGreaterThanOrEqual(entry.frame.minX, screen.minX + 12, tag)
            XCTAssertLessThanOrEqual(entry.frame.maxX, screen.maxX - 12, tag)
            XCTAssertEqual(entry.frame.midX, screen.midX, accuracy: 2, tag)
            XCTAssertGreaterThanOrEqual(entry.frame.height, 44, tag)
            let skip = app.buttons["welcome-skip"]
            XCTAssertTrue(skip.exists, tag)
            XCTAssertTrue(skip.isHittable, tag)
            XCTAssertLessThanOrEqual(skip.frame.maxY, screen.maxY + 1, tag)
            XCTAssertGreaterThanOrEqual(skip.frame.height, 44, tag)
            XCTAssertEqual(skip.frame.midX, screen.midX, accuracy: 2, tag)
            let inbox = app.buttons["open-personal-inbox"]
            if inbox.exists {
                XCTAssertFalse(inbox.label.isEmpty, tag)
                XCTAssertTrue(inbox.isHittable, tag)
                XCTAssertGreaterThanOrEqual(inbox.frame.height, 44, tag)
                XCTAssertEqual(inbox.frame.minX, entry.frame.minX, accuracy: 2, tag)
                XCTAssertEqual(inbox.frame.maxX, entry.frame.maxX, accuracy: 2, tag)
                XCTAssertGreaterThanOrEqual(inbox.frame.minY, entry.frame.maxY + 8, tag)
            }
            snapshot(app, "\(tag)-welcome")
            entry.tap()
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
            XCTAssertTrue(app.buttons["mobile-login-cancel"].isHittable, tag)
            snapshot(app, "\(tag)-email")
            guard email.wait(for: \.isHittable, toEqual: true, timeout: 5) else {
                XCTFail("Email field is not ready for input (\(tag))")
                continue
            }
            email.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25)).tap()
            let address = "layout@example.invalid"
            email.typeText(address)
            let typed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", address), object: email)
            XCTAssertEqual(XCTWaiter.wait(for: [typed], timeout: 15), .completed, tag)
            let cancel = app.buttons["mobile-login-cancel"]
            XCTAssertEqual(email.value as? String, address, tag)
            XCTAssertTrue(send.isEnabled, tag)
            XCTAssertTrue(email.isHittable, tag)
            XCTAssertTrue(cancel.isHittable, tag)
            XCTAssertLessThanOrEqual(email.frame.maxX, screen.maxX - 12, tag)
            let keyboard = app.keyboards.firstMatch
            if keyboard.exists {
                let tutorial = app.buttons["Continue"].firstMatch
                // This system prompt is optional. Avoid XCTest's failure diagnostics when it is absent.
                let deadline = ContinuousClock.now.advanced(by: .seconds(1))
                while !tutorial.exists && ContinuousClock.now < deadline {
                    try await Task.sleep(for: .milliseconds(200))
                }
                if tutorial.exists, tutorial.isHittable, tutorial.frame.minY >= email.frame.maxY {
                    tutorial.tap()
                    if !tutorial.waitForNonExistence(timeout: 1), tutorial.isHittable, tutorial.frame.minY >= keyboard.frame.minY {
                        tutorial.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
                    }
                    XCTAssertTrue(tutorial.waitForNonExistence(timeout: 4), tag)
                }
                XCTAssertLessThanOrEqual(email.frame.maxY, keyboard.frame.minY + 1, tag)
                snapshot(app, "\(tag)-keyboard")
            }
            // XCTest can exclude the 45-point input candidate bar from the keyboard frame.
            var visibleBottom: CGFloat { keyboard.exists ? keyboard.frame.minY - 48 : screen.maxY }
            for _ in 0..<2 {
                if send.isHittable && send.frame.maxY <= visibleBottom { break }
                let origin = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0))
                let top = cancel.frame.maxY + 15
                let bottom = keyboard.exists ? keyboard.frame.minY - 82 : screen.maxY - 32
                origin.withOffset(CGVector(dx: 0, dy: bottom)).press(
                    forDuration: 0.04, thenDragTo: origin.withOffset(CGVector(dx: 0, dy: top))
                )
            }
            XCTAssertTrue(send.isHittable, tag)
            XCTAssertLessThanOrEqual(send.frame.maxY, visibleBottom, tag)
            XCTAssertGreaterThanOrEqual(send.frame.minX, screen.minX + 12, tag)
            XCTAssertLessThanOrEqual(send.frame.maxX, screen.maxX - 12, tag)
            snapshot(app, "\(tag)-send")
            cancel.tap()
            XCTAssertTrue(entry.waitForExistence(timeout: 5), tag)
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
