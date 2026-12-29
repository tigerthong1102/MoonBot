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

    func testAnswerReviewOpensTheDeskWithoutLookingUpASyntheticTicket() throws {
        let owner = try decode(#"{"phase":"overview","binding":"b","accounts":[{"slot":"main","thread":"store","phase":"active"}]}"#)
        let shop = try XCTUnwrap(owner.accounts?.first)
        let notice = try XCTUnwrap(decode(#"""
        {"phase":"attention","attention":{"count":1,"kind":"question","topic":"answerReview","thread":"store","id":"YC-held-123"}}
        """#).attention)
        XCTAssertEqual(notice.topic, "answerReview")
        func request(_ id: String) throws -> [String: Any] {
            try ZaloConnection.Request.desk(owner: owner, shop: shop, page: 0, known: nil, focusTicket: id).body()
        }
        XCTAssertNil(try request(notice.id)["focusTicket"])
        XCTAssertEqual(try request("YC-ticket")["focusTicket"] as? String, "YC-ticket")
        let body = #"""
        {"phase":"desk","desk":{"slot":"main","thread":"store","active":true,"automatic":true,"answerReview":true,
          "ticketPage":0,"ticketPages":1,"revision":20,"authority":9,"totals":{"finished":0,"gross":0,"received":0,"unsettled":0},
          "tickets":[],"messages":[],"stock":[],"orders":[]}}
        """#
        XCTAssertEqual(try decode(body).desk?.answerReview, true)
        XCTAssertNil(try decode(body.replacingOccurrences(of: #""answerReview":true,"#, with: "")).desk?.answerReview)
        let ordinaryHold = body.replacingOccurrences(of: #""answerReview":true,"#, with: #""sendingPaused":true,"#)
        XCTAssertNil(try decode(ordinaryHold).desk?.answerReview)
        XCTAssertEqual(try decode(ordinaryHold).desk?.sendingPaused, true)
        XCTAssertNil(try decode(body).desk?.sendingPaused)
        XCTAssertEqual(try decode(#"{"phase":"invalid_answers"}"#).phase, "invalid_answers")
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

    func testCappedApprovalAndLiveShopPhase() throws {
        let owner = try decode(#"{"phase":"overview","binding":"b","slot":"main","accounts":[{"slot":"main","thread":"store","phase":"active"}]}"#)
        let candidate = try decode(#"{"phase":"candidate","slot":"main","id":"verify","accountId":"17","termsVersion":"v","terms":["terms"],"limit":12,"maxLimit":1000,"providerPlan":true,"allowPlan":true}"#)
        let capped = try ZaloConnection.Request.approve(owner: owner, candidate: candidate, dailyLimit: 5).body()
        XCTAssertEqual(capped["dailyLimit"] as? Int, 5)
        XCTAssertEqual(capped["providerPlan"] as? Bool, false)
        XCTAssertEqual(capped["acceptLimit"] as? Bool, true)
        for cap in [0, 1001] {
            XCTAssertThrowsError(try ZaloConnection.Request.approve(owner: owner, candidate: candidate, dailyLimit: cap).body())
        }
        let paused = #"""
        {"phase":"desk","desk":{"slot":"main","thread":"store","active":false,"phase":"paused","canManage":true,"automatic":true,
          "answers":{"text":"Hours = 8am","automatic":true},
          "ticketPage":0,"ticketPages":1,"revision":20,"authority":9,"totals":{"finished":0,"gross":0,"received":0,"unsettled":0},
          "tickets":[],"messages":[],"stock":[],"orders":[]}}
        """#
        func send(_ change: ZaloConnection.Change, json: String) throws -> [String: Any] {
            let desk = try XCTUnwrap(decode(json).desk)
            return try ZaloConnection.Request.change(owner: owner, desk: desk, change: change).body()
        }
        XCTAssertEqual(try send(.answers("", false, 9), json: paused)["action"] as? String, "answers")
        XCTAssertEqual(try send(.control(.reconnect), json: paused)["action"] as? String, "reconnect")
        let removal = try send(.control(.disconnect), json: paused)
        XCTAssertEqual(removal["revision"] as? Int, 20)
        XCTAssertEqual(removal["authority"] as? Int, 9)
        XCTAssertEqual(removal["consent"] as? Bool, true)
        XCTAssertThrowsError(try send(.control(.pause), json: paused))
        XCTAssertThrowsError(try send(.control(.disconnect), json: paused.replacingOccurrences(of: "store", with: "another")))
        XCTAssertThrowsError(try send(.control(.disconnect), json: paused.replacingOccurrences(of: "true", with: "false")))
    }

    func testDisconnectingShopRemainsVisibleUntilRemoved() throws {
        let owner = try decode(#"""
        {"phase":"overview","binding":"b","accounts":[
            {"slot":"main","thread":"store","phase":"disconnecting"},
            {"slot":"other","phase":"disconnecting"},
            {"slot":"off","thread":"gone","phase":"off"}]}
        """#)
        let shops = try XCTUnwrap(owner.accounts)
        XCTAssertEqual(shops.filter { $0.canOpenDesk }.map { $0.slot }, ["main"])
        let body = try ZaloConnection.Request.desk(owner: owner, shop: shops[0], page: 0, known: nil).body()
        XCTAssertEqual(body["thread"] as? String, "store")
        for shop in shops.dropFirst() {
            XCTAssertThrowsError(try ZaloConnection.Request.desk(owner: owner, shop: shop, page: 0, known: nil).body())
        }
    }

    func testAnswerDraftSurvivesOnlyRefreshesOfTheSameEditableAnswers() throws {
        let json = #"""
        {"phase":"desk","desk":{"slot":"main","thread":"store","active":true,"automatic":true,
          "answers":{"text":"Hours = 8am","automatic":false},
          "ticketPage":0,"ticketPages":1,"revision":20,"authority":9,"totals":{"finished":0,"gross":0,"received":0,"unsettled":0},
          "tickets":[],"messages":[],"stock":[],"orders":[]}}
        """#
        let prior = try XCTUnwrap(decode(json).desk)
        let refreshed = try XCTUnwrap(decode(json.replacingOccurrences(of: #""revision":20"#, with: #""revision":21"#)).desk)
        XCTAssertTrue(refreshed.canRetainAnswerDraft(from: prior))
        XCTAssertFalse(refreshed.canRetainAnswerDraft(from: nil))
        for (old, new) in [("main", "west"), ("store", "other"), (#""authority":9"#, #""authority":10"#),
                           ("8am", "9am"), (#""active":true"#, #""active":false"#), (#""automatic":false"#, #""automatic":true"#)] {
            let changed = try XCTUnwrap(decode(json.replacingOccurrences(of: old, with: new)).desk)
            XCTAssertFalse(changed.canRetainAnswerDraft(from: prior))
        }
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
        let pausedJSON = json.replacingOccurrences(of: #""canReply":true"#, with: #""canReply":false,"draftOnly":true"#)
        let paused = try XCTUnwrap(decode(pausedJSON).desk)
        XCTAssertFalse(try XCTUnwrap(paused.tickets.first).canReply)
        XCTAssertEqual(paused.retainedReplies(from: prior, drafts: drafts), ["YC1": "answer"])
        XCTAssertEqual(prior.retainedReplies(from: paused, drafts: drafts), ["YC1": "answer"])
        let updated = try XCTUnwrap(decode(pausedJSON.replacingOccurrences(of: "Hello", with: "New")).desk)
        XCTAssertTrue(updated.retainedReplies(from: prior, drafts: drafts).isEmpty)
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

    func testFailedDeliveryChoicesAreExplicitAndMutuallyExclusive() throws {
        let owner = try decode(#"{"phase":"overview","binding":"b","accounts":[{"slot":"main","thread":"store","phase":"active"}]}"#)
        let json = #"""
        {"phase":"desk","desk":{"slot":"main","thread":"store","active":true,"automatic":true,
          "ticketPage":0,"ticketPages":1,"revision":20,"authority":9,"totals":{"finished":0,"gross":0,"received":0,"unsettled":0},
          "tickets":[],"messages":[],"stock":[],"orders":[{"id":"DH021","customer":"Private","phase":"shipping","at":30,
          "revision":2,"total":60000,"paid":21000,"fee":0,"hold":true,"deliveryFailed":true,
          "canWriteOff":true,"canRetryDelivery":true,"pickup":false,"dispatched":true,"offerQr":false,"items":[]}]}}
        """#
        func body(_ action: String, _ input: String) throws -> [String: Any] {
            let desk = try XCTUnwrap(decode(input).desk)
            let order = try XCTUnwrap(desk.orders.first)
            return try ZaloConnection.Request.change(owner: owner, desk: desk, change: .step(order, action)).body()
        }
        let retry = try body("resume", json)
        XCTAssertEqual(retry["retryDelivery"] as? Bool, true)
        XCTAssertNil(retry["stopped"])
        for action in ["cancel", "writeOff"] {
            let request = try body(action, json)
            XCTAssertEqual(request["step"] as? String, "cancel")
            XCTAssertEqual(request["stopped"] as? Bool, true)
            XCTAssertEqual(request[action == "cancel" ? "restocked" : "writeOff"] as? Bool, true)
            XCTAssertNil(request[action == "cancel" ? "writeOff" : "restocked"])
            XCTAssertNil(request["amount"])
        }
        let old = json.replacingOccurrences(of: #""canWriteOff":true,"canRetryDelivery":true,"#, with: "")
        XCTAssertThrowsError(try body("resume", old))
        XCTAssertThrowsError(try body("writeOff", old))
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

    func testEmptyPublicAnswerEditClearsAutomaticReplies() throws {
        let owner = try decode(#"{"phase":"overview","binding":"b","accounts":[{"slot":"main","thread":"store","phase":"active"}]}"#)
        let desk = try XCTUnwrap(decode(#"""
        {"phase":"desk","desk":{"slot":"main","thread":"store","active":true,"automatic":true,
          "answers":{"text":"Hours = 8am","automatic":true},
          "ticketPage":0,"ticketPages":1,"revision":20,"authority":9,"totals":{"finished":0,"gross":0,"received":0,"unsettled":0},
          "tickets":[],"messages":[],"stock":[],"orders":[]}}
        """#).desk)
        func save(_ text: String) throws -> [String: Any] {
            try ZaloConnection.Request.change(owner: owner, desk: desk, change: .answers(text, true, 9)).body()
        }
        for text in ["", " \t\n "] {
            let body = try save(text)
            XCTAssertEqual(body["text"] as? String, "")
            XCTAssertEqual(body["automatic"] as? Bool, false)
        }
        let body = try save("Hours = 9am")
        XCTAssertEqual(body["text"] as? String, "Hours = 9am")
        XCTAssertEqual(body["automatic"] as? Bool, true)
    }

    func testPausedBotOnlyAllowsWithdrawingPublicAnswers() throws {
        let owner = try decode(#"{"phase":"overview","binding":"b","accounts":[{"slot":"main","thread":"store","phase":"paused"}]}"#)
        let json = #"""
        {"phase":"desk","desk":{"slot":"main","thread":"store","active":false,"automatic":true,
          "answers":{"text":"Hours = 8am","automatic":true},
          "ticketPage":0,"ticketPages":1,"revision":20,"authority":9,"totals":{"finished":0,"gross":0,"received":0,"unsettled":0},
          "tickets":[],"messages":[],"stock":[],"orders":[]}}
        """#
        let desk = try XCTUnwrap(decode(json).desk)
        let body = try ZaloConnection.Request.change(owner: owner, desk: desk, change: .answers("", false, 9)).body()
        XCTAssertEqual(body["action"] as? String, "answers")
        XCTAssertEqual(body["text"] as? String, "")
        XCTAssertEqual(body["automatic"] as? Bool, false)
        XCTAssertThrowsError(try ZaloConnection.Request.change(owner: owner, desk: desk, change: .answers("", true, 9)).body())
        XCTAssertThrowsError(try ZaloConnection.Request.change(owner: owner, desk: desk, change: .answers("Hours = 9am", false, 9)).body())
        XCTAssertThrowsError(try ZaloConnection.Request.change(owner: owner, desk: desk, change: .answers("", false, 8)).body())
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
