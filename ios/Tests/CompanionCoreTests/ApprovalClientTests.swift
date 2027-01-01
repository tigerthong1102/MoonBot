// Modified for StartupBot; original copyright and license retained.
import Foundation
import XCTest
@testable import CompanionCore

private final class ApprovalRequestStub: URLProtocol {
    static var environmentBody: Data?
    static var environmentStatus: Int?
    static var capturedRequest: URLRequest?
    static var capturedBody: Data?
    static var responseBody = Data()
    static var status = 200
    static var routerStatus: Int?
    static var paths: [String] = []

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.paths.append(request.url!.path)
        Self.capturedRequest = request
        Self.capturedBody = Self.readBody(from: request)
        let environment = request.url?.path == "/.well-known/openmausbot/environment"
        let status = request.url?.path == "/api/mobile-openrouter" ? Self.routerStatus ?? Self.status : Self.status
        let response = HTTPURLResponse(
            url: request.url!,
            statusCode: environment ? Self.environmentStatus ?? status : status,
            httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "application/json"]
        )!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: environment ? Self.environmentBody ?? Self.responseBody : Self.responseBody)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    private static func readBody(from request: URLRequest) -> Data? {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return nil }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 1_024)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            guard count >= 0 else { return nil }
            if count == 0 { break }
            data.append(buffer, count: count)
        }
        return data
    }
}

final class ApprovalClientTests: XCTestCase {
    private var session: URLSession!
    private var client: CompanionClient!

