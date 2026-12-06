import XCTest

@MainActor
final class MobileFixtureUITests: XCTestCase {
    private let app = XCUIApplication()

    private func shown(_ element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(element.waitForExistence(timeout: 15), "Missing \(element)", file: file, line: line)
    }

    private func tap(_ element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        shown(element, file: file, line: line)
        if !element.isHittable {
            for _ in 0..<4 where !element.isHittable { app.swipeUp() }
        }
        element.tap()
    }

    private func button(_ label: String) -> XCUIElement { app.buttons[label] }

    private func signInToFreshFixture() {
        continueAfterFailure = false
        app.launchArguments = ["-AppleLanguages", "(vi)", "-AppleLocale", "vi_VN",
                               "-companion.prefs.language", "vi", "-companion.onboarding.notificationsSeen", "YES"]
        app.launch()
        tap(button("Chat không cần máy tính"))
        tap(app.textFields["Email"])
        app.textFields["Email"].typeText("iosqa@example.test")
        tap(button("Gửi mã qua email"))
        let consent = app.switches["Lưu lịch sử chat vào tài khoản của tôi"]
        shown(consent)
        if consent.value as? String != "1" {
            // SwiftUI exposes the entire Form row as a switch. Its trailing thumb accepts the tap.
            tap(consent.descendants(matching: .switch).firstMatch)
        }
        XCTAssertEqual(consent.value as? String, "1", "Account history consent must be visibly enabled")
        let code = app.textFields["Mã xác minh qua email"]
        tap(code)
        code.typeText("12345678")
        let signIn = button("Đăng nhập")
        XCTAssertTrue(signIn.isEnabled, "The form must accept both consent and the entered code")
        tap(signIn)
        XCTAssertTrue(app.buttons["mobile-login-cancel"].waitForNonExistence(timeout: 15),
                      "The login sheet must close after successful OTP verification")

    }

