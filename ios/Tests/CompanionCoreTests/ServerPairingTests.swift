// Modified for StartupBot; original copyright and license retained.
import Foundation
import XCTest
@testable import CompanionCore


private final class ServerRequestStub: URLProtocol {
    static let lock = NSLock()
    static var requests: [URLRequest] = []
    static var action: (URLRequest) -> (Int, Data) = { _ in (500, Data()) }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.lock.lock()
        Self.requests.append(request)
        let (status, body) = Self.action(request)
        Self.lock.unlock()
        let response = HTTPURLResponse(
            url: request.url!,
            statusCode: status,
            httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "application/json"]
        )!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    static func reset(_ handler: @escaping (URLRequest) -> (Int, Data)) {
        lock.lock()
        requests = []
        action = handler
        lock.unlock()
    }

    static func captured() -> [URLRequest] {
        lock.lock()
        defer { lock.unlock() }
        return requests
    }

    static func body(of request: URLRequest) -> [String: Any]? {
        var data = request.httpBody
        if data == nil, let stream = request.httpBodyStream {
            stream.open()
            defer { stream.close() }
            var result = Data()
            var buffer = [UInt8](repeating: 0, count: 1_024)
            while stream.hasBytesAvailable {
                let count = stream.read(&buffer, maxLength: buffer.count)
                if count <= 0 { break }
                result.append(buffer, count: count)
            }
            data = result
        }
        guard let data else { return nil }
        return try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    }
}

final class ServerPairingTests: XCTestCase {
    private var session: URLSession!

