#if DEBUG && AI_PLAN_FIXTURE && targetEnvironment(simulator)
import Network
import XCTest

@MainActor
final class AIPlanUITests: XCTestCase {
    private func openSettings(_ scenario: String, port: UInt16, language: String = "en") -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = [
            "-startupbot.ga4.optIn", "NO", "-store-preview", "-threads-preview", "-standalone-threads-preview",
            "-AppleLanguages", "(\(language))", "-AppleLocale", "en_US", "-companion.prefs.language", language,
            "-companion.prefs.islandIntro", "never", "-companion.onboarding.welcomeSeen", "YES",
            "-companion.onboarding.notificationsSeen", "YES"
        ]
        if scenario == "signedOut" {
            app.launchArguments.removeAll { ["-store-preview", "-threads-preview", "-standalone-threads-preview"].contains($0) }
        }
        if scenario == "offline" { app.launchArguments.append("-offline-computer-preview") }
        if language == "vi" { app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryXXXL"] }
        app.launchEnvironment = ["PLAN_TEST_PORT": String(port), "PLAN_TEST_SCENARIO": scenario]
        app.launch()
        let settings = language == "vi" ? "Cài đặt" : "Settings"
        let button = app.buttons[settings]
        XCTAssertTrue(button.waitForExistence(timeout: 20))
        let privacy = app.alerts.matching(NSPredicate(format: "label CONTAINS 'Google Analytics'")).firstMatch
        if privacy.exists {
            privacy.buttons[language == "vi" ? "Hủy" : "Cancel"].tap()
        }
        button.tap()
        XCTAssertTrue(app.navigationBars[settings].waitForExistence(timeout: 10))
        return app
    }

    private func assertName(_ name: String, in app: XCUIApplication) {
        let field = app.staticTexts["account-ai-plan-name"]
        let updated = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == %@", name), object: field)
        XCTAssertEqual(XCTWaiter.wait(for: [updated], timeout: 12), .completed)
    }

    private func openPlans(_ app: XCUIApplication, server: PlanServer, language: String) {
        let button = app.buttons["account-ai-plans"]
        XCTAssertTrue(button.waitForExistence(timeout: 10))
        XCTAssertEqual(button.label, language == "vi" ? "Xem Startup AI Plan" : "See Startup AI Plan")
        XCTAssertTrue(button.isHittable)
        XCTAssertGreaterThanOrEqual(button.frame.height, 44)
        XCTAssertLessThanOrEqual(button.frame.maxX, app.frame.maxX)
        capture(app, name: language + "-plans")
        button.tap()
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 15))
        XCTAssertEqual(XCTWaiter.wait(for: [server.visited], timeout: 45), .completed)
        capture(safari, name: language + "-browser")
        app.activate()
    }

    func testBrowserHandoffAndAccountRefresh() throws {
        let server = try PlanServer(language: "en", updatedPlan: "Studio")
        defer { server.listener.cancel() }
        let app = openSettings("allowed", port: try server.start())
        assertName("Starter", in: app)
        openPlans(app, server: server, language: "en")
        assertName("Studio", in: app)
        capture(app, name: "en-refreshed")
    }

    func testVietnameseHandoffAtLargeTypeDoesNotAssumePayment() throws {
        let server = try PlanServer(language: "vi", updatedPlan: nil)
        defer { server.listener.cancel() }
        let app = openSettings("allowed", port: try server.start(), language: "vi")
        assertName("Starter", in: app)
        openPlans(app, server: server, language: "vi")
        XCTAssertTrue(app.staticTexts["Không xem được dữ liệu"].waitForExistence(timeout: 12))
        XCTAssertFalse(app.staticTexts["Starter"].exists)
        capture(app, name: "vi-unavailable")
    }

    func testBillingOpensInSafariAndDoesNotChangeThePlan() throws {
        let signedOut = openSettings("signedOut", port: 1, language: "vi")
        XCTAssertFalse(signedOut.buttons["account-ai-billing"].exists)
        XCTAssertFalse(signedOut.buttons["account-ai-credits"].exists)
        XCTAssertFalse(signedOut.buttons["account-ai-plans"].exists)
        signedOut.terminate()

        let server = try PlanServer(language: "vi", updatedPlan: "Starter", section: .billing)
        defer { server.listener.cancel() }
        let app = openSettings("allowed", port: try server.start(), language: "vi")
        assertName("Starter", in: app)
        let button = app.buttons["account-ai-billing"]
        XCTAssertTrue(button.waitForExistence(timeout: 10))
        XCTAssertEqual(button.label, "Thanh toán")
        if !button.isHittable { app.swipeUp() }
        XCTAssertTrue(button.isHittable)
        button.tap()
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 15))
        XCTAssertEqual(XCTWaiter.wait(for: [server.visited], timeout: 45), .completed)
        app.activate()
        XCTAssertEqual(XCTWaiter.wait(for: [server.refreshed], timeout: 12), .completed)
        assertName("Starter", in: app)
    }

    func testCreditsOpenTheLocalizedTopUpPage() throws {
        let server = try PlanServer(language: "vi", updatedPlan: "Starter", section: .credits)
        defer { server.listener.cancel() }
        let app = openSettings("allowed", port: try server.start(), language: "vi")
        assertName("Starter", in: app)
        let button = app.buttons["account-ai-credits"]
        XCTAssertTrue(button.waitForExistence(timeout: 10))
        XCTAssertEqual(button.label, "Mua thêm Startup AI Credit")
        if !button.isHittable { app.swipeUp() }
        XCTAssertTrue(button.isHittable)
        button.tap()
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 15))
        XCTAssertEqual(XCTWaiter.wait(for: [server.visited], timeout: 45), .completed)
        app.activate()
        XCTAssertEqual(XCTWaiter.wait(for: [server.refreshed], timeout: 12), .completed)
        assertName("Starter", in: app)
    }

    func testStorefrontChangesBetweenDisplayAndTap() throws {
        let server = try PlanServer(language: "en", updatedPlan: nil)
        defer { server.listener.cancel() }
        let app = openSettings("changed", port: try server.start())
        assertName("Starter", in: app)
        let button = app.buttons["account-ai-plans"]
        button.tap()
        XCTAssertTrue(button.waitForNonExistence(timeout: 5))
        XCTAssertEqual(app.state, .runningForeground)
    }

    func testUnknownForeignAndOfflineDoNotOfferPlans() {
        for scenario in ["unknown", "abroad", "offline"] {
            let app = openSettings(scenario, port: 1)
            XCTAssertFalse(app.buttons["account-ai-plans"].waitForExistence(timeout: 2), scenario)
            XCTAssertFalse(app.buttons["account-ai-billing"].exists)
            XCTAssertFalse(app.buttons["account-ai-credits"].exists)
            app.terminate()
        }
    }

    private func capture(_ app: XCUIApplication, name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}

