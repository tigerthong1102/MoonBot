import XCTest
import CompanionCore
@testable import StartupBot

final class MobileCodeFormTests: XCTestCase {
    func testUncertainDeliveryAcceptsACodeWithFreshConsent() {
        for reason: MobileAuthFailure? in [.sendUnconfirmed, .unavailable, nil] {
            var form = MobileCodeForm()
            form.receivedCodeResponse(desktopHandoff: true)
            form.code = "123456"
            form.saveHistory = true
            form.allowDrafts = true
            form.failedCodeRequest(reason)
            XCTAssertTrue(form.acceptsCode)
            XCTAssertFalse(form.handoffAvailable)
            XCTAssertFalse(form.allowDrafts)
            XCTAssertFalse(form.saveHistory)
            XCTAssertTrue(form.code.isEmpty)
        }
    }

    func testRateLimitedRequestReturnsToEmail() {
        var form = MobileCodeForm()
        form.receivedCodeResponse(desktopHandoff: true)
        form.failedCodeRequest(.rateLimited)
        XCTAssertFalse(form.acceptsCode)
        XCTAssertFalse(form.handoffAvailable)
    }
}
