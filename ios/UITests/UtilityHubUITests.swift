import XCTest

@MainActor
final class UtilityHubUITests: XCTestCase {
    private func launch(standalone: Bool, language: String = "en", locale: String? = nil, arguments: [String] = []) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = [
            "-startupbot.ga4.optIn", "NO", "-store-preview", "-threads-preview",
            "-AppleLanguages", "(\(language))", "-AppleLocale", locale ?? language,
            "-companion.prefs.language", language, "-companion.prefs.islandIntro", "never",
            "-companion.onboarding.welcomeSeen", "YES", "-companion.onboarding.notificationsSeen", "YES"
        ]
        app.launchArguments += arguments
        if standalone { app.launchArguments.append("-standalone-threads-preview") }
        if language == "vi" {
            app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityM"]
        }
        app.launch()
        return app
    }

    private func capture(_ name: String, _ app: XCUIApplication) {
        let image = XCTAttachment(screenshot: app.screenshot())
        image.name = name
        image.lifetime = .keepAlways
        add(image)
    }

    func testVietnameseZaloOpensInAppBeforeOtherProviders() {
        let app = launch(standalone: true, language: "vi", locale: "vi_VN")
        let tab = app.primaryTab("Kết nối")
        XCTAssertTrue(tab.waitForExistence(timeout: 8))
        tab.tap()
        let add = app.buttons["hub-add-app"]
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        add.tap()
        let zalo = app.buttons["shop-open-zalo"].firstMatch
        XCTAssertTrue(zalo.waitForExistence(timeout: 5))
        XCTAssertTrue(zalo.isHittable)
        XCTAssertGreaterThanOrEqual(zalo.frame.height, 44)
        let misa = app.buttons["catalog-misa-api"].firstMatch
        if misa.exists { XCTAssertLessThan(zalo.frame.minY, misa.frame.minY) }
        capture("Vietnamese Zalo first", app)
        zalo.tap()
        let close = app.buttons["zalo-close"]
        XCTAssertTrue(close.waitForExistence(timeout: 5))
        XCTAssertEqual(app.state, .runningForeground)
        XCTAssertTrue(app.secureTextFields["zalo-token"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["zalo-approve"].firstMatch.exists)
        let bot = app.buttons["Mã Bot (Token)"].firstMatch
        let oa = app.buttons["API Zalo OA"].firstMatch
        for method in [bot, oa] {
            XCTAssertTrue(method.waitForExistence(timeout: 5))
            XCTAssertTrue(method.isHittable)
            XCTAssertGreaterThanOrEqual(method.frame.height, 44)
            XCTAssertGreaterThanOrEqual(method.frame.width, 44)
        }
        XCTAssertTrue(bot.isSelected)
        XCTAssertFalse(bot.frame.intersects(oa.frame))
        XCTAssertEqual(bot.frame.midY, oa.frame.midY, accuracy: 1)
        XCTAssertLessThanOrEqual(bot.frame.maxX, oa.frame.minX)
        oa.tap()
        XCTAssertTrue(app.secureTextFields["zalo-token"].firstMatch.waitForNonExistence(timeout: 5))
        XCTAssertTrue(oa.isSelected)
        bot.tap()
        XCTAssertTrue(app.secureTextFields["zalo-token"].firstMatch.waitForExistence(timeout: 5))
        capture("Vietnamese Zalo approval required", app)
        let guide = app.buttons["zalo-token-guide"].firstMatch
        XCTAssertTrue(guide.waitForExistence(timeout: 5))
        XCTAssertTrue(guide.isHittable)
        guide.tap()
        let step = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Zalo Bot Manager")).firstMatch
        XCTAssertTrue(step.waitForExistence(timeout: 5))
        XCTAssertEqual(app.state, .runningForeground)
        XCTAssertFalse(app.buttons["zalo-approve"].firstMatch.exists)
        XCTAssertTrue(app.secureTextFields["zalo-token"].firstMatch.isEnabled)
        XCTAssertFalse(app.staticTexts["zalo-error"].exists)
        XCTAssertFalse(app.buttons["Tải lại"].exists)
        XCTAssertFalse(app.buttons["zalo-verify"].firstMatch.isEnabled)
        capture("Vietnamese Zalo token guide", app)
        guide.tap()
        XCTAssertTrue(step.waitForNonExistence(timeout: 5))
        close.tap()
        XCTAssertTrue(zalo.waitForExistence(timeout: 5))
    }

    func testZaloTokenEntryReturnsAfterSwitchingApps() {
        let app = launch(standalone: true, language: "vi", locale: "vi_VN")
        let tab = app.primaryTab("Kết nối")
        XCTAssertTrue(tab.waitForExistence(timeout: 8))
        tab.tap()
        let add = app.buttons["hub-add-app"]
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        add.tap()
        let zalo = app.buttons["shop-open-zalo"].firstMatch
        XCTAssertTrue(zalo.waitForExistence(timeout: 5))
        zalo.tap()
        let field = app.secureTextFields["zalo-token"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 6) || app.state == .runningBackgroundSuspended)
        app.activate()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 6))
        XCTAssertTrue(field.waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["zalo-close"].exists)
    }

    func testVietnamesePrinterSearchDoesNotRequireComputerPairingToOpenSetup() {
        let app = launch(standalone: true, language: "vi", locale: "vi_VN")
        let tab = app.primaryTab("Kết nối")
        XCTAssertTrue(tab.waitForExistence(timeout: 8))
        tab.tap()
        let add = app.buttons["hub-add-app"]
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        add.tap()
        let search = app.textFields["connector-catalog-search"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("POS")
        let results = app.descendants(matching: .any)
        XCTAssertTrue(results.matching(identifier: "shop-open-pos").firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(results.matching(identifier: "catalog-card-slack").firstMatch.exists)
        XCTAssertFalse(app.buttons["hub-apps-choose-computer"].exists)
        let clear = app.buttons["Xóa"]
        XCTAssertTrue(clear.isHittable)
        clear.tap()
        search.tap()
        search.typeText("may in")
        XCTAssertEqual(search.value as? String, "may in")
        let printer = app.descendants(matching: .any).matching(identifier: "shop-open-printer").firstMatch
        XCTAssertTrue(printer.waitForExistence(timeout: 5))
        XCTAssertTrue(printer.label.contains("Máy in (Thử nghiệm)"))
        XCTAssertTrue(printer.isHittable)
        XCTAssertGreaterThanOrEqual(printer.frame.height, 44)
        XCTAssertFalse(app.buttons["hub-apps-choose-computer"].exists)
        XCTAssertFalse(app.buttons["retry-connected-apps"].exists)
        capture("Vietnamese printer search", app)
        printer.tap()
        XCTAssertTrue(app.buttons["retail-airprint"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["retail-close"].exists)
        XCTAssertFalse(app.buttons["hub-apps-choose-computer"].exists)
        XCTAssertEqual(app.state, .runningForeground)
        app.buttons["retail-close"].tap()
        XCTAssertTrue(printer.waitForExistence(timeout: 5))
    }

    func testPhoneAccountAppPathAndSearchReturnToTheHub() {
        let app = launch(standalone: true)
        let tabs = app.primaryTabs
        XCTAssertTrue(tabs.buttons.matching(identifier: "AI Agents").firstMatch.waitForExistence(timeout: 8))
        XCTAssertFalse(tabs.buttons.matching(identifier: "Search").firstMatch.exists)
        tabs.buttons.matching(identifier: "Connect").firstMatch.tap()
        let add = app.buttons["hub-add-app"]
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        XCTAssertGreaterThanOrEqual(add.frame.width, 44)
        XCTAssertGreaterThanOrEqual(add.frame.height, 44)
        XCTAssertFalse(app.textFields["connector-catalog-search"].exists)
        XCTAssertTrue(app.buttons["hub-start-zalo"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.descendants(matching: .any).matching(identifier: "catalog-card-googlesheets").firstMatch.exists)
        XCTAssertFalse(app.buttons["connect-ai"].exists)
        XCTAssertFalse(app.buttons["direct-chat-open"].exists)
        XCTAssertFalse(app.buttons["hub-apps-choose-computer"].exists)
        capture("Apps only", app)
        XCTAssertFalse(app.staticTexts["Connected"].exists, "Discovery does not prove a connected account")
        add.tap()
        let catalog = app.textFields["connector-catalog-search"]
        XCTAssertTrue(catalog.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "catalog-connect-")).firstMatch.exists)
        capture("Native app catalogue - phone only", app)
        catalog.tap()
        catalog.typeText("Google Sheets")
        let sheet = app.descendants(matching: .any).matching(identifier: "catalog-card-googlesheets").firstMatch
        XCTAssertTrue(sheet.waitForExistence(timeout: 5))
        XCTAssertTrue((sheet.value as? String ?? sheet.label).contains("Open in browser"))
        XCTAssertFalse(app.descendants(matching: .any).matching(identifier: "catalog-card-notion").firstMatch.exists)
        XCTAssertGreaterThanOrEqual(sheet.frame.height, 44)
        XCTAssertFalse(app.buttons["hub-apps-choose-computer"].exists)
        sheet.tap()
        let browser = app.buttons["catalog-browser-open-googlesheets"]
        XCTAssertTrue(browser.waitForExistence(timeout: 5))
        XCTAssertGreaterThanOrEqual(browser.frame.height, 44)
        XCTAssertTrue(app.staticTexts["app.startupbot.ai"].exists)
        XCTAssertTrue(app.staticTexts["Connect through Composio. This connection is for your web session only."].exists)
        XCTAssertFalse(app.navigationBars["Computers"].exists)
        XCTAssertFalse(app.staticTexts["Connected"].exists)
        capture("Google Sheets web setup", app)
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(catalog.waitForExistence(timeout: 5))
        if app.buttons["Clear"].isHittable { app.buttons["Clear"].tap() }
        app.navigationBars["Connect Apps"].buttons.element(boundBy: 0).tap()
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        XCTAssertFalse(catalog.exists)
        let search = app.buttons["open-roster-search"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        let field = app.textFields["roster-search"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.typeText("@pep")
        XCTAssertTrue(app.buttons["roster-bot.preview-pepper"].waitForExistence(timeout: 5))
        app.buttons["Cancel"].tap()
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        XCTAssertFalse(catalog.exists)
        XCTAssertTrue(tabs.buttons.matching(identifier: "Connect").firstMatch.isSelected)
        XCTAssertFalse(field.exists)
    }

    #if DEBUG && MOBILE_CHAT_FIXTURE && targetEnvironment(simulator)
    func testVietnamRanksMisaFirstAndClearsVerifiedFields() {
        checkAccountingPreview(vietnam: true)
    }

    func testOtherRegionsKeepMisaAfterStripeAndClearRejectedFields() {
        checkAccountingPreview(vietnam: false)
    }

    private func checkAccountingPreview(vietnam: Bool) {
        let app = launch(standalone: true, locale: vietnam ? "en_VN" : "en_US",
                         arguments: vietnam ? ["--startupbot-test-accounting-success"] : [])
        let tab = app.primaryTab("Connect")
        XCTAssertTrue(tab.waitForExistence(timeout: 8))
        XCTAssertTrue(tab.wait(for: \.isHittable, toEqual: true, timeout: 8))
        tab.tap()
        XCTAssertTrue(tab.wait(for: \.isSelected, toEqual: true, timeout: 8))
        let add = app.buttons["hub-add-app"]
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        XCTAssertTrue(add.wait(for: \.isHittable, toEqual: true, timeout: 5))
        let misa = app.buttons["catalog-misa-api"]
        XCTAssertFalse(misa.exists)
        add.tap()
        let search = app.textFields["connector-catalog-search"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("Finance")
        let stripe = app.descendants(matching: .any).matching(identifier: "catalog-card-stripe").firstMatch
        XCTAssertTrue(misa.waitForExistence(timeout: 5))
        XCTAssertTrue(stripe.waitForExistence(timeout: 5))
        if vietnam { XCTAssertLessThan(misa.frame.midY, stripe.frame.midY) }
        else { XCTAssertGreaterThan(misa.frame.midY, stripe.frame.midY) }
        capture(vietnam ? "Finance VN" : "Finance US", app)
        // Check the live button after the screenshot, with search still focused.
        XCTAssertTrue(misa.wait(for: \.isEnabled, toEqual: true, timeout: 5))
        XCTAssertTrue(misa.wait(for: \.isHittable, toEqual: true, timeout: 5))
        misa.tap()
        let submit = app.buttons["misa-test"]
        XCTAssertTrue(submit.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["misa-paste"].exists)
        let fields = [("misa-app", "sample"), ("misa-company", "demo"), ("misa-code", "synthetic")]
        for (name, value) in fields {
            let input = app.secureTextFields[name]
            XCTAssertFalse(submit.isEnabled)
            input.tap()
            input.typeText(value)
        }
        XCTAssertTrue(submit.isEnabled)
        submit.tap()
        let message = vietnam ? "Access verified. Nothing was saved." : "Could not verify access. Check the codes and try again."
        XCTAssertTrue(app.staticTexts[message].waitForExistence(timeout: 5))
        XCTAssertFalse(submit.isEnabled)
        for (name, _) in fields {
            let input = app.secureTextFields[name]
            XCTAssertEqual(input.value as? String ?? "", input.placeholderValue ?? "")
        }
        if !vietnam { XCTAssertTrue(app.buttons["misa-paste"].exists) }
        capture(vietnam ? "Verified and cleared" : "Rejected and cleared", app)
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(misa.waitForExistence(timeout: 5))
        app.navigationBars["Connect Apps"].buttons.element(boundBy: 0).tap()
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        XCTAssertFalse(misa.exists)
    }
    #endif

    func testAddAppOpensMaskedAccountingFieldsWithoutSubmittingOrSaving() {
        let app = launch(standalone: true)
        let tab = app.primaryTab("Connect")
        XCTAssertTrue(tab.waitForExistence(timeout: 8))
        tab.tap()
        let add = app.buttons["hub-add-app"]
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Connect Apps"].exists)
        add.tap()
        let search = app.textFields["connector-catalog-search"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["direct-chat-open"].exists)
        XCTAssertFalse(app.secureTextFields["misa-code"].exists)
        search.tap()
        search.typeText("MISA")
        let misa = app.buttons["catalog-misa-api"]
        XCTAssertTrue(misa.waitForExistence(timeout: 5))
        misa.tap()
        let code = app.secureTextFields["misa-code"]
        XCTAssertTrue(code.waitForExistence(timeout: 5))
        XCTAssertTrue(app.secureTextFields["misa-company"].exists && app.secureTextFields["misa-app"].exists)
        XCTAssertFalse(app.buttons["misa-test"].isEnabled)
        code.tap()
        code.typeText("synthetic")
        XCTAssertFalse(app.buttons["misa-test"].isEnabled)
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(misa.waitForExistence(timeout: 5))
        misa.tap()
        XCTAssertTrue(code.waitForExistence(timeout: 5))
        XCTAssertEqual(code.value as? String ?? "", code.placeholderValue ?? "")
    }

    func testPairedAdminOpensNativeAppCatalogWithoutPairingAgain() {
        let app = launch(standalone: false)
        let tab = app.primaryTab("Connect")
        XCTAssertTrue(tab.waitForExistence(timeout: 8))
        tab.tap()
        let add = app.buttons["hub-add-app"]
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        XCTAssertGreaterThanOrEqual(add.frame.width, 44)
        XCTAssertGreaterThanOrEqual(add.frame.height, 44)
        XCTAssertFalse(app.descendants(matching: .any).matching(identifier: "catalog-card-googlesheets").firstMatch.exists)
        add.tap()
        XCTAssertTrue(app.textFields["connector-catalog-search"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Refresh"].exists)
        let retry = app.buttons["retry-connected-apps"]
        XCTAssertTrue(retry.waitForExistence(timeout: 5))
        XCTAssertGreaterThanOrEqual(retry.frame.height, 44)
        retry.tap()
        XCTAssertTrue(retry.waitForExistence(timeout: 5))
        let refresh = app.buttons["Refresh"]
        XCTAssertTrue(refresh.isEnabled)
        refresh.tap()
        XCTAssertTrue(retry.waitForExistence(timeout: 5))
        capture("Paired catalog unavailable", app)
        XCTAssertFalse(app.buttons["hub-apps-choose-computer"].exists)
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "catalog-connect-")).firstMatch.exists)
        XCTAssertFalse(app.staticTexts["Connected"].exists)
    }

    func testAgentsCreateMenuShowsOnlySupportedActionsWithoutCreatingObjects() {
        let standalone = launch(standalone: true)
        let homeAdd = standalone.buttons["agents-create-menu"]
        XCTAssertTrue(homeAdd.waitForExistence(timeout: 5))
        let homeSearch = standalone.buttons["open-roster-search"]
        let homeSettings = standalone.buttons["Settings"]
        let createX = homeAdd.frame.midX
        XCTAssertLessThan(homeAdd.frame.midX, homeSearch.frame.midX)
        XCTAssertLessThan(homeSearch.frame.midX, homeSettings.frame.midX)
        homeAdd.tap()
        XCTAssertTrue(standalone.buttons["agents-twin"].waitForExistence(timeout: 5))
        XCTAssertTrue(standalone.buttons["account-agent-new"].exists)
        XCTAssertFalse(standalone.buttons["agents-council"].exists)
        let homeMenu = XCTAttachment(screenshot: standalone.screenshot())
        homeMenu.name = "Home creation menu"
        homeMenu.lifetime = .keepAlways
        self.add(homeMenu)
        standalone.buttons["account-group-new"].tap()
        XCTAssertTrue(standalone.alerts["New group"].waitForExistence(timeout: 5))
        standalone.alerts.buttons["Cancel"].tap()
        standalone.primaryTab("AI Agents").tap()
        let add = standalone.buttons["agents-create-menu"]
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        XCTAssertGreaterThanOrEqual(add.frame.width, 44)
        XCTAssertGreaterThanOrEqual(add.frame.height, 44)
        XCTAssertEqual(add.frame.midX, createX, accuracy: 1)
        XCTAssertLessThan(add.frame.midX, standalone.buttons["open-roster-search"].frame.midX)
        add.tap()
        XCTAssertTrue(standalone.buttons["account-agent-new"].waitForExistence(timeout: 5))
        XCTAssertFalse(standalone.buttons["account-agent-new"].isEnabled)
        XCTAssertTrue(standalone.buttons["account-group-new"].exists)
        XCTAssertTrue(standalone.buttons["account-group-new"].isHittable)
        XCTAssertFalse(standalone.buttons["New thread"].exists)
        XCTAssertTrue(standalone.buttons["agents-twin"].isHittable)
        XCTAssertFalse(standalone.buttons["agents-council"].exists)
        standalone.buttons["account-group-new"].tap()
        XCTAssertTrue(standalone.alerts["New group"].waitForExistence(timeout: 5))
        XCTAssertTrue(standalone.alerts.buttons["Retry"].isHittable)
        standalone.terminate()

        let paired = launch(standalone: false)
        let pairedCreate = paired.buttons["agents-create-menu"]
        XCTAssertTrue(pairedCreate.waitForExistence(timeout: 5))
        let homeX = pairedCreate.frame.midX
        pairedCreate.tap()
        let homeGroup = paired.buttons["New group"]
        XCTAssertTrue(homeGroup.waitForExistence(timeout: 5))
        XCTAssertTrue(paired.buttons["New AI Agent"].isHittable)
        XCTAssertTrue(paired.buttons["agents-twin"].isHittable)
        let homeActions = XCTAttachment(screenshot: paired.screenshot())
        homeActions.name = "Paired Home creation menu"
        homeActions.lifetime = .keepAlways
        self.add(homeActions)
        paired.coordinate(withNormalizedOffset: CGVector(dx: 0.05, dy: 0.55)).tap()
        XCTAssertTrue(homeGroup.waitForNonExistence(timeout: 5))
        paired.primaryTab("AI Agents").tap()
        let pairedAdd = paired.buttons["agents-create-menu"]
        XCTAssertTrue(pairedAdd.waitForExistence(timeout: 5))
        XCTAssertEqual(pairedAdd.frame.midX, homeX, accuracy: 1)
        XCTAssertFalse(paired.buttons["New group"].exists)
        pairedAdd.tap()
        XCTAssertTrue(paired.buttons["New AI Agent"].waitForExistence(timeout: 5))
        let group = paired.buttons["New group"]
        XCTAssertTrue(group.isHittable)
        XCTAssertGreaterThanOrEqual(group.frame.height, 44)
        XCTAssertLessThan(group.frame.midY, paired.buttons["New AI Agent"].frame.midY)
        XCTAssertTrue(paired.buttons["agents-twin"].isHittable)
        XCTAssertFalse(paired.buttons["New thread"].exists)
        XCTAssertFalse(paired.buttons.matching(NSPredicate(
            format: "label == %@ AND identifier != %@", "New section", "agents-organize-section"
        )).firstMatch.exists)
        let snapshot = XCTAttachment(screenshot: paired.screenshot())
        snapshot.name = "Agents creation menu"
        snapshot.lifetime = .keepAlways
        self.add(snapshot)
    }

    func testAIConnectionsUseDesktopShortcutsAndCorrectAPIForm() {
        let app = launch(standalone: true)
        let tab = app.primaryTab("Connect")
        XCTAssertTrue(tab.waitForExistence(timeout: 8))
        tab.tap()
        XCTAssertTrue(app.buttons["hub-utilities"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["connect-ai"].exists)
        XCTAssertFalse(app.buttons["hub-apps-choose-computer"].exists)
        app.buttons["hub-utilities"].tap()
        app.buttons["hub-ai"].tap()
        let more = app.buttons["ai-see-more"]
        let plan = app.buttons["desktop-provider-chatgpt"]
        let apiKey = app.buttons["mobile-provider-OpenAI"]
        XCTAssertTrue(apiKey.wait(for: \.isHittable, toEqual: true, timeout: 5))
        let hadToScroll = !plan.isHittable
        if !hadToScroll { XCTAssertLessThan(apiKey.frame.maxY, plan.frame.minY) }
        capture("Phone providers", app)
        for _ in 0..<4 where !more.isHittable { app.swipeUp() }
        XCTAssertTrue(plan.isHittable && more.isHittable)
        XCTAssertGreaterThanOrEqual(plan.frame.height, 44)
        XCTAssertFalse(app.buttons["desktop-provider-grokBuild"].exists)
        capture("Connect providers", app)
        plan.tap()
        XCTAssertTrue(app.buttons["provider-pair"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["provider-pair"].isHittable)
        let download = app.descendants(matching: .any)["desktop-download"]
        XCTAssertTrue(download.isHittable)
        XCTAssertLessThan(download.frame.height, 140)
        capture("Subscription connection", app)
        XCTAssertFalse(app.secureTextFields["direct-chat-key"].exists)
        app.buttons["provider-setup-close"].tap()
        more.tap()
        XCTAssertTrue(app.buttons["desktop-provider-grokBuild"].waitForExistence(timeout: 5))
        capture("Desktop choices", app)
        let search = app.searchFields.firstMatch
        for _ in 0..<4 where !search.isHittable { app.swipeDown() }
        search.tap()
        search.typeText("Claude")
        let api = app.buttons["mobile-provider-Claude"]
        XCTAssertTrue(api.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["desktop-provider-claudeApi"].exists)
        capture("Search Claude", app)
        api.tap()
        XCTAssertTrue(app.secureTextFields["direct-chat-key"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.buttons["direct-chat-model-picker"].value as? String, "claude-opus-5-6")
        XCTAssertFalse(app.buttons["direct-chat-save"].isEnabled)
        capture("Claude model selection", app)
    }

    func testFirstComputerOpensPairingFromConnectSettings() {
        let app = launch(standalone: true)
        defer { app.terminate() }
        let tab = app.primaryTab("Connect")
        XCTAssertTrue(tab.waitForExistence(timeout: 8))
        tab.tap()
        app.buttons["hub-utilities"].tap()
        let connect = app.buttons["hub-computers"]
        XCTAssertTrue(connect.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertEqual(connect.label, "Connect Computer")
        connect.tap()
        let cancel = app.buttons["Not now"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 5))
        XCTAssertFalse(app.navigationBars["Computers"].exists)
        cancel.tap()
        XCTAssertTrue(app.primaryTab("Home").waitForExistence(timeout: 8))
    }

    func testPhoneUtilitiesOpenTheRealDestinationsWithoutChangingTheAccount() {
        let app = launch(standalone: true, arguments: ["-computer-switcher-preview"])
        let tab = app.primaryTab("Connect")
        XCTAssertTrue(tab.waitForExistence(timeout: 8))
        tab.tap()
        app.buttons["hub-utilities"].tap()
        app.buttons["hub-ai"].tap()
        let router = app.buttons["mobile-provider-OpenRouter"]
        XCTAssertTrue(app.searchFields.firstMatch.waitForExistence(timeout: 5))
        app.searchFields.firstMatch.tap()
        app.searchFields.firstMatch.typeText("OpenRouter")
        XCTAssertTrue(router.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["desktop-provider-openrouter"].exists)
        XCTAssertEqual(app.buttons.matching(identifier: "mobile-provider-OpenRouter").count, 1)
        capture("Unique OpenRouter", app)
        router.tap()
        let account = app.buttons["hub-openrouter"]
        XCTAssertTrue(account.waitForExistence(timeout: 5))
        account.tap()
        XCTAssertTrue(account.waitForNonExistence(timeout: 5))
        let back = app.navigationBars["OpenRouter"].buttons["BackButton"].firstMatch
        XCTAssertTrue(back.wait(for: \.isHittable, toEqual: true, timeout: 5))
        back.tap()
        XCTAssertTrue(app.buttons["direct-chat-open"].waitForExistence(timeout: 5))
        app.buttons["direct-chat-open"].tap()
        XCTAssertTrue(app.buttons["direct-chat-save"].waitForExistence(timeout: 5))
        app.buttons["direct-chat-close"].tap()
        XCTAssertTrue(app.buttons["direct-chat-close"].waitForNonExistence(timeout: 5))
        app.buttons["provider-setup-close"].tap()
        XCTAssertTrue(app.buttons["provider-setup-close"].waitForNonExistence(timeout: 5))
        let directory = app.navigationBars["Connect AI"]
        let closeSearch = directory.buttons.matching(NSPredicate(format: "label IN %@", ["Close", "Cancel"])).firstMatch
        if closeSearch.isHittable { closeSearch.tap() }
        let returnToUtilities = directory.buttons["BackButton"].firstMatch
        XCTAssertTrue(returnToUtilities.wait(for: \.isHittable, toEqual: true, timeout: 5))
        returnToUtilities.tap()
        let destinations = [
            ("hub-today", "Today and reminders"),
            ("hub-schedules", "Scheduled AI"), ("hub-local-twin", "AI Twin"),
            ("hub-computers", "Computers"), ("hub-usage", "Balance and usage"), ("hub-settings", "Settings")
        ]
        for (id, title) in destinations {
            let row = app.buttons[id]
            for _ in 0..<4 where !(row.exists && row.isHittable) { app.swipeUp() }
            XCTAssertTrue(row.isHittable, "Route unavailable: " + id)
            row.tap()
            XCTAssertTrue(app.navigationBars[title].waitForExistence(timeout: 5), "Wrong destination: " + id)
            app.navigationBars.buttons.element(boundBy: 0).tap()
        }
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(tab.isSelected)
    }

    #if targetEnvironment(simulator)
    func testAppearanceChoicesPersistWhenTheSignedInPhoneRelaunches() throws {
        let app = launch(standalone: true)

        func choose(_ mode: String) {
            let tab = app.primaryTab("Connect")
            XCTAssertTrue(tab.waitForExistence(timeout: 8)); tab.tap()
            app.buttons["hub-utilities"].tap()
            let settings = app.buttons["hub-settings"]
            for _ in 0..<4 {
                if settings.exists && settings.isHittable { break }
                app.swipeUp()
            }
            XCTAssertTrue(settings.isHittable); settings.tap()
            let picker = app.buttons["settings-appearance-theme"]
            let bottom = app.frame.maxY - 44
            for _ in 0..<10 {
                if picker.exists && picker.frame.maxY <= bottom && picker.isHittable { break }
                let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.72))
                let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.40))
                start.press(forDuration: 0.1, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.15)
            }
            XCTAssertLessThanOrEqual(picker.frame.maxY, bottom)
            XCTAssertTrue(picker.isHittable); picker.tap()
            let option = app.buttons[mode]
            XCTAssertTrue(option.waitForExistence(timeout: 5)); option.tap()
            XCTAssertEqual(picker.value as? String, mode)
        }

        func relaunchAndMeasureHome() throws -> Double {
            app.terminate(); app.launch()
            XCTAssertTrue(app.primaryTab("Home").waitForExistence(timeout: 8))
            let image = try XCTUnwrap(app.screenshot().image.cgImage)
            var pixels = [UInt8](repeating: 0, count: 16 * 16 * 4)
            return try pixels.withUnsafeMutableBytes { storage in
                let context = try XCTUnwrap(CGContext(data: storage.baseAddress, width: 16, height: 16,
                    bitsPerComponent: 8, bytesPerRow: 64, space: CGColorSpaceCreateDeviceRGB(),
                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
                context.interpolationQuality = .high
                context.draw(image, in: CGRect(x: 0, y: 0, width: 16, height: 16))
                let rgb = storage.bindMemory(to: UInt8.self)
                let sum = stride(from: 0, to: rgb.count, by: 4).reduce(0) {
                    $0 + Int(rgb[$1]) + Int(rgb[$1 + 1]) + Int(rgb[$1 + 2])
                }
                return Double(sum) / (255 * 16 * 16 * 3)
            }
        }

        choose("Dark")
        XCTAssertLessThan(try relaunchAndMeasureHome(), 0.35)
        choose("Light")
        XCTAssertGreaterThan(try relaunchAndMeasureHome(), 0.65)
        choose("System")
    }
    #endif

    func testAIAgentsNameIsStableInVietnamese() {
        let app = launch(standalone: true, language: "vi")
        let tab = app.primaryTab("AI Agents")
        XCTAssertTrue(tab.waitForExistence(timeout: 8))
        tab.tap()
        XCTAssertTrue(app.buttons["agents-workspace-switch"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.buttons["agents-workspace-switch"].label, "AI Agents")
        app.primaryTab("Kết nối").tap()
        let add = app.buttons["hub-add-app"]
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        XCTAssertGreaterThanOrEqual(add.frame.width, 44)
        XCTAssertGreaterThanOrEqual(add.frame.height, 44)
        add.tap()
        let search = app.textFields["connector-catalog-search"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("Google Sheets")
        let sheet = app.descendants(matching: .any).matching(identifier: "catalog-card-googlesheets").firstMatch
        if !sheet.isHittable { app.swipeUp() }
        XCTAssertTrue(sheet.waitForExistence(timeout: 5))
        XCTAssertGreaterThanOrEqual(sheet.frame.height, 44)
        XCTAssertGreaterThan(sheet.frame.minX, 0)
        XCTAssertLessThanOrEqual(sheet.frame.maxX, app.frame.maxX)
        capture("Vietnamese Connect hub at accessibility size", app)
    }
}
