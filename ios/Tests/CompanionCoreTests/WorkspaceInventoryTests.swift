import Foundation
import XCTest
@testable import CompanionCore

private final class InventoryRequestStub: URLProtocol {
    static var requests: [URLRequest] = []
    static var body = Data()
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.requests.append(request)
        let body = request.url?.path == "/.well-known/openmausbot/environment" ? Data(#"{"environmentId":"cloud:fixture","label":"Fixture"}"#.utf8) : Self.body
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type":"application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body); client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
final class WorkspaceInventoryTests: XCTestCase {
    private func fixtureSession() -> URLSession {
        let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [InventoryRequestStub.self]; InventoryRequestStub.requests = []
        return URLSession(configuration: config)
    }
    func testCanonicalPathsAndSafeProjection() throws {
        XCTAssertTrue(WorkspaceInventoryPath.isCanonical("")); XCTAssertTrue(WorkspaceInventoryPath.isCanonical("Báo cáo/Hồ sơ.pdf"))
        for bad in ["/etc","../x","a/../b","a//b","a/","a\\b","%2e%2e","%25252fsecret","a%2Fb","https://private.invalid","omb_page_code=secret","omb%5Fpage%5Fcode=secret","page.mausbot.page","a\u{202e}b"," a","%20a"] { XCTAssertFalse(WorkspaceInventoryPath.isCanonical(bad), bad) }
        let wire = try JSONDecoder().decode(TeamInventoryWire.self, from: Data(#"{"path":"Reports","entries":[{"name":"April","path":"Reports/April","kind":"folder","size":0},{"name":"Summary.pdf","path":"Reports/Summary.pdf","kind":"file","size":123},{"name":"April","path":"Reports/April","kind":"folder","size":0},{"name":"outside","path":"Other/outside","kind":"file","size":1},{"name":"omb%5Fpage%5Fcode=secret","path":"Reports/omb%5Fpage%5Fcode=secret","kind":"folder","size":0},{"name":"negative","path":"Reports/negative","kind":"file","size":-1}]}"#.utf8))
        let result = try wire.projected(expected: "Reports"); XCTAssertEqual(result.entries.map(\.name), ["April","Summary.pdf"]); XCTAssertTrue(result.limited)
        XCTAssertThrowsError(try wire.projected(expected: "Other"))
    }
    func testPairedAndDirectInventoryScope() async throws {
        let session = fixtureSession(); defer { session.invalidateAndCancel() }
        let connection = Connection(name:"Fixture",host:"127.0.0.1",port:8810,companionDeviceId:"fixture-device").forNewPairing()
        let client = CompanionClient(connection:connection,token:"paired-token",session:session)
        InventoryRequestStub.body = Data(#"{"files":[{"name":"Report.pdf","sharedAt":1,"path":"/private/Report.pdf"},{"name":"https://private.invalid/secret","sharedAt":2}],"limited":true}"#.utf8)
        let shared = try await client.workspaceSharedFiles(botID:"bot-fixture"); XCTAssertEqual(shared.files.first?.name,"Report.pdf"); XCTAssertNil(shared.files.last?.name)
        do { _ = try await client.workspaceTeamFiles(folder:""); XCTFail("Sidecar Team") } catch {}
        do { _ = try await client.workspaceSharedFiles(botID:"../secret"); XCTFail("Traversal") } catch {}
        XCTAssertEqual(InventoryRequestStub.requests.count,1)
        XCTAssertEqual(InventoryRequestStub.requests.first?.url?.path,"/api/bots/bot-fixture/library/inventory")
        XCTAssertEqual(InventoryRequestStub.requests.first?.value(forHTTPHeaderField:"Cache-Control"),"no-store")
        var direct = Connection(name:"Cloud",host:"127.0.0.1",port:8810); direct.serverEnvironmentId = "cloud:fixture"; direct.serverScopes = ["client"]
        InventoryRequestStub.body = Data(#"{"path":"Báo cáo","entries":[{"name":"March","path":"Báo cáo/March","kind":"folder","size":0}]}"#.utf8)
        let result = try await CompanionClient(connection:direct,token:"omb_sess_fixture",session:session).workspaceTeamFiles(folder:"Báo cáo")
        XCTAssertEqual(result.entries.map(\.relativePath),["Báo cáo/March"])
        XCTAssertEqual(InventoryRequestStub.requests.map { $0.url?.path },["/api/bots/bot-fixture/library/inventory","/.well-known/openmausbot/environment","/api/team-files"])
        direct.serverScopes = nil
        do { _ = try await CompanionClient(connection:direct,token:"omb_sess_fixture",session:session).workspaceTeamFiles(folder:""); XCTFail("Unknown scope") } catch {}
        direct.serverEnvironmentId = "startupbot-mobile:account"; direct.serverScopes = ["admin"]
        do { _ = try await CompanionClient(connection:direct,token:"sb_mobile_fixture",session:session).workspaceSharedFiles(botID:"bot-fixture"); XCTFail("Standalone") } catch {}
        XCTAssertEqual(InventoryRequestStub.requests.count,3)
    }
}