    override func setUp() {
        super.setUp()
        ApprovalRequestStub.environmentBody = nil
        ApprovalRequestStub.environmentStatus = nil
        ApprovalRequestStub.status = 200
        ApprovalRequestStub.paths = []
        ApprovalRequestStub.capturedRequest = nil
        ApprovalRequestStub.capturedBody = nil
        ApprovalRequestStub.responseBody = Data()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ApprovalRequestStub.self]
        session = URLSession(configuration: configuration)
        client = CompanionClient(
            connection: Connection(name: "Test", host: "127.0.0.1", port: 8810),
            token: "paired-token",
            session: session
        )
    }

    func testKenQuestionConfirmsOnlyTheCurrentTurn() async throws {
        let origin = "https://mobile.example.invalid"
        var connection = try XCTUnwrap(Connection.parse(origin))
        connection.serverEnvironmentId = "startupbot-mobile:" + origin
        let mobile = CompanionClient(connection: connection, token: "sb_mobile_fixture", session: session)
        ApprovalRequestStub.environmentBody = Data("""
        {"environmentId":"startupbot-mobile:\(origin)","label":"Studio"}
        """.utf8)
        let prior = #"{"id":"first","kind":"ken","ken":true,"model":"chosen","modelCalls":1,"providerCostMicros":4,"output":"Private draft","status":"review"}"#
        func record(_ after: String, _ slots: Int) throws -> CompanyRecord {
            try JSONDecoder().decode(CompanyRecord.self, from: Data("""
            {"id":"studio","revision":5,"name":"Studio","goal":"Workshop","paused":false,"revoked":false,"stale":false,
             "available":[],"tasks":[\(prior)],"kenNext":{"period":"p","models":["chosen"],"limit":10000,
             "available":10000,"windows":[],"after":"\(after)","slots":\(slots)}}
            """.utf8))
        }
        let source = try record("first", 5)
        let action = CompanyAction.kenPlan(source, model: "chosen", question: "  What next?  ")
        let body = try action.body(account: "alice")
        XCTAssertEqual(body["action"] as? String, "kenAsk")
        XCTAssertEqual(body["question"] as? String, "What next?")
        XCTAssertEqual(body["after"] as? String, "first")
        XCTAssertNil(body["goal"])
        XCTAssertNil(body["tasks"])
        XCTAssertFalse(String(describing: body).contains("Private draft"))
        for value in [nil, "", "\n", "a\u{202e}b", "a\tb", String(repeating: "😀", count: 301)] as [String?] {
            XCTAssertThrowsError(try CompanyAction.kenPlan(source, model: "chosen", question: value).body(account: "alice"))
        }
        for other in [try record("other", 5), try record("first", 0)] {
            XCTAssertThrowsError(try CompanyAction.kenPlan(other, model: "chosen", question: "Next?").body(account: "alice"))
        }
        for (parent, text, keep, valid) in [("first", "What next?", true, true), ("other", "What next?", true, false),
                                           ("first", "Wrong", true, false), ("first", "What next?", false, false)] {
            ApprovalRequestStub.responseBody = Data("""
            {"id":"studio","revision":6,"name":"Studio","goal":"Workshop","paused":false,"revoked":false,"stale":false,
             "available":[],"tasks":[{"id":"second","kind":"ken","ken":true,"model":"chosen","modelCalls":1,
             "providerCostMicros":4,"after":"\(parent)","question":"\(text)","output":"Try it.","status":"review"}\(keep ? "," + prior : "")]}
            """.utf8)
            do {
                let result = try await mobile.company(account: "alice", action: action)
                XCTAssertTrue(valid)
                XCTAssertEqual(result.tasks.map(\.id), ["second", "first"])
            } catch let error as URLError {
                XCTAssertFalse(valid)
                XCTAssertEqual(error.code, .cannotParseResponse)
            }
        }
    }

    func testKenResultsStaySeparateFromOrdinaryEditsAndCharges() throws {
        func source(_ status: String = "accepted", result: String = "null", reportID: String = "null", limits: String = "null") throws -> CompanyRecord {
            try JSONDecoder().decode(CompanyRecord.self, from: Data("""
            {"id":"studio","revision":5,"name":"Studio","goal":"Improve","paused":false,"revoked":false,"stale":false,
             "available":[],"kenReportFor":"a","tasks":[{"id":"a","kind":"ken","ken":true,"model":"chosen",
              "question":"Private question","output":"Private copy","status":"\(status)","outcome":\(result)}],
             "kenNext":{"period":"p","models":["chosen"],"limit":10000,
             "available":10000,"windows":[],"after":"a","slots":5,"contextFrom":"a","modelLimits":\(limits),"outcomeFrom":\(reportID)}}
            """.utf8))
        }
        func report(_ record: CompanyRecord, _ text: String = "  Private change  ") throws -> [String: Any] {
            try CompanyAction.kenOutcome(record, task: "a", text: text).body(account: "alice")
        }
        func ask(_ record: CompanyRecord, _ send: Bool, context: String? = "a") throws -> [String: Any] {
            try CompanyAction.kenPlan(record, model: "chosen", question: "Now?", contextFrom: context, includeOutcome: send)
                .body(account: "alice")
        }
        let record = try source()
        let saved = try source(result: #""Private change""#)
        let long = String(repeating: "語", count: 600)
        let draft = try XCTUnwrap(JSONDecoder().decode(CompanyRecord.Draft.self, from: Data("""
        {"id":"x","kind":"ken","output":"\(long)","status":"accepted","question":"\(String(long.prefix(300)))"}
        """.utf8)))
        let goal = String(long.prefix(300))
        XCTAssertTrue(CompanyAction.fitsContext(goal: goal, question: long, draft: draft, outcome: nil))
        XCTAssertFalse(CompanyAction.fitsContext(goal: goal, question: long, draft: draft, outcome: long))
        let body = try report(record)
        XCTAssertEqual(body["outcome"] as? String, "Private change")
        XCTAssertEqual(body["confirm"] as? String, "a")
        XCTAssertNil(body["limit"])
        XCTAssertNil(body["model"])
        XCTAssertThrowsError(try report(source("review")))
        XCTAssertThrowsError(try report(saved))
        XCTAssertThrowsError(try report(record, " "))
        XCTAssertThrowsError(try ask(record, true))
        XCTAssertThrowsError(try ask(saved, true, context: nil))
        let metered = try source(result: #""Private change""#, limits: #"{"chosen":1800}"#)
        let followUp = try ask(metered, true)
        XCTAssertEqual(followUp["action"] as? String, "kenAdapt")
        XCTAssertEqual(followUp["limit"] as? Int64, 1800)
        XCTAssertEqual(followUp["contextFrom"] as? String, "a")
        XCTAssertThrowsError(try ask(source(limits: #"{"chosen":0}"#), false))
        XCTAssertTrue(CompanyAction.fitsContext(goal: goal, question: long, draft: nil, outcome: long))
        let offered = try source(result: #""Private change""#, reportID: #""a""#)
        let resultOnly = try ask(offered, true, context: nil)
        XCTAssertEqual(resultOnly["action"] as? String, "kenAdapt")
        XCTAssertNil(resultOnly["contextFrom"])
        XCTAssertEqual(resultOnly["outcomeFrom"] as? String, "a")
        XCTAssertFalse(String(describing: resultOnly).contains("Private"))
        XCTAssertNil(try ask(offered, false, context: nil)["outcomeFrom"])
        XCTAssertNil(try ask(offered, true)["outcomeFrom"])
        XCTAssertThrowsError(try ask(source(result: #""Ok""#, reportID: #""b""#), true, context: nil))
        XCTAssertThrowsError(try ask(source("review", result: #""Ok""#, reportID: #""a""#), true, context: nil))
        XCTAssertEqual(try ask(saved, false)["action"] as? String, "kenAsk")
        let adapted = try ask(saved, true)
        XCTAssertEqual(adapted["action"] as? String, "kenAdapt")
        XCTAssertEqual(adapted["model"] as? String, "chosen")
        XCTAssertFalse(String(describing: adapted).contains("Private"))
    }

    func testKenEditsReferenceOnlyTheLastEligibleDraftByID() throws {
        func source(_ status: String = "review", context: String = "a", incomplete: Bool = false) throws -> CompanyRecord {
            try JSONDecoder().decode(CompanyRecord.self, from: Data("""
            {"id":"studio","revision":5,"name":"Studio","goal":"Welcome","paused":false,"revoked":false,"stale":false,
             "available":[],"tasks":[{"id":"a","kind":"ken","ken":true,"model":"chosen","incomplete":\(incomplete),
              "question":"Private question","output":"Private copy","status":"\(status)"}],
             "kenNext":{"period":"p","models":["chosen"],"limit":10000,
             "available":10000,"windows":[],"after":"a","slots":5,"contextFrom":"\(context)"}}
            """.utf8))
        }
        func edit(_ record: CompanyRecord, _ id: String? = "a") throws -> [String: Any] {
            try CompanyAction.kenPlan(record, model: "chosen", question: "Shorten it.", contextFrom: id).body(account: "alice")
        }
        let record = try source()
        XCTAssertNil(try edit(record, nil)["contextFrom"])
        for valid in [record, try source("accepted")] {
            let body = try edit(valid)
            XCTAssertEqual(body["contextFrom"] as? String, "a")
            XCTAssertFalse(String(describing: body).contains("Private"))
        }
        XCTAssertThrowsError(try edit(record, "other"))
        XCTAssertThrowsError(try edit(source("rejected")))
        XCTAssertThrowsError(try edit(source(context: "other")))
        XCTAssertThrowsError(try edit(source(incomplete: true)))
    }

    func testKenConfirmsTheDisplayedRetryOnly() throws {
        let record = try JSONDecoder().decode(CompanyRecord.self, from: Data("""
        {"id":"studio","revision":5,"name":"Studio","paused":false,"revoked":false,"stale":false,
         "available":[],"tasks":[{"id":"free","kind":"brief","status":"review","output":"Free"}],"ken":{"period":"p","models":["chosen"],"limit":10000,
         "available":10000,"windows":[],"retryOf":"refused-request"}}
        """.utf8))
        let body = try CompanyAction.kenPlan(record, model: "chosen").body(account: "alice")
        XCTAssertEqual(body["retryOf"] as? String, "refused-request")
    }

    func testKenUsesOnlyApprovedModelAndDisplayedQuote() throws {
        let record = try JSONDecoder().decode(CompanyRecord.self, from: Data("""
        {"id":"studio","revision":5,"name":"Studio","paused":false,"revoked":false,"stale":false,
         "available":["brief"],"tasks":[],"goal":"Private goal","source":"Private source",
         "ken":{"period":"p","models":["chosen"],"limit":10000,"available":10000,
         "windows":[{"hours":5,"limit":500000,"remaining":10000,"nextAt":123456}]}}
        """.utf8))
        XCTAssertEqual(record.ken?.windows.first?.hours, 5)
        XCTAssertThrowsError(try CompanyAction.kenPlan(record, model: "other").body(account: "alice"))
        let body = try CompanyAction.kenPlan(record, model: "chosen").body(account: "alice")
        XCTAssertEqual(Set(body.keys), ["account", "action", "id", "confirm", "model", "limit", "revision", "period"])
        XCTAssertEqual(body["confirm"] as? String, record.id)
        XCTAssertEqual(body["limit"] as? Int64, 10000)
        XCTAssertEqual(body["period"] as? String, "p")
        XCTAssertEqual(body["model"] as? String, "chosen")
    }

    func testKenDecisionIsIndependentOfDailyBriefOrder() throws {
        let ken = #"{"id":"paid","kind":"ken","ken":true,"status":"review","output":"Plan","modelCalls":1,"providerCostMicros":4}"#
        let brief = #"{"id":"free","kind":"brief","status":"review","output":"Daily","modelCalls":0,"providerCostMicros":0}"#
        for tasks in [[brief, ken], [ken, brief]] {
            let record = try JSONDecoder().decode(CompanyRecord.self, from: Data("""
            {"id":"studio","revision":5,"name":"Studio","paused":false,"revoked":false,"stale":false,
             "available":[],"tasks":[\(tasks.joined(separator: ","))]}
            """.utf8))
            let plan = try XCTUnwrap(record.tasks.first { $0.ken == true })
            XCTAssertEqual(plan.providerCostMicros, 4)
            let decision = try CompanyAction.decide(record, task: plan.id, accept: true).body(account: "alice")
            XCTAssertEqual(decision["task"] as? String, "paid")
            XCTAssertEqual(decision["action"] as? String, "accept")
        }
    }

    func testKenWithheldPlanKeepsTheReceiptWithoutAllowingApproval() async throws {
        let origin = "https://mobile.example.invalid"
        var connection = try XCTUnwrap(Connection.parse(origin))
        connection.serverEnvironmentId = "startupbot-mobile:" + origin
        let mobile = CompanionClient(connection: connection, token: "sb_mobile_fixture", session: session)
        ApprovalRequestStub.environmentBody = Data("""
        {"environmentId":"startupbot-mobile:\(origin)","label":"Studio"}
        """.utf8)
        let source = try JSONDecoder().decode(CompanyRecord.self, from: Data("""
        {"id":"studio","revision":5,"name":"Studio","paused":false,"revoked":false,"stale":false,
         "available":["brief"],"tasks":[],"ken":{"period":"p","models":["chosen"],"limit":10000,"available":10000,"windows":[]}}
        """.utf8))
        for (status, incomplete, valid) in [("rejected", true, true), ("review", false, true),
                                           ("review", true, false), ("rejected", false, false), ("accepted", true, false)] {
            ApprovalRequestStub.responseBody = Data("""
            {"id":"studio","revision":6,"name":"Studio","paused":false,"revoked":false,"stale":false,"available":[],
             "tasks":[{"id":"paid","kind":"ken","ken":true,"model":"chosen","modelCalls":1,"providerCostMicros":4,
             "status":"\(status)","incomplete":\(incomplete),"output":"Review result"}]}
            """.utf8)
            do {
                let result = try await mobile.company(account: "alice", action: .kenPlan(source, model: "chosen"))
                XCTAssertTrue(valid)
                XCTAssertEqual(result.tasks.first?.providerCostMicros, 4)
                XCTAssertEqual(result.tasks.first?.status, status)
            } catch let error as URLError {
                XCTAssertFalse(valid)
                XCTAssertEqual(error.code, .cannotParseResponse)
            }
        }
    }

    func testNativeCompanyIndexKeepsEveryEntryAndReviewStatus() async throws {
        let origin = "https://mobile.example.invalid"
        var connection = try XCTUnwrap(Connection.parse(origin))
        connection.serverEnvironmentId = "startupbot-mobile:" + origin
        let mobile = CompanionClient(connection: connection, token: "sb_mobile_fixture", session: session)
        ApprovalRequestStub.environmentBody = Data("""
        {"environmentId":"startupbot-mobile:\(origin)","label":"Studio"}
        """.utf8)
        let entries = (1...100).map { ["id": "studio-\($0)", "name": "Công ty \($0)"] }
        ApprovalRequestStub.responseBody = try JSONSerialization.data(withJSONObject: [
            "version": 100, "companies": entries, "reviewOnly": true
        ])
        let index = try await mobile.companies(account: "alice")
        XCTAssertEqual(index.version, 100)
        XCTAssertEqual(index.reviewOnly, true)
        XCTAssertEqual(index.companies.map(\.id), entries.compactMap { $0["id"] })
        XCTAssertEqual(index.companies.last?.name, "Công ty 100")
    }

    func testNativeTodayCompanyReviewBindsTheDisplayedRecord() async throws {
        let origin = "https://mobile.example.invalid"
        var connection = try XCTUnwrap(Connection.parse(origin))
        connection.serverEnvironmentId = "startupbot-mobile:" + origin
        let mobile = CompanionClient(connection: connection, token: "sb_mobile_fixture", session: session)
        ApprovalRequestStub.environmentBody = Data("""
        {"environmentId":"startupbot-mobile:\(origin)","label":"Studio"}
        """.utf8)
        ApprovalRequestStub.responseBody = Data(#"{"version":7,"companies":[{"id":"studio","name":"Studio"}]}"#.utf8)
        let index = try await mobile.companies(account: "alice")
        XCTAssertEqual(index.version, 7)
        XCTAssertEqual(index.companies.first?.name, "Studio")
        ApprovalRequestStub.responseBody = Data("""
        {"id":"studio","revision":3,"name":"Studio","paused":false,"revoked":false,"stale":false,
         "available":[],"tasks":[{"id":"task","kind":"brief","output":"Draft","status":"review","modelCalls":0,"providerCostMicros":0}]}
        """.utf8)
        let record = try await mobile.company(account: "alice", action: .visit("studio"))
        let draft = try XCTUnwrap(record.tasks.first)
        XCTAssertEqual(draft.modelCalls, 0)
        XCTAssertEqual(draft.providerCostMicros, 0)
        _ = try await mobile.company(account: "alice", action: .decide(record, task: draft.id, accept: false))
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.url?.path, "/api/opc")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(ApprovalRequestStub.capturedBody)) as? [String: Any])
        XCTAssertEqual(body["account"] as? String, "alice")
        XCTAssertEqual(body["action"] as? String, "reject")
        XCTAssertEqual(body["revision"] as? Int, 3)
        XCTAssertEqual(body["task"] as? String, "task")
        XCTAssertEqual(body["id"] as? String, "studio")
    }

    func testPersianBusinessTypesKeepTheirNonJoiners() throws {
        let label = "فروشگاه خرده‌فروشی"
        XCTAssertTrue(CompanySetup.validField(label, limit: 100))
        XCTAssertTrue(CompanyAction.validQuestion(label))
        XCTAssertFalse(CompanySetup.validField(label, limit: label.utf16.count - 1))
        for invalid in ["\u{200C}", "a\u{200C}", "\u{200C}a", "a\u{202E}b", "a\u{200B}b"] {
            XCTAssertFalse(CompanySetup.validField(invalid, limit: 100))
            XCTAssertFalse(CompanyAction.validQuestion(invalid))
        }
    }

    func testNativeTodaySetupRequiresAnExplicitBusinessTypeAndStage() throws {
        var setup = CompanySetup()
        setup.name = "Studio"
        setup.goal = "Sell"
        setup.product = "Design"
        setup.audience = "Cafes"
        setup.source = "Menu"
        XCTAssertFalse(setup.complete)
        setup.stage = "existing"
        setup.template = "agency"
        XCTAssertTrue(setup.complete)
        let request = try CompanyAction.create(setup, version: 4, language: "vi").body(account: "alice")
        let profile = try XCTUnwrap(request["profile"] as? [String: Any])
        XCTAssertEqual(profile["consent"] as? Bool, false)
        XCTAssertEqual(profile["locale"] as? String, "vi")
        for code in ["en", "zh", "zh-tw", "pt-br", "ja", "uk", "fa"] {
            let body = try CompanyAction.create(setup, version: 4, language: code).body(account: "alice")
            let saved = try XCTUnwrap(body["profile"] as? [String: Any])
            XCTAssertEqual(saved["locale"] as? String, code)
        }
        XCTAssertEqual(request["version"] as? Int, 4)
        for type in CompanySetup.businessTypes {
            setup.template = type
            setup.businessLabel = "Studio"
            let action = CompanyAction.create(setup, version: 4, language: "vi")
            let data = try XCTUnwrap(action.body(account: "alice")["profile"] as? [String: Any])
            XCTAssertEqual(data["template"] as? String, type)
            XCTAssertEqual(data["businessLabel"] as? String, type == "custom" ? "Studio" : nil)
        }
        setup.template = "custom"
        for label in ["  ", "bad\nline", String(repeating: "🟢", count: 51)] {
            setup.businessLabel = label
            XCTAssertFalse(setup.complete)
        }
        setup.template = "unknown"
        XCTAssertTrue(setup.complete)
        setup.name = String(repeating: "🟢", count: 51)
        XCTAssertFalse(setup.complete)
    }

    func testDeviceReferencesRequireSharingAfterEnvironmentCheck() async throws {
        let origin = "https://mobile.example.invalid"
        var connection = try XCTUnwrap(Connection.parse(origin))
        connection.serverEnvironmentId = "startupbot-mobile:" + origin
        let mobile = CompanionClient(connection: connection, token: "sb_mobile_fixture", session: session)
        ApprovalRequestStub.environmentBody = Data("""
        {"environmentId":"startupbot-mobile:\(origin)","label":"Fixture"}
        """.utf8)
        let excerpt = DeviceSource(scope:"personal",name:"Sample",kind:"text",text:"Greeting")
        do {
            _ = try await mobile.send(text:"Hello", to:.bot(id:"bot",threadId:"thread"),
                sendId:UUID().uuidString,requireAcknowledgement:true,localMemory:[excerpt]) {
                    throw CancellationError()
                }
            XCTFail("A revoked request must stop before the message POST")
        } catch is CancellationError {}
        XCTAssertEqual(ApprovalRequestStub.paths, ["/.well-known/openmausbot/environment"])
    }

    func testApprovedModelTravelsWithBothMobileMessageFormats() async throws {
        let origin = "https://mobile.example.invalid"
        var connection = try XCTUnwrap(Connection.parse(origin))
        connection.serverEnvironmentId = "startupbot-mobile:" + origin
        let mobile = CompanionClient(connection: connection, token: "fixture", session: session)
        ApprovalRequestStub.responseBody = Data("""
        {"ok":true,"threadId":"thread","environmentId":"startupbot-mobile:\(origin)","label":"Fixture"}
        """.utf8)
        let selected = ModelSelection(instanceId: "startupbot-text", model: "anthropic/claude-sonnet")
        let scope = CompanionClient.DraftScope(account: "alice", historyGeneration: 1, threadInstance: UUID())
        for draft in [nil, scope] {
            _ = try await mobile.send(text: "sample", to: .bot(id: "bot", threadId: "thread"),
                sendId: UUID().uuidString, draftScope: draft, requireAcknowledgement: true, approvedModel: selected.approvedMobileModel)
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(ApprovalRequestStub.capturedBody)) as? [String:Any])
            XCTAssertEqual(body["model"] as? String, selected.model)
        }
        XCTAssertNil(ModelSelection(instanceId: "custom", model: "anthropic/claude-sonnet").approvedMobileModel)
    }

    func testScopedMobileSendKeepsTheChatDeadline() async throws {
        let origin = "https://mobile.example.invalid"
        var connection = try XCTUnwrap(Connection.parse(origin))
        connection.serverEnvironmentId = "startupbot-mobile:" + origin
        let mobile = CompanionClient(connection: connection, token: "sb_mobile_fixture", session: session)
        ApprovalRequestStub.responseBody = Data("""
        {"ok":true,"threadId":"thread","environmentId":"startupbot-mobile:\(origin)","label":"Fixture"}
        """.utf8)
        let scope = CompanionClient.DraftScope(account: "alice", historyGeneration: 1, threadInstance: UUID())
        _ = try await mobile.send(text: "sample", to: .bot(id: "bot", threadId: "thread"),
                                  sendId: UUID().uuidString, draftScope: scope)
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.timeoutInterval, 120)
    }

    func testMobileModelRefusalRequiresMatchingProofEvenWithoutDraftScope() async throws {
        let origin = "https://mobile.example.invalid"
        var connection = try XCTUnwrap(Connection.parse(origin))
        connection.serverEnvironmentId = "startupbot-mobile:" + origin
        let mobile = CompanionClient(connection: connection, token: "sb_mobile_fixture", session: session)
        ApprovalRequestStub.environmentStatus = 200
        ApprovalRequestStub.environmentBody = Data("""
        {"environmentId":"startupbot-mobile:\(origin)","label":"Fixture"}
        """.utf8)
        let id = UUID().uuidString
        for field in ["exact", "sendId", "threadId", "scope", "missing", "unavailable", "paired"] {
            var evidence: [String: Any] = ["sendId": id, "threadId": "thread"]
            if field == "sendId" || field == "threadId" { evidence[field] = "other" }
            if field == "scope" {
                evidence["scope"] = ["account": "alice", "historyGeneration": 2, "threadInstance": UUID().uuidString] as [String: Any]
            }
            var payload: [String: Any] = ["error": "Model unavailable"]
            if field != "missing" { payload["unadmitted"] = evidence }
            ApprovalRequestStub.status = field == "unavailable" ? 503 : 409
            ApprovalRequestStub.responseBody = try JSONSerialization.data(withJSONObject: payload)
            let sender = field == "paired" ? try XCTUnwrap(client) : mobile
            do {
                _ = try await sender.send(text: "draft", to: .bot(id: "bot", threadId: "thread"), sendId: id,
                                          requireAcknowledgement: true, approvedModel: field == "paired" ? nil : "old-model")
                XCTFail("Unexpected acknowledgement")
            } catch is CompanionClient.ScopedSendRefusal {
                XCTAssertEqual(field, "exact")
            } catch APIError.status(let status, _) {
                XCTAssertEqual(status, ApprovalRequestStub.status)
                XCTAssertNotEqual(field, "exact")
            }
        }
    }

    func testScopedRefusalRequiresTheExactAttemptAndAuthority() async throws {
        let id = UUID().uuidString, instance = UUID()
        let scope = CompanionClient.DraftScope(account: "alice", historyGeneration: 2, threadInstance: instance)
        let original: [String: Any] = ["sendId": id, "threadId": "thread", "scope": [
            "account": "alice", "historyGeneration": 2, "threadInstance": instance.uuidString] as [String: Any]]
        for responseStatus in [400, 409, 402] {
            for field in ["exact", "sendId", "threadId", "account", "historyGeneration", "threadInstance", "legacy"] {
                var evidence = original
                if field == "sendId" || field == "threadId" { evidence[field] = "other" }
                if ["account", "historyGeneration", "threadInstance"].contains(field) {
                    var changed = try XCTUnwrap(evidence["scope"] as? [String: Any])
                    switch field {
                    case "historyGeneration": changed[field] = 3
                    case "threadInstance": changed[field] = UUID().uuidString
                    default: changed[field] = "other"
                    }
                    evidence["scope"] = changed
                }
                var payload: [String: Any] = ["error": "Wait"]
                if field != "legacy" { payload["unadmitted"] = evidence }
                ApprovalRequestStub.status = responseStatus
                ApprovalRequestStub.responseBody = try JSONSerialization.data(withJSONObject: payload)
                do {
                    _ = try await client.send(text: "draft", to: .bot(id: "bot", threadId: "thread"), sendId: id, draftScope: scope)
                    XCTFail("Unexpected acknowledgement")
                } catch is CompanionClient.ScopedSendRefusal {
                    XCTAssertEqual(field, "exact")
                } catch APIError.status(let status, _) {
                    XCTAssertEqual(status, responseStatus)
                    XCTAssertNotEqual(field, "exact")
                }
            }
        }
    }

    func testDraftScopeRequiresFreshThreadIdentityAndUsesDedicatedRoute() async throws {
        ApprovalRequestStub.responseBody = Data(#"{"account":"alice","historyGeneration":3}"#.utf8)
        do {
            _ = try await client.draftScope(threadId: "thread")
            XCTFail("Legacy metadata must not restore drafts")
        } catch {}
        let instance = UUID().uuidString.lowercased()
        ApprovalRequestStub.responseBody = Data("""
        {"account":"alice","historyGeneration":3,"threadInstance":"\(instance)"}
        """.utf8)
        let scope = try await client.draftScope(threadId: "thread")
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.url?.path, "/api/threads/thread/messages")
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.url?.query, "limit=1")
        let id = UUID().uuidString
        let valid = #"{"ok":true,"threadId":"thread"}"#
        for (status, body) in [(200, ""), (200, "<html>"), (204, valid),
                               (200, #"{"ok":false,"threadId":"thread"}"#),
                               (200, #"{"ok":true,"threadId":"other"}"#), (200, "{}")] {
            ApprovalRequestStub.status = status
            ApprovalRequestStub.responseBody = Data(body.utf8)
            ApprovalRequestStub.paths = []
            do {
                _ = try await client.send(text: "sample", to: .bot(id: "bot", threadId: "thread"), sendId: id, draftScope: scope)
                XCTFail("Invalid scoped acknowledgement")
            } catch APIError.transport {}
            XCTAssertEqual(ApprovalRequestStub.paths, ["/api/bots/bot/scoped-messages"])
        }
        ApprovalRequestStub.status = 200
        ApprovalRequestStub.responseBody = Data(valid.utf8)
        _ = try await client.send(text: "sample", to: .bot(id: "bot", threadId: "thread"), sendId: id, draftScope: scope)
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.url?.path, "/api/bots/bot/scoped-messages")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(ApprovalRequestStub.capturedBody)) as? [String:Any])
        XCTAssertEqual(body["threadInstance"] as? String, instance)
        XCTAssertEqual(body["account"] as? String, "alice")
        XCTAssertEqual(body["historyGeneration"] as? Int, 3)
        XCTAssertEqual(body["sendId"] as? String, id)
        for status in [404, 409] {
            ApprovalRequestStub.status = status
            ApprovalRequestStub.paths = []
            do {
                _ = try await client.send(text: "sample", to: .bot(id: "bot", threadId: "thread"), sendId: id, draftScope: scope)
                XCTFail("A missing or stale scope must not be accepted")
            } catch {}
            XCTAssertEqual(ApprovalRequestStub.paths, ["/api/bots/bot/scoped-messages"])
        }
        ApprovalRequestStub.status = 200
        ApprovalRequestStub.responseBody = Data()
        do {
            _ = try await client.send(text: "mobile off", to: .bot(id: "bot", threadId: "thread"), sendId: id, requireAcknowledgement: true)
            XCTFail("Mobile without saved drafts still needs a matching acknowledgement")
        } catch APIError.transport {}
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.url?.path, "/api/bots/bot/messages")
        _ = try await client.send(text: "ordinary", to: .bot(id: "bot", threadId: "thread"), sendId: UUID().uuidString)
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.url?.path, "/api/bots/bot/messages")
    }

    func testPairedUploadsAndMessagesHonorRevocationAfterCheckingServerIdentity() async throws {
        var connection = try XCTUnwrap(Connection.parse("https://paired.example.invalid"))
        connection.serverEnvironmentId = "test-environment"
        let paired = CompanionClient(connection: connection, token: "fixture-only", session: session)
        ApprovalRequestStub.environmentBody = Data(#"{"environmentId":"test-environment","label":"Fixture"}"#.utf8)
        let revoked: @Sendable () async throws -> Void = { throw CancellationError() }
        do {
            _ = try await paired.uploadImage(data: Data([1]), mime: "image/png", beforeDispatch: revoked)
            XCTFail("Revoked image upload reached the server")
        } catch is CancellationError {}
        do {
            _ = try await paired.uploadFile(data: Data([1]), name: "sample.weba", mime: "audio/webm", beforeDispatch: revoked)
            XCTFail("Revoked file upload reached the server")
        } catch is CancellationError {}
        do {
            _ = try await paired.send(text: "fixture", to: .room(id: "room", threadId: "thread"),
                                      sendId: UUID().uuidString, beforeDispatch: revoked)
            XCTFail("Revoked room message reached the server")
        } catch is CancellationError {}
        do {
            _ = try await paired.send(text: "fixture", toBot: "bot", beforeDispatch: revoked)
            XCTFail("Revoked bot message reached the server")
        } catch is CancellationError {}
        do {
            _ = try await paired.send(text: "fixture", toRoom: "room", beforeDispatch: revoked)
            XCTFail("Revoked room message reached the server")
        } catch is CancellationError {}
        XCTAssertEqual(ApprovalRequestStub.paths, Array(repeating: "/.well-known/openmausbot/environment", count: 5))
    }

    func testPersonalQuoteFailurePreservesTheCauseAndAuthenticationRejection() async throws {
        let scope = CompanionClient.DraftScope(account: "alice", historyGeneration: 1, threadInstance: UUID())
        for status in [409, 503, 401] {
            ApprovalRequestStub.paths = []
            ApprovalRequestStub.status = status
            ApprovalRequestStub.responseBody = Data(#"{"error":"skill_paused"}"#.utf8)
            do {
                _ = try await client.sendPersonalText("sample", bot: "bot", thread: "thread", id: UUID().uuidString,
                                                      scope: scope, retry: false, authorize: { true })
                XCTFail("A failed quote cannot authorize a send")
            } catch let failure as CompanionClient.PersonalSendNotDispatched {
                XCTAssertNotEqual(status, 401)
                guard case let .status(code, message)? = failure.cause else { return XCTFail("Missing quote error") }
                XCTAssertEqual(code, status)
                XCTAssertEqual(message, "skill_paused")
            } catch APIError.status(let code, _) {
                XCTAssertEqual(status, 401)
                XCTAssertEqual(code, status)
            }
            XCTAssertEqual(ApprovalRequestStub.paths, ["/api/bots/bot/personal-quote"])
        }
    }

    func testPersonalQuoteRevokedAtDispatchCannotSubmitADraft() async throws {
        let origin = "https://mobile.example.invalid"
        var connection = try XCTUnwrap(Connection.parse(origin))
        connection.serverEnvironmentId = "startupbot-mobile:" + origin
        let mobile = CompanionClient(connection: connection, token: "sb_mobile_fixture", session: session)
        ApprovalRequestStub.environmentBody = Data("""
        {"environmentId":"startupbot-mobile:\(origin)","label":"Fixture"}
        """.utf8)
        let scope = try JSONDecoder().decode(CompanionClient.DraftScope.self, from: Data("""
        {"account":"fixture","historyGeneration":0,"threadInstance":"\(UUID().uuidString)"}
        """.utf8))
        do {
            _ = try await mobile.sendPersonalText("sample", bot: "bot", thread: "thread", id: UUID().uuidString,
                                                scope: scope, retry: false, authorize: { false })
            XCTFail("Revocation must stop the quote")
        } catch is CompanionClient.PersonalSendNotDispatched {}
        XCTAssertEqual(ApprovalRequestStub.paths, ["/.well-known/openmausbot/environment"])
    }

    func testPlanRequestsHonorRevocationAfterCheckingServerIdentity() async throws {
        let origin = "https://mobile.example.invalid"
        var connection = try XCTUnwrap(Connection.parse(origin))
        connection.serverEnvironmentId = "startupbot-mobile:" + origin
        let mobile = CompanionClient(connection: connection, token: "sb_mobile_fixture", session: session)
        ApprovalRequestStub.environmentBody = Data("""
        {"environmentId":"startupbot-mobile:\(origin)","label":"Studio"}
        """.utf8)
        let data = Data("""
        {"period":"p","name":"Plus","end":1234,"allowance":100,"used":30,"pending":0,"remaining":70,"active":true,"models":["small"]}
        """.utf8)
        let plan = try JSONDecoder().decode(CompanionClient.PlanUsage.self, from: data)
        let team = PlanTeamReview(account: "alice", plan: plan, model: "small", brief: "Question")
        let revoked: @Sendable () async throws -> Void = { throw CancellationError() }
        do {
            _ = try await mobile.planChat(account: "alice", plan: plan, model: "small", text: "Hello", prior: nil,
                                          historyGeneration: 7, beforeDispatch: revoked)
            XCTFail("Revoked chat reached the server")
        } catch is CancellationError {}
        do {
            _ = try await mobile.planReply(account: "alice", plan: plan, model: "small", text: "Hello", id: "r",
                                           historyGeneration: 7, beforeDispatch: revoked)
            XCTFail("Revoked draft reached the server")
        } catch is CancellationError {}
        do {
            _ = try await mobile.teamReview(team, operation: .step, account: "alice", plan: plan,
                                            historyGeneration: 7, beforeDispatch: revoked)
            XCTFail("Revoked step reached the server")
        } catch is CancellationError {}
        do {
            _ = try await mobile.savedTeams(account: "alice", period: "p", historyGeneration: 7, beforeDispatch: revoked)
            XCTFail("Revoked archive request reached the server")
        } catch is CancellationError {}
        XCTAssertEqual(ApprovalRequestStub.paths, Array(repeating: "/.well-known/openmausbot/environment", count: 4))
    }

    func testPaidTeamAdvancesOnlyByExplicitRequestAndStopsAtSummary() async throws {
        let plan = #"{"period":"p","name":"Plus","end":1234,"allowance":100,"used":30,"pending":0,"remaining":70,"active":true,"models":["small"]}"#
        let current = try JSONDecoder().decode(CompanionClient.PlanUsage.self, from: Data(plan.utf8))
        var review = PlanTeamReview(account: "alice", plan: current, model: "small", brief: "Question")
        let task = review.task
        XCTAssertNotNil(UUID(uuidString: task))
        let roles = ["chief", "salesDesk", "finance", "growth", "operations", "coordinator"]
        for (index, role) in roles.enumerated() {
            let last = index == 5
            let seal = last ? "" : ",\"continuation\":\"sealed-\(index + 1)\""
            ApprovalRequestStub.responseBody = Data("""
            {"task":"\(task)","steps":\(index + 1),"done":\(last),"account":"alice","reply":"Result \(index)",
             "role":"\(role)","commercial":\(plan),"cost":\(index + 1),"pending":0\(seal)}
            """.utf8)
            review = try await client.teamReview(review, operation: .step, account: "alice", plan: current, historyGeneration: 7)
            XCTAssertEqual(ApprovalRequestStub.capturedRequest?.value(forHTTPHeaderField: "X-StartupBot-History-Generation"), "7")
            let data = try XCTUnwrap(ApprovalRequestStub.capturedBody)
            let body = try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])
            XCTAssertEqual(body["account"] as? String, "alice")
            XCTAssertEqual(body["period"] as? String, "p")
            XCTAssertEqual(body["operation"] as? String, "step")
            XCTAssertEqual(body["task"] as? String, task)
            XCTAssertEqual(body["budget"] as? Int, 50000)
            XCTAssertEqual(body["kind"] as? String, "team")
            XCTAssertEqual(body["step"] as? Int, index)
            XCTAssertEqual(body["model"] as? String, "small")
            XCTAssertEqual(body["text"] as? String, index == 0 ? "Question" : nil)
            XCTAssertEqual(body["continuation"] as? String, index == 0 ? nil : "sealed-\(index)")
            XCTAssertNil(body["saveProgress"])
            XCTAssertNil(body["parallel"])
            XCTAssertEqual(review.completed, last)
            XCTAssertEqual(review.answers.last?.text, "Result \(index)")
        }
        XCTAssertEqual(review.answers.map { $0.role.rawValue }, roles)
        XCTAssertEqual(review.cost, 6)
        XCTAssertFalse(review.canAdvance(using: current))
        XCTAssertEqual(ApprovalRequestStub.paths, Array(repeating: "/api/commercial-work", count: 6))
    }

    func testPaidTeamMissedResultAllowsOnlyStatusAndStop() async throws {
        let plan = #"{"period":"p","name":"Plus","end":1234,"allowance":100,"used":30,"pending":0,"remaining":70,"active":true,"models":["small"]}"#
        let current = try JSONDecoder().decode(CompanionClient.PlanUsage.self, from: Data(plan.utf8))
        var review = PlanTeamReview(account: "alice", plan: current, model: "small", brief: "Private")
        ApprovalRequestStub.status = 503
        do {
            _ = try await client.teamReview(review, operation: .step, account: "alice", plan: current, historyGeneration: 7)
            XCTFail("Missing result")
        } catch { review.markUnconfirmed() }
        ApprovalRequestStub.status = 200
        for operation in [PlanTeamReview.Operation.status, .stop] {
            ApprovalRequestStub.responseBody = Data("""
            {"task":"\(review.task)","steps":1,"stopped":\(operation == .stop),"account":"alice",
             "commercial":\(plan),"cost":5,"pending":0}
            """.utf8)
            review = try await client.teamReview(review, operation: operation, account: "alice", plan: current, historyGeneration: 7)
            let data = try XCTUnwrap(ApprovalRequestStub.capturedBody)
            let body = try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])
            XCTAssertEqual(Set(body.keys), Set(["operation", "account", "period", "task", "kind", "budget"]))
            XCTAssertEqual(body["task"] as? String, review.task)
            XCTAssertEqual(body["operation"] as? String, operation.rawValue)
            XCTAssertEqual(review.stopped, operation == .stop)
            XCTAssertFalse(review.canAdvance(using: current))
            XCTAssertTrue(review.answers.isEmpty)
        }
        XCTAssertEqual(ApprovalRequestStub.paths.count, 3)
    }

    func testFirstPlanStepUsesSameTaskAfterMissingReply() async throws {
        let plan = #"{"period":"p","name":"Plus","end":1234,"allowance":100,"used":30,"pending":0,"remaining":70,"active":true,"models":["small"]}"#
        let json = #"{"task":"example","steps":1,"done":false,"continuation":"sealed","account":"alice","reply":"OK","commercial":"# + plan + "}"
        let usage = try JSONDecoder().decode(CompanionClient.PlanUsage.self, from: Data(plan.utf8))
        let id = UUID()
        ApprovalRequestStub.responseBody = Data()
        do {
            _ = try await client.planChat(account: "alice", plan: usage, model: "small", text: "One", prior: nil,
                                          historyGeneration: 7, initialTask: id)
            XCTFail("Empty response cannot confirm a plan request")
        } catch {}
        let first = try XCTUnwrap(ApprovalRequestStub.capturedBody)
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: first) as? [String: Any])
        XCTAssertEqual(body["task"] as? String, id.uuidString.lowercased())
        ApprovalRequestStub.responseBody = Data(json.replacingOccurrences(of: "example", with: id.uuidString.lowercased()).utf8)
        let turn = try await client.planChat(account: "alice", plan: usage, model: "small", text: "One", prior: nil,
                                             historyGeneration: 7, initialTask: id)
        XCTAssertEqual(turn.task, id.uuidString.lowercased())
    }

    func testPaidChatContinuationIsBoundToAccountPlanAndTask() async throws {
        let plan = #"{"period":"p","name":"Plus","end":1234,"allowance":100,"used":30,"pending":0,"remaining":70,"active":true,"models":["small"]}"#
        let json = #"{"task":"example","steps":1,"done":false,"continuation":"sealed","account":"alice","reply":"OK","commercial":"# + plan + "}"
        let prior = try JSONDecoder().decode(CompanionClient.PlanTurn.self, from: Data(json.utf8))
        let response = json.replacingOccurrences(of: #""steps":1"#, with: #""steps":2"#)
        ApprovalRequestStub.responseBody = Data(response.utf8)
        let turn = try await client.planChat(account: "alice", plan: prior.commercial, model: "small", text: "More", prior: prior, historyGeneration: 7)
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.value(forHTTPHeaderField: "X-StartupBot-History-Generation"), "7")
        XCTAssertEqual(turn.steps, 2)
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.url?.path, "/api/commercial-work")
        let body = try JSONSerialization.jsonObject(with: XCTUnwrap(ApprovalRequestStub.capturedBody)) as? [String: Any]
        XCTAssertEqual(body?["step"] as? Int, 1)
        XCTAssertEqual(body?["continuation"] as? String, "sealed")
        ApprovalRequestStub.responseBody = Data(response.replacingOccurrences(of:"example",with:"another").utf8)
        do {
            _ = try await client.planChat(account: "alice", plan: prior.commercial, model: "small", text: "More", prior: prior, historyGeneration: 7)
            XCTFail("Wrong task")
        } catch is URLError {}
    }

    func testPaidAutoAndSelectedRouteStayOnTheAuthenticatedGateway() async throws {
        let origin = "https://mobile.example.invalid"
        var connection = try XCTUnwrap(Connection.parse(origin))
        connection.serverEnvironmentId = "startupbot-mobile:" + origin
        let mobile = CompanionClient(connection: connection, token: "sb_mobile_fixture", session: session)
        ApprovalRequestStub.environmentBody = Data("""
        {"environmentId":"startupbot-mobile:\(origin)","label":"Studio"}
        """.utf8)
        let commercial = """
        {"period":"p","name":"Plus","end":1234,"allowance":100,"used":0,"pending":0,"remaining":100,
         "active":true,"models":["a/model","openrouter/auto","z/other:free"]}
        """
        ApprovalRequestStub.responseBody = Data("""
        {"account":"alice","unit":"microUSD","available":0,"expires":null,
         "byokTodayUTC":{"settled":0,"pending":0},"commercial":\(commercial)}
        """.utf8)
        let snapshot = try await mobile.accountUsage("alice")
        let plan = try XCTUnwrap(snapshot.commercial)
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.url?.absoluteString, origin + "/api/account-usage")
        let id = UUID()
        var prior: CompanionClient.PlanTurn?
        XCTAssertEqual(plan.selectedModel(""), "")
        for (step, model) in [plan.selectedModel(PlanModelGroup.auto), plan.selectedModel("z/other:free")].enumerated() {
            ApprovalRequestStub.responseBody = Data("""
            {"task":"\(id.uuidString.lowercased())","account":"alice","steps":\(step + 1),"done":false,
             "continuation":"sealed","reply":"OK","commercial":\(commercial)}
            """.utf8)
            prior = try await mobile.planChat(account: "alice", plan: plan, model: model, text: "Hi",
                                              prior: prior, historyGeneration: 7, initialTask: id)
            let request = try XCTUnwrap(ApprovalRequestStub.capturedRequest)
            XCTAssertEqual(request.url?.absoluteString, origin + "/api/commercial-work")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer sb_mobile_fixture")
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-StartupBot-History-Generation"), "7")
            let body = try JSONSerialization.jsonObject(with: XCTUnwrap(ApprovalRequestStub.capturedBody)) as? [String: Any]
            XCTAssertEqual(body?["model"] as? String, step == 0 ? "openrouter/auto" : "z/other:free")
            XCTAssertEqual(body?["step"] as? Int, step)
        }
        XCTAssertEqual(ApprovalRequestStub.paths.filter { $0 == "/api/commercial-work" }.count, 2)
    }

    func testPaidModelRefreshNeverSubstitutesAnotherRoute() throws {
        let plan = try JSONDecoder().decode(CompanionClient.PlanUsage.self, from: Data(
            #"{"period":"p","name":"Plus","end":1234,"allowance":100,"used":0,"pending":0,"remaining":100,"active":true,"models":["mini","other"]}"#.utf8
        ))
        XCTAssertEqual(plan.selectedModel("nano"), "")
        XCTAssertEqual(plan.selectedModel(""), "")
        XCTAssertEqual(plan.selectedModel("other"), "other")
    }

    func testKenRejectsAmbiguousQuotesAndAllowsAnExhaustedBalanceForDisplay() throws {
        func decode(available: Int, remaining: Int, models: String = #""chosen""#) throws -> CompanyRecord {
            try JSONDecoder().decode(CompanyRecord.self, from: Data("""
            {"id":"studio","revision":5,"name":"Studio","paused":false,"revoked":false,"stale":false,
             "available":["brief"],"tasks":[],"ken":{"period":"p","models":[\(models)],
             "limit":10000,"available":\(available),"windows":[{"hours":5,"limit":500000,"remaining":\(remaining)}]}}
            """.utf8))
        }
        for record in try [decode(available: 10000, remaining: 9999),
                           decode(available: 10000, remaining: 10000, models: #""chosen","chosen""#)] {
            XCTAssertEqual(record.ken?.isConsistent, false)
            XCTAssertThrowsError(try CompanyAction.kenPlan(record, model: "chosen").body(account: "alice"))
        }
        let empty = try decode(available: 0, remaining: 0)
        XCTAssertEqual(empty.ken?.isConsistent, true)
        XCTAssertThrowsError(try CompanyAction.kenPlan(empty, model: "chosen").body(account: "alice"))
    }

    func testCommercialUsageAndDraft() async throws {
        let plan = #"{"period":"p","name":"Plus","end":1234,"allowance":100,"used":30,"pending":5,"remaining":65,"spendable":20,"windows":[{"hours":168,"limit":25,"remaining":20,"nextAt":1200,"code":"weekly_limit"}],"active":true,"models":["small"]}"#
        let body = #"{"account":"alice","unit":"microUSD","available":0,"expires":null,"byokTodayUTC":{"settled":0,"pending":0},"commercial":"# + plan + "}"
        ApprovalRequestStub.responseBody = Data(body.utf8)
        let usage = try await client.accountUsage("alice")
        let grant = try XCTUnwrap(usage.commercial)
        XCTAssertEqual(grant.remaining, 65)
        XCTAssertEqual(grant.availableNow, 20)
        XCTAssertEqual(grant.windows?.first?.nextAt, 1200)
        let window = try XCTUnwrap(grant.windows?.first)
        XCTAssertFalse(PlanWindow.valid([window], available: 21))
        XCTAssertFalse(PlanWindow.valid([window, window], available: 20))
        XCTAssertFalse(PlanWindow.valid([window], available: 20, end: 1200))
        XCTAssertFalse(PlanWindow.valid([PlanWindow(hours: 5, limit: 50, remaining: 51, nextAt: nil)], available: 0))
        let reply = #"{"id":"r","account":"alice","reply":"OK","commercial":"# + plan + "}"
        ApprovalRequestStub.responseBody = Data(reply.utf8)
        let result = try await client.planReply(account: "alice", plan: grant, model: "small", text: "Hello", id: "r", historyGeneration: 7)
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.value(forHTTPHeaderField: "X-StartupBot-History-Generation"), "7")
        XCTAssertEqual(result.reply, "OK")
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.url?.path, "/api/commercial-draft")
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.timeoutInterval, 300)
        ApprovalRequestStub.responseBody = Data(reply.replacingOccurrences(of: "alice", with: "bob").utf8)
        do {
            _ = try await client.planReply(account: "alice", plan: grant, model: "small", text: "Hello", id: "r", historyGeneration: 7)
            XCTFail("Mismatched owner")
        } catch is URLError {}
    }

    func testInactivePlanKeepsItsBalanceWithoutOfferingModels() async throws {
        let body = #"{"account":"alice","unit":"microUSD","available":0,"expires":null,"byokTodayUTC":{"settled":0,"pending":0},"commercial":{"period":"p","name":"Plus","end":1234,"allowance":100,"used":30,"pending":5,"remaining":65,"active":false,"models":[]}}"#
        ApprovalRequestStub.responseBody = Data(body.utf8)
        let usage = try await client.accountUsage("alice")
        let plan = try XCTUnwrap(usage.commercial)
        XCTAssertEqual(plan.remaining, 65)
        XCTAssertFalse(plan.active)
        XCTAssertTrue(plan.models.isEmpty)
        do {
            _ = try await client.planReply(account: "alice", plan: plan, model: "small", text: "Hello", id: "r", historyGeneration: 7)
            XCTFail("Sent a paid request on an inactive plan")
        } catch let error as URLError {
            XCTAssertEqual(error.code, .badURL)
        }
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.url?.path, "/api/account-usage")
        ApprovalRequestStub.responseBody = Data(body.replacingOccurrences(of: "false", with: "true").utf8)
        do {
            _ = try await client.accountUsage("alice")
            XCTFail("Accepted an active plan without models")
        } catch {}
    }

    func testModelUsageBelongsToTheAuthenticatedAccount() async throws {
        let body = #"{"account":"alice","unit":"microUSD","available":1200000,"expires":null,"byokTodayUTC":{"settled":0,"pending":0},"openaiPending":[{"model":"gpt-4o-mini","reserved":20122,"input":2,"output":3,"tokens":5}],"breakdown":[{"source":"wallet","cost":526,"input":48,"output":63,"tokens":111,"models":[{"model":"fixture/alpha","cost":511,"input":18,"output":23,"tokens":41},{"model":"fixture/beta","cost":15,"input":30,"output":40,"tokens":70}]}]}"#
        ApprovalRequestStub.responseBody = Data(body.utf8)
        let result = try await client.accountUsage("alice")
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.value(forHTTPHeaderField: "X-StartupBot-Usage"), "models-v1")
        let wallet = try XCTUnwrap(result.breakdown?.first)
        let pending = try XCTUnwrap(result.openaiPending?.first)
        XCTAssertEqual(pending.model, "gpt-4o-mini")
        XCTAssertEqual(pending.reserved, 20122)
        XCTAssertEqual(pending.tokens, 5)
        XCTAssertEqual(wallet.source, .wallet)
        XCTAssertEqual(wallet.total.tokens, 111)
        XCTAssertEqual(wallet.total.cost, 526)
        XCTAssertEqual(wallet.models.first?.model, "fixture/alpha")
        XCTAssertEqual(wallet.models.last?.output, 40)
        for edited in [body.replacingOccurrences(of: "alice", with: "bob"),
                       body.replacingOccurrences(of: "526", with: "-1"),
                       body.replacingOccurrences(of: "20122", with: "-1"),
                       body.replacingOccurrences(of: "wallet", with: "other")] {
            ApprovalRequestStub.responseBody = Data(edited.utf8)
            do {
                _ = try await client.accountUsage("alice")
                XCTFail("Accepted an invalid usage breakdown")
            } catch {}
        }
    }

    func testAccountUsageRequiresOwnerUnitsAndCompleteAmounts() async throws {
        let body = #"{"account":"alice","unit":"microUSD","available":-1,"expires":null,"byokTodayUTC":{"settled":0,"pending":1234567}}"#
        ApprovalRequestStub.responseBody = Data(body.utf8)
        let result = try await client.accountUsage("alice")
        XCTAssertEqual(result.available, -1)
        XCTAssertNil(result.expires)
        XCTAssertEqual(result.byokTodayUTC.pending, 1234567)
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.httpMethod, "GET")
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.url?.path, "/api/account-usage")
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.value(forHTTPHeaderField: "Authorization"), "Bearer paired-token")
        XCTAssertNil(result.byokPendingBeforeTodayUTC)
        func withPrior(_ value: String) -> Data {
            Data((body.dropLast() + #","byokPendingBeforeTodayUTC":"# + value + "}").utf8)
        }
        for amount: Int64 in [0, 1, .max] {
            ApprovalRequestStub.responseBody = withPrior(String(amount))
            let usage = try await client.accountUsage("alice")
            XCTAssertEqual(usage.byokPendingBeforeTodayUTC, amount)
        }
        for value in ["null", "-1", "1.5", "9223372036854775808", #""1""#] {
            ApprovalRequestStub.responseBody = withPrior(value)
            do {
                _ = try await client.accountUsage("alice")
                XCTFail("Invalid earlier reservation accepted")
            } catch {}
        }
        for (key, replacement) in [("alice","bob"),("microUSD","USD"),("expires","missing"),("1234567","null"),("-1","0.5")] {
            ApprovalRequestStub.responseBody = Data(body.replacingOccurrences(of: key, with: replacement).utf8)
            do {
                _ = try await client.accountUsage("alice")
                XCTFail("Unexpected usage accepted for \(key)")
            } catch {}
        }
    }

    override func tearDown() {
        session?.invalidateAndCancel()
        session = nil
        client = nil
        super.tearDown()
    }

    func testSkillApprovalEchoesTheReviewedHash() async throws {
        let hash = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789"

        try await client.respond(
            threadId: "thread-1",
            requestId: "request-1",
            behavior: "allow",
            reviewedSha256: hash
        )

        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.url?.path, "/api/threads/thread-1/respond")
        let body = try XCTUnwrap(ApprovalRequestStub.capturedBody)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: String])
        XCTAssertEqual(object["reviewedSha256"], hash)
        XCTAssertEqual(object["behavior"], "allow")
    }

    func testDenialDoesNotNeedAReviewedHash() async throws {
        try await client.respond(threadId: "thread-1", requestId: "request-1", behavior: "deny")

        let body = try XCTUnwrap(ApprovalRequestStub.capturedBody)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: String])
        XCTAssertNil(object["reviewedSha256"])
        XCTAssertEqual(object["behavior"], "deny")
    }

    func testTransferSourceIsSeparateFromPreview() throws {
        let data = Data(#"{"title":"Draft","subtitle":"","options":["Choose"],"sourceMessageId":"a","transferSource":"שלום • Việt"}"#.utf8)
        let card = try JSONDecoder().decode(OptionCard.self, from: data)
        XCTAssertEqual(card.transferSource, "שלום • Việt")
        XCTAssertEqual(card.sourceMessageId, "a")
        XCTAssertEqual(card.subtitle, "")
    }

    func testSteerAddressesQueueItemAndNeverPostsAnInterrupt() async throws {
        for (body, expected) in [(#"{"ok":true,"queued":true,"blockedBy":"images"}"#, false),
                                 (#"{"ok":true,"queued":true}"#, false),
                                 (#"{"ok":true,"steered":true,"threadId":"thread-a"}"#, true)] {
            ApprovalRequestStub.responseBody = Data(body.utf8)
            let steered = try await client.steerQueued("queued-2", botId: "bot-1", threadId: "thread-a")
            XCTAssertEqual(steered, expected)
        }
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.url?.path, "/api/bots/bot-1/queue/queued-2/steer")
        let data = try XCTUnwrap(ApprovalRequestStub.capturedBody)
        XCTAssertEqual(try JSONDecoder().decode([String:String].self, from: data), ["threadId":"thread-a"])
    }

    func testMobileInterruptIncludesTheObservedTurn() async throws {
        let task = try JSONDecoder().decode(BotTask.self, from: Data(
            #"{"threadId":"task-a","title":"First","createdAt":0,"busy":true,"mobileTurnId":"turn-a"}"#.utf8
        ))
        try await client.interrupt(botId: "bot-1", threadId: task.threadId, turnId: task.mobileTurnId, language: "vi")
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.value(forHTTPHeaderField: "X-StartupBot-Transfer-Source"), "1")
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.value(forHTTPHeaderField: "Accept-Language"), "vi")
        let data = try XCTUnwrap(ApprovalRequestStub.capturedBody)
        XCTAssertEqual(try JSONDecoder().decode([String:String].self, from: data), ["threadId":"task-a","turnId":"turn-a"])
    }

    func testPairedBotSeenNeverRetriesAStaleTailAsAnUnboundedRead() async throws {
        ApprovalRequestStub.status = 409
        ApprovalRequestStub.responseBody = Data(#"{"error":"The conversation has changed"}"#.utf8)
        do {
            try await client.markRead(botId: "bot-1", threadId: "thread-a", throughId: "last-visible")
            XCTFail("A stale read receipt must not succeed")
        } catch APIError.status(let status, _) {
            XCTAssertEqual(status, 409)
        }
        XCTAssertEqual(ApprovalRequestStub.paths, ["/api/bots/bot-1/read"])
        let body = try XCTUnwrap(ApprovalRequestStub.capturedBody)
        XCTAssertEqual(try JSONDecoder().decode([String:String].self, from: body),
                       ["threadId":"thread-a","throughId":"last-visible","reason":"seen"])
    }

    func testPairedBotSeenRequiresBothBoundariesAndRechecksBeforeDispatch() async throws {
        for (thread, tail) in [(nil as String?, "last-visible"), ("", "last-visible"), ("thread-a", "")] {
            do {
                try await client.markRead(botId: "bot-1", threadId: thread, throughId: tail)
                XCTFail("Invalid receipt reached the network")
            } catch APIError.badURL {}
        }
        do {
            try await client.markRead(botId: "bot-1", threadId: "thread-a", throughId: "last-visible") {
                throw CancellationError()
            }
            XCTFail("The conversation was no longer visible")
        } catch is CancellationError {}
        XCTAssertTrue(ApprovalRequestStub.paths.isEmpty)
    }

    func testOnlyMobileAccountRequestsTheNewRosterOnEachSnapshot() async throws {
        let origin = "https://mobile.example.invalid"
        var connection = try XCTUnwrap(Connection.parse(origin))
        connection.serverEnvironmentId = "startupbot-mobile:" + origin
        let mobile = CompanionClient(connection: connection, token: "sb_mobile_fixture", session: session)
        ApprovalRequestStub.environmentBody = Data("""
        {"environmentId":"startupbot-mobile:\(origin)","label":"Studio"}
        """.utf8)
        ApprovalRequestStub.responseBody = Data("""
        {"contractVersion":1,"bots":[],"groups":[],"separateAgentCreation":true,"legacyFleetGroups":false,
         "groupConversationSupported":true,"groupResponderModes":["member"],"conversationSupported":true,
         "responderModes":["member"],"durableGroupTurnState":true,"groupConsentVersion":"group-managed-ai-v2","groupConsentScope":"group"}
        """.utf8)
        let header = "X-StartupBot-Account-Roster"
        _ = try await mobile.fleet()
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.value(forHTTPHeaderField: header), "2")
        _ = try await mobile.accountAgentRoster {}
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.value(forHTTPHeaderField: header), "2")
        _ = try await mobile.accountGroupRoster {}
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.value(forHTTPHeaderField: header), "2")
        _ = try await client.fleet()
        XCTAssertNil(ApprovalRequestStub.capturedRequest?.value(forHTTPHeaderField: header))
    }

    func testMobileAccountReplyReceiptKeepsItsOriginalBody() async throws {
        let origin = "https://mobile.example.invalid"
        var connection = try XCTUnwrap(Connection.parse(origin))
        connection.serverEnvironmentId = "startupbot-mobile:" + origin
        let mobile = CompanionClient(connection: connection, token: "sb_mobile_fixture", session: session)
        ApprovalRequestStub.environmentBody = Data("""
        {"environmentId":"startupbot-mobile:\(origin)","label":"Studio"}
        """.utf8)
        try await mobile.markRead(botId: "bot-1", threadId: "thread-a", throughId: "fifth-answer")
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.url?.path, "/api/bots/bot-1/read")
        let body = try XCTUnwrap(ApprovalRequestStub.capturedBody)
        XCTAssertEqual(try JSONDecoder().decode([String:String].self, from: body), ["threadId":"thread-a","throughId":"fifth-answer"])
    }

    func testConversationActionsKeepTheCapturedThread() async throws {
        func assertTarget(_ path: String) throws {
            XCTAssertEqual(ApprovalRequestStub.capturedRequest?.url?.path, path)
            let data = try XCTUnwrap(ApprovalRequestStub.capturedBody)
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: String])
            XCTAssertEqual(body["threadId"], "thread-a")
        }
        try await client.send(text: "hello", toBot: "bot-1", threadId: "thread-a")
        try assertTarget("/api/bots/bot-1/messages")
        try await client.interrupt(botId: "bot-1", threadId: "thread-a")
        try assertTarget("/api/bots/bot-1/interrupt")
        try await client.markRead(botId: "bot-1", threadId: "thread-a")
        try assertTarget("/api/bots/bot-1/read")
        let explicit = try XCTUnwrap(ApprovalRequestStub.capturedBody)
        XCTAssertEqual(try JSONDecoder().decode([String:String].self, from: explicit), ["threadId":"thread-a"])
        try await client.markRead(botId: "bot-1", threadId: "thread-a", throughId: "fifth-answer")
        let seen = try XCTUnwrap(ApprovalRequestStub.capturedBody)
        XCTAssertEqual(try JSONDecoder().decode([String:String].self, from: seen),
                       ["threadId":"thread-a","throughId":"fifth-answer","reason":"seen"])
        try await client.markRead(roomId: "channel-1", threadId: "thread-a", throughId: "last-visible")
        try assertTarget("/api/groups/channel-1/read")
        let receipt = try XCTUnwrap(ApprovalRequestStub.capturedBody)
        XCTAssertEqual(try JSONDecoder().decode([String:String].self, from: receipt), ["threadId":"thread-a","throughId":"last-visible"])
        try await client.cancelQueued("queued-a", to: .bot(id: "bot-1", threadId: "thread-a"))
        try assertTarget("/api/bots/bot-1/queue/queued-a")
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.httpMethod, "DELETE")
        try await client.cancelQueued("queued-a", to: .room(id: "channel-1", threadId: "thread-a"))
        try assertTarget("/api/groups/channel-1/queue/queued-a")
        ApprovalRequestStub.responseBody = Data(#"{"ok":true}"#.utf8)
        let question = "Should we launch?\nInclude rollback options."
        XCTAssertEqual(RoomCouncilMode.off.message(question), question)
        XCTAssertEqual(RoomCouncilMode.question(RoomCouncilMode.board.message(question)), question)
        XCTAssertEqual(RoomCouncilMode.question(RoomCouncilMode.twin.message(question)), question)
        XCTAssertEqual(RoomCouncilMode.question("Explain /twin here"), "Explain /twin here")
        XCTAssertEqual(RoomCouncilMode.independent.message(question), "/council " + question)
        XCTAssertEqual(RoomCouncilMode.twin.message(question), "/twin \(question)")
        XCTAssertEqual(RoomCouncilMode.board.message(question), "/council --board " + question)
        _ = try await client.send(
            text: RoomCouncilMode.critique.message(question),
            to: .room(id: "channel-1", threadId: "thread-a"),
            sendId: "native_council_fixture"
        )
        try assertTarget("/api/groups/channel-1/messages")
        let sent = try XCTUnwrap(ApprovalRequestStub.capturedBody)
        XCTAssertEqual(try JSONDecoder().decode([String: String].self, from: sent)["text"], "/council --critique " + question)
        try await client.alwaysAllow(botId: "bot-1", key: "Bash:ls", threadId: "thread-a")
        try assertTarget("/api/bots/bot-1/always-allow")
        try await client.edit(botId: "bot-1", messageId: "message-a", text: "edit", threadId: "thread-a")
        try assertTarget("/api/bots/bot-1/messages/message-a/edit")
        ApprovalRequestStub.responseBody = Data(#"{"activeLeafId":"message-a"}"#.utf8)
        _ = try await client.setActiveBranch(botId: "bot-1", messageId: "message-a", threadId: "thread-a")
        try assertTarget("/api/bots/bot-1/active-branch")
    }
}

