import Foundation
import XCTest
@testable import CompanionCore

private final class LoginProtocol: URLProtocol {
    static let lock = NSLock()
    static var paths = [String]()
    static var invitations = [String?]()
    static var profile = "user@example.invalid"
    static func reset(profile: String) {
        lock.lock()
        defer { lock.unlock() }
        paths.removeAll()
        invitations.removeAll()
        Self.profile = profile
    }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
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
    override func startLoading() {
        Self.lock.lock()
        defer { Self.lock.unlock() }
        let url = request.url!
        let issuer = NativeAccountLogin.issuer
        Self.paths.append(url.path)
        let fields = (try? JSONSerialization.jsonObject(with: Self.readBody(from: request) ?? Data())) as? [String: Any]
        Self.invitations.append(fields?["ref"] as? String)
        XCTAssertEqual(url.absoluteString, issuer + url.path)
        XCTAssertEqual(request.value(forHTTPHeaderField: "Origin"), issuer)
        XCTAssertNil(request.value(forHTTPHeaderField: "Cookie"))
        XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"))
        let proof = request.value(forHTTPHeaderField: "x-startupbot-challenge")
        let body: String
        switch url.path {
        case "/api/auth/mobile/send-code":
            XCTAssertEqual(proof, "test-human")
            if Self.profile == "lost" {
                client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost))
                return
            }
            body = #"{"success":true}"#
        case "/api/auth/mobile/password":
            XCTAssertEqual(proof, "test-human")
            body = Self.profile
        case "/api/auth/mobile/confirm":
            XCTAssertNil(proof)
            body = Self.profile
        default:
            XCTFail("Unexpected endpoint")
            body = "{}"
        }
        if body == "timeout" {
            client?.urlProtocol(self, didFailWithError: URLError(.timedOut))
            return
        }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: Int(body) ?? 200, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

final class NativeAccountLoginTests: XCTestCase {
    func testInvitationCodeAcceptsOnlyTheExactShortLinkOrCode() {
        let parse = NativeAccountLogin.invitationCode
        XCTAssertEqual(parse(" https://app.startupbot.ai/K7N3Q8TX52 "), "K7N3Q8TX52")
        XCTAssertEqual(parse("HTTPS://APP.STARTUPBOT.AI/K7N3Q8TX52"), "K7N3Q8TX52")
        XCTAssertEqual(parse(" k7n3q8tx52 "), "K7N3Q8TX52")
        XCTAssertEqual(parse("https://app.startupbot.ai/K7N3Q8TX52/"), "K7N3Q8TX52")
        let legacy = String(repeating: "a1", count: 12)
        XCTAssertEqual(parse("https://app.startupbot.ai/invite/\(legacy)/zh-tw/"), legacy)
        XCTAssertNotEqual(parse("https://app.startupbot.ai/invite/\(legacy)/en?x"), legacy)
        XCTAssertEqual(parse(""), "")
        XCTAssertFalse(parse("https://app.startupbot.ai/").isEmpty)
        XCTAssertNotEqual(parse("https://example.test/K7N3Q8TX52"), "K7N3Q8TX52")
    }

    private func login() -> NativeAccountLogin {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [LoginProtocol.self]
        return NativeAccountLogin(session: URLSession(configuration: configuration))
    }
    private func device() throws -> CompanionClient.MobileDevice {
        let raw = #"{"issuer":"\#(NativeAccountLogin.issuer)","code":"AA11BB22CC","secret":"\#(String(repeating: "a", count: 64))","desktopHandoff":false}"#
        return try JSONDecoder().decode(CompanionClient.MobileDevice.self, from: Data(raw.utf8))
    }

    func testAuthenticatorOnlyNormalizesExactlySixDecimalDigits() {
        for value in ["۰۱۲۳۴۵", "０１２３４５", "٠1۲３4۵", "012345"] {
            XCTAssertEqual(NativeAccountLogin.normalizedFactor(value), "012345")
        }
        for recovery in ["", "backup-۰۱۲۳۴۵", "۰۱۲a۴۵", "０１２３４", "０１２３４５６", "۰۱۲۳۴²", " ۰۱۲۳۴۵ "] {
            XCTAssertEqual(NativeAccountLogin.normalizedFactor(recovery), recovery)
        }
    }