    override func setUp() {
        super.setUp()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ServerRequestStub.self]
        session = URLSession(configuration: configuration)
    }

    func testBrowserAvailabilityDoesNotSubmitAnEmailOrTreatAnOutageAsALegacyGateway() async throws {
        let client = CompanionClient(connection: try XCTUnwrap(Connection.parse("https://mobile.example.invalid")), token: nil, session: session)
        for status in [401, 404, 429, 503] {
            ServerRequestStub.reset { _ in (status, Data()) }
            let offered = await client.offersBrowserSignIn()
            XCTAssertEqual(offered, status == 429 || status == 503)
            let requests = ServerRequestStub.captured()
            XCTAssertEqual(requests.map { $0.url?.path }, ["/mobile/device/issuer"])
            let request = try XCTUnwrap(requests.first)
            XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"))
            XCTAssertEqual(ServerRequestStub.body(of: request) as? [String: String], ["client": "companion"])
        }
    }

    func testPrivateCodeSelectionRequiresAnAbsentIssuerRoute() async throws {
        let client = CompanionClient(connection: try XCTUnwrap(Connection.parse("https://mobile.example.invalid")), token: nil, session: session)
        for status in [401, 404, 200, 429, 503] {
            ServerRequestStub.reset { _ in (status, Data(#"{"issuer":"https://example.invalid"}"#.utf8)) }
            do {
                let legacy = try await client.usesPrivateEmailCodes()
                XCTAssertTrue(legacy && [401, 404].contains(status))
            } catch {
                XCTAssertTrue([200, 429, 503].contains(status))
            }
            XCTAssertEqual(ServerRequestStub.captured().map { $0.url?.path }, ["/mobile/device/issuer"])
        }
    }

    func testMobileDraftPreferenceIncludesTheActiveAccountScope() async throws {
        let client = CompanionClient(connection: try XCTUnwrap(Connection.parse("https://mobile.example.invalid")), token: "testing", session: session)
        ServerRequestStub.reset { request in
            XCTAssertEqual(request.url?.path, "/api/mobile-history")
            return (200, Data(#"{"account":"owner","historyGeneration":3,"draftPrompts":true}"#.utf8))
        }
        let scope = try await client.mobileHistoryScope()
        XCTAssertEqual(scope.draftPrompts, true)
        ServerRequestStub.reset { request in
            XCTAssertEqual(request.url?.path, "/api/mobile-history/draft-prompts")
            let body = ServerRequestStub.body(of: request)
            XCTAssertEqual(body?["account"] as? String, "owner")
            XCTAssertEqual(body?["historyGeneration"] as? Int, 3)
            XCTAssertEqual(body?["draftPrompts"] as? Bool, false)
            return (200, Data(#"{"account":"owner","historyGeneration":3,"draftPrompts":false}"#.utf8))
        }
        let updated = try await client.setDraftPrompts(false, scope: scope)
        XCTAssertEqual(updated.draftPrompts, false)
    }

    func testDeviceStartNeverBlamesACodeThatWasNotIssued() async throws {
        let client = CompanionClient(connection: try XCTUnwrap(Connection.parse("https://mobile.example.invalid")), token: nil, session: session)
        for status in [401, 403, 404, 429, 503] {
            ServerRequestStub.reset { _ in (status, Data("{}".utf8)) }
            do {
                _ = try await client.startMobileDevice(email: "user@example.invalid")
                XCTFail("Expected device start to fail")
            } catch let error as MobileAuthError {
                XCTAssertEqual(error.reason, status == 429 ? .rateLimited : .unavailable)
            }
        }
    }

    func testDeviceLoginUsesOnlyThePublicCodeInTheBrowser() async throws {
        let client = CompanionClient(connection: try XCTUnwrap(Connection.parse("https://mobile.example.invalid")), token: nil, session: session)
        let email = "user@example.invalid"
        let secret = String(repeating: "b", count: 64)
        let trusted = "https://startupbot-accounts.startupbot-pilot-038904.workers.dev"
        ServerRequestStub.reset { request in
            XCTAssertEqual(request.url?.path, "/mobile/device/issuer")
            XCTAssertEqual(ServerRequestStub.body(of: request)?["client"] as? String, "companion")
            return (200, Data(#"{"issuer":"\#(trusted)"}"#.utf8))
        }
        let supported = await client.offersBrowserSignIn()
        XCTAssertTrue(supported)
        let securityURL = try await client.mobileSecurityURL()
        XCTAssertEqual(securityURL.absoluteString, trusted + "/account")
        for issuer in ["http://example.com", "https://evil@test.invalid", "https://example.com/login", "https://startupbot-accounts.startupbot-pilot-038904.workers.dev.example.org", "https://startupbot-accounts.startupbot-pilot-038904.workers.dev"] {
            ServerRequestStub.reset { request in
                XCTAssertEqual(request.url?.path, "/mobile/device/start")
                XCTAssertEqual(ServerRequestStub.body(of: request)?["client"] as? String, "companion")
                let data = #"{"issuer":"\#(issuer)","code":"12AB34CD56","secret":"\#(secret)","desktopHandoff":false}"#
                return (200, Data(data.utf8))
            }
            if issuer != "https://startupbot-accounts.startupbot-pilot-038904.workers.dev" {
                let invalid = try? await client.startMobileDevice(email: email)
                XCTAssertNil(invalid)
                continue
            }
            let device = try await client.startMobileDevice(email: email)
            XCTAssertEqual(try device.browserURL().absoluteString, issuer + "/account#code=12AB34CD56")
            ServerRequestStub.reset { request in
                XCTAssertEqual(request.url?.path, "/mobile/device/poll")
                return (202, Data("{}".utf8))
            }
            let result = try await client.pollMobileDevice(device, email: email, allowDrafts: false)
            XCTAssertNil(result)
            ServerRequestStub.reset { request in
                XCTAssertEqual(ServerRequestStub.body(of: request)?["desktopDrafts"] as? String, "confirm")
                return (202, Data("{}".utf8))
            }
            _ = try await client.pollMobileDevice(device, email: email, allowDrafts: true)
            for (status, terminal) in [(401, true), (410, true), (429, false), (503, false)] {
                ServerRequestStub.reset { _ in (status, Data("{}".utf8)) }
                do {
                    _ = try await client.pollMobileDevice(device, email: email, allowDrafts: false)
                    XCTFail("Expected device approval to fail")
                } catch let error as MobileAuthError {
                    XCTAssertEqual(error.invalidatesDeviceApproval, terminal)
                }
            }
        }
    }

    func testMobileSignInExplainsGatewayErrorsWithoutEchoingResponseBodies() async throws {
        let connection = try XCTUnwrap(Connection.parse("https://mobile.example.invalid"))
        let client = CompanionClient(connection: connection, token: nil, session: session)
        let failures = [
            (401, #"{"error":{"code":"signed_out","message":"private fixture detail"}}"#,
             MobileAuthFailure.unverifiedCode),
            (429, #"{"error":{"code":"account_rate_limit"}}"#, MobileAuthFailure.rateLimited),
            (503, #"{"error":{"code":"account_unavailable"}}"#, MobileAuthFailure.unavailable),
            (401, #"{"error":"Hãy đăng nhập để tiếp tục."}"#, MobileAuthFailure.unverifiedCode),
            (401, "unparseable private fixture", MobileAuthFailure.unverifiedCode),
            (403, "unparseable private fixture", MobileAuthFailure.signInFailed)
        ]
        for (status, body, expected) in failures {
            ServerRequestStub.reset { _ in (status, Data(body.utf8)) }
            do {
                _ = try await client.mobileLogin(email: "user@example.invalid", code: "000000", allowDrafts: false)
                XCTFail("Expected sign-in to fail")
            } catch let error as MobileAuthError {
                XCTAssertEqual(error.status, status)
                XCTAssertEqual(error.reason, expected)
            }
        }
        ServerRequestStub.reset { _ in (401, Data(#"{"error":"Hãy đăng nhập để tiếp tục."}"#.utf8)) }
        do {
            _ = try await client.requestMobileCode(email: "user@example.invalid")
            XCTFail("Expected code request to fail")
        } catch let error as MobileAuthError {
            XCTAssertEqual(error.reason, .sendUnconfirmed)
        }
        for (body, expected) in [
            (#"{"error":"browser_required"}"#, MobileAuthFailure.browserRequired),
            (#"{"error":"not_invited"}"#, .browserRequired),
            (#"{"error":"origin_denied","message":"browser_required"}"#, .codeDenied),
            ("browser_required", .codeDenied)
        ] {
            ServerRequestStub.reset { _ in (403, Data(body.utf8)) }
            do {
                _ = try await client.requestMobileCode(email: "user@example.invalid")
                XCTFail("Expected email sign-in to be refused")
            } catch let error as MobileAuthError {
                XCTAssertEqual(error.reason, expected)
            }
        }
        ServerRequestStub.reset { _ in (200, Data(#"{"desktopHandoff":true}"#.utf8)) }
        let success = try await client.requestMobileCode(email: "user@example.invalid")
        XCTAssertTrue(success.desktopHandoff)
    }

    private func fixture(_ name: String) throws -> Data {
        let url = try XCTUnwrap(
            Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "Fixtures")
                ?? Bundle.module.url(forResource: name, withExtension: "json")
        )
        return try Data(contentsOf: url)
    }

    func testTheServersLinkBecomesAHostedInviteWithTheNormalizedCode() throws {
        let invite = try XCTUnwrap(PairingInvite.parse(XCTUnwrap(URL(string: "https://c-7f3a9c.openmausbot.com/pair#code=abcd-efgh-jklm"))))
        XCTAssertEqual(invite.credential, "ABCDEFGHJKLM")
        XCTAssertEqual(invite.connection.activeEndpoint?.kind, .hosted)
        XCTAssertEqual(invite.connection.activeEndpoint?.url, "https://c-7f3a9c.openmausbot.com")
        XCTAssertEqual(invite.connection.host, "c-7f3a9c.openmausbot.com")

        let withPort = try XCTUnwrap(PairingInvite.parse(XCTUnwrap(URL(string: "https://mini.example:8443/pair#code=ABCDEFGHJKLM"))))
        XCTAssertEqual(withPort.connection.activeEndpoint?.url, "https://mini.example:8443")
        let lan = try XCTUnwrap(PairingInvite.parse(XCTUnwrap(URL(string: "http://192.168.1.20:8799/pair#code=ABCD-EFGH-JKLM"))))
        XCTAssertEqual(lan.connection.activeEndpoint?.kind, .lan)
    }

    func testOnlyAWellFormedServerLinkIsAccepted() throws {
        for bad in [
            "https://mini.example/pair",
            "https://mini.example/pair#code=ABCD-EFGH",
            "https://mini.example/pair#code=123456789012",
            "https://mini.example/other#code=ABCDEFGHJKLM",
            "https://mini.example/pair?code=ABCDEFGHJKLM",
            "https://mini.example/pair#code=ABCDEFGHJKLM&code=ABCDEFGHJKLM",
            "ftp://mini.example/pair#code=ABCDEFGHJKLM",
        ] {
            XCTAssertNil(PairingInvite.parse(try XCTUnwrap(URL(string: bad))), bad)
        }
        XCTAssertNotNil(PairingInvite.parse(try XCTUnwrap(URL(string: "openmausbot://pair?address=192.168.1.9:8810&code=123456"))))
    }

    func testServerCodesAreDistinguishedFromCompanionCredentialsByShape() {
        XCTAssertEqual(PairingInvite.normalizedServerCode(" abcd-efgh-jklm "), "ABCDEFGHJKLM")
        XCTAssertNil(PairingInvite.normalizedServerCode("123456"))
        XCTAssertNil(PairingInvite.normalizedServerCode("omb_pair_" + String(repeating: "a", count: 43)))
        XCTAssertNil(PairingInvite.normalizedServerCode("ABCDEFGHJKL"))
    }

    func testPairingPostsTheCodeWithoutACookieAndKeepsTheBearer() async throws {
        let body = try fixture("auth-pair-response")
        ServerRequestStub.reset { _ in (200, body) }
        let connection = try XCTUnwrap(Connection.parse("https://c-7f3a9c.openmausbot.com"))
        let paired = try await CompanionClient.pairWithServer(
            connection: connection,
            code: "ABCDEFGHJKLM",
            label: "Minh's iPhone",
            attemptId: "attempt-1",
            session: session
        )
        XCTAssertEqual(paired.token, "omb_sess_Zk3vJq8mN2xR7tL9wP4yH6bC1dF5gA0sE8uK2iO7")
        XCTAssertEqual(paired.session.scopes, ["client"])
        XCTAssertFalse(paired.session.isAdmin)
        XCTAssertEqual(paired.environment.environmentId, "env_7f3a9c")
        XCTAssertEqual(paired.environment.label, "cab mini")

        let request = try XCTUnwrap(ServerRequestStub.captured().first)
        XCTAssertEqual(request.url?.absoluteString, "https://c-7f3a9c.openmausbot.com/api/auth/pair")
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"))
        XCTAssertFalse(request.httpShouldHandleCookies)
        let sent = try XCTUnwrap(ServerRequestStub.body(of: request))
        XCTAssertEqual(sent["code"] as? String, "ABCDEFGHJKLM")
        XCTAssertEqual(sent["label"] as? String, "Minh's iPhone")
        XCTAssertEqual(sent["attemptId"] as? String, "attempt-1")
        XCTAssertNil(sent["cookie"], "the token is the app's; never ask for a browser cookie")
    }

    func testARefusedCodeSurfacesTheServersOwnMessage() async throws {
        ServerRequestStub.reset { _ in (401, Data(#"{"error":"that code is not valid or has expired"}"#.utf8)) }
        let connection = try XCTUnwrap(Connection.parse("https://c-7f3a9c.openmausbot.com"))
        do {
            _ = try await CompanionClient.pairWithServer(connection: connection, code: "ABCDEFGHJKLM", label: "phone", session: session)
            XCTFail("expected a refusal")
        } catch let error as APIError {
            guard case let .status(code, message) = error else { return XCTFail("\(error)") }
            XCTAssertEqual(code, 401)
            XCTAssertEqual(message, "that code is not valid or has expired")
        }
    }

    func testTheDescriptorIsReadableWithoutASession() async throws {
        let body = try fixture("environment")
        ServerRequestStub.reset { _ in (200, body) }
        let connection = try XCTUnwrap(Connection.parse("https://c-7f3a9c.openmausbot.com"))
        let environment = try await CompanionClient(connection: connection, token: nil, session: session).environment()
        XCTAssertEqual(environment, ServerEnvironment(environmentId: "env_7f3a9c", label: "cab mini", platform: "linux", version: "0.1.55"))
        XCTAssertEqual(ServerRequestStub.captured().first?.url?.path, "/.well-known/openmausbot/environment")
    }

    func testConnectionsSavedBeforeServerPairingStillDecodeAsCompanionOnes() throws {
        let legacy = Data(#"{"id":"c1","name":"Ada's computer","host":"192.168.1.9","port":8810}"#.utf8)
        let decoded = try JSONDecoder().decode(Connection.self, from: legacy)
        XCTAssertFalse(decoded.pairedWithServer)
        var server = decoded
        server.serverEnvironmentId = "env_7f3a9c"
        XCTAssertTrue(server.pairedWithServer)
        let round = try JSONDecoder().decode(Connection.self, from: JSONEncoder().encode(server))
        XCTAssertEqual(round.serverEnvironmentId, "env_7f3a9c")
    }

    func testCodeNormalizationMatchesTheServers() throws {
        XCTAssertEqual(PairingInvite.normalizePairingCode(" abcd-efgh jklm "), "ABCDEFGHJKLM")
        XCTAssertEqual(PairingInvite.normalizePairingCode("ab0d-1fgh-jklm"), "ABODIFGHJKLM")
        XCTAssertEqual(PairingInvite.normalizedServerCode("2345-6789-abcd"), "23456789ABCD")
        XCTAssertNil(PairingInvite.normalizedServerCode("ab0d-1fgh-jklm"))
        XCTAssertNil(PairingInvite.normalizedServerCode("ABCD-EFGH-JKLO"))
        XCTAssertNil(PairingInvite.normalizedServerCode("ABCDEFGHJKLMN"))
        let invite = PairingInvite.parse(try XCTUnwrap(URL(string: "HTTPS://Mini.Example:8443/pair#code=abcd-efgh-jklm")))
        XCTAssertEqual(invite?.credential, "ABCDEFGHJKLM")
        XCTAssertEqual(invite?.connection.activeEndpoint?.url, "https://mini.example:8443")
        XCTAssertNil(PairingInvite.parse(try XCTUnwrap(URL(string: "https://mini.example/pair#code=ab0d-1fgh-jklm"))))
    }

    func testEveryRefusalCarriesTheServersStatusAndMessage() async throws {
        let connection = try XCTUnwrap(Connection.parse("https://c-7f3a9c.openmausbot.com"))
        for (status, message) in [
            (415, "send the pairing code as JSON (content-type: application/json)"),
            (429, "too many failed pairing attempts from your address; try again in 60s"),
            (400, "bad request"),
        ] {
            ServerRequestStub.reset { _ in (status, Data(#"{"error":"\#(message)"}"#.utf8)) }
            do {
                _ = try await CompanionClient.pairWithServer(connection: connection, code: "ABCDEFGHJKLM", label: "phone", session: session)
                XCTFail("expected HTTP \(status) to be refused")
            } catch let error as APIError {
                guard case let .status(code, text) = error else { return XCTFail("\(error)") }
                XCTAssertEqual(code, status)
                XCTAssertEqual(text, message)
                XCTAssertEqual(error.localizedDescription, message)
                XCTAssertFalse(error.isUnauthorized, "only a 401 sends the person back to pairing")
            }
            let request = try XCTUnwrap(ServerRequestStub.captured().first)
            XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
        }
    }

    func testOnlyAnAdminScopedServerSessionMayAdminister() throws {
        let companion = Connection(name: "Ada's computer", host: "192.168.1.9", port: 8810)
        XCTAssertTrue(companion.canAdminister, "the sidecar applies its own policy to each request")

        var chatOnly = try XCTUnwrap(Connection.parse("https://c-7f3a9c.openmausbot.com"))
        chatOnly.serverEnvironmentId = "env_7f3a9c"
        chatOnly.serverScopes = ["client"]
        XCTAssertFalse(chatOnly.canAdminister)

        var owner = chatOnly
        owner.serverScopes = ["admin", "client"]
        XCTAssertTrue(owner.canAdminister)
        let round = try JSONDecoder().decode(Connection.self, from: JSONEncoder().encode(owner))
        XCTAssertEqual(round.serverScopes, ["admin", "client"])
        XCTAssertTrue(round.canAdminister)

        let earlier = Data(#"{"id":"s1","name":"cab mini","host":"c-7f3a9c.openmausbot.com","port":443,"serverEnvironmentId":"env_7f3a9c"}"#.utf8)
        let decoded = try JSONDecoder().decode(Connection.self, from: earlier)
        XCTAssertTrue(decoded.pairedWithServer)
        XCTAssertNil(decoded.serverScopes)
        XCTAssertFalse(decoded.canAdminister)

        let admin = try JSONDecoder().decode(ServerPairResponse.self, from: Data(#"""
        {"token":"omb_sess_x","session":{"id":"s","label":"iPhone","scopes":["admin","client"],"createdAt":1,"expiresAt":2},
         "environment":{"environmentId":"env","label":"mini","platform":"darwin","version":"0.1.66",
                        "capabilities":{"remoteSessions":true,"selfUpdate":"desktop-managed"}}}
        """#.utf8))
        XCTAssertTrue(admin.session.isAdmin)
        XCTAssertEqual(admin.session.scopes, ["admin", "client"])
    }

    func testAServerConnectionsStreamCarriesTheBearerAndResumesFromTheCursor() async throws {
        let descriptor = try fixture("environment")
        ServerRequestStub.reset { request in
            request.url?.path == "/.well-known/openmausbot/environment" ? (200, descriptor) : (401, Data(#"{"error":"session revoked"}"#.utf8))
        }
        var connection = try XCTUnwrap(Connection.parse("https://c-7f3a9c.openmausbot.com"))
        connection.serverEnvironmentId = "env_7f3a9c"
        connection.serverScopes = ["client"]
        let client = CompanionClient(connection: connection, token: "omb_sess_Zk3v", session: session)
        do {
            for try await _ in try client.events(since: "abc12345:7", streamingSession: session) {}
            XCTFail("a revoked session must surface as unauthorized, not as an empty stream")
        } catch let error as APIError {
            XCTAssertTrue(error.isUnauthorized)
        }
        let request = try XCTUnwrap(ServerRequestStub.captured().last)
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer omb_sess_Zk3v")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Accept"), "text/event-stream")
        let components = try XCTUnwrap(URLComponents(url: XCTUnwrap(request.url), resolvingAgainstBaseURL: false))
        XCTAssertEqual(components.host, "c-7f3a9c.openmausbot.com")
        XCTAssertEqual(components.path, "/api/events")
        XCTAssertEqual(components.queryItems?.first { $0.name == "since" }?.value, "abc12345:7")
        XCTAssertEqual(components.queryItems?.first { $0.name == "screens" }?.value, "off")
    }
    func testEveryAuthenticatedActionChecksTheDescriptorWithoutExposingTheBearer() async throws {
        for sameServer in [false, true] {
            let descriptor = Data("{\"environmentId\":\"\(sameServer ? "expected" : "replacement")\",\"label\":\"Fixture\",\"platform\":\"linux\",\"version\":\"1\"}".utf8)
            ServerRequestStub.reset { request in
                request.url?.path == "/.well-known/openmausbot/environment" ? (200, descriptor) : (200, Data("{\"bots\":[],\"groups\":[]}".utf8))
            }
            var connection = try XCTUnwrap(Connection.parse("https://fixture.example"))
            connection.serverEnvironmentId = "expected"
            let client = CompanionClient(connection: connection, token: "fixture-session", session: session)
            do {
                _ = try await client.fleet()
                XCTAssertTrue(sameServer)
            } catch let error as APIError { XCTAssertFalse(sameServer); XCTAssertTrue(error.isUnauthorized) }
            let requests = ServerRequestStub.captured()
            XCTAssertNil(requests.first?.value(forHTTPHeaderField: "Authorization"))
            XCTAssertFalse(try XCTUnwrap(requests.first).httpShouldHandleCookies)
            XCTAssertEqual(requests.count, sameServer ? 2 : 1)
            if sameServer { XCTAssertEqual(requests.last?.value(forHTTPHeaderField: "Authorization"), "Bearer fixture-session") }
        }
    }

    func testServerCredentialsCannotUsePublicCleartextAddresses() async throws {
        for address in ["http://public.example", "http://8.8.8.8", "http://[2001:4860:4860::8888]"] {
            ServerRequestStub.reset { _ in (500, Data()) }
            var connection = try XCTUnwrap(Connection.parse(address))
            do {
                _ = try await CompanionClient.pairWithServer(connection: connection, code: "ABCDEFGHJKLM", label: "Fixture", session: session)
                XCTFail("A server pairing code must not cross public HTTP")
            } catch { XCTAssertTrue(ServerRequestStub.captured().isEmpty) }
            connection.serverEnvironmentId = "expected"
            do {
                _ = try await CompanionClient(connection: connection, token: "fixture", session: session).fleet()
                XCTFail("A server bearer must not cross public HTTP")
            } catch { XCTAssertTrue(ServerRequestStub.captured().isEmpty) }
        }
        for address in ["https://fixture.example", "http://127.0.0.1:8799", "http://192.168.1.2:8799", "http://host.ts.net", "http://[fd00::1]:8799"] {
            XCTAssertTrue(try XCTUnwrap(Connection.parse(address)).serverTransportAllowed)
        }
    }

}
