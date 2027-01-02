import Foundation

/// The password and second factor only travel to the fixed account issuer.
/// The existing gateway receives only its device grant, never an account session.
public struct NativeAccountLogin: Sendable {
    public static func invitationCode(_ input: String) -> String {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        let prefix = "https://app.startupbot.ai/"
        var value = text
        if text.lowercased().hasPrefix(prefix) {
            value = String(text.dropFirst(prefix.count)).lowercased()
            if value.hasSuffix("/") { value.removeLast() }
            if value.range(of: #"\Ainvite/[a-f0-9]{24}/[a-z-]{2,10}\z"#, options: .regularExpression) != nil {
                return String(value.split(separator: "/")[1])
            }
            guard value.count == 10 else { return text }
        }
        return value.count == 10 ? value.uppercased() : value.lowercased()
    }

    public static let issuer = "https://startupbot-accounts.startupbot-pilot-038904.workers.dev"
    public static let checkURL = URL(string: issuer + "/account/mobile-check")!
    public enum Failure: Error { case unavailable, credentials, code, limited, expired }
    public enum Challenge: Sendable, Equatable {
        case authenticator, approved, unconfirmed

        /// Only the gateway can exchange an approved device. Never replay a password or one-use code.
        public func exchange(_ poll: () async throws -> Bool) async throws -> Bool {
            guard self != .authenticator else { return false }
            try Task.checkCancellation()
            if try await poll() { return true }
            guard self == .unconfirmed else { throw Failure.expired }
            // The first 202 can race the issuer's transaction. Only retry the read of the same grant.
            try await Task.sleep(for: .milliseconds(600))
            return try await poll()
        }
    }

    private let session: URLSession

    public init() {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        configuration.timeoutIntervalForResource = 30
        session = URLSession(configuration: configuration)
    }

    init(session: URLSession) { self.session = session }

    private struct Reply: Decodable {
        let challenge: String?
        let success: Bool?
        let ok: Bool?
    }

    private func post(_ path: String, _ payload: [String: String], check: String? = nil) async throws -> Reply {
        try Task.checkCancellation()
        guard let url = URL(string: Self.issuer + path) else { throw Failure.unavailable }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
        request.httpMethod = "POST"
        request.httpShouldHandleCookies = false
        request.setValue(Self.issuer, forHTTPHeaderField: "Origin")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(Locale.preferredLanguages.first?.hasPrefix("vi") == true ? "vi" : "en", forHTTPHeaderField: "x-inbox-language")
        if let check {
            guard !check.isEmpty, check.utf8.count <= 2048,
                  check.utf8.allSatisfy({ (33...126).contains($0) }) else { throw Failure.unavailable }
            request.setValue(check, forHTTPHeaderField: "x-startupbot-challenge")
        }
        request.httpBody = try JSONEncoder().encode(payload)
        let (data, response) = try await session.data(for: request, delegate: CompanionRedirectPolicy.shared)
        guard let http = response as? HTTPURLResponse, http.url == url, data.count < 65536 else { throw Failure.unavailable }
        switch http.statusCode {
        case 200:
            return try JSONDecoder().decode(Reply.self, from: data)
        case 408, 500...599:
            if path == "/api/auth/mobile/send-code" { throw Failure.unavailable }
            throw URLError(.badServerResponse)
        case 429: throw Failure.limited
        case 410: throw Failure.expired
        case 400, 401: throw payload["password"] == nil ? Failure.code : Failure.credentials
        default: throw Failure.unavailable
        }
    }

    public enum Delivery: Sendable, Equatable { case sent, unconfirmed }

    public func send(email: String, device: CompanionClient.MobileDevice, check: String, ref: String = "") async throws -> Delivery {
        _ = try device.browserURL()
        do {
            var data = ["email": email, "device": device.code, "secret": device.secret]
            if !ref.isEmpty { data["ref"] = ref }
            let result = try await post("/api/auth/mobile/send-code", data, check: check)
            guard result.success == true else { throw Failure.unavailable }
            return .sent
        } catch let error as URLError where [.timedOut, .networkConnectionLost].contains(error.code) {
            try Task.checkCancellation()
            return .unconfirmed
        }
    }

    static func normalizedFactor(_ factor: String) -> String {
        let scalars = factor.unicodeScalars
        guard scalars.count == 6 else { return factor }
        var digits = ""
        for scalar in scalars {
            guard scalar.properties.numericType == .decimal, let digit = scalar.properties.numericValue else { return factor }
            digits += String(Int(digit))
        }
        return digits
    }

    public func confirm(email: String, device: CompanionClient.MobileDevice,
                        otp: String, password: String = "", factor: String = "", check: String? = nil,
                        ref: String = "") async throws -> Challenge {
        _ = try device.browserURL()
        var data = ["email": email, "device": device.code, "secret": device.secret]
        if password.isEmpty {
            data["otp"] = otp
            if !ref.isEmpty { data["ref"] = ref }
        } else {
            guard check != nil else { throw Failure.unavailable }
            data["password"] = password
        }
        if !factor.isEmpty { data["code"] = Self.normalizedFactor(factor) }
        let result: Reply
        do {
            result = try await post(password.isEmpty ? "/api/auth/mobile/confirm" : "/api/auth/mobile/password", data, check: check)
        } catch let error as URLError where [.timedOut, .networkConnectionLost, .badServerResponse].contains(error.code) {
            try Task.checkCancellation()
            return .unconfirmed
        }
        switch (result.challenge, result.ok) {
        case ("totp", nil): return .authenticator
        case (nil, true): return .approved
        default: throw Failure.unavailable
        }
    }
}
