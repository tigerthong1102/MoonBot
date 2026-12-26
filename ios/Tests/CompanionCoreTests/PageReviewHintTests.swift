import XCTest
@testable import CompanionCore
final class PageReviewHintTests:XCTestCase{
    func testLiveStaticHintAndCacheDeny() throws{
        let doc=String(repeating:"a",count:64),fields:[String:Any]=["v":1,"source":"html","doc":doc,"rev":2,"bytes":40]
        func hint(_ x:Any)throws->PageReviewHint{try JSONDecoder().decode(PageReviewHint.self,from:JSONSerialization.data(withJSONObject:x,options:.fragmentsAllowed))}
        let v=try hint(fields);XCTAssertEqual(v.doc,doc);XCTAssertNil(try JSONDecoder().decode(PageReviewHint.self,from:JSONEncoder().encode(v)).doc)
        for x in [["source":"mcp"],["format":"jsx"],["bytes":1048577],["live":true],["doc":"bad"]] as [[String:Any]]{XCTAssertNil(try hint(fields.merging(x){_,b in b}).doc)}
    }

    func testSeparatePrivateReceipt()throws{
        for state in ["published","uncertain","reviewed","executing"]{
            let fields:[String:Any]=["id":UUID().uuidString,"rev":2,"visibility":"owner","state":state,"expiresAt":Date().timeIntervalSince1970*1000+60000]
            let r=try JSONDecoder().decode(MobilePageReviewReceipt.self,from:JSONSerialization.data(withJSONObject:fields))
            XCTAssertEqual(r.valid(publishing:true),state != "reviewed");XCTAssertEqual(r.isValid,state=="reviewed")
        }
    }
}

extension PageReviewHintTests {
    func testRemountAndLostPostUseOriginalKeyAndReadOnlyStatus() throws {
        let doc = String(repeating: "a", count: 64)
        let fields: [String: Any] = ["v": 1, "source": "html", "doc": doc, "rev": 2, "bytes": 40]
        let hint = try JSONDecoder().decode(PageReviewHint.self, from: JSONSerialization.data(withJSONObject: fields))
        let revision = UUID()
        func source(stream: UInt64 = 1, bot: String = "bot", message: String = "message",
                    publishing: Bool = false) -> PageReviewSource {
            PageReviewSource(connectionID: "mac", revision: revision, stream: stream, botID: bot,
                             thread: "thread", message: message, hint: hint, publishing: publishing)
        }
        var records = PageReviewRequests()
        let page = PageReviewCandidate(rev: 2, doc: doc, title: "Fixture", manifest: nil)
        let send = PageReviewAction.submit(page, .shared)
        let first = try XCTUnwrap(records.begin(send, for: source()))
        XCTAssertNil(records.begin(send, for: source()), "An in-flight request already owns this row")
        records.finish(first, for: source(), receipt: nil)
        XCTAssertTrue(records[source()]?.failed == true)
        XCTAssertNil(records.begin(.check(UUID()), for: source()), "Check cannot create a request")
        XCTAssertNil(records.begin(.submit(page, .owner), for: source()))
        XCTAssertNil(records[source(stream: 2)])
        XCTAssertNil(records[source(bot: "other")])
        XCTAssertNil(records[source(message: "other")])
        XCTAssertNil(records[source(publishing: true)])

        let retry = try XCTUnwrap(records.begin(send, for: source()))
        XCTAssertEqual(first.requestID, retry.requestID)
        let id = UUID()
        let expires = Date().timeIntervalSince1970 * 1000 + 60_000
        let receipt = MobilePageReviewReceipt(id: id, rev: 2, visibility: .shared, state: "pending", expiresAt: expires)
        records.finish(retry, for: source(), receipt: receipt)
        XCTAssertEqual(records[source()]?.receipt, receipt)
        XCTAssertNil(records.begin(send, for: source()))
        XCTAssertNil(records.begin(.check(UUID()), for: source()))
        let check = try XCTUnwrap(records.begin(.check(id), for: source()))
        let wrong = MobilePageReviewReceipt(id: UUID(), rev: 2, visibility: .shared, state: "reviewed", expiresAt: expires)
        records.finish(check, for: source(), receipt: wrong)
        XCTAssertEqual(records[source()]?.receipt, receipt)
        XCTAssertTrue(records[source()]?.failed == true)
        let secondCheck = try XCTUnwrap(records.begin(.check(id), for: source()))
        let reviewed = MobilePageReviewReceipt(id: id, rev: 2, visibility: .shared, state: "reviewed", expiresAt: expires)
        records.finish(secondCheck, for: source(), receipt: reviewed)
        XCTAssertEqual(records[source()]?.receipt, reviewed)

        let target = source(publishing: true)
        func privatePage(_ manifest: String) -> PageReviewCandidate {
            PageReviewCandidate(rev: 2, doc: doc, title: "Fixture", manifest: manifest)
        }
        XCTAssertNil(records.begin(.submit(privatePage(doc), .shared), for: target))
        let firstPrivate = try XCTUnwrap(records.begin(.submit(privatePage(doc), .owner), for: target))
        records.finish(firstPrivate, for: target, receipt: nil)
        XCTAssertNil(records.begin(.submit(privatePage(String(repeating: "b", count: 64)), .owner), for: target))
        let pending = try XCTUnwrap(records.begin(.submit(privatePage(doc), .owner), for: target))
        XCTAssertEqual(pending.requestID, firstPrivate.requestID)
        records = .init()
        let published = MobilePageReviewReceipt(id: UUID(), rev: 2, visibility: .owner, state: "published", expiresAt: expires)
        records.finish(pending, for: target, receipt: published)
        XCTAssertNil(records[target], "A delayed result cannot restore an invalidated request")
    }

