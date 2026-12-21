// Modified for StartupBot.
import Foundation
import XCTest
@testable import CompanionCore

private final class RoutineRequestStub: URLProtocol {
    static var capturedRequest: URLRequest?
    static var capturedBody: Data?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.capturedRequest = request
        Self.capturedBody = Self.readBody(from: request)
        let response = HTTPURLResponse(
            url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "application/json"]
        )!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        let data: Data
        switch request.url?.path {
        case "/api/ai-routines/quote":
            data = Data(#"{"model":"fixture","quoteId":"quote-fixture","nextAt":20,"expires":40,"perRunMicros":10,"totalMicros":30}"#.utf8)
        case "/api/ai-routines/receipt":
            data = Data(#"{"schedule":null}"#.utf8)
        case "/api/ai-routines/list", "/api/ai-routines/enable","/api/ai-routines/revoke":
            data = Data(#"{"schedules":[{"id":"known","prompt":"fixture prompt","time":"09:00","timeZone":"UTC","model":"fixture","remaining":2,"active":1,"version":1,"expires":40,"cap":10}],"runs":[{"routine":"known","due":12,"status":"unconfirmed","output":null}]}"#.utf8)
        case "/api/today":
            data = Data(#"{"lines":[{"id":"a","title":"Done","at":11}],"moreLines":0,"reminders":[]}"#.utf8)
        case "/api/reminders", "/api/reminders/create", "/api/reminders/remove", "/api/reminders/update":
            data = Data(#"{"account":"alice","revision":7,"canEdit":true,"reminders":[{"id":"fixture","title":"Old","time":"08:00","timeZone":"UTC","nextAt":1}]}"#.utf8)
        default:
            data = Self.response
        }
        client?.urlProtocol(self, didLoad: data)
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

    private static let response = Data(#"""
    {
      "routine": {
        "id":"routine-1","name":"Pulse","prompt":"Check status","botId":"bot-1",
        "runOn":"maus","enabled":true,
        "schedule":{"type":"interval","everyMinutes":5,"anchorAt":1788384600000},
        "durationMinutes":30,"timeoutMinutes":30,
        "nextRunAt":1788384900000,"createdAt":1,"updatedAt":1
      }
    }
    """#.utf8)
}

final class RoutineClientTests: XCTestCase {
    func testRemovalRequiresTheOriginalUndoTicketClientOwnerAndRevision() throws {
        func list(_ account: String = "alice", _ revision: Int = 7) throws -> CompanionClient.ReminderList {
            let json = #"{"account":"\#(account)","revision":\#(revision),"reminders":[{"id":"same","title":"Morning","time":"09:00","timeZone":"UTC","nextAt":1}]}"#
            return try JSONDecoder().decode(CompanionClient.ReminderList.self, from: Data(json.utf8))
        }
        let client = UUID(), original = try list()
        let pending = PendingReminderRemoval(id: "same", scope: original, client: client)
        let replacement = PendingReminderRemoval(id: "same", scope: original, client: client)
        XCTAssertTrue(pending.matches(ticket: pending.ticket, list: original, client: client))
        XCTAssertFalse(pending.matches(ticket: nil, list: original, client: client))
        XCTAssertFalse(pending.matches(ticket: replacement.ticket, list: original, client: client))
        XCTAssertFalse(pending.matches(ticket: pending.ticket, list: original, client: UUID()))
        XCTAssertFalse(pending.matches(ticket: pending.ticket, list: try list("bob"), client: client))
        XCTAssertFalse(pending.matches(ticket: pending.ticket, list: try list("alice", 8), client: client))
    }

    func testNativeTodayNormalizesFoundationGMT() {
        XCTAssertEqual(DailyReminderDraft(zone: "GMT").zone, "UTC")
        XCTAssertEqual(DailyReminderDraft(zone: "UTC").zone, "UTC")
        XCTAssertEqual(DailyReminderDraft(zone: "Asia/Ho_Chi_Minh").zone, "Asia/Ho_Chi_Minh")
    }

    func testDraftSurvivesSameOwnerRefreshButNotAccountReplacement() {
        var draft = DailyReminderDraft(zone: "UTC")
        draft.bind(account: "alice")
        draft.title = "Private"
        draft.time = "12:30"
        let original = draft.id
        draft.bind(account: "alice")
        XCTAssertEqual(draft.title, "Private")
        XCTAssertEqual(draft.id, original)
        draft.bind(account: "bob")
        XCTAssertEqual(draft.title, "")
        XCTAssertEqual(draft.time, "09:00")
        XCTAssertNotEqual(draft.id, original)
    }

    func testNativeTodayPreservesChangesAfterDelayedAcknowledgement() {
        var original = DailyReminderDraft(zone: "UTC")
        original.title = "First"
        for change in ["title", "time", "none"] {
            var draft = original
            if change == "title" { draft.title = "Second" }
            if change == "time" { draft.time = "12:30" }
            let edited = draft
            draft.acknowledge(id: original.id, title: original.title, time: original.time, zone: original.zone)
            XCTAssertNotEqual(draft.id, original.id)
            XCTAssertEqual(draft.title, change == "none" ? "" : edited.title)
            XCTAssertEqual(draft.time, edited.time)
            let next = draft.id
            draft.acknowledge(id: original.id, title: edited.title, time: edited.time, zone: edited.zone)
            XCTAssertEqual(draft.id, next)
            XCTAssertEqual(draft.title, change == "none" ? "" : edited.title)
        }
    }

    private var session: URLSession!
    private var client: CompanionClient!

    override func setUp() {
        super.setUp()
        RoutineRequestStub.capturedRequest = nil
        RoutineRequestStub.capturedBody = nil
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [RoutineRequestStub.self]
        session = URLSession(configuration: configuration)
        client = CompanionClient(
            connection: Connection(name: "Mac", host: "127.0.0.1", port: 8810),
            token: "paired-token",
            session: session
        )
    }

    override func tearDown() {
        session.invalidateAndCancel()
        session = nil
        client = nil
        super.tearDown()
    }

    func testStandaloneScheduleCarriesOwnerConsentAndExactQuoteAndResolvesReceipt() async throws {
        let input=CompanionClient.AiInstruction(prompt:"fixture prompt",time:"09:00",timeZone:"UTC",runs:3)
        let receipt=try await client.aiReceipt("alice",id:"pending")
        XCTAssertNil(receipt.schedule)
        let quote=try await client.aiQuote("alice",input:input)
        XCTAssertEqual(RoutineRequestStub.capturedRequest?.url?.path, "/api/ai-routines/quote")
        let request = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(RoutineRequestStub.capturedBody)) as? [String: Any])
        XCTAssertEqual(request["account"] as? String, "alice")
        XCTAssertEqual(request["afterLogout"] as? Bool, true)
        XCTAssertNil(request["consent"])
        let schedules=try await client.enableAiSchedule("alice",input:input,id:"pending",quote:quote)
        let payload=try XCTUnwrap(JSONSerialization.jsonObject(with:XCTUnwrap(RoutineRequestStub.capturedBody)) as? [String:Any])
        XCTAssertEqual(payload["account"] as? String,"alice")
        XCTAssertEqual(RoutineRequestStub.capturedRequest?.url?.path, "/api/ai-routines/enable")
        XCTAssertEqual(payload["consent"] as? String,"schedule-managed-ai-account")
        XCTAssertEqual(payload["perRunMicros"] as? Int,10)
        XCTAssertEqual(payload["id"] as? String,"pending")
        XCTAssertEqual(payload["quoteId"] as? String,"quote-fixture")
        XCTAssertEqual(payload["expires"] as? Int,40)
        XCTAssertEqual(payload["nextAt"] as? Int,20)
        XCTAssertEqual(payload["totalMicros"] as? Int,30)
        XCTAssertEqual(schedules.runs.first?.status,"unconfirmed")
        _ = try await client.revokeAiSchedule("alice",row:XCTUnwrap(schedules.schedules.first))
        XCTAssertEqual(RoutineRequestStub.capturedRequest?.url?.path,"/api/ai-routines/revoke")
    }

    func testNativeTodayAndDailyReminderMutations() async throws {
        let activity = try await client.mobileToday(since: 10)
        XCTAssertEqual(activity.lines.first?.title, "Done")
        XCTAssertEqual(RoutineRequestStub.capturedRequest?.url?.query, "since=10")
        let list = try await client.mobileReminders()
        _ = try await client.editMobileReminder(scope: list, id: "fixture", title: "Updated", time: "12:34", timeZone: "Asia/Tokyo", updating: true)
        XCTAssertEqual(RoutineRequestStub.capturedRequest?.url?.path, "/api/reminders/update")
        let update = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(RoutineRequestStub.capturedBody)) as? [String: Any])
        XCTAssertEqual(update["account"] as? String, "alice")
        XCTAssertEqual(update["revision"] as? Int, 7)
        XCTAssertEqual(update["id"] as? String, "fixture")
        XCTAssertEqual(update["timeZone"] as? String, "Asia/Tokyo")
        XCTAssertEqual(update["time"] as? String, "12:34")
        XCTAssertEqual(update["title"] as? String, "Updated")
        for title: String? in ["Morning", nil] {
            _ = try await client.editMobileReminder(scope: list, id: "fixture", title: title, time: "09:00", timeZone: "UTC")
            XCTAssertEqual(RoutineRequestStub.capturedRequest?.url?.path, title == nil ? "/api/reminders/remove" : "/api/reminders/create")
            let data = try XCTUnwrap(RoutineRequestStub.capturedBody)
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
            XCTAssertEqual(body["account"] as? String, "alice")
            XCTAssertEqual(body["revision"] as? Int, 7)
            XCTAssertEqual(body["title"] as? String, title)
            XCTAssertEqual(body["id"] as? String, "fixture")
        }
    }

    func testCreatesAnIntervalRoutineWithItsAnchorAndSafetyTimeout() async throws {
        let anchor = Date(timeIntervalSince1970: 1_788_384_600)
        let created = try await client.createRoutine(RoutineInput(
            name: "Pulse",
            prompt: "Check status",
            botId: "bot-1",
            schedule: .interval(everyMinutes: 5, anchorAt: anchor),
            durationMinutes: 30,
            timeoutMinutes: 30
        ))

        let request = try XCTUnwrap(RoutineRequestStub.capturedRequest)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.url?.path, "/api/routines")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer paired-token")

        let data = try XCTUnwrap(RoutineRequestStub.capturedBody)
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let schedule = try XCTUnwrap(body["schedule"] as? [String: Any])
        XCTAssertEqual(schedule["type"] as? String, "interval")
        XCTAssertEqual(schedule["everyMinutes"] as? Int, 5)
        XCTAssertEqual((schedule["anchorAt"] as? NSNumber)?.int64Value, 1_788_384_600_000)
        XCTAssertNil(schedule["at"])
        XCTAssertNil(schedule["time"])
        XCTAssertNil(schedule["weekdays"])
        XCTAssertEqual(body["durationMinutes"] as? Int, 30)
        XCTAssertEqual(body["timeoutMinutes"] as? Int, 30)
        XCTAssertEqual(created.timeoutMinutes, 30)
        XCTAssertEqual(created.schedule.type, .interval)
    }

    func testOmitsAnUnchangedRunLimitFromPatch() async throws {
        let unchangedTimeout: Int? = nil
        _ = try await client.updateRoutine(id: "routine-1", input: RoutineInput(
            name: "Pulse",
            prompt: "Check status",
            botId: "bot-1",
            schedule: .interval(everyMinutes: 15, anchorAt: Date()),
            timeoutMinutes: unchangedTimeout
        ))

        let data = try XCTUnwrap(RoutineRequestStub.capturedBody)
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertNil(body["timeoutMinutes"])
    }

    func testSendsNullToRemoveAnOptionalRunLimit() async throws {
        _ = try await client.updateRoutine(id: "routine-1", input: RoutineInput(
            name: "Pulse",
            prompt: "Check status",
            botId: "bot-1",
            schedule: .interval(everyMinutes: 15, anchorAt: Date()),
            clearTimeout: true
        ))

        let data = try XCTUnwrap(RoutineRequestStub.capturedBody)
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertTrue(body["timeoutMinutes"] is NSNull)
    }
}
