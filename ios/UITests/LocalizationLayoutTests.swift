// Modified for StartupBot; original copyright and license retained.
import XCTest
#if DEBUG && MOBILE_CHAT_FIXTURE
import notify
#endif

#if MOBILE_CHAT_FIXTURE
final class LocalizationLayoutTests: XCTestCase {
    @MainActor
    func testFirstHomeOffersAIInTheSelectedLanguage() {
        continueAfterFailure = false
        for (tag, caption, appearance, size) in [
            ("en", "Connect AI to get started", "light", "L"),
            ("en", "Connect AI to get started", "dark", "AccessibilityL"),
            ("vi", "Kết nối AI để bắt đầu", "light", "L"),
            ("vi", "Kết nối AI để bắt đầu", "dark", "XXXL"),
            ("fa", "برای شروع، به هوش مصنوعی متصل شوید", "light", "L")
        ] {
            let app = XCUIApplication()
            app.launchArguments = [
                "-startupbot.ga4.optIn", "NO", "-store-preview", "-computer-help-preview",
                "-standalone-threads-preview", "-chief-empty-home-preview", "-AppleLanguages", "(\(tag))",
                "-companion.prefs.language", tag, "-companion.prefs.appearance", appearance,
                "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategory" + size,
                "-companion.prefs.islandIntro", "never", "-companion.onboarding.welcomeSeen", "YES",
                "-companion.onboarding.notificationsSeen", "YES"
            ]
            app.launch()
            defer { app.terminate() }
            XCTAssertTrue(app.staticTexts[caption].waitForExistence(timeout: 12), tag)
            let key = app.buttons["home-api-key"]
            XCTAssertFalse(app.buttons["connect-ai"].exists)
            for name in ["OpenAI", "Claude", "DeepSeek"] {
                XCTAssertFalse(app.buttons["mobile-provider-" + name].exists)
            }
            for id in ["chatgpt", "antigravity", "grok"] { XCTAssertFalse(app.buttons["desktop-provider-" + id].exists) }
            let hint = app.buttons["home-subscription-help"]
            XCTAssertTrue(hint.exists)
            XCTAssertGreaterThanOrEqual(hint.frame.height, 44)
            if tag == "vi" { XCTAssertTrue(hint.label.contains("Dùng gói thuê bao?")) }
            snapshot(app, "FirstHome-" + tag + "-" + appearance)
            let rect = key.frame
            XCTAssertGreaterThanOrEqual(rect.height, 44, tag)
            XCTAssertLessThanOrEqual(rect.maxY, hint.frame.minY, tag)
            XCTAssertGreaterThanOrEqual(rect.width, 44, tag)
            XCTAssertEqual(rect.width, hint.frame.width, accuracy: 1, tag)
            XCTAssertGreaterThanOrEqual(rect.minX, 0, tag)
            XCTAssertLessThanOrEqual(rect.maxX, app.frame.maxX + 1, tag)
            if size == "L", app.frame.width >= 375 {
                XCTAssertTrue(hint.isHittable)
                XCTAssertTrue(key.isHittable)
            }
        }
    }

