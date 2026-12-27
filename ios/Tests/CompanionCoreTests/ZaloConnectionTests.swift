import Foundation
import XCTest
@testable import CompanionCore

final class ZaloConnectionTests: XCTestCase {
    private func decode(_ json: String) throws -> ZaloConnection {
        try JSONDecoder().decode(ZaloConnection.self, from: Data(json.utf8))
    }

    func testApprovalUsesVerifiedBotAndOwnerWithoutResendingToken() throws {
        let owner = try decode(#"{"phase":"overview","binding":"b","slot":"main","accounts":[]}"#)
        let bot = try decode(#"{"phase":"candidate","id":"c","accountId":"17","slot":"main","terms":["a"],"termsVersion":"v","providerPlan":true}"#)
        let check = try ZaloConnection.Request.verify(owner: owner, token: "17:fixture", language: "vi").body()
        XCTAssertEqual(check["action"] as? String, "begin")
        XCTAssertNil(check["consent"])
        let approved = try ZaloConnection.Request.approve(owner: owner, candidate: bot).body()
        XCTAssertNil(approved["token"])
        XCTAssertEqual(approved["binding"] as? String, "b")
        XCTAssertEqual(approved["accountId"] as? String, "17")
        XCTAssertEqual(approved["consent"] as? Bool, true)
        let other = try decode(#"{"phase":"overview","binding":"b","slot":"shop2"}"#)
        XCTAssertThrowsError(try ZaloConnection.Request.approve(owner: other, candidate: bot).body())
        XCTAssertThrowsError(try ZaloConnection.Request.approve(owner: owner, candidate: owner).body())
        XCTAssertThrowsError(try ZaloConnection.Request.verify(owner: owner, token: "bad token", language: "en").body())
    }
}
