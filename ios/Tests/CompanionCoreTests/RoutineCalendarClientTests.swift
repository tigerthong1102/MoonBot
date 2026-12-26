import Foundation
import XCTest
@testable import CompanionCore

private final class CalendarReadStub: URLProtocol {
    static var requests: [URLRequest] = []
    static var status = 200
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.requests.append(request)
        let identity = request.url?.path == "/.well-known/openmausbot/environment"
        let body = identity ? #"{"environmentId":"fixture-env","label":"Fixture"}"# : #"{"routines":[{"id":"a","name":"Brief","enabled":true,"nextRunAt":3000}],"runs":[{"id":"outside","routineId":"a","routineName":"Outside","scheduledFor":10000,"status":"completed","manual":false}]}"#
        let response = HTTPURLResponse(url: request.url!, statusCode: identity ? 200 : Self.status, httpVersion: nil, headerFields: ["content-type":"application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8)); client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
final class RoutineCalendarClientTests: XCTestCase {
    private var connection: Connection { Connection(id: "fixture", name: "Fixture", host: "127.0.0.1", port: 19991) }
    private func transport() -> URLSession {
        let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [CalendarReadStub.self]
        CalendarReadStub.requests = []; CalendarReadStub.status = 200
        return URLSession(configuration: config)
    }
    func testOnlyExactAuthorizedRangeGetAndNoUnboundedFallback() async throws {
        let transport = transport(); defer { transport.invalidateAndCancel() }
        let client = CompanionClient(connection: connection, token: "fixture", session: transport)
        let range = try XCTUnwrap(RoutineCalendarRange(from: 1000, endExclusive: 10_000))
        let snapshot = try await client.routineCalendar(range: range)
        XCTAssertEqual(snapshot.entries.map(\.title), ["Brief"])
        XCTAssertEqual(CalendarReadStub.requests.count, 1)
        let request = try XCTUnwrap(CalendarReadStub.requests.first)
        XCTAssertEqual(request.httpMethod, "GET"); XCTAssertEqual(request.url?.path, "/api/routines")
        let query = try XCTUnwrap(URLComponents(url: try XCTUnwrap(request.url), resolvingAgainstBaseURL: false)?.queryItems)
        XCTAssertEqual(query, [URLQueryItem(name: "from", value: "1000"), URLQueryItem(name: "to", value: "9999")])
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer fixture")
        CalendarReadStub.status = 403
        do { _ = try await client.routineCalendar(range: range); XCTFail("forbidden read accepted") } catch {}
        XCTAssertEqual(CalendarReadStub.requests.count, 2)
    }
    func testInvalidCredentialStandaloneAndStaleScopeDoNotReadRange() async throws {
        let transport = transport(); defer { transport.invalidateAndCancel() }
        let range = try XCTUnwrap(RoutineCalendarRange(from: 1000, endExclusive: 10_000))
        for token in ["", " ", "sb_mobile_fixture"] {
            do { _ = try await CompanionClient(connection: connection, token: token, session: transport).routineCalendar(range: range); XCTFail("denied credential read") } catch {}
        }
        var mobile = connection; mobile.serverEnvironmentId = "startupbot-mobile:https://fixture.invalid"
        do { _ = try await CompanionClient(connection: mobile, token: "fixture", session: transport).routineCalendar(range: range); XCTFail("standalone read") } catch {}
        XCTAssertTrue(CalendarReadStub.requests.isEmpty)
        var paired = connection; paired.serverEnvironmentId = "fixture-env"; paired.serverScopes = ["client"]
        let client = CompanionClient(connection: paired, token: "fixture", session: transport)
        do { _ = try await client.routineCalendar(range: range) { throw CancellationError() }; XCTFail("stale scope read") } catch is CancellationError {}
        XCTAssertEqual(CalendarReadStub.requests.map { $0.url?.path }, ["/.well-known/openmausbot/environment"])
        XCTAssertNil(CalendarReadStub.requests.first?.value(forHTTPHeaderField: "Authorization"))
    }
}