extension ApprovalClientTests {
    func testFullPersonalCatalogBindsSelectionAndReceipt() async throws {
        let origin = "https://mobile.example.invalid"
        var connection = try XCTUnwrap(Connection.parse(origin))
        connection.serverEnvironmentId = "startupbot-mobile:" + origin
        let mobile = CompanionClient(connection: connection, token: "sb_mobile_fixture", session: session)
        ApprovalRequestStub.environmentBody = Data("""
        {"environmentId":"startupbot-mobile:\(origin)","label":"Studio"}
        """.utf8)
        let quote = String(repeating: "a", count: 64)
        let model = "openai/gpt-6.3-astra"
        var rows: [[String: Any]] = (0..<512).map { ["model": "vendor/image-\($0)", "unavailable": true] }
        rows.append(["model": model, "quote": quote, "maxPromptUsdPerMillion": 8,
                     "maxOutputUsdPerMillion": 40, "maxOutput": 512])
        let base = ["account": "alice", "provider": "openrouter", "payer": "personal"] as [String: Any]
        func payload(_ fields: [String: Any]) throws -> Data {
            try JSONSerialization.data(withJSONObject: base.merging(fields) { _, new in new })
        }
        ApprovalRequestStub.responseBody = try payload(["enabled": true, "connected": true, "models": rows, "historyGeneration": 4])
        let catalog = try await mobile.personalRouter(account: "alice", operation: .models)
        XCTAssertEqual(catalog.models?.count, 513)
        XCTAssertEqual(catalog.models?.first?.selectable, false)
        let choice = try XCTUnwrap(catalog.models?.last)
        XCTAssertTrue(choice.selectable)
        let id = UUID()
        let request = PersonalRouter.Operation.ask(choice, generation: 4, prompt: "Draft", id: id)
        var reply: [String: Any] = ["model": model, "id": id.uuidString.lowercased(), "threadId": UUID().uuidString,
                                     "answer": "Hello", "state": "complete", "cost": NSNull(), "reserved": 1234]
        ApprovalRequestStub.responseBody = try payload(reply)
        let result = try await mobile.personalRouter(account: "alice", operation: request)
        XCTAssertNil(result.cost)
        XCTAssertEqual(result.reserved, 1234)
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.httpMethod, "POST")
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.url?.path, "/api/mobile-openrouter")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(ApprovalRequestStub.capturedBody)) as? [String: Any])
        XCTAssertEqual(body["model"] as? String, model)
        XCTAssertEqual(body["modelQuote"] as? String, quote)
        XCTAssertEqual(body["payer"] as? String, "personal")
        XCTAssertEqual(body["historyGeneration"] as? Int, 4)
        ApprovalRequestStub.routerStatus = 409
        defer { ApprovalRequestStub.routerStatus = nil }
        ApprovalRequestStub.responseBody = Data(#"{"error":"Computer required","computerNeeded":true}"#.utf8)
        do {
            _ = try await mobile.personalRouter(account: "alice", operation: request)
            XCTFail("A computer request must not appear as a completed paid turn")
        } catch is PersonalRouter.ComputerNeeded {}
        XCTAssertThrowsError(try result.validate(request, owner: "bob", origin: origin))
        for key in ["id", "model", "payer"] {
            let saved = reply[key]
            reply[key] = "different"
            let changed = try JSONDecoder().decode(PersonalRouter.self, from: payload(reply))
            XCTAssertThrowsError(try changed.validate(request, owner: "alice", origin: origin))
            reply[key] = saved
        }
    }

    func testPersonalAuthorizationRequiresSameStateAndReturnURL() throws {
        let origin = "https://mobile.example.invalid"
        let state = String(repeating: "a", count: 43)
        let start = try XCTUnwrap(URL(string: "https://openrouter.ai/auth?callback_url=\(origin)/mobile/openrouter-return&state=\(state)&code_challenge=\(state)&code_challenge_method=S256"))
        let callback = "startupbot-openrouter://oauth/complete?state=\(state)&code=fixture"
        func finish(_ value: String, host: String) throws -> [String: Any] {
            try PersonalRouter.request(.complete(authorization: start, callback: XCTUnwrap(URL(string: value))),
                                       account: "alice", origin: host)
        }
        XCTAssertEqual(try finish(callback, host: origin)["code"] as? String, "fixture")
        XCTAssertThrowsError(try finish(callback, host: "https://other.invalid"))
        XCTAssertThrowsError(try finish(callback + "&state=\(state)", host: origin))
        XCTAssertThrowsError(try finish(callback.replacingOccurrences(of: state, with: "other"), host: origin))
        XCTAssertThrowsError(try finish(callback.replacingOccurrences(of: "oauth", with: "other"), host: origin))
    }

    func testKenBindsTheDisplayedCeilingToTheChosenModel() throws {
        func decode(_ limits: String) throws -> CompanyRecord {
            try JSONDecoder().decode(CompanyRecord.self, from: Data("""
            {"id":"studio","revision":3,"name":"Studio","paused":false,"revoked":false,"stale":false,
             "available":["brief"],"tasks":[],"ken":{"period":"p","models":["luna","astra"],"limit":10000,
             "available":180000,"windows":[],"modelLimits":\(limits)}}
            """.utf8))
        }
        let record = try decode(#"{"luna":1875,"astra":150720}"#)
        for (model, limit) in [("luna", Int64(1875)), ("astra", Int64(150720))] {
            let body = try CompanyAction.kenPlan(record, model: model).body(account: "alice")
            XCTAssertEqual(body["limit"] as? Int64, limit)
            XCTAssertEqual(body["model"] as? String, model)
        }
        for invalid in [#"{"luna":1875}"#, #"{"luna":1875,"astra":180001}"#, #"{"luna":1875,"astra":0}"#] {
            let changed = try decode(invalid)
            XCTAssertThrowsError(try CompanyAction.kenPlan(changed, model: "astra").body(account: "alice"))
        }
    }
}
