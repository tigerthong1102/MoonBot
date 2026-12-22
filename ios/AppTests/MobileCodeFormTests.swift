import XCTest
import CompanionCore
@testable import StartupBot

final class MobileCodeFormTests: XCTestCase {
    func testEmailCodeReadinessTracksEditsAndPastedValues() {
        var form = MobileCodeForm()
        form.receivedCodeResponse(desktopHandoff: false)
        for value in ["0", "0123456", "012345678", "0123456a", "0123456²", "0123 4567"] {
            form.code = value
            XCTAssertFalse(form.canSubmit(hasDeviceApproval: false))
        }
        for value in ["  01234567\n", "０１２３４５６７", "٠١٢٣٤٥٦٧"] {
            form.code = value
            XCTAssertEqual(form.emailCode, "01234567")
            XCTAssertTrue(form.canSubmit(hasDeviceApproval: false))
        }
        form.code = "0123456"
        XCTAssertFalse(form.canSubmit(hasDeviceApproval: false))
        form.code += "7"
        XCTAssertTrue(form.canSubmit(hasDeviceApproval: false))
    }

    func testAccountChatNeedsACodeOrApprovalWithoutOptingIntoDesktopTasks() {
        var form = MobileCodeForm()
        XCTAssertTrue(form.canSubmit(hasDeviceApproval: false))
        form.receivedCodeResponse(desktopHandoff: true)
        XCTAssertFalse(form.canSubmit(hasDeviceApproval: false))
        form.code = "   "
        XCTAssertFalse(form.canSubmit(hasDeviceApproval: false))
        XCTAssertTrue(form.canSubmit(hasDeviceApproval: true))
        form.code = "12345678"
        XCTAssertTrue(form.canSubmit(hasDeviceApproval: false))
        XCTAssertFalse(form.allowDrafts)
    }

    func testUncertainDeliveryAcceptsACodeWithFreshConsent() {
        for reason: MobileAuthFailure? in [.sendUnconfirmed, .unavailable, nil] {
            var form = MobileCodeForm()
            form.receivedCodeResponse(desktopHandoff: true)
            form.code = "123456"
            form.allowDrafts = true
            form.failedCodeRequest(reason)
            XCTAssertTrue(form.acceptsCode)
            XCTAssertFalse(form.handoffAvailable)
            XCTAssertFalse(form.allowDrafts)
            XCTAssertFalse(form.canSubmit(hasDeviceApproval: false))
            XCTAssertTrue(form.code.isEmpty)
        }
    }

    func testRecoveryRetainsSeparateAddressesAndCapabilities() {
        var recovery = MobileCodeRecovery()
        recovery.remember("a@example.com", handoff: true)
        recovery.remember("b@example.com", handoff: false)
        XCTAssertEqual(recovery.handoff(for: " A@EXAMPLE.COM "), true)
        XCTAssertEqual(recovery.handoff(for: "b@example.com"), false)
        XCTAssertNil(recovery.handoff(for: "other@example.com"))
    }

    func testEmailValidationRejectsMalformedAddresses() {
        XCTAssertFalse(MobileCodeForm.validEmail("not-an-email"))
        XCTAssertFalse(MobileCodeForm.validEmail("user@example"))
        XCTAssertTrue(MobileCodeForm.validEmail(" user@example.com "))
    }

    func testDeniedRequestCannotRestoreAnEmailCodeOrCarryOverHandoff() {
        for reason in [MobileAuthFailure.browserRequired, .codeDenied] {
            var form = MobileCodeForm()
            var recovery = MobileCodeRecovery()
            recovery.remember("a@example.com", handoff: true)
            recovery.remember("b@example.com", handoff: false)
            form.receivedCodeResponse(desktopHandoff: true)
            form.allowDrafts = true
            form.code = "12345678"
            form.failedCodeRequest(reason)
            recovery.forget(" A@EXAMPLE.COM ")
            XCTAssertFalse(form.acceptsCode)
            XCTAssertFalse(form.allowDrafts)
            XCTAssertTrue(form.code.isEmpty)
            XCTAssertNil(recovery.handoff(for: "a@example.com"))
            XCTAssertEqual(recovery.handoff(for: "b@example.com"), false)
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