    func testInvitationFollowsEmailCodeOnly() async throws {
        let api = login()
        let email = "user@example.invalid"
        let ref = "K7N3Q8TX52"
        LoginProtocol.reset(profile: #"{"ok":true}"#)
        _ = try await api.send(email: email, device: device(), check: "test-human", ref: ref)
        _ = try await api.confirm(email: email, device: device(), otp: "12345678", ref: ref)
        _ = try await api.confirm(email: email, device: device(), otp: "", password: "test-password", check: "test-human", ref: ref)
        _ = try await api.send(email: email, device: device(), check: "test-human")
        XCTAssertEqual(LoginProtocol.invitations, [ref, ref, nil, nil])
    }

    func testBothMethodsSupportAnAdditionalFactorAndReceiveNoAccountSession() async throws {
        let api = login()
        let email = "user@example.invalid"
        for password in ["", "test-password"] {
            LoginProtocol.reset(profile: #"{"challenge":"totp"}"#)
            if password.isEmpty {
                let delivery = try await api.send(email: email, device: device(), check: "test-human")
                XCTAssertEqual(delivery, .sent)
            }
            let check = password.isEmpty ? nil : "test-human"
            let first = try await api.confirm(email: email, device: device(), otp: "12345678",
                                              password: password, check: check)
            XCTAssertEqual(first, .authenticator)
            LoginProtocol.reset(profile: #"{"ok":true}"#)
            let final = try await api.confirm(email: email, device: device(), otp: "12345678",
                                              password: password, factor: "123456", check: check)
            XCTAssertEqual(final, .approved)
            XCTAssertEqual(LoginProtocol.paths, [password.isEmpty ? "/api/auth/mobile/confirm" : "/api/auth/mobile/password"])
        }
    }

    func testLostSendResponseStillAllowsVerificationWithoutResending() async throws {
        let api = login()
        let grant = try device()
        let email = "user@example.invalid"
        LoginProtocol.reset(profile: "lost")
        let result = try await api.send(email: email, device: grant, check: "test-human")
        XCTAssertEqual(result, .unconfirmed)
        XCTAssertEqual(LoginProtocol.paths, ["/api/auth/mobile/send-code"])
        LoginProtocol.reset(profile: #"{"challenge":"totp"}"#)
        let next = try await api.confirm(email: email, device: grant, otp: "12345678")
        XCTAssertEqual(next, .authenticator)
        XCTAssertEqual(LoginProtocol.paths, ["/api/auth/mobile/confirm"])
    }

    func testLostConfirmationPollsWithoutReplayingCredentials() async throws {
        let api = login()
        for (password, fault) in [("", "timeout"), ("test-password", "504")] {
            LoginProtocol.reset(profile: fault)
            let result = try await api.confirm(email: "user@example.invalid", device: device(), otp: "12345678",
                                               password: password, factor: "test-backup",
                                               check: password.isEmpty ? nil : "test-human")
            XCTAssertEqual(result, .unconfirmed)
            var polls = 0
            let signedIn = try await result.exchange {
                polls += 1
                return polls == 2
            }
            XCTAssertTrue(signedIn)
            XCTAssertEqual(polls, 2)
            XCTAssertEqual(LoginProtocol.paths, [password.isEmpty ? "/api/auth/mobile/confirm" : "/api/auth/mobile/password"])
        }
    }

    func testPendingGrantDoesNotGrantAccessAndMFAStopsBeforeExchange() async throws {
        var polls = 0
        let pending = try await NativeAccountLogin.Challenge.unconfirmed.exchange { polls += 1; return false }
        XCTAssertFalse(pending)
        XCTAssertEqual(polls, 2)
        let challenged = try await NativeAccountLogin.Challenge.authenticator.exchange { XCTFail("MFA pending"); return true }
        XCTAssertFalse(challenged)
        LoginProtocol.reset(profile: "401")
        do {
            _ = try await login().confirm(email: "user@example.invalid", device: device(), otp: "00000000")
            XCTFail("An explicit rejection cannot be recovered as an ambiguous response")
        } catch NativeAccountLogin.Failure.code {}
    }

    func testMalformedReplyAndMissingProofFailClosed() async throws {
        LoginProtocol.reset(profile: #"{"challenge":"unsupported","ok":true}"#)
        let api = login()
        let email = "user@example.invalid"
        do {
            _ = try await api.send(email: email, device: device(), check: "untrusted\nvalue")
            XCTFail("Invalid proof accepted")
        } catch NativeAccountLogin.Failure.unavailable {}
        do {
            _ = try await api.confirm(email: email, device: device(), otp: "", password: "example")
            XCTFail("No human check")
        } catch NativeAccountLogin.Failure.unavailable {}
        XCTAssertEqual(LoginProtocol.paths, [])
        do {
            _ = try await api.confirm(email: email, device: device(), otp: "12345678")
            XCTFail("Unrecognized response accepted")
        } catch NativeAccountLogin.Failure.unavailable {}
    }
}
