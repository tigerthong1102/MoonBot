import XCTest
import CompanionCore
@testable import StartupBot

final class MobileCodeFormTests: XCTestCase {
    @MainActor
    func testWelcomeRequiresUsableStandaloneOrigin() {
        XCTAssertNotNil(MobileChatButton.connection(for: "https://mobile.example.invalid:39487/"))
        XCTAssertNil(MobileChatButton.connection(for: nil))
        for invalid in ["", "http://example.invalid", "https://", "https://user@example.invalid",
                        "https://example.invalid/login", "https://example.invalid?q=1", "https://example.invalid#fragment"] {
            XCTAssertNil(MobileChatButton.connection(for: invalid))
        }
    }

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