    func testOnlyMatchingServerExpiryAllowsExplicitReplacement() throws {
        let doc = String(repeating: "a", count: 64)
        let fields: [String: Any] = ["v": 1, "source": "html", "doc": doc, "rev": 2, "bytes": 40]
        let hint = try JSONDecoder().decode(PageReviewHint.self, from: JSONSerialization.data(withJSONObject: fields))
        for publishing in [false, true] {
            let source = PageReviewSource(connectionID: "mac", revision: UUID(), stream: 1, botID: "bot",
                                          thread: "thread", message: "message", hint: hint, publishing: publishing)
            let page = PageReviewCandidate(rev: 2, doc: doc, title: "First", manifest: publishing ? doc : nil)
            let id = UUID()
            func receipt(_ state: String, target: UUID) -> MobilePageReviewReceipt {
                MobilePageReviewReceipt(id: target, rev: 2, visibility: .owner, state: state, expiresAt: 1)
            }
            let send = PageReviewAction.submit(page, .owner)
            let fresh = PageReviewCandidate(rev: 2, doc: doc, title: "Fresh",
                                             manifest: publishing ? String(repeating: "b", count: 64) : nil)
            let replace = PageReviewAction.submit(fresh, publishing ? .owner : .shared, replacingExpired: id)
            var requests = PageReviewRequests()
            let first = try XCTUnwrap(requests.begin(send, for: source))
            XCTAssertNil(requests.begin(replace, for: source))
            requests.finish(first, for: source, receipt: nil)
            XCTAssertNil(requests.begin(replace, for: source), "Unknown delivery cannot start a new request")
            let retry = try XCTUnwrap(requests.begin(send, for: source))
            requests.finish(retry, for: source, receipt: receipt("pending", target: id))
            XCTAssertNil(requests.begin(replace, for: source), "Local time cannot expire a pending receipt")
            let read = try XCTUnwrap(requests.begin(.check(id), for: source))
            requests.finish(read, for: source, receipt: receipt("expired", target: UUID()))
            XCTAssertNil(requests.begin(replace, for: source))
            let check = try XCTUnwrap(requests.begin(.check(id), for: source))
            let closed = ["declined", "revoked", "stale"] + (publishing ? ["published", "uncertain", "failed"] : ["reviewed"])
            for state in closed {
                var terminal = requests
                terminal.finish(check, for: source, receipt: receipt(state, target: id))
                XCTAssertNil(terminal.begin(.check(id), for: source))
                XCTAssertNil(terminal.begin(replace, for: source))
            }
            requests.finish(check, for: source, receipt: receipt("expired", target: id))
            XCTAssertTrue(requests.canRenew(source, expired: id))
            XCTAssertNil(requests.begin(send, for: source))
            XCTAssertNil(requests.begin(.submit(fresh, .owner, replacingExpired: UUID()), for: source))
            let next = try XCTUnwrap(requests.begin(replace, for: source))
            XCTAssertNotEqual(next.requestID, first.requestID)
            XCTAssertEqual(next.manifest, fresh.manifest)
            XCTAssertNil(requests.begin(replace, for: source))
            requests.finish(check, for: source, receipt: receipt("expired", target: id))
            XCTAssertEqual(requests[source], next)
        }
    }
}
