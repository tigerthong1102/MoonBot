import XCTest
import CompanionCore
@testable import StartupBot

final class MobileCodeFormTests: XCTestCase {
    func testDirectPasswordSignInAndEmailDeliveryHaveSeparateReadiness() {
        var form = MobileCodeForm()
        func ready(_ length: Int, factor: Bool? = nil, approved: Bool = false) -> Bool {
            form.canSignIn(passwordLength: length, needsFactor: factor != nil,
                           hasFactor: factor == true, hasDeviceApproval: approved)
        }
        XCTAssertFalse(form.usingEmailCode)
        XCTAssertFalse(ready(0))
        XCTAssertTrue(ready(1))
        XCTAssertTrue(ready(128))
        XCTAssertFalse(ready(129))
        XCTAssertFalse(ready(8, factor: false))
        XCTAssertTrue(ready(8, factor: true))
        XCTAssertTrue(ready(0, approved: true))
        form.beginCodeRequest()
        form.code = "01234567"
        XCTAssertTrue(form.usingEmailCode)
        XCTAssertFalse(ready(0))
        XCTAssertFalse(ready(8))
        XCTAssertFalse(ready(8, factor: true))
        XCTAssertFalse(ready(8, approved: true))
        form.receivedCodeResponse(desktopHandoff: false)
        XCTAssertTrue(form.usingEmailCode)
        XCTAssertTrue(ready(0))
        XCTAssertEqual(form.emailCode, "01234567")
        XCTAssertFalse(ready(0, factor: false))
        XCTAssertTrue(ready(0, factor: true))
        form.code = ""
        XCTAssertFalse(ready(8))
        XCTAssertTrue(ready(0, approved: true))
        form.failedCodeRequest(.codeDenied)
        XCTAssertFalse(form.usingEmailCode)
        XCTAssertFalse(ready(0))
        XCTAssertTrue(ready(8))
    }

    func testCodeEnteredDuringDeliveryIsReadyOnlyAfterResponse() {
        var form = MobileCodeForm()
        form.beginCodeRequest()
        form.code = "０１２３４５６７"
        XCTAssertTrue(form.requestingCode)
        XCTAssertFalse(form.acceptsCode)
        XCTAssertFalse(form.canSubmit(hasDeviceApproval: false))
        form.receivedCodeResponse(desktopHandoff: true)
        XCTAssertFalse(form.requestingCode)
        XCTAssertEqual(form.emailCode, "01234567")
        XCTAssertTrue(form.handoffAvailable)
        XCTAssertTrue(form.canSubmit(hasDeviceApproval: false))
        form.beginCodeRequest()
        XCTAssertTrue(form.code.isEmpty)
        XCTAssertFalse(form.handoffAvailable)
    }

    func testPendingCodeSurvivesUncertainDeliveryButNotARejectedRequest() {
        var form = MobileCodeForm()
        form.beginCodeRequest()
        form.code = "12345678"
        form.failedCodeRequest(.sendUnconfirmed)
        XCTAssertEqual(form.emailCode, "12345678")
        XCTAssertFalse(form.requestingCode)
        XCTAssertTrue(form.acceptsCode)
        form.beginCodeRequest()
        form.code = "87654321"
        form.failedCodeRequest(.rateLimited)
        XCTAssertFalse(form.requestingCode)
        XCTAssertFalse(form.acceptsCode)
        XCTAssertTrue(form.code.isEmpty)
    }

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

    func testAccountChatNeedsACodeOrApprovalAndTracksServerCapability() {
        var form = MobileCodeForm()
        XCTAssertTrue(form.canSubmit(hasDeviceApproval: false))
        form.receivedCodeResponse(desktopHandoff: true)
        XCTAssertFalse(form.canSubmit(hasDeviceApproval: false))
        form.code = "   "
        XCTAssertFalse(form.canSubmit(hasDeviceApproval: false))
        XCTAssertTrue(form.canSubmit(hasDeviceApproval: true))
        form.code = "12345678"
        XCTAssertTrue(form.canSubmit(hasDeviceApproval: false))
        XCTAssertTrue(form.handoffAvailable)
    }

    func testUncertainDeliveryAcceptsACodeWithoutAssumingHandoff() {
        for reason: MobileAuthFailure? in [.sendUnconfirmed, .unavailable, nil] {
            var form = MobileCodeForm()
            form.receivedCodeResponse(desktopHandoff: true)
            form.code = "123456"
            form.failedCodeRequest(reason)
            XCTAssertTrue(form.acceptsCode)
            XCTAssertFalse(form.handoffAvailable)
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
            form.code = "12345678"
            form.failedCodeRequest(reason)
            recovery.forget(" A@EXAMPLE.COM ")
            XCTAssertFalse(form.acceptsCode)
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
