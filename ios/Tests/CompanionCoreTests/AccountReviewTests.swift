import XCTest
@testable import CompanionCore

final class AccountReviewTests: XCTestCase {
    func testOnlyKnownCapabilityAndMaskedIdentity() throws {
        let json = #"{"version":1,"acceptanceState":"external_review_required","maskedEmail":"a***@e***"}"#
        XCTAssertEqual(try AccountReview.scope(Data(json.utf8), account: "alice").hint, "a***@e***")
        for (from, to) in [("1","2"), ("1","true"), ("external_review_required","complete"),
                           ("a***@e***","alice@example.test"), ("a***@e***","a***@e***\n")] {
            XCTAssertThrowsError(try AccountReview.scope(Data(json.replacingOccurrences(of: from, with: to).utf8), account: "alice"))
        }
        XCTAssertThrowsError(try AccountReview.scope(Data(json.utf8), account: ""))
    }

    func testOnlyPendingReceiptIsRecognized() throws {
        let id = UUID()
        let json = "{\"id\":\"\(id)\",\"state\":\"external_review_required\",\"gateway\":\"access_revoked_active_chat_removed\"}"
        XCTAssertEqual(try AccountReview.pendingID(Data(json.utf8)), id)
        for key in ["external_review_required", "access_revoked_active_chat_removed", id.uuidString] {
            XCTAssertThrowsError(try AccountReview.pendingID(Data(json.replacingOccurrences(of: key, with: "done").utf8)))
        }
        let receipt = String(repeating: "a", count: 41) + "_-"
        XCTAssertTrue(AccountReview.validReceipt(receipt))
        for bad in ["", receipt + " ", String(receipt.dropLast()), String(receipt.dropLast()) + "/", id.uuidString] {
            XCTAssertFalse(AccountReview.validReceipt(bad))
        }
    }
}

extension AccountReviewTests {
    func testReceiptIsAnonymousAndOnlyPostedToConfiguredOrigin() throws {
        var connection = try XCTUnwrap(Connection.parse("https://fixture.invalid"))
        let origin = try XCTUnwrap(connection.baseURL)
        connection.serverEnvironmentId = "startupbot-mobile:" + origin.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let anonymous = CompanionClient(connection: connection, token: nil)
        let signed = CompanionClient(connection: connection, token: "sb_mobile_fixture")
        let path = "/api/account-deletion/receipt", body = ["receipt": "synthetic"]
        let request = try anonymous.reviewRequest(at: origin, path: path, body: body)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertNil(request.url?.query)
        XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"))
        XCTAssertFalse(request.httpShouldHandleCookies)
        XCTAssertThrowsError(try signed.reviewRequest(at: origin, path: path, body: body))
        XCTAssertThrowsError(try anonymous.reviewRequest(at: origin, path: "/api/account-deletion/start", body: body))
        XCTAssertThrowsError(try signed.reviewRequest(at: URL(string: "https://other.invalid")!, path: "/api/mobile-history", body: nil))
        XCTAssertEqual(try signed.reviewRequest(at: origin, path: "/api/mobile-history", body: nil).httpMethod, "GET")
    }
}

extension AccountReviewTests {
    func testLostAcknowledgementCannotResubmitAndLookupNeedsTheSavedReceipt() throws {
        var attempt = AccountReview.Submission.ready
        XCTAssertTrue(attempt.begin())
        XCTAssertEqual(attempt, .sending)
        XCTAssertFalse(attempt.begin())
        attempt.finish(nil)
        XCTAssertEqual(attempt, .unknown)
        XCTAssertFalse(attempt.begin())
        attempt.finish(UUID())
        XCTAssertEqual(attempt, .unknown)
        let reopened = CompanionClient(connection: try XCTUnwrap(Connection.parse("https://fixture.invalid")), token: nil)
        let origin = try XCTUnwrap(reopened.connection.baseURL)
        let saved = String(repeating: "x", count: 43)
        let lookup = try reopened.reviewRequest(at: origin, path: "/api/account-deletion/receipt", body: ["receipt": saved])
        XCTAssertEqual(lookup.url?.path, "/api/account-deletion/receipt")
        XCTAssertNil(lookup.value(forHTTPHeaderField: "Authorization"))
        XCTAssertEqual(try JSONDecoder().decode([String:String].self, from: XCTUnwrap(lookup.httpBody)), ["receipt": saved])
        let id = UUID()
        let recovered = try JSONSerialization.data(withJSONObject: [
            "id": id.uuidString, "state": "external_review_required", "gateway": "access_revoked_active_chat_removed"
        ])
        XCTAssertEqual(try AccountReview.pendingID(recovered), id)
    }

    func testAcceptedStillRequiresExternalReview() {
        let id = UUID()
        var attempt = AccountReview.Submission.ready
        XCTAssertTrue(attempt.begin())
        attempt.finish(id)
        XCTAssertEqual(attempt, .pending(id))
        XCTAssertFalse(attempt.begin())
    }
}

extension AccountReviewTests {
    func testConfirmationRequiresEightASCIIDigits() {
        XCTAssertTrue(AccountReview.validCode("00123456"))
        for value in ["", "1234567", "123456789", "1234567a", "１２３４５６７８", "1234567\n"] {
            XCTAssertFalse(AccountReview.validCode(value))
        }
    }
}