    func testPrivateDraftSurvivesRestartOnlyUntilSend() {
        signInToFreshFixture()
        tap(button("Cài đặt"))
        let consent = app.switches["Giữ văn bản chưa gửi trên thiết bị này"]
        shown(consent)
        XCTAssertEqual(consent.value as? String, "0")
        tap(consent.descendants(matching: .switch).firstMatch)
        XCTAssertEqual(consent.value as? String, "1")
        tap(app.navigationBars.buttons.element(boundBy: 0))

        let input = app.descendants(matching: .any).matching(identifier: "message-input").firstMatch
        func openThread() {
            let thread = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "thread.")).firstMatch
            if !thread.waitForExistence(timeout: 3) {
                tap(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "threads-toggle.")).firstMatch)
            }
            tap(thread)
            shown(input)
        }
        openThread()
        let text = "DraftQA"
        tap(input)
        input.typeText(text)
        XCTAssertEqual(input.value as? String, text)
        app.terminate()
        app.launch()
        openThread()
        XCTAssertEqual(input.value as? String, text)
        XCTAssertFalse(app.staticTexts["Xin chào"].exists)
        tap(input)
        input.typeText("\n")
        shown(app.staticTexts["Xin chào"])
        app.terminate()
        app.launch()
        openThread()
        shown(app.staticTexts["Xin chào"])
        XCTAssertNotEqual(input.value as? String, text)
    }

    func testVietnameseStandaloneJourney() {
        signInToFreshFixture()
        let thread = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "thread.")).firstMatch
        if !thread.waitForExistence(timeout: 3) {
            tap(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "threads-toggle.")).firstMatch)
        }
        tap(thread)
        let input = app.descendants(matching: .any).matching(identifier: "message-input").firstMatch
        tap(input)
        input.typeText("NguonQA fixture\n")
        shown(app.staticTexts["Xin chào"])
        tap(button("Quay lại"))
        tap(button("Cài đặt"))
        tap(button("AI cho cuộc trò chuyện mới"))
        for value in ["OpenRouter", "Cổng StartupBot", "Ví tài khoản", "Đã cấu hình", "openai/gpt-4.1-mini"] {
            shown(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", value)).firstMatch)
        }
        let refresh = button("Cập nhật thông tin")
        if !refresh.exists { app.swipeUp() }
        tap(refresh)
        shown(app.staticTexts["Mặc định của cổng"])
        tap(app.navigationBars.buttons.element(boundBy: 0))
        tap(button("Hôm nay và lời nhắc"))
        tap(button("Thêm lời nhắc hằng ngày"))
        let title = app.textFields["Tên lời nhắc"]
        tap(title)
        title.typeText("Fixture QA")
        let editor = app.collectionViews.containing(.textField, identifier: "Tên lời nhắc").element
        tap(editor.buttons["Thêm lời nhắc hằng ngày"])
        XCTAssertTrue(title.waitForNonExistence(timeout: 10))
        shown(app.staticTexts["Fixture QA"])
        tap(button("Xóa lời nhắc hằng ngày"))
        let warning = "Xóa lời nhắc hằng ngày này cũng sẽ xóa các lần đã ghi nhận của lời nhắc khỏi tài khoản của bạn."
        let confirmation = app.collectionViews.containing(.staticText, identifier: warning).element
        shown(confirmation.staticTexts["Fixture QA"])
        tap(confirmation.buttons["Xóa lời nhắc hằng ngày"])
        XCTAssertTrue(confirmation.waitForNonExistence(timeout: 10))
        shown(button("Thêm lời nhắc hằng ngày"))
        XCTAssertTrue(app.staticTexts["Fixture QA"].waitForNonExistence(timeout: 10))
        tap(app.navigationBars.buttons.element(boundBy: 0))
        tap(app.navigationBars.buttons.element(boundBy: 0))
        if !thread.exists {
            tap(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "threads-toggle.")).firstMatch)
        }
        tap(thread)
        tap(button("Thêm nữa"))
        tap(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Trích dẫn đã lưu")).firstMatch)
        let answer = button("Xin chào")
        tap(answer)
        let source = app.textViews.firstMatch
        shown(source)
        // The selectable UITextView starts with “Xin”. Use its local text inset, independent of screen size.
        source.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 18, dy: 18)).doubleTap()
        shown(app.staticTexts["Xin"])
        tap(button("Lưu đoạn đã chọn"))
        tap(button("Xem nguồn"))
        shown(app.staticTexts["Xin"])
        shown(app.staticTexts["Xin chào"])
        tap(button("Quay lại trích dẫn"))
        tap(button("Xóa trích dẫn"))
        tap(button("Xác nhận xóa trích dẫn này"))
        shown(answer)
        XCTAssertTrue(button("Xem nguồn").waitForNonExistence(timeout: 10))
    }
    func testVietnameseManagedAiScheduleConsentAndRevocation() {
        signInToFreshFixture()
        tap(button("Cài đặt"))
        tap(button("AI theo lịch"))
        let prompt = "QA synthetic routine"
        let field = app.textFields["Yêu cầu dành cho AI"]
        tap(field)
        field.typeText(prompt)
        let review = button("Xem lại lịch và chi phí")
        tap(review)
        let warning = "Cho phép StartupBot gửi yêu cầu này tới nhà cung cấp AI bên ngoài và trừ tiền trong ví theo lịch, kể cả khi điện thoại ngoại tuyến? Bạn có thể dừng các lượt sau tại đây."
        let disclosure = NSPredicate(format: "label BEGINSWITH %@", "Cho phép StartupBot gửi yêu cầu này")
        let sheet = app.collectionViews.containing(disclosure).element
        let notice = sheet.staticTexts.matching(disclosure).element
        shown(notice)
        XCTAssertEqual(notice.label, warning)
        shown(sheet.staticTexts[prompt])
        shown(sheet.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "openai/gpt-4.1-mini")).firstMatch)
        func requireValue(_ label: String, prefix: String? = nil) {
            let row = sheet.cells.containing(NSPredicate(format: "label BEGINSWITH %@", label)).firstMatch
            shown(row)
            let nodes = [row] + row.descendants(matching: .any).allElementsBoundByIndex
            let values = nodes.flatMap { [$0.label, $0.value as? String ?? ""] }
            XCTAssertTrue(values.contains { text in
                let value = text.replacingOccurrences(of: label, with: "")
                    .trimmingCharacters(in: .whitespacesAndNewlines.union(.punctuationCharacters))
                return value.contains(where: { $0.isNumber }) && (prefix.map { value.hasPrefix($0) } ?? true)
            }, "Missing quoted value for " + label)
        }
        requireValue("Lượt chạy đầu tiên")
        requireValue("Quyền chi hết hạn")
        requireValue("Tối đa mỗi lượt", prefix: "USD ")
        requireValue("Tổng tối đa", prefix: "USD ")
        tap(sheet.buttons["Hủy"])
        XCTAssertTrue(sheet.waitForNonExistence(timeout: 10))
        XCTAssertFalse(button("Dừng các lượt sau").exists)
        tap(review)
        shown(notice)
        XCTAssertEqual(notice.label, warning)
        tap(sheet.buttons["Cho phép chạy theo lịch"])
        XCTAssertTrue(sheet.waitForNonExistence(timeout: 10))
        let revoke = button("Dừng các lượt sau")
        tap(revoke)
        XCTAssertTrue(revoke.waitForNonExistence(timeout: 10))
        tap(app.navigationBars.buttons.element(boundBy: 0))
        tap(button("AI theo lịch"))
        shown(app.staticTexts[prompt])
        XCTAssertFalse(revoke.exists)
    }

}