    @MainActor
    func testWelcomeAndEmailAtLargeType() async throws {
        executionTimeAllowance = 2400
        let samples = [
            ("en", "Build Your AI Team", "Sign in", "Send email code"),
            ("de", "Stell dein KI-Team zusammen", "Anmelden", "Code per E-Mail senden"),
            ("es", "Crea tu equipo de IA", "Iniciar sesión", "Enviar código por correo"),
            ("fr", "Créez votre équipe d’IA", "Se connecter", "Envoyer le code par e-mail"),
            ("hi", "अपनी AI टीम बनाएँ", "साइन इन करें", "ईमेल पर कोड भेजें"),
            ("ja", "自分だけのAIチームをつくろう", "サインイン", "確認コードをメールで送信"),
            ("pt-BR", "Crie sua equipe de IA", "Entrar", "Enviar código por e-mail"),
            ("zh-Hans", "打造你的 AI 团队", "登录", "发送邮箱验证码"),
            ("zh-Hant", "打造你的 AI 團隊", "登入", "傳送電子郵件驗證碼"),
            ("uk", "Створіть свою команду ШІ", "Увійти", "Надіслати код на пошту"),
            ("vi", "Xây dựng đội ngũ AI của bạn", "Đăng nhập", "Gửi mã qua email"),
            ("tr", "Kendi yapay zekâ ekibinizi kurun", "Giriş yap", "E-postayla kod gönder"),
            ("pl", "Zbuduj swój zespół AI", "Zaloguj się", "Wyślij kod e-mailem"),
            ("ru", "Создайте свою команду ИИ", "Войти", "Отправить код на почту"),
            ("it", "Crea il tuo team di IA", "Accedi", "Invia codice via email"),
            ("ko", "나만의 AI 팀을 만드세요", "로그인", "이메일로 코드 보내기"),
            ("id", "Bangun tim AI Anda", "Masuk", "Kirim kode lewat email"),
            ("th", "สร้างทีม AI ของคุณ", "เข้าสู่ระบบ", "ส่งรหัสทางอีเมล"),
            ("fa", "تیم هوش مصنوعی خود را بسازید", "ورود", "ارسال کد با ایمیل"),
        ]
        for (tag, slogan, signIn, sendCode) in samples {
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
            let entry = app.buttons["mobile-login-send"]
            guard entry.waitForExistence(timeout: 5) else {
                XCTFail("Missing standalone action \(tag)")
                continue
            }
            let screen = app.frame
            let intro = app.textFields["mobile-login-email"]
            let password = app.secureTextFields["mobile-login-password"]
            XCTAssertEqual(entry.label, signIn, tag)
            XCTAssertEqual(app.buttons.matching(identifier: "mobile-login-send").count, 1, tag)
            XCTAssertFalse(entry.isEnabled, tag)
            XCTAssertTrue(intro.exists, tag)
            XCTAssertTrue(password.exists, tag)
            XCTAssertFalse(app.secureTextFields["mobile-login-factor"].exists, tag)
            XCTAssertFalse(password.label.isEmpty, tag)
            XCTAssertFalse(app.buttons["login-use-password"].exists, tag)
            XCTAssertFalse(app.buttons["login-use-email-code"].exists, tag)
            let introFrame = intro.frame
            let entryFrame = entry.frame
            XCTAssertLessThanOrEqual(introFrame.maxY, password.frame.minY, tag)
            XCTAssertLessThanOrEqual(password.frame.maxY, entryFrame.minY, tag)
            XCTAssertGreaterThanOrEqual(password.frame.minX, screen.minX + 12, tag)
            XCTAssertLessThanOrEqual(password.frame.maxX, screen.maxX - 12, tag)
            XCTAssertLessThanOrEqual(introFrame.maxY, entryFrame.minY - 8, tag)
            XCTAssertGreaterThanOrEqual(introFrame.minX, screen.minX + 12, tag)
            XCTAssertLessThanOrEqual(introFrame.maxX, screen.maxX - 12, tag)
            XCTAssertTrue(entry.isHittable, tag)
            XCTAssertGreaterThanOrEqual(entryFrame.minX, screen.minX + 12, tag)
            XCTAssertLessThanOrEqual(entryFrame.maxX, screen.maxX - 12, tag)
            XCTAssertEqual(entryFrame.midX, screen.midX, accuracy: 2, tag)
            XCTAssertGreaterThanOrEqual(entryFrame.height, 44, tag)
            let skip = app.buttons["welcome-skip"]
            XCTAssertTrue(skip.exists, tag)
            XCTAssertTrue(skip.isHittable, tag)
            let skipFrame = skip.frame
            XCTAssertLessThanOrEqual(skipFrame.maxY, screen.maxY + 1, tag)
            XCTAssertGreaterThanOrEqual(skipFrame.height, 44, tag)
            XCTAssertGreaterThanOrEqual(skipFrame.width, 44, tag)
            XCTAssertTrue(screen.contains(skipFrame), tag)
            let terms = app.descendants(matching: .any)["mobile-login-terms"].firstMatch
            XCTAssertTrue(terms.exists, tag)
            XCTAssertFalse(terms.label.isEmpty, tag)
            XCTAssertNotEqual(terms.label, "account_terms", tag)
            let computer = app.buttons["mobile-connect-computer"]
            XCTAssertTrue(computer.exists, tag)
            XCTAssertGreaterThanOrEqual(computer.frame.height, 55, tag)
            XCTAssertEqual(computer.frame.width, entryFrame.width, accuracy: 1, tag)
            XCTAssertEqual(computer.frame.midX, screen.midX, accuracy: 2, tag)
            XCTAssertGreaterThanOrEqual(terms.frame.minY, computer.frame.maxY, tag)
            if ["en", "tr", "fa"].contains(tag) {
                let language = app.buttons["welcome-language"]
                XCTAssertTrue(language.isHittable, tag)
                let languageFrame = language.frame
                XCTAssertGreaterThanOrEqual(languageFrame.height, 44, tag)
                XCTAssertGreaterThanOrEqual(languageFrame.width, 44, tag)
                XCTAssertFalse(skipFrame.intersects(languageFrame), tag)
                let tiles = ["OpenAI", "Claude", "Gemini", "OpenRouter", "Grok", "DeepSeek"].map {
                    app.buttons["mobile-provider-" + $0].frame
                }
                let rows = Dictionary(grouping: tiles) { Int($0.midY.rounded()) }
                XCTAssertTrue([2, 3, 6].contains(rows.count), tag)
                XCTAssertEqual(Set(rows.values.map(\.count)).count, 1, tag)
                for (index, tile) in tiles.enumerated() {
                    XCTAssertGreaterThanOrEqual(tile.height, 44, tag)
                    XCTAssertGreaterThanOrEqual(tile.minX, screen.minX + 12, tag)
                    XCTAssertLessThanOrEqual(tile.maxX, screen.maxX - 12, tag)
                    for other in tiles.prefix(index) {
                        XCTAssertFalse(tile.insetBy(dx: 1, dy: 1).intersects(other), tag)
                    }
                }
            }
            snapshot(app, "\(tag)-welcome")
            XCTAssertFalse(app.buttons["open-personal-inbox"].exists, tag)
            for _ in 0..<6 where !skip.isHittable { app.swipeDown() }
            let email = app.textFields["mobile-login-email"]
            XCTAssertTrue(email.waitForExistence(timeout: 6), tag)
            XCTAssertFalse(email.label.isEmpty, tag)
            let emailFrame = email.frame
            XCTAssertGreaterThanOrEqual(emailFrame.minX, screen.minX + 12, tag)
            XCTAssertEqual(emailFrame.midX, screen.midX, accuracy: 2, tag)
            let send = app.buttons["mobile-login-request-code"]
            XCTAssertTrue(send.waitForExistence(timeout: 3), tag)
            XCTAssertEqual(app.buttons.matching(identifier: "mobile-login-request-code").count, 1, tag)
            XCTAssertFalse(send.isEnabled, tag)
            XCTAssertEqual(send.label, sendCode, tag)
            let initialSendFrame = send.frame
            XCTAssertGreaterThanOrEqual(initialSendFrame.height, 44, tag)
            XCTAssertLessThanOrEqual(introFrame.maxY, initialSendFrame.minY, tag)
            XCTAssertLessThanOrEqual(initialSendFrame.maxY, password.frame.minY, tag)
            XCTAssertGreaterThanOrEqual(initialSendFrame.minX, screen.minX, tag)
            XCTAssertLessThanOrEqual(initialSendFrame.maxX, screen.maxX, tag)
            XCTAssertTrue(skip.isHittable, tag)
            snapshot(app, "\(tag)-email")
            guard try await focusEmptyField(email, in: app) else {
                XCTFail("Email field is not ready for input (\(tag))")
                continue
            }
            let address = "layout@example.invalid"
            try await typeEmail(address, into: email, context: tag)
            let cancel = skip
            XCTAssertEqual(email.value as? String, address, tag)
            XCTAssertTrue(send.isEnabled, tag)
            XCTAssertFalse(entry.isEnabled, tag)
            XCTAssertTrue(email.isHittable, tag)
            XCTAssertTrue(cancel.exists, tag)
            XCTAssertLessThanOrEqual(email.frame.maxX, screen.maxX - 12, tag)
            if try keyboardFrame(in: app) != nil {
                let tutorial = app.buttons["Continue"].firstMatch
                // This system prompt is optional. Avoid XCTest's failure diagnostics when it is absent.
                let deadline = ContinuousClock.now.advanced(by: .seconds(1))
                while !tutorial.exists && ContinuousClock.now < deadline {
                    try await Task.sleep(for: .milliseconds(200))
                }
                if tutorial.exists, tutorial.isHittable, tutorial.frame.minY >= email.frame.maxY {
                    tutorial.tap()
                    if !tutorial.waitForNonExistence(timeout: 1), tutorial.isHittable,
                       let frame = try keyboardFrame(in: app), tutorial.frame.minY >= frame.minY {
                        tutorial.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
                    }
                    XCTAssertTrue(tutorial.waitForNonExistence(timeout: 4), tag)
                }
                let frame = try XCTUnwrap(keyboardFrame(in: app), "Keyboard disappeared after typing (\(tag))")
                XCTAssertLessThanOrEqual(email.frame.maxY, frame.minY + 1, tag)
                snapshot(app, "\(tag)-keyboard")
            }
            // XCTest can exclude the 45-point input candidate bar from the keyboard frame.
            for _ in 0..<2 {
                let frame = try keyboardFrame(in: app)
                let visibleBottom = frame.map { $0.minY - 48 } ?? screen.maxY
                if send.isHittable && send.frame.maxY <= visibleBottom { break }
                let origin = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0))
                let top = max(64, cancel.frame.maxY + 15)
                let bottom = frame.map { $0.minY - 82 } ?? (screen.maxY - 32)
                origin.withOffset(CGVector(dx: 0, dy: bottom)).press(
                    forDuration: 0.04, thenDragTo: origin.withOffset(CGVector(dx: 0, dy: top))
                )
            }
            XCTAssertTrue(send.isHittable, tag)
            let visibleSendFrame = send.frame
            let visibleBottom = try keyboardFrame(in: app).map { $0.minY - 48 } ?? screen.maxY
            XCTAssertLessThanOrEqual(visibleSendFrame.maxY, visibleBottom, tag)
            XCTAssertGreaterThanOrEqual(visibleSendFrame.minX, screen.minX + 12, tag)
            XCTAssertLessThanOrEqual(visibleSendFrame.maxX, screen.maxX - 12, tag)
            snapshot(app, "\(tag)-send")
            XCTAssertTrue(skip.isHittable, tag)
            XCTAssertEqual(skip.frame.midX, skipFrame.midX, accuracy: 2, tag)
            XCTAssertEqual(skip.frame.midY, skipFrame.midY, accuracy: 2, tag)
            let directChat = app.buttons["direct-chat-open"]
            XCTAssertFalse(directChat.exists, tag)
            skip.tap()
            XCTAssertTrue(skip.waitForNonExistence(timeout: 5), tag)
            XCTAssertTrue(entry.waitForExistence(timeout: 5), tag)
            XCTAssertTrue(directChat.waitForExistence(timeout: 5), tag)
        }
    }

    @MainActor
    private func typeEmail(_ address: String, into email: XCUIElement,
                           context: String = "", file: StaticString = #filePath, line: UInt = #line) async throws {
        email.typeText(address)
        // Accessibility can report just a prefix while the keyboard is still delivering events.
        let deadline = ContinuousClock.now.advanced(by: .seconds(15))
        var typed = email.value as? String
        while typed != address && ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(200))
            typed = email.value as? String
        }
        XCTAssertEqual(typed, address, context, file: file, line: line)
        XCTAssertLessThanOrEqual(ContinuousClock.now, deadline, context, file: file, line: line)
    }

    // The keyboard can disappear between separate exists and frame queries during activation.
    // Read both from one hierarchy. A failed app snapshot must still fail the test.
    @MainActor
    private func keyboardFrame(in app: XCUIApplication) throws -> CGRect? {
        var pending = Array(try app.snapshot().children.reversed())
        while let node = pending.popLast() {
            if node.elementType == .keyboard { return node.frame }
            pending.append(contentsOf: node.children.reversed())
        }
        return nil
    }

    @MainActor
    private func focusEmptyField(_ field: XCUIElement, in app: XCUIApplication) async throws -> Bool {
        guard app.wait(for: .runningForeground, timeout: 5),
              try await app.hasStableVisibleFrame(field),
              try await app.waitForHitTarget(field) else { return false }
        let screen = app.frame
        // During activation iOS can expose only a miniature keyboard preview overlapping the
        // field. Wait for the docked keyboard below it, or field focus with a hardware keyboard.
        func ready(within timeout: Duration) async throws -> Bool {
            let deadline = ContinuousClock.now.advanced(by: timeout)
            repeat {
                guard app.state == .runningForeground, field.exists else { return false }
                if let frame = try keyboardFrame(in: app) {
                    let visible = screen.intersection(frame)
                    if !visible.isEmpty, visible.width >= screen.width / 2,
                       visible.minY + 1 >= field.frame.maxY, field.isHittable { return true }
                } else if field.hasFocus && field.isHittable {
                    return true
                }
                try await Task.sleep(for: .milliseconds(200))
            } while ContinuousClock.now < deadline
            return false
        }
        field.tap()
        if try await ready(within: .seconds(2)) { return true }
        let value = field.value as? String
        guard app.state == .runningForeground, field.isHittable,
              value == nil || value == "" || value == field.placeholderValue else { return false }
        field.tap()
        return try await ready(within: .seconds(5))
    }

    @MainActor
    func testSwitchingSignInMethodsNeverSubmitsOrRestoresAPassword() async throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = [
            "-startupbot.ga4.optIn", "NO", "-AppleLanguages", "(en)", "-companion.prefs.language", "en",
            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryXXXL",
            "--startupbot-test-fresh-welcome", "--startupbot-test-code-layout"
        ]
        app.launch()
        defer { app.terminate() }
        let email = app.textFields["mobile-login-email"]
        XCTAssertTrue(email.waitForExistence(timeout: 12))
        let action = app.buttons["mobile-login-send"]
        let send = app.buttons["mobile-login-request-code"]
        let field = app.secureTextFields["mobile-login-password"]
        XCTAssertTrue(field.exists)
        XCTAssertEqual(field.label, "Password")
        XCTAssertEqual(action.label, "Sign in")
        XCTAssertEqual(send.label, "Send email code")
        XCTAssertFalse(action.isEnabled || send.isEnabled)
        XCTAssertFalse(app.buttons["login-use-password"].exists)
        XCTAssertFalse(app.buttons["login-use-email-code"].exists)
        guard try await focusEmptyField(email, in: app) else { return XCTFail("Email field is not ready") }
        try await typeEmail("layout@example.invalid", into: email)
        let keyboard = app.keyboards.firstMatch
        let usesScreenKeyboard = keyboard.exists
        XCTAssertTrue(send.isEnabled)
        XCTAssertFalse(action.isEnabled)
        for button in [action, send] {
            XCTAssertGreaterThanOrEqual(button.frame.height, 44)
            guard try await app.waitForHitTarget(button) else {
                return XCTFail("Login button is not hittable: \(button.identifier) at \(button.frame)")
            }
        }
        XCTAssertFalse(send.frame.insetBy(dx: 1, dy: 1).intersects(action.frame))
        // At large type the label and input share a frame. Tap inside the input.
        guard try await app.waitForHitTarget(field) else {
            return XCTFail("Password field is not ready")
        }
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.75)).tap()
        if usesScreenKeyboard {
            XCTAssertTrue(keyboard.waitForExistence(timeout: 10), "Password keyboard did not appear")
        }
        field.typeText("temporary")
        XCTAssertTrue(action.wait(for: \.isEnabled, toEqual: true, timeout: 5))
        XCTAssertFalse((field.value as? String ?? "").isEmpty)
        XCTAssertTrue(email.isEnabled)
        XCTAssertFalse(app.descendants(matching: .any)["login-progress"].firstMatch.exists)
        XCTAssertFalse(app.secureTextFields["mobile-login-code"].exists)
        XCTAssertTrue(send.isEnabled && send.isHittable)
        send.tap()
        XCTAssertTrue(field.waitForNonExistence(timeout: 5))
        let code = app.secureTextFields["mobile-login-code"]
        guard try await app.waitForHitTarget(code) else { return XCTFail("Email code field is not ready") }
        XCTAssertFalse(action.isEnabled)
        XCTAssertFalse(send.exists)
        let change = app.buttons["mobile-login-change-email"]
        guard try await app.waitForHitTarget(change) else { return XCTFail("Change email is not ready") }
        change.tap()
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        XCTAssertEqual(email.value as? String, "layout@example.invalid")
        XCTAssertTrue(send.isEnabled)
        XCTAssertTrue((field.value as? String ?? "").isEmpty)
        XCTAssertFalse(action.isEnabled)
        XCTAssertFalse(code.exists)
    }

    #if DEBUG && MOBILE_CHAT_FIXTURE
    @MainActor
    func testEmailCodeProgressKeepsFormStable() async throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        let deliveryID = UUID().uuidString
        app.launchEnvironment["STARTUPBOT_EMAIL_FIXTURE_ID"] = deliveryID
        app.launchArguments = [
            "-startupbot.ga4.optIn", "NO", "-AppleLanguages", "(vi)", "-companion.prefs.language", "vi",
            "--startupbot-test-fresh-welcome", "--startupbot-test-email-progress"
        ]
        app.launch()
        defer { app.terminate() }
        let email = app.textFields["mobile-login-email"]
        XCTAssertTrue(email.waitForExistence(timeout: 12))
        guard try await focusEmptyField(email, in: app) else { return XCTFail("Email field is not ready") }
        try await typeEmail("layout@example.invalid", into: email)
        let action = app.buttons["mobile-login-send"]
        let send = app.buttons["mobile-login-request-code"]
        let password = app.secureTextFields["mobile-login-password"]
        let terms = app.descendants(matching: .any)["mobile-login-terms"].firstMatch
        let keyboard = app.keyboards.firstMatch
        for control in [email, password, action, send] {
            guard try await app.waitForHitTarget(control) else {
                return XCTFail("Login control is not hittable: \(control.identifier) at \(control.frame)")
            }
        }
        XCTAssertFalse(action.isEnabled)
        XCTAssertTrue(send.isEnabled)
        send.tap()
        let field = app.secureTextFields["mobile-login-code"]
        guard try await app.waitForHitTarget(field) else { return XCTFail("Email code field is not ready") }
        XCTAssertTrue(field.isEnabled)
        XCTAssertFalse(send.exists || password.exists)
        XCTAssertFalse(app.secureTextFields["mobile-login-factor"].exists)
        XCTAssertEqual(app.buttons.matching(identifier: "mobile-login-send").count, 1)
        XCTAssertFalse(app.buttons["mobile-login-change-email"].isEnabled)
        guard try await app.hasStableVisibleFrame(terms, requireHitTarget: true) else {
            return XCTFail("Terms are not stable and hittable on screen")
        }
        XCTAssertFalse(app.descendants(matching: .any)["login-progress"].firstMatch.exists)
        XCTAssertFalse(action.isEnabled)
        XCTAssertTrue(field.hasFocus || keyboard.waitForExistence(timeout: 5))
        app.typeText("01234567")
        XCTAssertFalse(action.isEnabled)
        let before = [field, action, terms].map { $0.frame }
        snapshot(app, "Email code entered during delivery")
        XCTAssertEqual(notify_post("ai.startupbot.test.delivery.\(deliveryID)"), UInt32(NOTIFY_STATUS_OK))
        XCTAssertTrue(action.wait(for: \.isEnabled, toEqual: true, timeout: 25))
        XCTAssertTrue(app.buttons["mobile-login-change-email"].isEnabled)
        XCTAssertEqual(action.label, "Đăng nhập")
        XCTAssertEqual(app.buttons.matching(identifier: "mobile-login-send").count, 1)
        XCTAssertFalse(app.secureTextFields["mobile-login-factor"].exists)
        for (control, frame) in zip([field, action, terms], before) {
            XCTAssertTrue(control.exists)
            XCTAssertEqual(control.frame.midY, frame.midY, accuracy: 1, control.identifier)
            XCTAssertEqual(control.frame.height, frame.height, accuracy: 1, control.identifier)
        }
    }
    #endif

    @MainActor
    func testExplicitSignInStaysAboveNumberPad() async throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = [
            "-startupbot.ga4.optIn", "NO", "-AppleLanguages", "(en)", "-companion.prefs.language", "en",
            "--startupbot-test-fresh-welcome", "--startupbot-test-code-layout"
        ]
        app.launch()
        defer { app.terminate() }
        let email = app.textFields["mobile-login-email"]
        XCTAssertTrue(email.waitForExistence(timeout: 10))
        guard try await focusEmptyField(email, in: app) else { return XCTFail("Email field is not ready") }
        try await typeEmail("layout@example.invalid", into: email)
        let signIn = app.buttons["mobile-login-send"]
        let send = app.buttons["mobile-login-request-code"]
        guard try await app.waitForHitTarget(signIn) else { return XCTFail("Sign-in action is not ready") }
        XCTAssertFalse(signIn.isEnabled)
        guard try await app.waitForHitTarget(send) else { return XCTFail("Email action is not ready") }
        XCTAssertTrue(send.isEnabled)
        send.tap()
        let code = app.secureTextFields["mobile-login-code"]
        XCTAssertTrue(code.waitForExistence(timeout: 5))
        XCTAssertEqual(app.buttons.matching(identifier: "mobile-login-send").count, 1)
        XCTAssertFalse(send.exists)
        XCTAssertFalse(app.secureTextFields["mobile-login-password"].exists)
        XCTAssertFalse(app.secureTextFields["mobile-login-factor"].exists)
        XCTAssertFalse(app.staticTexts["account-history-notice"].exists)
        XCTAssertFalse(app.switches["Send desktop tasks as drafts to my receiving computer"].exists)
        code.tap()
        let keyboard = app.keyboards.firstMatch
        let hasKeypad = try await app.waitForHitTarget(keyboard.keys["1"], within: .seconds(3))
        func inputBottom() -> CGFloat {
            guard hasKeypad || keyboard.keys.firstMatch.exists else { return app.frame.maxY }
            let bounds = keyboard.frame
            XCTAssertTrue(bounds.intersects(app.frame))
            return bounds.minY
        }
        XCTAssertFalse(signIn.isEnabled)
        if hasKeypad {
            for digit in "1234567" { keyboard.keys[String(digit)].tap() }
            XCTAssertTrue(keyboard.frame.intersects(app.frame))
        } else {
            // CI simulators can have a connected hardware keyboard.
            guard !keyboard.keys.firstMatch.exists else {
                return XCTFail("Software keyboard appeared without a hittable number key")
            }
            code.typeText("1234567")
        }
        XCTAssertFalse(signIn.isEnabled)
        snapshot(app, "en-code-incomplete")
        if hasKeypad || keyboard.keys.firstMatch.exists {
            XCTAssertTrue(keyboard.keys["8"].isHittable)
            keyboard.keys["8"].tap()
        } else {
            code.typeText("8")
        }
        XCTAssertTrue(signIn.isEnabled && signIn.isHittable)
        XCTAssertLessThanOrEqual(signIn.frame.maxY, inputBottom() - 4)
        let completeButton = signIn.frame
        let gap = completeButton.minY - code.frame.maxY
        XCTAssertLessThanOrEqual(gap, 90, "Keep only the terms between the code and the sign-in action")
        XCTAssertGreaterThanOrEqual(gap, 0)
        snapshot(app, "en-code-actions")
        code.typeText(XCUIKeyboardKey.delete.rawValue)
        XCTAssertFalse(signIn.isEnabled)
        code.typeText("8")
        XCTAssertFalse(app.buttons["mobile-login-without-ai"].exists)
        XCTAssertFalse(app.buttons["Allow AI and sign in"].exists)
        XCTAssertFalse(app.staticTexts["mobile-login-disclosure"].exists)
        let terms = app.descendants(matching: .any)["mobile-login-terms"].firstMatch
        XCTAssertTrue(terms.isHittable)
        XCTAssertLessThanOrEqual(terms.frame.maxY, signIn.frame.minY + 1)
        XCTAssertEqual(signIn.label, "Sign in")
        XCTAssertTrue(signIn.isEnabled && signIn.isHittable)
        XCTAssertGreaterThanOrEqual(signIn.frame.height, 55)
        XCTAssertLessThanOrEqual(signIn.frame.maxY, inputBottom() - 4)
        XCTAssertLessThanOrEqual(code.frame.maxY, signIn.frame.minY)
        app.buttons["welcome-skip"].tap()
        XCTAssertTrue(app.buttons["welcome-skip"].waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.textFields["mobile-login-email"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.secureTextFields["mobile-login-code"].exists)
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
