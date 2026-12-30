import UIKit
import XCTest

final class StructuredQuestionUITests: XCTestCase {
    @MainActor
    func testAllQuestionsMustBeAnsweredAndMultipleChoicesStaySelected() {
        let app = XCUIApplication()
        app.terminate()
        app.launchArguments = [
            "-startupbot.ga4.optIn", "NO",
            "-store-preview", "-structured-question-preview",
            "-AppleLanguages", "(en)", "-AppleLocale", "en_US",
            "-companion.prefs.islandIntro", "never",
            "-companion.onboarding.welcomeSeen", "YES",
            "-companion.onboarding.notificationsSeen", "YES"
        ]
        app.launch()
        let open = UIDevice.current.userInterfaceIdiom == .pad
            ? app.buttons["home-thread.question-thread"]
            : app.buttons["question-open-chat"]
        XCTAssertTrue(open.waitForExistence(timeout: 10))
        open.tap()
        let submit = app.buttons["question-submit"]
        XCTAssertTrue(submit.waitForExistence(timeout: 5))
        XCTAssertFalse(submit.isEnabled)
        XCTAssertEqual(submit.label, "Allow and send")
        let basic = app.buttons["Basic"].firstMatch
        let pro = app.buttons["Pro"].firstMatch
        if !basic.isHittable { app.swipeDown() }
        basic.tap()
        pro.tap()
        XCTAssertEqual(basic.value as? String, "Selected")
        XCTAssertEqual(pro.value as? String, "Selected")
        XCTAssertFalse(submit.isEnabled)
        let today = app.buttons["Today"].firstMatch
        if !today.isHittable { app.swipeUp() }
        today.tap()
        XCTAssertTrue(submit.isEnabled)
        let switcher = app.buttons["thread-switcher"].firstMatch
        let heading = app.descendants(matching: .any)["pending-card-heading"].firstMatch
        XCTAssertTrue(switcher.waitForExistence(timeout: 3))
        XCTAssertTrue(heading.waitForExistence(timeout: 3))
        if heading.frame.minY < switcher.frame.maxY { app.swipeDown() }
        XCTAssertGreaterThanOrEqual(heading.frame.minY, switcher.frame.maxY)
        XCTAssertLessThan(heading.frame.maxY, basic.frame.minY)
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = "Structured questions with multiple selections"
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
