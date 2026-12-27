// Modified for StartupBot.
import Foundation
import XCTest
@testable import CompanionCore

private final class InstalledSkillsRequestStub: URLProtocol {
    static var requests: [URLRequest] = []
    static var body = Data()
    static var status = 200
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.requests.append(request)
        let response = HTTPURLResponse(url: request.url!, statusCode: Self.status,
            httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Self.body)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

final class InstalledSkillsClientTests: XCTestCase {
    private var session: URLSession!
    private var client: CompanionClient!
    override func setUp() {
        super.setUp()
        InstalledSkillsRequestStub.requests = []
        InstalledSkillsRequestStub.status = 200
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [InstalledSkillsRequestStub.self]
        session = URLSession(configuration: configuration)
        client = CompanionClient(connection: Connection(name: "Fixture", host: "127.0.0.1", port: 8810), token: "paired-token", session: session)
    }

    func testOnlySelectedBotSafeGETAndExactReceipt() async throws {
        InstalledSkillsRequestStub.body = Data(#"{"botId":"bot-a","skills":[{"name":"enabled-report","enabled":true},{"name":"disabled-report","enabled":false}],"truncated":false}"#.utf8)
        let result = try await client.installedSkills(botId: "bot-a")
        XCTAssertEqual(result.botId, "bot-a")
        XCTAssertEqual(result.skills.map(\.name), ["enabled-report", "disabled-report"])
        XCTAssertEqual(result.skills.map(\.enabled), [true, false])
        let request = try XCTUnwrap(InstalledSkillsRequestStub.requests.last)
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertEqual(request.url?.path, "/api/bots/bot-a/skills-summary")
        XCTAssertNil(request.url?.query)
        XCTAssertNil(request.httpBody)
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer paired-token")
    }

    func testRejectsWrongBotUnsafeNameDuplicateMissingAndOldHost() async throws {
        for raw in [
            #"{"botId":"bot-b","skills":[],"truncated":false}"#,
            #"{"botId":"bot-a","skills":[{"name":"../../secret","enabled":true}],"truncated":false}"#,
            #"{"botId":"bot-a","skills":[{"name":"same","enabled":true},{"name":"same","enabled":false}],"truncated":false}"#,
            #"{"botId":"bot-a","skills":[]}"#,
            #"{"skills":[{"name":"old","enabled":true,"source":"/private/path"}]}"#,
        ] {
            InstalledSkillsRequestStub.body = Data(raw.utf8)
            do { _ = try await client.installedSkills(botId: "bot-a"); XCTFail("Invalid receipt accepted") } catch {}
        }
        InstalledSkillsRequestStub.status = 404
        do { _ = try await client.installedSkills(botId: "bot-a"); XCTFail("Old host response accepted") } catch {}
        XCTAssertTrue(InstalledSkillsRequestStub.requests.allSatisfy { $0.url?.path == "/api/bots/bot-a/skills-summary" })
    }

    func testNeverContactsStandaloneOrInvalidBotID() async throws {
        var cloud = Connection(name: "Cloud fixture", host: "127.0.0.1", port: 8810)
        cloud.serverEnvironmentId = "startupbot-mobile:fixture"
        let account = CompanionClient(connection: cloud, token: "sb_mobile_fixture", session: session)
        do { _ = try await account.installedSkills(botId: "bot-a"); XCTFail("Standalone read allowed") } catch {}
        do { _ = try await client.installedSkills(botId: "bad\n"); XCTFail("Invalid ID read allowed") } catch {}
        XCTAssertTrue(InstalledSkillsRequestStub.requests.isEmpty)
    }
}
