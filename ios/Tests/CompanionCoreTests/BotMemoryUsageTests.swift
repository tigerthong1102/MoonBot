import Foundation
import XCTest
@testable import CompanionCore

private final class MemoryUsageStub: URLProtocol {
    static var requests: [URLRequest] = []
    static var body = Data()
    static var status = 200
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        Self.requests.append(request)
        let body = request.url?.path == "/.well-known/openmausbot/environment" ? Data(#"{"environmentId":"team:memory-fixture","label":"Fixture"}"#.utf8) : Self.body
        let response = HTTPURLResponse(url: request.url!, statusCode: Self.status, httpVersion: "HTTP/1.1", headerFields: ["Content-Type":"application/json"])!
        client?.urlProtocol(self,didReceive:response,cacheStoragePolicy:.notAllowed);client?.urlProtocol(self,didLoad:body);client?.urlProtocolDidFinishLoading(self)
    }
}
final class BotMemoryUsageTests: XCTestCase {
    private func session() -> URLSession { let config=URLSessionConfiguration.ephemeral;config.protocolClasses=[MemoryUsageStub.self];MemoryUsageStub.requests=[];MemoryUsageStub.status=200;return URLSession(configuration:config) }
    func testPairedSummaryUsesExactRouteRejectsInvalidCountersAndNeverFallsBack() async throws {
        let session=session();defer{session.invalidateAndCancel()}
        let connection=Connection(name:"Fixture",host:"127.0.0.1",port:8810,companionDeviceId:"fixture-device").forNewPairing();let client=CompanionClient(connection:connection,token:"paired-token",session:session)
        MemoryUsageStub.body=Data(#"{"index":{"lines":201,"bytes":30000,"maxLines":200,"maxBytes":24000,"loadedLines":198,"loadedBytes":23998,"truncated":true,"hash":"secret"},"workspacePath":"/private/location","text":"private memory"}"#.utf8)
        let usage=try await client.botMemoryUsage(botID:"fixture-bot");XCTAssertEqual(usage.lines,201);XCTAssertTrue(usage.truncated);XCTAssertTrue(usage.isValid)
        XCTAssertEqual(MemoryUsageStub.requests.first?.url?.path,"/api/bots/fixture-bot/memory/capacity-summary");XCTAssertEqual(MemoryUsageStub.requests.first?.value(forHTTPHeaderField:"Cache-Control"),"no-store")
        do{_=try await client.botMemoryUsage(botID:"../private");XCTFail("Traversal")}catch{}
        MemoryUsageStub.body=Data(#"{"index":{"lines":-1,"bytes":1,"maxLines":200,"maxBytes":24000,"loadedLines":0,"loadedBytes":1,"truncated":false}}"#.utf8)
        do{_=try await client.botMemoryUsage(botID:"fixture-bot");XCTFail("Invalid counters")}catch{}
        MemoryUsageStub.status=404; MemoryUsageStub.body=Data(#"{"error":"not found"}"#.utf8)
        do{_=try await client.botMemoryUsage(botID:"fixture-bot");XCTFail("Legacy fallback")}catch{}
        XCTAssertEqual(MemoryUsageStub.requests.map{$0.url?.path},Array(repeating:"/api/bots/fixture-bot/memory/capacity-summary",count:3))
    }
    func testDirectAdminIdentityAndOtherScopesNeverRead() async throws {
        let session=session();defer{session.invalidateAndCancel()};var direct=Connection(name:"Fixture",host:"127.0.0.1",port:8810);direct.serverEnvironmentId="team:memory-fixture";direct.serverScopes=["admin"]
        MemoryUsageStub.body=Data(#"{"index":{"lines":0,"bytes":0,"maxLines":200,"maxBytes":24000,"loadedLines":0,"loadedBytes":0,"truncated":false}}"#.utf8)
        let result=try await CompanionClient(connection:direct,token:"omb_sess_fixture",session:session).botMemoryUsage(botID:"fixture-bot");XCTAssertEqual(result.lines,0)
        XCTAssertEqual(MemoryUsageStub.requests.map{$0.url?.path},["/.well-known/openmausbot/environment","/api/bots/fixture-bot/memory/capacity-summary"])
        do{_=try await CompanionClient(connection:direct,token:"wrong-token",session:session).botMemoryUsage(botID:"fixture-bot");XCTFail("Wrong direct credential")}catch{}
        direct.serverScopes=["client"];do{_=try await CompanionClient(connection:direct,token:"omb_sess_fixture",session:session).botMemoryUsage(botID:"fixture-bot");XCTFail("Member")}catch{}
        direct.serverEnvironmentId="startupbot-mobile:account";direct.serverScopes=["admin"];do{_=try await CompanionClient(connection:direct,token:"sb_mobile_fixture",session:session).botMemoryUsage(botID:"fixture-bot");XCTFail("Standalone")}catch{}
        let legacy=Connection(name:"Legacy",host:"127.0.0.1",port:8810);do{_=try await CompanionClient(connection:legacy,token:"paired-token",session:session).botMemoryUsage(botID:"fixture-bot");XCTFail("Legacy")}catch{}
        XCTAssertEqual(MemoryUsageStub.requests.count,2)
    }
}
