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
        let field = app.staticTexts["account-ai-current"]
        let updated = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label CONTAINS %@", name), object: field)
        XCTAssertEqual(XCTWaiter.wait(for: [updated], timeout: 12), .completed)
    }

    private func compare(_ app: XCUIApplication, language: String, current: String = "Starter") {
        let button = app.buttons["account-ai-plans"]
        XCTAssertTrue(button.waitForExistence(timeout: 10))
        XCTAssertTrue(button.label.contains(language == "vi" ? "Gói và thanh toán" : "Plan & billing"))
        XCTAssertTrue(button.isHittable)
        XCTAssertGreaterThanOrEqual(button.frame.height, 44)
        XCTAssertLessThanOrEqual(button.frame.maxX, app.frame.maxX)
        button.tap()
        XCTAssertTrue(app.staticTexts["account-ai-current"].waitForExistence(timeout: 8))
        assertName(current, in: app)
        XCTAssertEqual(app.state, .runningForeground)
        let done = app.buttons["account-ai-done"]
        XCTAssertTrue(done.waitForExistence(timeout: 5))
        XCTAssertFalse(done.label.isEmpty)
        assertTapSize(done)
        capture(app, name: language + "-plans")
    }

    private func assertTapSize(_ button: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        let frame = button.frame
        XCTAssertGreaterThanOrEqual(frame.height, 44, file: file, line: line)
        XCTAssertGreaterThanOrEqual(frame.width, 44, file: file, line: line)
    }

    // Start the browser on an unrelated loopback page before measuring the
    // handoff. The first-purchase test still exercises a cold browser.
    private func prepareBrowser(_ server: PlanServer) throws -> UInt16 {
        continueAfterFailure = false
        let port = try server.start()
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        let url = try XCTUnwrap(URL(string: "http://127.0.0.1:\(port)/probe"))
        safari.open(url)
        XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 15), "Safari did not launch for the control page")
        XCTAssertEqual(XCTWaiter.wait(for: [server.browserReady], timeout: 45), .completed,
                       "WebKit did not run the control page before opening StartupBot")
        return port
    }

    private func assertBrowserOpened(_ server: PlanServer, file: StaticString = #filePath, line: UInt = #line) -> XCUIApplication {
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 15), "Safari did not open after tapping", file: file, line: line)
        XCTAssertEqual(XCTWaiter.wait(for: [server.visited], timeout: 45), .completed,
                       "Safari did not confirm the selected language and billing section", file: file, line: line)
        return safari
    }

    private func openPlans(_ app: XCUIApplication, server: PlanServer, language: String) {
        compare(app, language: language)
        XCTAssertFalse(app.buttons["account-ai-starter"].exists)
        let plus = app.buttons["account-ai-plus"]
        XCTAssertTrue(plus.waitForExistence(timeout: 8))
        XCTAssertTrue(plus.label.contains(language == "vi" ? "Nâng cấp" : "Upgrade"))
        assertTapSize(plus)
        plus.tap()
        let safari = assertBrowserOpened(server)
        capture(safari, name: language + "-browser")
        app.activate()
    }

    func testBrowserHandoffAndAccountRefresh() throws {
        let server = try PlanServer(language: "en", updatedPlan: "Plus")
        defer { server.listener.cancel() }
        let app = openSettings("allowed", port: try prepareBrowser(server))
        openPlans(app, server: server, language: "en")
        assertName("Plus", in: app)
        capture(app, name: "en-refreshed")
    }

    func testVietnameseHandoffAtLargeTypeDoesNotAssumePayment() throws {
        let server = try PlanServer(language: "vi", updatedPlan: nil)
        defer { server.listener.cancel() }
        let app = openSettings("allowed", port: try prepareBrowser(server), language: "vi")
        openPlans(app, server: server, language: "vi")
        assertName("Không xem được dữ liệu", in: app)
        XCTAssertFalse(app.buttons["account-ai-plus"].exists)
        XCTAssertFalse(app.buttons["account-ai-credits"].exists)
        XCTAssertTrue(app.buttons["account-ai-billing"].exists)
        capture(app, name: "vi-unavailable")
    }

    func testDisabledBillingRouteKeepsPricesReadOnlyOnUSStorefront() throws {
        let server = try PlanServer(language: "en", updatedPlan: nil, initialPlan: nil)
        defer { server.listener.cancel() }
        let app = openSettings("allowed", port: try server.start())
        compare(app, language: "en", current: "Data unavailable")
        for target in ["starter", "plus", "pro", "super", "max", "ultra", "billing", "credits"] {
            XCTAssertFalse(app.buttons["account-ai-" + target].exists)
        }
        for price in ["$10", "$20", "$50", "$100", "$200", "$500"] {
            XCTAssertTrue(app.staticTexts[price].exists)
        }
        XCTAssertEqual(app.state, .runningForeground)
    }

    func testBillingOpensInSafariAndDoesNotChangeThePlan() throws {
        let signedOut = openSettings("signedOut", port: 1, language: "vi")
        XCTAssertFalse(signedOut.buttons["account-ai-billing"].exists)
        XCTAssertFalse(signedOut.buttons["account-ai-credits"].exists)
        XCTAssertFalse(signedOut.buttons["account-ai-plans"].exists)
        signedOut.terminate()

        let server = try PlanServer(language: "vi", updatedPlan: "Starter", section: .billing)
        defer { server.listener.cancel() }
        let app = openSettings("allowed", port: try prepareBrowser(server), language: "vi")
        compare(app, language: "vi")
        let button = app.buttons["account-ai-billing"]
        XCTAssertTrue(button.waitForExistence(timeout: 10))
        XCTAssertTrue(button.label.contains("Xem hóa đơn"))
        if !button.isHittable { app.swipeUp() }
        XCTAssertTrue(button.isHittable)
        assertTapSize(button)
        button.tap()
        _ = assertBrowserOpened(server)
        app.activate()
        XCTAssertEqual(XCTWaiter.wait(for: [server.refreshed], timeout: 12), .completed)
        assertName("Starter", in: app)
    }

    func testCreditsOpenTheLocalizedTopUpPage() throws {
        let server = try PlanServer(language: "vi", updatedPlan: "renewing:Starter", section: .credits,
                                    initialPlan: "renewing:Starter")
        defer { server.listener.cancel() }
        let app = openSettings("allowed", port: try prepareBrowser(server), language: "vi")
        compare(app, language: "vi")
        let button = app.buttons["account-ai-credits"]
        XCTAssertTrue(button.waitForExistence(timeout: 10))
        XCTAssertTrue(button.label.contains("Mua thêm Startup AI Credit"))
        if !button.isHittable { app.swipeUp() }
        XCTAssertTrue(button.isHittable)
        assertTapSize(button)
        button.tap()
        _ = assertBrowserOpened(server)
        app.activate()
        XCTAssertEqual(XCTWaiter.wait(for: [server.refreshed], timeout: 12), .completed)
        assertName("Starter", in: app)
    }

    func testStorefrontChangesBetweenDisplayAndTap() throws {
        let server = try PlanServer(language: "en", updatedPlan: nil)
        defer { server.listener.cancel() }
        let app = openSettings("changed", port: try server.start())
        compare(app, language: "en")
        app.buttons["account-ai-plus"].tap()
        XCTAssertTrue(app.buttons["account-ai-plus"].waitForNonExistence(timeout: 5))
        XCTAssertFalse(app.buttons["account-ai-credits"].exists)
        XCTAssertFalse(app.buttons["account-ai-billing"].exists)
        assertName("Starter", in: app)
        XCTAssertEqual(app.state, .runningForeground)
    }

    func testAllSixPricesAreVisibleBeforeChoosingAPlan() throws {
        let server = try PlanServer(language: "en", updatedPlan: "Starter", section: .starter, initialPlan: "")
        defer { server.listener.cancel() }
        let app = openSettings("allowed", port: try server.start())
        compare(app, language: "en", current: "No active plan")
        XCTAssertFalse(app.buttons["account-ai-credits"].exists)
        XCTAssertTrue(app.buttons["account-ai-billing"].exists)
        for (tier, price) in [("Starter", 10), ("Plus", 20), ("Pro", 50), ("Super", 100), ("Max", 200), ("Ultra", 500)] {
            XCTAssertTrue(app.staticTexts[tier].exists)
            XCTAssertTrue(app.staticTexts["$\(price)"].exists)
            XCTAssertTrue(app.buttons["account-ai-" + tier.lowercased()].label.contains("Choose"))
        }
        XCTAssertEqual(app.state, .runningForeground)
        assertTapSize(app.buttons["account-ai-starter"])
        app.buttons["account-ai-starter"].tap()
        _ = assertBrowserOpened(server)
        app.activate()
        XCTAssertEqual(XCTWaiter.wait(for: [server.refreshed], timeout: 12), .completed)
        assertName("Starter", in: app)
    }

    func testPendingSuperUpgradeKeepsPlusWhileCheckoutIsUnpaid() throws {
        let server = try PlanServer(language: "en", updatedPlan: "Super", section: .superPlan, initialPlan: "plus-pending-super")
        defer { server.listener.cancel() }
        let app = openSettings("allowed", port: try prepareBrowser(server))
        compare(app, language: "en", current: "Startup AI Plus")
        let resume = app.buttons["account-ai-super"]
        XCTAssertTrue(resume.waitForExistence(timeout: 8))
        XCTAssertTrue(resume.label.contains("Continue"))
        XCTAssertTrue((resume.value as? String)?.contains("$100") == true)
        for target in ["starter", "plus", "pro", "max", "ultra", "credits"] {
            XCTAssertFalse(app.buttons["account-ai-" + target].exists)
        }
        if !resume.isHittable { app.swipeUp() }
        XCTAssertTrue(resume.isHittable)
        assertTapSize(resume)
        resume.tap()
        _ = assertBrowserOpened(server)
        app.activate()
        XCTAssertEqual(XCTWaiter.wait(for: [server.refreshed], timeout: 12), .completed)
        assertName("Super", in: app)
    }

    func testResumeCheckoutOnlyOpensThePreviouslySelectedPlan() throws {
        let server = try PlanServer(language: "en", updatedPlan: "Starter", section: .starter, initialPlan: "resume:starter")
        defer { server.listener.cancel() }
        let app = openSettings("allowed", port: try prepareBrowser(server))
        compare(app, language: "en", current: "No active plan")
        let resume = app.buttons["account-ai-starter"]
        XCTAssertTrue(resume.waitForExistence(timeout: 8))
        XCTAssertTrue(resume.label.contains("Continue"))
        XCTAssertTrue((resume.value as? String)?.contains("$10") == true)
        for target in ["plus", "pro", "super", "max", "ultra", "credits"] {
            XCTAssertFalse(app.buttons["account-ai-" + target].exists)
        }
        XCTAssertTrue(app.buttons["account-ai-billing"].exists)
        assertTapSize(resume)
        resume.tap()
        _ = assertBrowserOpened(server)
        app.activate()
        XCTAssertEqual(XCTWaiter.wait(for: [server.refreshed], timeout: 12), .completed)
        assertName("Starter", in: app)
    }

    func testRenewingPlusUsesTheCurrentTierForManagementAndOffersLowerPrices() throws {
        let server = try PlanServer(language: "en", updatedPlan: "renewing:Plus", section: .plus, initialPlan: "renewing:Plus")
        defer { server.listener.cancel() }
        let app = openSettings("allowed", port: try prepareBrowser(server))
        compare(app, language: "en", current: "Plus")
        XCTAssertTrue(app.buttons["account-ai-starter"].label.contains("Choose"))
        XCTAssertTrue(app.buttons["account-ai-pro"].label.contains("Upgrade"))
        let manage = app.buttons["account-ai-plus"]
        XCTAssertTrue(manage.label.contains("Manage"))
        assertTapSize(manage)
        manage.tap()
        _ = assertBrowserOpened(server)
    }

    func testVietnamAndUnknownStorefrontsCanCompareWithoutAnyExternalActions() throws {
        for scenario in ["abroad", "unknown"] {
            let server = try PlanServer(language: "vi", updatedPlan: nil)
            defer { server.listener.cancel() }
            let app = openSettings(scenario, port: try server.start(), language: "vi")
            compare(app, language: "vi")
            for target in ["starter", "plus", "pro", "super", "max", "ultra", "billing", "credits"] {
                XCTAssertFalse(app.buttons["account-ai-" + target].exists)
            }
            for price in ["$10", "$20", "$50", "$100", "$200", "$500"] {
                XCTAssertTrue(app.staticTexts[price].exists)
            }
            XCTAssertEqual(app.state, .runningForeground)
            app.terminate()
        }
    }

    func testOfflineDoesNotOfferPlans() {
        let app = openSettings("offline", port: 1)
        XCTAssertFalse(app.buttons["account-ai-plans"].waitForExistence(timeout: 2))
        XCTAssertFalse(app.buttons["account-ai-billing"].exists)
        XCTAssertFalse(app.buttons["account-ai-credits"].exists)
    }

    private func capture(_ app: XCUIApplication, name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}