private final class PlanServer {
    enum Section: String { case plans, billing, credits }
    private let section: Section
    let listener: NWListener
    let visited = XCTestExpectation(description: "Safari loaded the expected account section")
    private let queue = DispatchQueue(label: "ai-plans.local-test")
    private let language: String
    private let updatedPlan: String?
    let refreshed = XCTestExpectation(description: "Account status requested again after Safari")
    private var didVisit = false
    private var didRefresh = false

    init(language: String, updatedPlan: String?, section: Section = .plans) throws {
        self.section = section
        self.language = language
        self.updatedPlan = updatedPlan
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        listener = try NWListener(using: parameters)
    }

    func start() throws -> UInt16 {
        let ready = XCTestExpectation(description: "Local plan server started")
        listener.stateUpdateHandler = { if case .ready = $0 { ready.fulfill() } }
        listener.newConnectionHandler = { [weak self] connection in
            guard let self else { return }
            connection.start(queue: queue)
            connection.receive(minimumIncompleteLength: 1, maximumLength: 8192) { data, _, _, _ in
                let request = String(decoding: data ?? Data(), as: UTF8.self)
                let path = request.split(separator: " ").dropFirst().first.map(String.init)
                let (status, body) = self.response(to: path)
                let response = "HTTP/1.1 \(status)\r\nContent-Type: text/html\r\nCache-Control: no-store\r\nContent-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n\(body)"
                connection.send(content: Data(response.utf8), completion: .contentProcessed { _ in connection.cancel() })
            }
        }
        listener.start(queue: queue)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 10), .completed)
        return try XCTUnwrap(listener.port?.rawValue)
    }

    private func response(to path: String?) -> (String, String) {
        switch path {
        case "/status":
            if !didVisit { return ("200 OK", "Starter") }
            if !didRefresh { didRefresh = true; refreshed.fulfill() }
            if let updatedPlan { return ("200 OK", updatedPlan) }
            return ("503 Unavailable", "")
        case "/?lang=\(language)":
            let title = language == "vi" ? "Trang thử nghiệm Startup AI Plan" : "Startup AI Plan test page"
            return ("200 OK", """
                <meta charset="utf-8"><meta name="viewport" content="width=device-width">
                <h1 id="plans">\(title)</h1>
                <script>if(location.hash==='#\(section.rawValue)') fetch('/visited')</script>
                """)
        case "/visited":
            if !didVisit {
                didVisit = true
                visited.fulfill()
            }
            return ("200 OK", "")
        default:
            return ("404 Not Found", "")
        }
    }
}
#endif
