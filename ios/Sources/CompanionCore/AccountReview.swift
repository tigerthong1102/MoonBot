import Foundation

private final class ReviewRedirectPolicy: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

public enum AccountReview {
    public enum Submission: Equatable, Sendable {
        case ready, sending, unknown, pending(UUID)

        public mutating func begin() -> Bool {
            guard self == .ready else { return false }
            self = .sending
            return true
        }

        public mutating func finish(_ accepted: UUID?) {
            guard self == .sending else { return }
            self = accepted.map(Self.pending) ?? .unknown
        }
    }

    public struct Scope: Equatable, Sendable {
        let account: String
        public let hint: String
    }

    private struct Capability: Decodable {
        let version: Int
        let acceptanceState: String
        let maskedEmail: String
    }
    private struct Challenge: Decodable { let receipt: String }
    private struct Receipt: Decodable {
        let id: UUID
        let state: String
        let gateway: String
    }
    enum Failure: Error { case unavailable }

    public static func validCode(_ value: String) -> Bool {
        value.utf8.count == 8 && value.utf8.allSatisfy { (48...57).contains($0) }
    }

    public static func validReceipt(_ value: String) -> Bool {
        value.utf8.count == 43 && value.range(of: #"^[A-Za-z0-9_-]{43}$"#, options: .regularExpression) != nil
    }

    static func scope(_ data: Data, account: String) throws -> Scope {
        let value = try JSONDecoder().decode(Capability.self, from: data)
        guard !account.isEmpty, value.version == 1, value.acceptanceState == "external_review_required",
              value.maskedEmail.utf8.count == 9,
              value.maskedEmail.range(of: #"^[A-Za-z0-9]\*{3}@[A-Za-z0-9]\*{3}$"#, options: .regularExpression) != nil
        else { throw Failure.unavailable }
        return Scope(account: account, hint: value.maskedEmail)
    }

    static func pendingID(_ data: Data) throws -> UUID {
        let receipt = try JSONDecoder().decode(Receipt.self, from: data)
        guard receipt.state == "external_review_required", receipt.gateway == "access_revoked_active_chat_removed"
        else { throw Failure.unavailable }
        return receipt.id
    }

    private static func read(_ client: CompanionClient, at origin: URL, _ path: String,
                             _ body: [String: Any]? = nil, status: Int = 200) async throws -> Data {
        let request = try client.reviewRequest(at: origin, path: path, body: body)
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.timeoutIntervalForResource = 40
        let session = URLSession(configuration: config, delegate: ReviewRedirectPolicy(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        try Task.checkCancellation()
        let (data, response) = try await session.data(for: request)
        try Task.checkCancellation()
        guard let http = response as? HTTPURLResponse, http.statusCode == status, http.url == request.url,
              http.mimeType == "application/json" else { throw Failure.unavailable }
        return data
    }

    public static func preflight(_ client: CompanionClient, at origin: URL) async throws -> Scope {
        let history = try await read(client, at: origin, "/api/mobile-history")
        let account = try JSONDecoder().decode(CompanionClient.MobileHistoryScope.self, from: history).account
        let data = try await read(client, at: origin, "/api/account-deletion/preflight", ["account": account])
        return try scope(data, account: account)
    }

    public static func start(_ client: CompanionClient, at origin: URL, scope: Scope) async throws -> String {
        let data = try await read(client, at: origin, "/api/account-deletion/start", ["account": scope.account])
        let value = try JSONDecoder().decode(Challenge.self, from: data).receipt
        guard validReceipt(value) else { throw Failure.unavailable }
        return value
    }

    public static func confirm(_ client: CompanionClient, at origin: URL, scope: Scope, receipt: String, code: String) async throws -> UUID {
        guard validReceipt(receipt), validCode(code) else { throw Failure.unavailable }
        let data = try await read(client, at: origin, "/api/account-deletion/confirm", [
            "account": scope.account, "receipt": receipt, "otp": code,
            "confirm": "erase-personal-gateway-data-and-request-account-review"
        ], status: 202)
        return try pendingID(data)
    }

    public static func lookup(_ connection: Connection, receipt: String) async throws -> UUID {
        guard validReceipt(receipt), let origin = connection.baseURL else { throw Failure.unavailable }
        let data = try await read(CompanionClient(connection: connection, token: nil), at: origin,
                                  "/api/account-deletion/receipt", ["receipt": receipt])
        return try pendingID(data)
    }
}