private final class PlanServer {
    enum Section: String { case starter, plus, superPlan = "super", billing, credits }
    private let section: Section
    let listener: NWListener
    let browserReady = XCTestExpectation(description: "Safari executed the independent control page")
    private let pageID = UUID().uuidString
    private var didProbe = false
    let visited = XCTestExpectation(description: "Safari loaded the expected account section")
    private let queue = DispatchQueue(label: "ai-plans.local-test")
    private let language: String
    private let updatedPlan: String?
    private let initialPlan: String?
    let refreshed = XCTestExpectation(description: "Account status requested again after Safari")
    private var didVisit = false
    private var didRefresh = false

    init(language: String, updatedPlan: String?, section: Section = .plus, initialPlan: String? = "Starter") throws {
        self.initialPlan = initialPlan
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
            receiveRequest(on: connection)
        }
        listener.start(queue: queue)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 10), .completed)
        return try XCTUnwrap(listener.port?.rawValue)
    }

    private func receiveRequest(on connection: NWConnection, buffer: Data = Data()) {
        let remaining = 16_384 - buffer.count
        guard remaining > 0 else { connection.cancel(); return }
        connection.receive(minimumIncompleteLength: 1, maximumLength: remaining) { [weak self] data, _, complete, error in
            guard let self, let data, !data.isEmpty, error == nil else { connection.cancel(); return }
            let bytes = buffer + data
            guard let headers = bytes.range(of: Data([13, 10, 13, 10])) else {
                if complete { connection.cancel() }
                else { self.receiveRequest(on: connection, buffer: bytes) }
                return
            }
            let request = String(decoding: bytes[..<headers.lowerBound], as: UTF8.self)
            let path = request.split(separator: " ").dropFirst().first.map(String.init)
            let (status, body) = self.response(to: path)
            let response = "HTTP/1.1 \(status)\r\nContent-Type: text/html\r\nCache-Control: no-store\r\nContent-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n\(body)"
            connection.send(content: Data(response.utf8), completion: .contentProcessed { _ in connection.cancel() })
        }
    }

    private func response(to path: String?) -> (String, String) {
        switch path {
        case "/probe":
            return ("200 OK", "<script>fetch('/ready/\(pageID)')</script>")
        case "/ready/\(pageID)":
            if !didProbe { didProbe = true; browserReady.fulfill() }
            return ("200 OK", "")
        case "/status":
            guard let initialPlan else { return ("404 Not Found", "") }
            if !didVisit { return ("200 OK", initialPlan) }
            if !didRefresh { didRefresh = true; refreshed.fulfill() }
            if let updatedPlan { return ("200 OK", updatedPlan) }
            return ("503 Unavailable", "")
        case "/?lang=\(language)":
            let title = language == "vi" ? "Trang thử nghiệm Startup AI Plan" : "Startup AI Plan test page"
            return ("200 OK", """
                <meta charset="utf-8"><meta name="viewport" content="width=device-width">
                <h1 id="plans">\(title)</h1>
                <script>if(location.hash==='#\(section.rawValue)') fetch('/visited/\(pageID)')</script>
                """)
        case "/visited/\(pageID)":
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
