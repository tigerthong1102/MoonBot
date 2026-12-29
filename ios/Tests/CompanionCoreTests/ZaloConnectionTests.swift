import Foundation
import XCTest
@testable import CompanionCore

final class ZaloConnectionTests: XCTestCase {
    func testShareOnlyPricedCurrentSlipsAndClearSettledAlerts() throws {
        func order(_ fields: String, revision: Int = 1) throws -> ZaloConnection.Order {
            let json = """
            {"id":"DH001","customer":"Customer","at":1,"revision":\(revision),"fee":15000,"pickup":false,
             "dispatched":false,"offerQr":false,"items":[{"name":"Rice","count":1}],\(fields)}
            """
            return try JSONDecoder().decode(ZaloConnection.Order.self, from: Data(json.utf8))
        }
        let priced = #""phase":"quote","paid":0,"total":60000,"hold":false"#
        XCTAssertTrue(try order(priced).canShareSlip)
        XCTAssertEqual(try order(priced).confirmationCode, "DH001-1")
        XCTAssertEqual(try order(priced, revision: 7).confirmationCode, "DH001-7")
        XCTAssertNil(try order(priced + #","paymentReview":true"#).confirmationCode)
        XCTAssertNil(try order(priced.replacingOccurrences(of: "quote", with: "kitchen")).confirmationCode)
        XCTAssertFalse(try order(priced + #","contactExpired":true"#).canShareSlip)
        XCTAssertFalse(try order(priced + #","paymentReview":true"#).canShareSlip)
        XCTAssertFalse(try order(#""phase":"details","paid":0,"total":0,"hold":false"#).hasPricedItems)
        let cancel = #""phase":"cancelled","paid":75000,"total":0,"hold":false"#
        XCTAssertTrue(try order(cancel).needsAttention)
        XCTAssertFalse(try order(cancel + #","refunded":true"#).needsAttention)
    }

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

    func testOnlyRetainsRepliesToUnchangedAuthorizedTickets() throws {
        let json = #"""
        {"phase":"desk","desk":{"slot":"main","thread":"store","active":true,"automatic":true,
          "ticketPage":0,"ticketPages":1,"revision":20,"authority":9,"totals":{"finished":0,"gross":0,"received":0,"unsettled":0},
          "tickets":[{"id":"YC1","version":1,"state":"open","canReply":true,"messages":[{"text":"Hello"}]}],
          "messages":[],"stock":[],"orders":[]}}
        """#
        let prior = try XCTUnwrap(decode(json).desk)
        let drafts = ["YC1": "answer", "YC2": "withdrawn"]
        XCTAssertEqual(prior.retainedReplies(from: prior, drafts: drafts), ["YC1": "answer"])
        func offPage(_ version: Int) throws -> ZaloConnection.Desk {
            let page = json.replacingOccurrences(of: #""tickets":[{"id":"YC1","version":1,"state":"open","canReply":true,"messages":[{"text":"Hello"}]}]"#,
                 with: "\"tickets\":[],\"draftVersions\":{\"YC1\":\(version)}")
            return try XCTUnwrap(decode(page).desk)
        }
        let away = try offPage(1)
        XCTAssertTrue(away.tickets.isEmpty)
        XCTAssertEqual(away.retainedReplies(from: prior, drafts: drafts), ["YC1": "answer"])
        XCTAssertEqual(prior.retainedReplies(from: away, drafts: drafts), ["YC1": "answer"])
        XCTAssertTrue(try offPage(2).retainedReplies(from: away, drafts: drafts).isEmpty)
        for (old, new) in [(#"{"text":"Hello"}"#, ""), ("store", "other"), (#""authority":9"#, #""authority":10"#),
                           (#""version":1"#, #""version":2"#), (#""canReply":true"#, #""canReply":false"#)] {
            let desk = try XCTUnwrap(decode(json.replacingOccurrences(of: old, with: new)).desk)
            XCTAssertTrue(desk.retainedReplies(from: prior, drafts: drafts).isEmpty)
        }
    }

    func testRefundRecordsOnlyVerifiedCancelledDeposits() throws {
        let owner = try decode(#"{"phase":"overview","binding":"b","accounts":[{"slot":"main","thread":"store","phase":"active"}]}"#)
        let json = #"""
        {"phase":"desk","desk":{"slot":"main","thread":"store","active":true,"automatic":true,
          "ticketPage":0,"ticketPages":1,"revision":20,"authority":9,"totals":{"finished":0,"gross":0,"received":0,"unsettled":0},
          "tickets":[],"messages":[],"stock":[],"orders":[{"id":"DH021","customer":"Private","phase":"cancelled","at":30,
          "revision":2,"total":0,"paid":21000,"fee":0,"hold":false,"refunded":false,"paymentReview":false,
          "pickup":true,"dispatched":false,"offerQr":false,"items":[]}]}}
        """#
        let desk = try XCTUnwrap(decode(json).desk)
        let order = try XCTUnwrap(desk.orders.first)
        let body = try ZaloConnection.Request.change(owner: owner, desk: desk, change: .refund(order)).body()
        XCTAssertEqual(body["action"] as? String, "refund")
        XCTAssertEqual(body["amount"] as? Int, 21000)
        XCTAssertEqual(body["consent"] as? Bool, true)
        XCTAssertNil(body["customer"])
        let paid = try XCTUnwrap(decode(json.replacingOccurrences(of: "\"refunded\":false", with: "\"refunded\":true")).desk)
        XCTAssertThrowsError(try ZaloConnection.Request.change(owner: owner, desk: paid, change: .refund(order)).body())
    }

    func testAirPrintNeedsAnUnchangedOrderWithoutCounterSubmission() throws {
        let json = #"""
        {"phase":"desk","desk":{"slot":"main","thread":"store","active":true,"automatic":true,"printing":"manual",
          "ticketPage":0,"ticketPages":1,"revision":20,"authority":9,"totals":{"finished":0,"gross":0,"received":0,"unsettled":0},
          "tickets":[],"messages":[],"stock":[],"orders":[{"id":"DH021","customer":"Buyer","phase":"kitchen","at":30,
          "revision":2,"total":81000,"paid":21000,"fee":0,"hold":false,"pickup":true,"dispatched":false,
          "offerQr":false,"items":[{"name":"Tea","count":2}]}]}}
        """#
        let desk = try XCTUnwrap(decode(json).desk)
        let order = try XCTUnwrap(desk.orders.first)
        XCTAssertTrue(desk.allowsAirPrint(order, authority: 9))
        XCTAssertFalse(desk.allowsAirPrint(order, authority: 10))
        for state in ["skipped", "missed", "queued", "claimed", "submitted", "changed", "unknown", "checked", "other"] {
            let updated = try XCTUnwrap(decode(json.replacingOccurrences(of: #""printing":"manual","#, with: "")
                .replacingOccurrences(of: #""hold":false"#, with: #""hold":false,"printState":"\#(state)""#)).desk)
            let current = try XCTUnwrap(updated.orders.first)
            XCTAssertEqual(updated.allowsAirPrint(current, authority: 9), ["skipped", "missed"].contains(state), state)
            XCTAssertFalse(updated.allowsAirPrint(order, authority: 9))
        }
        for (old, new) in [("kitchen", "cancelled"), ("manual", "auto"), ("81000", "80000"),
                           ("21000", "11000"), ("Tea", "Coffee"), (#""hold":false"#, #""hold":true"#),
                           (#""hold":false"#, #""hold":false,"printState":"queued""#)] {
            let updated = try XCTUnwrap(decode(json.replacingOccurrences(of: old, with: new)).desk)
            XCTAssertFalse(updated.allowsAirPrint(order, authority: 9))
        }
    }

    func testPrinterRequiresPairedShopAndUsesOneOrderReference() throws {
        let owner = try decode(#"{"phase":"overview","binding":"b","accounts":[{"slot":"main","thread":"store","phase":"active"}]}"#)
        let json = #"""
        {"phase":"desk","desk":{"slot":"main","thread":"store","active":true,"automatic":true,"printing":"manual",
          "ticketPage":0,"ticketPages":1,"revision":20,"authority":9,"totals":{"finished":0,"gross":0,"received":0,"unsettled":0},
          "tickets":[],"messages":[],"stock":[],"orders":[{"id":"DH021","customer":"Private","phase":"kitchen","at":30,
          "revision":2,"total":81000,"paid":21000,"fee":0,"hold":false,"canPrint":true,"pickup":true,"dispatched":false,
          "offerQr":false,"items":[]}]}}
        """#
        let desk = try XCTUnwrap(decode(json).desk)
        let order = try XCTUnwrap(desk.orders.first)
        let body = try ZaloConnection.Request.change(owner: owner, desk: desk, change: .printSlip(order)).body()
        XCTAssertEqual(body["action"] as? String, "printSlip")
        XCTAssertEqual(body["id"] as? String, "DH021")
        XCTAssertEqual(body["orderAt"] as? Int, 30)
        XCTAssertEqual(body["revision"] as? Int, 20)
        XCTAssertEqual(body["consent"] as? Bool, true)
        XCTAssertNil(body["customer"])
        let off = try XCTUnwrap(decode(json.replacingOccurrences(of: "manual", with: "off")).desk)
        XCTAssertThrowsError(try ZaloConnection.Request.change(owner: owner, desk: off, change: .printSlip(order)).body())
        XCTAssertThrowsError(try ZaloConnection.Request.change(owner: owner, desk: desk, change: .printMode("invalid")).body())
    }
}
