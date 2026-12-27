#if DEBUG && targetEnvironment(simulator)
import Foundation
import XCTest
import CompanionCore
@testable import StartupBot

private final class WorkspaceResourceFixtureProtocol: URLProtocol {
    private static let lock = NSLock()
    private static var requests: [String] = []
    private static var pending: WorkspaceResourceFixtureProtocol?
    static func reset() { lock.lock(); requests = []; pending = nil; lock.unlock() }
    static func paths() -> [String] { lock.lock(); defer { lock.unlock() }; return requests }
    static func respondToOld() -> Bool {
        lock.lock(); let item = pending; pending = nil; lock.unlock()
        guard let item else { return false }
        if item.request.url?.path == "/.well-known/openmausbot/environment" {
            item.respond(#"{"environmentId":"paired-admin","label":"Fixture"}"#)
            return true
        }
        item.respond(#"{"secrets":[{"id":"synthetic-older"}],"logins":[]}"#)
        return true
    }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let url = request.url, request.httpMethod == "GET" else {
            client?.urlProtocol(self, didFailWithError: URLError(.unsupportedURL)); return
        }
        Self.lock.lock()
        Self.requests.append((url.host ?? "?") + url.path)
        if url.host == "old-resource.example.invalid",
           url.path == "/.well-known/openmausbot/environment" || url.path == "/api/vault" && Self.requests.count == 1 {
            Self.pending = self; Self.lock.unlock(); return
        }
        Self.lock.unlock()
        guard url.host == "new-resource.example.invalid" else {
            client?.urlProtocol(self, didFailWithError: URLError(.unsupportedURL)); return
        }
        switch url.path {
        case "/api/vault": respond(#"{"secrets":[{"id":"synthetic-current"}],"logins":[{"id":"synthetic-current-login"}]}"#)
        case "/api/bots/preview-pepper/skills": respond(#"{"skills":[{"name":"fixture-skill","enabled":true,"files":["not-exposed"]}],"library":[]}"#)
        case "/api/bots/preview-pepper/memory/capacity": respond(#"{"index":{"lines":2,"maxLines":10,"bytes":80,"maxBytes":500},"text":"not-exposed"}"#)
        default: client?.urlProtocol(self, didFailWithError: URLError(.unsupportedURL))
        }
    }
    func respond(_ body: String) {
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type":"application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8)); client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

@MainActor
final class WorkspaceResourcesSessionTests: XCTestCase {
    func testReplacementDuringIssuerCheckBlocksAllThreeResourceRequests() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [WorkspaceResourceFixtureProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel(); WorkspaceResourceFixtureProtocol.reset() }
        let fixtureURL = try XCTUnwrap(Bundle.main.url(forResource: "ThreadPreview", withExtension: "json"))
        let fleet = try JSONDecoder().decode(Fleet.self, from: Data(contentsOf: fixtureURL))
        var old = try XCTUnwrap(Connection.parse("https://old-resource.example.invalid"))
        old.serverEnvironmentId = "paired-admin"
        old.serverScopes = ["admin"]
        var next = try XCTUnwrap(Connection.parse("https://new-resource.example.invalid"))
        next.id = old.id
        let identity = ["old-resource.example.invalid/.well-known/openmausbot/environment"]
        for kind in ["skills", "memory", "vault"] {
            WorkspaceResourceFixtureProtocol.reset()
            let session = Session(fixtureClient: CompanionClient(connection: old, token: "omb_sess_synthetic-only", session: transport), fleet: fleet)
            let scope = try XCTUnwrap(session.workspaceResourceScope)
            let waiting = Task {
                switch kind {
                case "skills": return await session.workspaceSkills(botID: "preview-pepper", scope: scope) == nil
                case "memory": return await session.workspaceMemoryCapacity(botID: "preview-pepper", scope: scope) == nil
                default: return await session.workspaceVaultIndex(scope: scope) == nil
                }
            }
            for _ in 0..<100 where WorkspaceResourceFixtureProtocol.paths().isEmpty {
                try await Task.sleep(for: .milliseconds(20))
            }
            XCTAssertEqual(WorkspaceResourceFixtureProtocol.paths(), identity)
            session.replaceFixtureClient(CompanionClient(connection: next, token: "synthetic-new", session: transport), restartRuntime: false)
            XCTAssertTrue(WorkspaceResourceFixtureProtocol.respondToOld())
            let rejected = await waiting.value
            XCTAssertTrue(rejected)
            XCTAssertEqual(WorkspaceResourceFixtureProtocol.paths(), identity, kind)
        }
    }

    func testSameIDReplacementRejectsOldMetadataAndRetainsValidCurrentRead() async throws {
        WorkspaceResourceFixtureProtocol.reset()
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [WorkspaceResourceFixtureProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel(); WorkspaceResourceFixtureProtocol.reset() }
        let fixtureURL = try XCTUnwrap(Bundle.main.url(forResource: "ThreadPreview", withExtension: "json"))
        let fleet = try JSONDecoder().decode(Fleet.self, from: Data(contentsOf: fixtureURL))
        var old = try XCTUnwrap(Connection.parse("https://old-resource.example.invalid")).forNewPairing()
        old.companionDeviceId = "device-old"
        var next = try XCTUnwrap(Connection.parse("https://new-resource.example.invalid")).forNewPairing()
        next.companionDeviceId = "device-new"
        next.id = old.id
        let session = Session(fixtureClient: CompanionClient(connection: old, token: "synthetic-only", session: transport), fleet: fleet)
        let oldScope = try XCTUnwrap(session.workspaceResourceScope)
        let waiting = Task { await session.workspaceVaultIndex(scope: oldScope) }
        for _ in 0..<100 {
            if WorkspaceResourceFixtureProtocol.paths().contains("old-resource.example.invalid/api/vault") { break }
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertEqual(WorkspaceResourceFixtureProtocol.paths(), ["old-resource.example.invalid/api/vault"])
        session.replaceFixtureClient(CompanionClient(connection: next, token: "synthetic-only-new", session: transport), restartRuntime: false)
        XCTAssertNotEqual(session.workspaceResourceScope, oldScope)
        XCTAssertFalse(session.allowsWorkspaceResources(oldScope))
        let stale = await session.workspaceVaultIndex(scope: oldScope)
        XCTAssertNil(stale)
        XCTAssertTrue(WorkspaceResourceFixtureProtocol.respondToOld())
        let oldAnswer = await waiting.value
        XCTAssertNil(oldAnswer, "Response from the prior credential must never render")
        let fresh = try XCTUnwrap(session.workspaceResourceScope)
        let index = await session.workspaceVaultIndex(scope: fresh)
        XCTAssertEqual(index?.secrets.first?.id, "synthetic-current")
        XCTAssertEqual(index?.logins.count, 1)
        let skill = await session.workspaceSkills(botID: "preview-pepper", scope: fresh)
        XCTAssertEqual(skill?.skills.first?.name, "fixture-skill")
        let memory = await session.workspaceMemoryCapacity(botID: "preview-pepper", scope: fresh)
        XCTAssertEqual(memory?.index.bytes, 80)
        let count = WorkspaceResourceFixtureProtocol.paths().count
        let missing = await session.workspaceSkills(botID: "unknown-not-visible", scope: fresh)
        XCTAssertNil(missing)
        let invalid = await session.workspaceSkills(botID: "../vault", scope: fresh)
        XCTAssertNil(invalid)
        XCTAssertEqual(WorkspaceResourceFixtureProtocol.paths().count, count, "No fetching out-of-scope or invalid IDs")
        var guest = next; guest.serverEnvironmentId = "paired-shared"; guest.serverScopes = ["chat"]
        session.replaceFixtureClient(CompanionClient(connection: guest, token: "synthetic-guest", session: transport), restartRuntime: false)
        XCTAssertNil(session.workspaceResourceScope)
        var phone = next; phone.serverEnvironmentId = "startupbot-mobile:https://new-resource.example.invalid"; phone.serverScopes = ["admin"]
        session.replaceFixtureClient(CompanionClient(connection: phone, token: "synthetic-phone", session: transport), restartRuntime: false)
        XCTAssertNil(session.workspaceResourceScope)
        XCTAssertEqual(WorkspaceResourceFixtureProtocol.paths().count, count)
    }
}
#endif
