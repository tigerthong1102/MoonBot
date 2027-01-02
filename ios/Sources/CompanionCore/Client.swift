// Modified for StartupBot; original copyright and license retained.
// Credential plaintext is restricted to the QR-paired Electron process; phones transport only its HPKE envelope.
import Foundation

/// Where a companion connects, and with what. The token is *not* held here
/// — it lives in the keychain and is handed to the client at construction,
/// so a `Connection` can be written to disk without writing a credential.
public struct Connection: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var host: String
    public var port: Int
    public var hosts: [String]?
    public var activeEndpoint: CompanionEndpoint?
    public var endpoints: [CompanionEndpoint]?
    /// The route kinds this pairing explicitly authorized. `nil` is reserved
    /// for connections saved by older app versions and retains their legacy
    /// failover behavior. New pairings always persist a non-nil policy, with
    /// hosted HTTPS included as the one universally safe future upgrade.
    public var allowedRouteKinds: Set<CompanionEndpointKind>?
    /// Exact cleartext origins the pairing consent screen authorized. New
    /// policies persist an empty set for hosted/Tailscale and one selected
    /// LAN or Bonjour origin for local pairing. Absent alongside a nil kind
    /// policy on connections saved before route consent existed.
    public var allowedLocalRouteURLs: Set<String>?
    public var secretPublicKey: String?
    /// Sidecar device identity returned after redemption. Bound into every
    /// credential envelope and checked against the authenticated bearer.
    public var companionDeviceId: String?
    /// Set when this connection was paired against the server's own sessions
    /// (`openmausbot serve` / the Docker stack) rather than the desktop's
    /// companion sidecar: the bearer is an `omb_sess_` token whose scopes
    /// say what the app may administer. Absent on connections saved before
    /// servers could be paired directly.
    public var serverEnvironmentId: String?
    public var serverScopes: [String]?
    public private(set) var localPairingId: String?

    public func forNewPairing() -> Connection {
        var stored = self
        stored.localPairingId = UUID().uuidString
        return stored
    }

    public init(
        id: String = UUID().uuidString,
        name: String,
        host: String,
        port: Int,
        hosts: [String]? = nil,
        activeEndpoint: CompanionEndpoint? = nil,
        endpoints: [CompanionEndpoint]? = nil,
        allowedRouteKinds: Set<CompanionEndpointKind>? = nil,
        allowedLocalRouteURLs: Set<String>? = nil,
        secretPublicKey: String? = nil,
        companionDeviceId: String? = nil,
        serverEnvironmentId: String? = nil,
        serverScopes: [String]? = nil
    ) {
        self.id = id
        self.name = name
        self.host = Self.urlHost(host)
        self.port = port
        self.hosts = hosts
        self.activeEndpoint = activeEndpoint
        self.endpoints = endpoints
        self.allowedRouteKinds = allowedRouteKinds
        self.allowedLocalRouteURLs = allowedLocalRouteURLs
        self.secretPublicKey = secretPublicKey
        self.companionDeviceId = companionDeviceId
        self.serverEnvironmentId = serverEnvironmentId
        self.serverScopes = serverScopes
    }

    public var pairedWithServer: Bool { serverEnvironmentId != nil }

    public var canAdminister: Bool {
        guard pairedWithServer else { return true }
        return serverScopes?.contains("admin") == true
    }

    public static func urlHost(_ host: String) -> String {
        var bare: String
        if host.hasPrefix("["), host.hasSuffix("]") {
            bare = String(host.dropFirst().dropLast())
        } else {
            bare = host
        }
        if bare.contains(":") { return "[\(bare)]" }
        if let zone = bare.firstIndex(of: "%") { bare = String(bare[..<zone]) }
        return bare
    }

    public static func parse(_ text: String, defaultPort: Int = 8810) -> Connection? {
        var trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let lowercased = trimmed.lowercased()
        if lowercased.hasPrefix("http://") || lowercased.hasPrefix("https://") {
            let kind: CompanionEndpointKind
            if lowercased.hasPrefix("https://") {
                kind = .hosted
            } else {
                let parsedHost = URLComponents(string: trimmed)?.host ?? ""
                kind = CompanionEndpoint.inferredDirectKind(parsedHost)
            }
            guard let endpoint = CompanionEndpoint(
                url: trimmed,
                kind: kind,
                priority: 0
            ) else { return nil }
            return Connection(
                name: endpoint.host,
                host: endpoint.host,
                port: endpoint.port,
                activeEndpoint: endpoint,
                endpoints: [endpoint]
            )
        }
        while trimmed.hasSuffix("/") { trimmed.removeLast() }
        guard !trimmed.isEmpty else { return nil }

        var host = trimmed
        var port = defaultPort
        if trimmed.hasPrefix("[") {
            guard let close = trimmed.firstIndex(of: "]") else { return nil }
            host = String(trimmed[trimmed.index(after: trimmed.startIndex)..<close])
            let rest = trimmed[trimmed.index(after: close)...]
            if !rest.isEmpty {
                guard rest.hasPrefix(":"), let parsed = Int(rest.dropFirst()) else { return nil }
                port = parsed
            }
        } else {
            let colonCount = trimmed.reduce(into: 0) { count, character in
                if character == ":" { count += 1 }
            }
            if colonCount == 1, let colon = trimmed.lastIndex(of: ":") {
                host = String(trimmed[..<colon])
                guard let parsed = Int(trimmed[trimmed.index(after: colon)...]) else { return nil }
                port = parsed
            }
        }

        guard !host.isEmpty,
              !host.contains(where: { $0.isWhitespace || "/?#[]".contains($0) }),
              (1...65535).contains(port)
        else { return nil }
        return Connection(name: host, host: host, port: port)
    }

    /// Hosted HTTPS validates TLS; tailnet routes use WireGuard. Direct LAN HTTP is cleartext and requires a trusted network.
    public var baseURL: URL? {
        if let activeEndpoint {
            guard allowsEndpoint(activeEndpoint) else { return nil }
            return activeEndpoint.baseURL
        }
        guard let direct = CompanionEndpoint.direct(
            host: host,
            port: port,
            priority: 0
        ), allowsEndpoint(direct) else { return nil }
        return direct.baseURL
    }
}

/// A pairing window handed from the desktop to the app as a QR/deep link.
/// It contains only the address and a short-lived, single-use credential.
/// New desktop builds put a high-entropy token in the QR; older builds carry
/// the same six-digit code shown on screen. The long-lived device token is
/// created later by `CompanionClient.pair` and never appears in the link.
public struct PairingInvite: Equatable, Sendable {
    public let connection: Connection
    public let credential: String

    public init(connection: Connection, credential: String) {
        self.connection = connection
        self.credential = credential
    }

    public static func parse(_ url: URL) -> PairingInvite? {
        if let server = parseServerLink(url) { return server }
        guard ["startupbot", "openmausbot"].contains(url.scheme?.lowercased() ?? ""),
              url.host?.lowercased() == "pair",
              let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        else { return nil }

        var values: [String: String] = [:]
        for item in components.queryItems ?? [] {
            guard values[item.name] == nil, let value = item.value else { return nil }
            values[item.name] = value
        }
        // These clients cannot honor a QR-pinned Noise transport key.
        guard values["e2e"] == nil,
              let address = values["address"],
              let credential = Self.credential(from: values),
              var connection = Connection.parse(address)
        else { return nil }

        if let name = values["name"]?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty {
            let cleaned = name.filter {
                (!$0.isASCII && !$0.isNewline) || $0.asciiValue.map { $0 >= 32 && $0 != 127 } == true
            }
            if !cleaned.isEmpty { connection.name = String(cleaned.prefix(80)) }
        }
        if let list = values["hosts"] {
            let candidates = list.split(separator: ",")
                .map { $0.trimmingCharacters(in: .whitespaces) }
                .filter { candidate in
                    !candidate.isEmpty && candidate.utf8.count <= 253 &&
                        !candidate.contains(where: { $0.isWhitespace || "/?#".contains($0) })
                }
            if !candidates.isEmpty { connection.hosts = Array(candidates.prefix(8)) }
        }
        if let encoded = values["endpoints"] {
            guard let endpoints = Self.decodeEndpoints(encoded) else { return nil }
            connection.endpoints = endpoints
            connection = connection.dialing(endpoints[0])
        }
        if let secretKey = values["secretKey"] {
            guard let normalized = PhoneSecretCrypto.normalizedPublicKey(secretKey) else { return nil }
            connection.secretPublicKey = normalized
        }
        connection.establishRoutePolicyFromInvite()
        return PairingInvite(connection: connection, credential: credential)
    }

    private static func decodeEndpoints(_ encoded: String) -> [CompanionEndpoint]? {
        guard !encoded.isEmpty,
              encoded.utf8.count <= 8_192,
              encoded.utf8.allSatisfy({
                  (48...57).contains($0) || (65...90).contains($0) ||
                  (97...122).contains($0) || $0 == 45 || $0 == 95
              })
        else { return nil }

        var base64 = encoded.replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        base64 += String(repeating: "=", count: (4 - base64.count % 4) % 4)
        guard let data = Data(base64Encoded: base64),
              let decoded = try? JSONDecoder().decode([CompanionEndpoint].self, from: data),
              !decoded.isEmpty,
              decoded.count <= 8
        else { return nil }

        let stable = decoded.enumerated().sorted {
            $0.element.priority == $1.element.priority
                ? $0.offset < $1.offset
                : $0.element.priority < $1.element.priority
        }.map(\.element)
        var seen = Set<String>()
        let unique = stable.filter { seen.insert($0.url).inserted }
        return unique.isEmpty ? nil : unique
    }

    /// `https://host/pair#code=ABCD-EFGH-JKLM`: the link a server prints
    /// (`openmausbot serve`, `openmausbot pair`, the Docker stack). It pairs
    /// against the server's own sessions, not the companion sidecar. The code
    /// rides in the fragment, which never reaches a server in a request, and
    /// the server takes it with or without dashes.
    static func parseServerLink(_ url: URL) -> PairingInvite? {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let scheme = components.scheme?.lowercased(),
              scheme == "https" || scheme == "http",
              let host = components.host, !host.isEmpty,
              components.path == "/pair",
              components.query == nil,
              let fragment = components.fragment
        else { return nil }
        var values: [String: String] = [:]
        for pair in fragment.split(separator: "&") {
            let parts = pair.split(separator: "=", maxSplits: 1)
            guard parts.count == 2, values[String(parts[0])] == nil else { return nil }
            values[String(parts[0])] = String(parts[1]).removingPercentEncoding ?? String(parts[1])
        }
        guard let raw = values["code"], let code = normalizedServerCode(raw) else { return nil }
        var origin = components
        origin.path = ""
        origin.fragment = nil
        guard let originString = origin.string, let connection = Connection.parse(originString) else { return nil }
        return PairingInvite(connection: connection, credential: code)
    }

    public static let serverCodeAlphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"

    public static func normalizePairingCode(_ raw: String) -> String {
        String(raw.uppercased().filter { $0.isASCII && ($0.isLetter || $0.isNumber) }
            .map { $0 == "0" ? "O" : $0 == "1" ? "I" : $0 })
    }

    public static func normalizedServerCode(_ raw: String) -> String? {
        let code = normalizePairingCode(raw)
        guard code.count == 12, code.allSatisfy(serverCodeAlphabet.contains) else { return nil }
        return code
    }

    private static func credential(from values: [String: String]) -> String? {
        if let token = values["token"] {
            guard token.hasPrefix("omb_pair_"),
                  token.utf8.count == 52,
                  token.dropFirst("omb_pair_".count).utf8.allSatisfy({
                      (48...57).contains($0) || (65...90).contains($0) ||
                      (97...122).contains($0) || $0 == 45 || $0 == 95
                  })
            else { return nil }
            return token
        }
        guard let code = values["code"],
              code.utf8.count == 6,
              code.utf8.allSatisfy({ (48...57).contains($0) })
        else { return nil }
        return code
    }
}

public struct PairingOutcome: Sendable {
    public let response: PairResponse
    public let connection: Connection

    public init(response: PairResponse, connection: Connection) {
        self.response = response
        self.connection = connection
    }
}

public struct PairingRouteError: Error, LocalizedError, Equatable, Sendable {
    public let attemptedHosts: [String]

    public init(attemptedHosts: [String]) {
        self.attemptedHosts = attemptedHosts
    }

    public var errorDescription: String? {
        let routes = attemptedHosts.joined(separator: ", ")
        return "Couldn’t reach this computer through any available route (\(routes)). Keep Phone access turned on in StartupBot, then try again."
    }
}

public enum APIError: Error, LocalizedError, Sendable {
    case status(code: Int, message: String?)
    case transport(String)
    case badURL

    public var errorDescription: String? {
        switch self {
        case let .status(code, message):
            if let message { return message }
            switch code {
            case 401: return "This phone is not paired with that computer."
            case 403: return "That can only be done on the computer itself."
            case 404: return "That is no longer there."
            case 409: return "The bot is busy — stop it first."
            default: return "The computer answered with an error (\(code))."
            }
        case let .transport(detail):
            return detail
        case .badURL:
            return "That address doesn't look right."
        }
    }

    public var isUnauthorized: Bool {
        if case let .status(code, _) = self { return code == 401 }
        return false
    }
}

public enum MessageDestination: Hashable, Sendable {
    case bot(id: String, threadId: String)
    case room(id: String, threadId: String)
}

public enum SharedAttachmentKind: Hashable, Sendable {
    case image
    case file
}

public struct SharedAttachmentReference: Hashable, Sendable {
    public let path: String
    public let kind: SharedAttachmentKind
    public let displayName: String?

    public init(path: String, kind: SharedAttachmentKind, displayName: String? = nil) {
        self.path = path
        self.kind = kind
        self.displayName = displayName
    }
}

public enum SharedMessageComposer {
    public static func compose(
        instruction: String,
        text: [String],
        urls: [URL],
        attachments: [SharedAttachmentReference]
    ) -> String {
        var parts: [String] = []
        appendNonempty(instruction, to: &parts)
        var seenText = Set<String>()
        for value in text {
            let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty, seenText.insert(trimmed).inserted { parts.append(trimmed) }
        }

        var seenURLs = Set<String>()
        for url in urls {
            let value = url.absoluteString
            if seenURLs.insert(value).inserted { appendNonempty(value, to: &parts) }
        }

        for attachment in attachments {
            let tag = attachment.kind == .image ? "attached-image" : "attached-file"
            if let displayName = attachment.displayName?.trimmingCharacters(in: .whitespacesAndNewlines),
               !displayName.isEmpty {
                parts.append(
                    "<\(tag) path=\"\(escapeAttribute(attachment.path))\" " +
                    "name=\"\(escapeAttribute(displayName))\" />"
                )
            } else {
                parts.append("<\(tag) path=\"\(escapeAttribute(attachment.path))\" />")
            }
        }
        return parts.joined(separator: "\n\n")
    }

    private static func appendNonempty(_ value: String, to parts: inout [String]) {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty { parts.append(trimmed) }
    }

    private static func escapeAttribute(_ value: String) -> String {
        value
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "\"", with: "&quot;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
            .replacingOccurrences(of: "\t", with: "&#9;")
            .replacingOccurrences(of: "\r", with: "&#13;")
            .replacingOccurrences(of: "\n", with: "&#10;")
    }
}

private struct FileUploadResponse: Decodable {
    let path: String
    let name: String
    let mime: String
    let bytes: Int
}

public struct UploadedFile: Hashable, Sendable {
    public let path: String
    public let name: String

    public init(path: String, name: String) {
        self.path = path
        self.name = name
    }
}

private struct InstanceCapabilityResponse: Decodable {
    struct Entry: Decodable {
        struct Capabilities: Decodable { let images: Bool? }
        let instanceId: String
        let capabilities: Capabilities?
    }

    let instances: [Entry]
}

public struct CompanionClient: Sendable {
    public static let maximumImageUploadBytes = AttachmentPolicy.maximumImageBytes
    public static let maximumFileUploadBytes = AttachmentPolicy.maximumFileBytes
    public static let maximumFileDownloadBytes = AttachmentPolicy.maximumFileBytes

    public let connection: Connection
    let plusSessionID = UUID()
    private let token: String?
    private let session: URLSession
    private let requestTimeout: TimeInterval
    private var preserveNetworkErrors = false

    public var navigationReader: Self {
        var reader = self
        reader.preserveNetworkErrors = true
        return reader
    }

    public init(
        connection: Connection,
        token: String?,
        session: URLSession = .shared,
        requestTimeout: TimeInterval = 20
    ) {
        self.connection = connection
        self.token = token
        self.session = session
        self.requestTimeout = min(max(requestTimeout, 1), 150)
    }


    private func makeRequest(_ method: String, _ path: String, query: [URLQueryItem] = [], body: [String: Any]? = nil) throws -> URLRequest {
        if connection.pairedWithServer { try connection.requireServerTransport() }
        guard let base = connection.baseURL,
              var components = URLComponents(url: base, resolvingAgainstBaseURL: false)
        else { throw APIError.badURL }
        components.path = path
        components.queryItems = query.isEmpty ? nil : query
        guard let url = components.url else { throw APIError.badURL }

        var request = URLRequest(url: url)
        request.httpShouldHandleCookies = false
        request.httpMethod = method
        let chatSend = method == "POST" && (path.hasSuffix("/messages") || path.hasSuffix("/scoped-messages") || path.hasSuffix("/personal-messages"))
        request.timeoutInterval = token?.hasPrefix("sb_mobile_") == true && chatSend ? 120 : requestTimeout
        if chatSend, token?.hasPrefix("sb_mobile_") == true {
            request.setValue(String(Int64(Date().timeIntervalSince1970)), forHTTPHeaderField: "X-StartupBot-Phone-Time")
            request.setValue(TimeZone.autoupdatingCurrent.identifier, forHTTPHeaderField: "X-StartupBot-Time-Zone")
        }
        if let token {
            if token.hasPrefix("sb_mobile_"),
               connection.serverEnvironmentId != "startupbot-mobile:" + base.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/")) {
                throw APIError.badURL
            }
            if path.hasPrefix("/api/") { request.setValue("1", forHTTPHeaderField: "X-StartupBot-Transfer-Source") }
            if token.hasPrefix("sb_mobile_"),
               path == "/api/bots" || path.hasPrefix("/api/bots/") || path == "/api/account-agents" || path == "/api/account-groups" {
                request.setValue("2", forHTTPHeaderField: "X-StartupBot-Account-Roster")
            }
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            let filePart = path == "/api/opc" && body["action"] as? String == "memoryPart"
            request.httpBody = try JSONSerialization.data(withJSONObject: body, options: filePart ? .withoutEscapingSlashes : [])
        }
        return request
    }

    private func makeRequest<Body: Encodable>(
        _ method: String,
        _ path: String,
        encodedBody body: Body
    ) throws -> URLRequest {
        var request = try makeRequest(method, path)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(body)
        return request
    }

    @discardableResult
    private func send<T: Decodable>(_ request: URLRequest, as type: T.Type, mobileAuth: MobileAuthStep? = nil,
                                    beforeDispatch: @Sendable () async throws -> Void = {},
                                    recoverConflict: ((APIErrorBody) throws -> T?)? = nil) async throws -> T {
        let (data, response) = try await perform(request, beforeDispatch: beforeDispatch)
        if let mobileAuth, let http = response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
            throw mobileAuth.error(status: http.statusCode, body: data)
        }
        if let recoverConflict, (response as? HTTPURLResponse)?.statusCode == 409,
           let body = try? JSONDecoder().decode(APIErrorBody.self, from: data), let result = try recoverConflict(body) {
            return result
        }
        try Self.check(response, data)
        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            throw APIError.transport("The computer sent something this app couldn't read.")
        }
    }

    private func send(_ request: URLRequest) async throws {
        let (data, response) = try await perform(request)
        try Self.check(response, data)
    }

    public struct PairedSendRefusal: LocalizedError, Sendable {
        public let errorDescription: String?
    }

    private func sendForReceipt(_ request: URLRequest, pairedEvidence: [String: String]? = nil,
                                beforeDispatch: @Sendable () async throws -> Void) async throws -> SendReceipt {
        let (data, response) = try await perform(request, beforeDispatch: beforeDispatch)
        if let pairedEvidence, let token, !token.isEmpty, !token.hasPrefix("sb_mobile_"),
           connection.serverEnvironmentId?.hasPrefix("startupbot-mobile:") != true,
           let status = (response as? HTTPURLResponse)?.statusCode, status == 400 || status == 409,
           let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
           let reason = body["error"] as? String, !reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
           let evidence = body["pairedUnadmitted"] as? [String: String], evidence == pairedEvidence,
           body.count == 2 || (body.count == 3 && status == 409 &&
                ["spend_cap", "restarting", "moved"].contains(body["code"] as? String ?? "")) {
            throw PairedSendRefusal(errorDescription: reason)
        }
        try Self.check(response, data)
        guard let body = try? JSONDecoder().decode(SendReceiptBody.self, from: data) else {
            return .sent(threadId: nil, steered: false)
        }
        return body.receipt
    }

    private func perform(_ request: URLRequest, maximumBytes: Int = 64 * 1024 * 1024,
                         beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> (Data, URLResponse) {
        try await validateServerIdentity()
        try Task.checkCancellation()
        try await beforeDispatch()
        return try await performUnchecked(request, maximumBytes: maximumBytes)
    }

    private func validateServerIdentity() async throws {
        guard token != nil, let expected = connection.serverEnvironmentId else { return }
        guard try await environment().environmentId == expected else {
            throw APIError.status(code: 401, message: "This address belongs to a different server. Pair again to continue.")
        }
    }

    private func performUnchecked(_ request: URLRequest, maximumBytes: Int = 64 * 1024 * 1024) async throws -> (Data, URLResponse) {
        do {
            let (bytes, response) = try await session.bytes(for: request, delegate: CompanionRedirectPolicy.shared)
            defer { bytes.task.cancel() }
            let message = maximumBytes == Self.maximumFileDownloadBytes
                ? "That file is larger than 25 MB." : "The response exceeds this phone's safety limit."
            guard response.expectedContentLength <= maximumBytes else { throw APIError.transport(message) }
            var data = Data()
            if response.expectedContentLength > 0 { data.reserveCapacity(Int(response.expectedContentLength)) }
            for try await byte in bytes {
                guard data.count < maximumBytes else { throw APIError.transport(message) }
                data.append(byte)
            }
            try Task.checkCancellation()
            return (data, response)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            if Task.isCancelled { throw CancellationError() }
            if preserveNetworkErrors, let network = error as? URLError { throw network }
            throw APIError.transport(error.localizedDescription)
        }
    }

    static func check(_ response: URLResponse, _ data: Data) throws {
        guard let http = response as? HTTPURLResponse else { return }
        guard !(200...299).contains(http.statusCode) else { return }
        let message = try? JSONDecoder().decode(APIErrorBody.self, from: data).error
        throw APIError.status(code: http.statusCode, message: message)
    }


    /// Redeem a one-time pairing credential for a device token. The only call
    /// made without a device token.
    public static func pair(
        connection: Connection,
        credential: String,
        deviceName: String,
        pairRequestId: String? = nil,
        session: URLSession = .shared
    ) async throws -> PairResponse {
        let client = CompanionClient(connection: connection, token: nil, session: session)
        // A six-digit credential is an older desktop or manual entry. Keep
        // its field name for compatibility; new QR credentials use the
        // explicit field and are never persisted by the app.
        let key = credential.utf8.count == 6 && credential.utf8.allSatisfy({ (48...57).contains($0) })
            ? "code"
            : "credential"
        var body: [String: Any] = [key: credential, "deviceName": deviceName]
        if let pairRequestId { body["pairRequestId"] = pairRequestId }
        var pairRequest = try client.makeRequest(
            "POST",
            "/api/pair",
            body: body
        )
        pairRequest.timeoutInterval = 8
        return try await client.send(pairRequest, as: PairResponse.self)
    }

    /// Pair against the server's own sessions (`POST /api/auth/pair`). The
    /// answer is a bearer for the client scope; no cookie is asked for, so
    /// the token is the app's alone. `attemptId` makes a retry after a lost
    /// response idempotent for a minute, like the companion's request id.
    public static func pairWithServer(
        connection: Connection,
        code: String,
        label: String,
        attemptId: String = UUID().uuidString,
        session: URLSession = .shared
    ) async throws -> ServerPairResponse {
        try connection.requireServerTransport()
        let client = CompanionClient(connection: connection, token: nil, session: session)
        var request = try client.makeRequest(
            "POST",
            "/api/auth/pair",
            body: ["code": code, "label": label, "attemptId": attemptId]
        )
        request.timeoutInterval = 8
        return try await client.send(request, as: ServerPairResponse.self)
    }

    public func environment() async throws -> ServerEnvironment {
        try connection.requireServerTransport()
        var request = try makeRequest("GET", "/.well-known/openmausbot/environment")
        request.setValue(nil, forHTTPHeaderField: "Authorization")
        let (data, response) = try await performUnchecked(request, maximumBytes: 1024 * 1024)
        try Self.check(response, data)
        return try JSONDecoder().decode(ServerEnvironment.self, from: data)
    }

    public struct MobileLogin: Decodable, Sendable {
        public let connectionId: String
        public let token: String
        public let environment: ServerEnvironment
    }

    private func mobileRequest(_ path: String, body: [String: String]) throws -> URLRequest {
        guard token == nil, let origin = connection.activeEndpoint?.url, origin.hasPrefix("https://") else {
            throw APIError.badURL
        }
        var request = try makeRequest("POST", path, body: body)
        request.setValue(origin, forHTTPHeaderField: "Origin")
        request.setValue("companion", forHTTPHeaderField: "X-StartupBot-Client")
        return request
    }

    private struct MobileIssuer: Decodable {
        let issuer: String
        func accountURL() throws -> URL {
            guard issuer == NativeAccountLogin.issuer,
                  let parts = URLComponents(string: issuer), parts.scheme == "https",
                  let host = parts.host, !host.isEmpty, parts.user == nil, parts.password == nil,
                  parts.path.isEmpty, parts.query == nil, parts.fragment == nil,
                  let url = parts.url else { throw APIError.badURL }
            return url.appendingPathComponent("account")
        }
    }

    public struct MobileDevice: Decodable, Sendable {
        fileprivate let issuer: String
        let secret: String
        public let code: String
        public let desktopHandoff: Bool

        public func browserURL() throws -> URL {
            guard code.count == 10, code.allSatisfy({ "0123456789ABCDEF".contains($0) }),
                  secret.count == 64, secret.allSatisfy({ "0123456789abcdef".contains($0) }) else { throw APIError.badURL }
            let account = try MobileIssuer(issuer: issuer).accountURL()
            guard let url = URL(string: account.absoluteString + "#code=" + code) else { throw APIError.badURL }
            return url
        }
    }

    public func mobileSecurityURL() async throws -> URL {
        let request = try mobileRequest("/mobile/device/issuer", body: ["client": "companion"])
        return try await send(request, as: MobileIssuer.self, mobileAuth: .startDevice).accountURL()
    }

    // Probe without an email. Only an old gateway's absent issuer route
    // permits private codes. Never downgrade on invalid metadata or outages.
    public func usesPrivateEmailCodes() async throws -> Bool {
        do {
            _ = try await mobileSecurityURL()
            return false
        } catch let error as MobileAuthError where [401, 404].contains(error.status) {
            return true
        }
    }

    public func offersBrowserSignIn() async -> Bool {
        (try? await usesPrivateEmailCodes()) != true
    }

    public func startMobileDevice(email: String) async throws -> MobileDevice {
        let request = try mobileRequest("/mobile/device/start", body: ["client": "companion", "email": email])
        let device = try await send(request, as: MobileDevice.self, mobileAuth: .startDevice)
        _ = try device.browserURL()
        return device
    }

    public func pollMobileDevice(_ device: MobileDevice, email: String, allowDrafts: Bool) async throws -> MobileLogin? {
        _ = try device.browserURL()
        let request = try mobileRequest("/mobile/device/poll", body: [
            "client": "companion", "email": email, "code": device.code, "secret": device.secret,
            "desktopDrafts": allowDrafts ? "confirm" : "deny"
        ])
        let (data, response) = try await perform(request)
        guard let status = (response as? HTTPURLResponse)?.statusCode else { throw APIError.badURL }
        if status == 202 { return nil }
        guard status == 200 else { throw MobileAuthStep.verifyCode.error(status: status) }
        return try JSONDecoder().decode(MobileLogin.self, from: data)
    }

    public struct MobileCodeResponse: Decodable, Sendable {
        public let desktopHandoff: Bool
    }

    public func requestMobileCode(email: String) async throws -> MobileCodeResponse {
        try await send(mobileRequest("/mobile/code", body: ["client":"companion", "email":email]), as: MobileCodeResponse.self, mobileAuth: .requestCode)
    }

    public func mobileLogin(email: String, code: String, allowDrafts: Bool) async throws -> MobileLogin {
        let request = try mobileRequest("/mobile/login", body: ["client":"companion", "email":email, "otp":code, "desktopDrafts":allowDrafts ? "confirm" : "deny"])
        return try await send(request, as: MobileLogin.self, mobileAuth: .verifyCode)
    }

    public func companies(account: String, historyGeneration: Int,
                          beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> CompanyIndex {
        let index = try await send(historyRequest("/api/opc", ["action": "list", "account": account], historyGeneration),
                                   as: CompanyIndex.self, beforeDispatch: beforeDispatch)
        guard index.version >= 0, Set(index.companies.map(\.id)).count == index.companies.count,
              index.companies.allSatisfy({ !$0.id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
                  !$0.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty })
        else { throw URLError(.cannotParseResponse) }
        return index
    }
    public func companyRegistration(account: String, historyGeneration: Int, company: CompanyRecord, action: CompanyRegistrationRequest,
                                    beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> CompanyRegistrationSnapshot {
        let body = try action.body(account: account, company: company)
        var request = try historyRequest("/api/opc", body, historyGeneration)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        let result = try await send(request, as: CompanyRegistrationSnapshot.self, beforeDispatch: beforeDispatch)
        try action.verify(result, company: company)
        return result
    }

    func sendCompanyMemory<T: Decodable>(_ body: [String: Any], generation: Int,
                                         beforeDispatch: @Sendable () async throws -> Void) async throws -> T {
        try Task.checkCancellation()
        var request = try historyRequest("/api/opc", body, generation)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        return try await send(request, as: T.self, beforeDispatch: beforeDispatch)
    }

    public func company(account: String, historyGeneration: Int, action: CompanyAction,
                        beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> CompanyRecord {
        let body = try action.body(account: account)
        var request = try historyRequest("/api/opc", body, historyGeneration)
        if case .kenPlan = action { request.timeoutInterval = 180 }
        let result = try await send(request, as: CompanyRecord.self, beforeDispatch: beforeDispatch)
        if let id = body["id"] as? String, result.id != id { throw URLError(.cannotParseResponse) }
        if case let .rename(prior, _) = action {
            guard !result.revoked, result.revision == prior.revision + 1, result.name == (body["name"] as? String)
            else { throw URLError(.cannotParseResponse) }
        }
        try action.verifyMarketChange(result)
        if case let .kenOutcome(source, id, text) = action {
            guard result.id == source.id, result.revision > source.revision,
                  let draft = result.tasks.first(where: { $0.ken == true }), draft.id == id,
                  draft.status == "accepted", draft.outcome == text.trimmingCharacters(in: .whitespacesAndNewlines)
            else { throw URLError(.cannotParseResponse) }
        }
        if case let .kenPlan(source, model, question, contextFrom, includeOutcome, _) = action {
            let previous = source.tasks.filter { $0.ken == true }.map(\.id)
            let turns = result.tasks.filter { $0.ken == true }
            guard result.id == source.id, result.revision > source.revision,
                  let task = turns.first, task.kind == "ken", !task.id.isEmpty,
                  turns.dropFirst().map(\.id) == previous, !source.tasks.contains(where: { $0.id == task.id }),
                  task.after == previous.first, task.contextFrom == contextFrom,
                  task.outcomeFrom == (includeOutcome ? previous.first : nil),
                  !includeOutcome || turns.dropFirst().first?.outcome == source.tasks.first(where: { $0.ken == true })?.outcome,
                  task.question == question?.trimmingCharacters(in: .whitespacesAndNewlines),
                  task.model == model, task.modelCalls == 1,
                  task.status == (task.incomplete == true ? "rejected" : "review"),
                  let cost = task.providerCostMicros, cost >= 0,
                  !task.output.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            else { throw URLError(.cannotParseResponse) }
        }
        return result
    }

    public struct TodayActivity: Decodable, Sendable {
        public let opcAccount: String?
        public struct Reply: Decodable, Sendable { public let id, title: String; public let at: Int64 }
        public struct Receipt: Decodable, Sendable { public let id, title: String; public let scheduledFor, recordedAt: Int64 }
        public let lines: [Reply]
        public let moreLines: Int
        public let reminders: [Receipt]
    }

    public struct AiSchedule: Decodable, Identifiable, Sendable {
        public let id, prompt, time, timeZone, model: String
        public let remaining, active, version: Int
        public let expires, cap: Int64
    }
    public struct AiRun: Decodable, Sendable { public let routine, status: String; public let due: Int64; public let output: String? }
    public struct AiScheduleList: Decodable, Sendable { public let schedules: [AiSchedule]; public let runs: [AiRun] }
    public struct AiQuote: Decodable, Sendable {
        public let model, quoteId: String
        public let perRunMicros, totalMicros, nextAt, expires: Int64
    }
    public struct AiReceipt: Decodable, Sendable {
        public struct Entry: Decodable, Sendable { public let id, model: String; public let cap, expires: Int64; public let active: Int }
        public let schedule: Entry?
    }
    public struct AiInstruction: Sendable {
        public let prompt, time, timeZone: String
        public let runs: Int
        public init(prompt: String, time: String, timeZone: String, runs: Int) {
            self.prompt=prompt; self.time=time; self.timeZone=timeZone; self.runs=runs
        }
    }
    public func deviceTwinDraft(id: UUID, question: String, sources: [DeviceSource],
                                beforeDispatch: @Sendable () async throws -> Void) async throws -> String {
        struct Reply: Decodable { let draft: String }
        guard token?.hasPrefix("sb_mobile_") == true, !sources.isEmpty,
              sources.allSatisfy({ $0.scope == "twin" }) else { throw APIError.badURL }
        var request = try makeRequest("POST", "/api/device-twin/preview", body: [
            "connection":connection.id, "consent":"one-managed-twin-draft",
            "id":id.uuidString.lowercased(), "question":question, "localMemory":sources.map(\.wire)
        ])
        request.timeoutInterval = 120
        return try await send(request, as:Reply.self, beforeDispatch:beforeDispatch).draft
    }

    private func aiScheduleRequest<T: Decodable>(_ op: String, _ account: String, _ input: AiInstruction? = nil,
                                                 _ fields: [String: Any] = [:], as type: T.Type) async throws -> T {
        var body = fields
        body["account"] = account
        if let input { body["prompt"]=input.prompt; body["time"]=input.time; body["timeZone"]=input.timeZone; body["runs"]=input.runs }
        return try await send(makeRequest("POST","/api/ai-routines/"+op,body:body),as:type)
    }
    public func aiSchedules(_ account: String) async throws -> AiScheduleList { try await aiScheduleRequest("list",account,as:AiScheduleList.self) }
    public func aiReceipt(_ account: String, id: String) async throws -> AiReceipt {
        try await aiScheduleRequest("receipt",account,nil,["id":id],as:AiReceipt.self)
    }
    public func aiQuote(_ account: String, input: AiInstruction) async throws -> AiQuote {
        try await aiScheduleRequest("quote",account,input,["afterLogout":true],as:AiQuote.self)
    }
    public func enableAiSchedule(_ account: String,input: AiInstruction,id: String,quote: AiQuote) async throws -> AiScheduleList {
        try await aiScheduleRequest("enable",account,input,["id":id,"consent":"schedule-managed-ai-account","model":quote.model,
          "perRunMicros":quote.perRunMicros,"totalMicros":quote.totalMicros,"nextAt":quote.nextAt,"expires":quote.expires,
          "quoteId":quote.quoteId],as:AiScheduleList.self)
    }
    public func revokeAiSchedule(_ account: String,row: AiSchedule) async throws -> AiScheduleList {
        try await aiScheduleRequest("revoke",account,nil,["id":row.id,"version":row.version],as:AiScheduleList.self)
    }

    public struct ReminderList: Decodable, Sendable {
        public struct Schedule: Decodable, Sendable { public let id, title, time, timeZone: String; public let nextAt: Int64 }
        public let account: String?
        public let revision: Int
        public let reminders: [Schedule]
        public let canEdit: Bool?
    }

    public func engineQuota(account: String?, refresh: Bool) async throws -> EngineQuota {
        var request = try makeRequest("GET", account == nil ? "/api/limit-resets" : "/api/account-usage",
                                      query: refresh && account == nil ? [URLQueryItem(name: "refresh", value: "1")] : [])
        if account != nil { request.setValue("quota-v1", forHTTPHeaderField: "X-StartupBot-Usage") }
        let result = try await send(request, as: EngineQuota.self)
        guard result.account == account, account == nil || (account != "" && result.unit == "microUSD") else {
            throw URLError(.cannotParseResponse)
        }
        return result
    }

    public func dailyTokens(day: String) async throws -> DailyTokens {
        let query = [URLQueryItem(name: "from", value: day), URLQueryItem(name: "to", value: day),
                     URLQueryItem(name: "groupBy", value: "bot"), URLQueryItem(name: "splitBy", value: "model")]
        return try await send(makeRequest("GET", "/api/usage", query: query), as: DailyTokens.self)
    }

    public func workspaceReview(_ change: WorkspaceReview? = nil) async throws -> WorkspaceReview {
        let path = "/api/workspace-review"
        let request = try change.map { try makeRequest("POST", path, encodedBody: $0) } ?? makeRequest("GET", path)
        return try await send(request, as: WorkspaceReview.self)
    }

    public func mobileToday(since: Int64, beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> TodayActivity {
        try await send(makeRequest("GET", "/api/today", query: [URLQueryItem(name: "since", value: String(since))]),
                       as: TodayActivity.self, beforeDispatch: beforeDispatch)
    }

    public func mobileReminders(beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> ReminderList {
        try await send(makeRequest("GET", "/api/reminders"), as: ReminderList.self, beforeDispatch: beforeDispatch)
    }

    public func editMobileReminder(scope: ReminderList, id: String, title: String?, time: String, timeZone: String, updating: Bool = false) async throws -> ReminderList {
        if updating && (scope.canEdit != true || title == nil || !scope.reminders.contains(where: { $0.id == id })) { throw APIError.badURL }
        guard let account = scope.account else { throw APIError.badURL }
        var body: [String: Any] = ["account": account, "revision": scope.revision, "id": id]
        if let title {
            body["title"] = title
            body["time"] = time
            body["timeZone"] = timeZone
        }
        let path = updating ? "/api/reminders/update" : (title == nil ? "/api/reminders/remove" : "/api/reminders/create")
        return try await send(makeRequest("POST", path, body: body), as: ReminderList.self)
    }

    public struct MobileHistoryScope: Decodable, Sendable {
        public let draftPrompts: Bool?
        public let account: String
        public let historyGeneration: Int
    }

    public struct PlanUsage: Decodable, Sendable {
        public let period, name: String
        public let models: [String]
        public let end, allowance, used, pending, remaining: Int64
        public let active: Bool
        public let windows: [PlanWindow]?
        public let spendable: Int64?
        public var noticeAt: Int? = nil
        public var availableNow: Int64 { active ? (spendable ?? remaining) : 0 }

        public func selectedModel(_ choice: String) -> String {
            active && models.contains(choice) ? choice : ""
        }

        var valid: Bool {
            PlanWindow.valid(windows ?? [], available: availableNow, end: end)
                && (spendable.map { $0 >= 0 && $0 <= remaining } ?? true)
                && !period.isEmpty && !name.isEmpty && (!active || !models.isEmpty) && models.allSatisfy { !$0.isEmpty }
                && end > 0 && allowance > 0 && used >= 0 && pending >= 0
                && remaining == max(0, max(0, allowance - used) - pending)
        }
    }

    public struct PlanTurn: Decodable, Sendable {
        let account, task: String
        let steps: Int
        let continuation: String?
        public let done: Bool
        public let reply: String
        public let commercial: PlanUsage
    }

    private func historyRequest(_ path: String, _ body: [String: Any], _ generation: Int) throws -> URLRequest {
        guard generation >= 0 else { throw APIError.badURL }
        var request = try makeRequest("POST", path, body: body)
        request.setValue(String(generation), forHTTPHeaderField: "X-StartupBot-History-Generation")
        return request
    }

    public func planChat(account: String, plan: PlanUsage, model: String, text: String, prior: PlanTurn?, historyGeneration: Int,
                         initialTask: UUID = UUID(),
                         beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> PlanTurn {
        let step = prior?.steps ?? 0
        guard plan.active, plan.availableNow > 0, plan.models.contains(model), !account.isEmpty,
              !text.isEmpty, text.utf8.count <= 6000, step < 30,
              prior == nil || (prior?.account == account && prior?.commercial.period == plan.period && prior?.done == false)
        else { throw URLError(.badURL) }
        let task = prior?.task ?? initialTask.uuidString.lowercased()
        var body: [String: Any] = ["account": account, "period": plan.period, "operation": "step", "kind": "chat",
                                  "budget": 50000, "step": step, "task": task, "text": text, "model": model]
        body["continuation"] = prior?.continuation
        var request = try historyRequest("/api/commercial-work", body, historyGeneration)
        request.timeoutInterval = 300
        let turn = try await send(request, as: PlanTurn.self, beforeDispatch: beforeDispatch)
        guard turn.account == account, turn.task == task, turn.steps == step + 1,
              turn.done || turn.continuation?.isEmpty == false, turn.commercial.valid,
              turn.commercial.period == plan.period, !turn.reply.isEmpty else { throw URLError(.cannotParseResponse) }
        return turn
    }

    private func teamArchive(_ operation: String, _ account: String, _ period: String,
                             _ saved: PlanTeamReview.Saved? = nil, historyGeneration: Int,
                             beforeDispatch: @Sendable () async throws -> Void) async throws -> PlanTeamReview.Archive {
        var body: [String: Any] = ["account": account, "period": period, "kind": "kenTeam", "operation": operation]
        if operation == "recent" { body["showBrief"] = true }
        if let saved {
            guard saved.valid else { throw URLError(.badURL) }
            body["task"] = saved.task
            body["budget"] = saved.budget
        }
        let request = try historyRequest("/api/commercial-work", body, historyGeneration)
        let result = try await send(request, as: PlanTeamReview.Archive.self, beforeDispatch: beforeDispatch)
        guard result.account == account, result.commercial.period == period, result.commercial.valid, result.task == saved?.task
        else { throw URLError(.cannotParseResponse) }
        return result
    }

    public func savedTeams(account: String, period: String, historyGeneration: Int,
                         beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> [PlanTeamReview.Saved] {
        let result = try await teamArchive("recent", account, period, historyGeneration: historyGeneration, beforeDispatch: beforeDispatch)
        guard let jobs = result.jobs else { throw URLError(.cannotParseResponse) }
        return jobs.filter { $0.valid }
    }

    public func openTeam(_ saved: PlanTeamReview.Saved, account: String, period: String, historyGeneration: Int,
                         beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> PlanTeamReview {
        let result = try await teamArchive("restore", account, period, saved, historyGeneration: historyGeneration, beforeDispatch: beforeDispatch)
        return try PlanTeamReview.restored(result, owner: account, period: period, saved: saved)
    }

    public func deleteTeam(_ saved: PlanTeamReview.Saved, account: String, period: String, historyGeneration: Int,
                         beforeDispatch: @Sendable () async throws -> Void = {}) async throws {
        let result = try await teamArchive("forget", account, period, saved, historyGeneration: historyGeneration, beforeDispatch: beforeDispatch)
        guard result.stopped == true else { throw URLError(.cannotParseResponse) }
    }

    public func teamReview(_ review: PlanTeamReview, operation: PlanTeamReview.Operation,
                           account: String, plan: PlanUsage, correction: String? = nil, historyGeneration: Int,
                         beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> PlanTeamReview {
        let body = try review.body(operation, account: account, plan: plan, correction: correction)
        var request = try historyRequest("/api/commercial-work", body, historyGeneration)
        if operation == .step { request.timeoutInterval = 300 }
        let result = try await send(request, as: PlanTeamReview.Response.self, beforeDispatch: beforeDispatch)
        return try review.applying(result, operation: operation, correction: correction)
    }

    public struct PlanReply: Decodable, Sendable {
        let account, id: String
        public let reply: String
        public let commercial: PlanUsage
    }

    public func planReply(account: String, plan: PlanUsage, model: String, text: String, id: String, historyGeneration: Int,
                         beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> PlanReply {
        guard plan.active, plan.availableNow > 0, plan.models.contains(model), !account.isEmpty,
              !text.isEmpty, text.utf8.count <= 12000 else { throw URLError(.badURL) }
        let body = ["account": account, "id": id, "period": plan.period, "model": model, "text": text]
        var request = try historyRequest("/api/commercial-draft", body, historyGeneration)
        request.timeoutInterval = 300
        let result = try await send(request, as: PlanReply.self, beforeDispatch: beforeDispatch)
        guard result.account == account, result.id == id, result.commercial.period == plan.period,
              result.commercial.valid, !result.reply.isEmpty else { throw URLError(.cannotParseResponse) }
        return result
    }

    public struct AccountUsage: Decodable, Sendable {
        public struct Usage: Decodable, Sendable {
            public let settled, pending: Int64
        }
        public let account: String
        let unit: String
        public let commercial: PlanUsage?
        public let available: Int64
        public let expires: Int64?
        public let byokTodayUTC: Usage
        public let byokPendingBeforeTodayUTC: Int64?
        public let breakdown: [UsageSection]?
        public let openaiPending: [PendingOpenAIUsage]?

        private enum Keys: String, CodingKey { case account, unit, commercial, available, expires, byokTodayUTC, byokPendingBeforeTodayUTC, breakdown, openaiPending }

        public init(from decoder: Decoder) throws {
            let fields = try decoder.container(keyedBy: Keys.self)
            account = try fields.decode(String.self, forKey: .account)
            unit = try fields.decode(String.self, forKey: .unit)
            available = try fields.decode(Int64.self, forKey: .available)
            expires = try fields.decode(Int64?.self, forKey: .expires)
            commercial = try fields.decodeIfPresent(PlanUsage.self, forKey: .commercial)
            guard commercial?.valid != false else { throw URLError(.cannotParseResponse) }
            breakdown = try fields.decodeIfPresent([UsageSection].self, forKey: .breakdown)
            openaiPending = try fields.decodeIfPresent([PendingOpenAIUsage].self, forKey: .openaiPending)
            guard openaiPending?.allSatisfy({ $0.reserved >= 0 && !$0.model.isEmpty }) != false else {
                throw URLError(.cannotParseResponse)
            }
            byokTodayUTC = try fields.decode(Usage.self, forKey: .byokTodayUTC)
            byokPendingBeforeTodayUTC = fields.contains(.byokPendingBeforeTodayUTC)
                ? try fields.decode(Int64.self, forKey: .byokPendingBeforeTodayUTC) : nil
            guard (byokPendingBeforeTodayUTC ?? 0) >= 0 else { throw URLError(.cannotParseResponse) }
        }
    }

    public struct UpdateItem: Decodable, Sendable {
        public let pinned: Bool?
        public let reason: String?
        public let guide: Int64?
        public let title: String
        public let href: String
        public let topic: String
    }

    public struct ArticleAlert: Decodable, Sendable {
        public let profile: UpdateProfile?
        public let subscribed: Bool
        public let story: UpdateItem?
    }

    public struct UpdateProfile: Decodable, Sendable {
        public let owner: String
        public let revision: String
        public let settings: UpdatePreferences
    }

    public func recordQuestion(_ code: String, profile: UpdateProfile) async throws {
        struct Receipt: Decodable { let ok: Bool }
        let body = ["action":"pulse","key":"q." + code,"owner":profile.owner,"revision":profile.revision]
        let result = try await send(makeRequest("POST", "/api/discovery", body: body), as: Receipt.self)
        guard result.ok else { throw URLError(.cannotParseResponse) }
    }

    public func nextArticle(language: String) async throws -> ArticleAlert {
        try await send(makeRequest("POST", "/api/discovery", body: ["action":"next","lang":language]), as: ArticleAlert.self)
    }

    public struct UpdatePreferences: Codable, Sendable, Equatable {
        public var questions: Bool?
        public var less: [String]?
        public var alerts: Bool
        public var follow: [String]
        public var mute: [String]
        public var learn: Bool
        public var measure: Bool
        public var enabled: Bool
    }

    public struct Updates: Decodable, Sendable {
        public let owner: String
        public let revision: String
        public let settings: UpdatePreferences
        public let blog: [UpdateItem]
        public let news: [UpdateItem]
        public let edition: String?
        private let stories: [UpdateItem]?
        public var headlines: [UpdateItem] {
            if let stories { return Array(stories.prefix(5)) }
            var results: [UpdateItem] = []
            for index in 0..<5 {
                if news.indices.contains(index) { results.append(news[index]) }
                if blog.indices.contains(index) { results.append(blog[index]) }
            }
            return Array(results.prefix(5))
        }
        public let topics: [String: String]
        public let tip: String?
        public var profile: UpdateProfile {
            UpdateProfile(owner: owner, revision: revision, settings: settings)
        }
    }

    public struct AccountAppearance: Decodable, Sendable, Equatable {
        public let owner, home, mascot, homeRevision, mascotRevision: String
    }

    public func readAppearance() async throws -> AccountAppearance {
        try await send(makeRequest("POST", "/api/discovery", body: ["action": "appearance.read"]),
                       as: AccountAppearance.self)
    }

    public func saveAppearance(_ snapshot: AccountAppearance, home: Bool, value: String) async throws -> AccountAppearance {
        let body = ["action": "appearance.save", "owner": snapshot.owner,
                    "field": home ? "home" : "mascot", "value": value,
                    "revision": home ? snapshot.homeRevision : snapshot.mascotRevision]
        return try await send(makeRequest("POST", "/api/discovery", body: body), as: AccountAppearance.self)
    }

    public func updates(language: String) async throws -> Updates {
        let body = ["action": "read", "lang": language, "region": "auto"]
        return try await send(makeRequest("POST", "/api/discovery", body: body), as: Updates.self)
    }

    public func changeUpdates(_ snapshot: Updates, action: String, choices: UpdatePreferences? = nil, topic: String? = nil, guide: Int64? = nil, language: String? = nil) async throws {
        struct Result: Decodable { let ok: Bool }
        var body: [String: Any] = ["owner": snapshot.owner, "revision": snapshot.revision, "action": action]
        if let choices {
            body["preferences"] = ["follow": choices.follow, "mute": choices.mute, "less": choices.less ?? [], "questions": choices.questions ?? false, "learn": choices.learn, "measure": choices.measure, "alerts": choices.alerts] as [String: Any]
        }
        if let guide, let language {
            body["lang"] = language
            body["stamp"] = guide
        }
        if let topic {
            body["kind"] = "open"
            body["topic"] = topic
        }
        let result = try await send(makeRequest("POST", "/api/discovery", body: body), as: Result.self)
        guard result.ok else { throw URLError(.cannotParseResponse) }
    }

    public struct InvitationProfile: Decodable, Sendable {
        public let sender: String
        public let code: String?
        public let title: String?
    }

    public func retailConnection(_ action: RetailRequest) async throws -> RetailConnection {
        guard token?.hasPrefix("sb_mobile_") == true, connection.baseURL?.scheme == "https" else { throw APIError.badURL }
        var request = try makeRequest("POST", "/api/connections/retail", encodedBody: action)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = 65
        return try await send(request, as: RetailConnection.self, recoverConflict: action.recoverConflict)
    }

    public func zaloConnection(_ action: ZaloConnection.Request) async throws -> ZaloConnection {
        guard token?.hasPrefix("sb_mobile_") == true, connection.baseURL?.scheme == "https" else { throw APIError.badURL }
        var request = try makeRequest("POST", "/api/connections/zalo", body: action.body())
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = 45
        return try await send(request, as: ZaloConnection.self)
    }

    public func invitationProfile(locale: String) async throws -> InvitationProfile {
        guard token?.hasPrefix("sb_mobile_") == true else { throw APIError.badURL }
        var request = try makeRequest("GET", "/api/friend-invites")
        request.setValue(locale, forHTTPHeaderField: "X-StartupBot-Invite-Locale")
        return try await send(request, as: InvitationProfile.self)
    }

    public func inviteFriend(sender: String, email: String, lang: String) async throws {
        struct Response: Decodable { let accepted: Bool }
        guard token?.hasPrefix("sb_mobile_") == true else { throw APIError.badURL }
        let request = try makeRequest("POST", "/api/friend-invites", body: ["sender": sender, "email": email, "lang": lang])
        guard try await send(request, as: Response.self).accepted else { throw URLError(.cannotParseResponse) }
    }

    func mobilePlanBytes(_ operation: MobilePlusOperation,
                         beforeDispatch: @Sendable () async throws -> Void) async throws -> (URLSession.AsyncBytes, Bool) {
        guard token?.hasPrefix("sb_mobile_") == true, let origin = connection.activeEndpoint?.url,
              origin.hasPrefix("https://"), connection.serverEnvironmentId == "startupbot-mobile:" + origin else { throw APIError.badURL }
        var request = try makeRequest("POST", operation.path)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        let payload = try operation.body(sessionID: plusSessionID)
        request.httpBody = payload.data
        request.timeoutInterval = operation.stream ? 150 : 12
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(operation.contentType, forHTTPHeaderField: "Accept")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.setValue(String(operation.generation), forHTTPHeaderField: "X-StartupBot-History-Generation")
        try await validateServerIdentity()
        try Task.checkCancellation()
        try operation.requireUnexpired()
        try await beforeDispatch()
        try Task.checkCancellation()
        try operation.requireUnexpired()
        let (bytes, response) = try await session.bytes(for: request, delegate: CompanionRedirectPolicy.shared)
        if case .status = operation, let http = response as? HTTPURLResponse, http.url == request.url,
           [403, 404, 503].contains(http.statusCode) {
            bytes.task.cancel()
            if http.statusCode == 503 { throw MobilePlusStatusError.temporarilyUnavailable }
            throw MobilePlusStatusError.notOffered
        }
        guard let http = response as? HTTPURLResponse, http.url == request.url, http.statusCode == 200,
              http.mimeType == operation.contentType, http.expectedContentLength <= operation.limit else {
            bytes.task.cancel()
            throw URLError(.badServerResponse)
        }
        return (bytes, payload.historyTruncated)
    }

    public func accountUsage(_ account: String) async throws -> AccountUsage {
        var request = try makeRequest("GET", "/api/account-usage")
        request.setValue("models-v1", forHTTPHeaderField: "X-StartupBot-Usage")
        let result = try await send(request, as: AccountUsage.self)
        guard !account.isEmpty, result.account == account, result.unit == "microUSD" else {
            throw URLError(.cannotParseResponse)
        }
        return result
    }

    public func accountTranscript(thread: String? = nil, before: String? = nil, photo: String? = nil) async throws -> Transcript {
        let fields = [("thread", thread), ("before", before), ("photo", photo)]
        let query = fields.compactMap { name, value in value.map { URLQueryItem(name: name, value: $0) } }
        var request = try makeRequest("GET", "/api/account-history", query: query)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        return try await send(request, as: Transcript.self)
    }

    public func supportsDeletionReview(account: String) async throws -> Bool {
        struct Availability: Decodable {
            let version: Int
            let acceptanceState: String
            let maskedEmail: String
        }
        guard !account.isEmpty, connection.baseURL?.scheme == "https" else { return false }
        let request = try makeRequest("POST", "/api/account-deletion/preflight", body: ["account": account])
        let (data, response) = try await perform(request, maximumBytes: 4096)
        guard (response as? HTTPURLResponse)?.statusCode == 200,
              let status = try? JSONDecoder().decode(Availability.self, from: data) else { return false }
        return status.version == 1 && status.acceptanceState == "external_review_required" &&
            status.maskedEmail.utf8.count == 9 &&
            status.maskedEmail.range(of: #"^[A-Za-z0-9][*]{3}@[A-Za-z0-9][*]{3}$"#, options: .regularExpression) != nil
    }

    public func mobileHistoryScope() async throws -> MobileHistoryScope {
        try await mobileHistoryScope(beforeDispatch: {})
    }

    public func mobileHistoryScope(beforeDispatch: @Sendable () async throws -> Void) async throws -> MobileHistoryScope {
        var request = try makeRequest("GET", "/api/mobile-history")
        request.cachePolicy = .reloadIgnoringLocalCacheData
        return try await send(request, as: MobileHistoryScope.self, beforeDispatch: beforeDispatch)
    }

    public func setDraftPrompts(_ enabled: Bool, scope: MobileHistoryScope) async throws -> MobileHistoryScope {
        let body: [String: Any] = ["account": scope.account, "historyGeneration": scope.historyGeneration, "draftPrompts": enabled]
        let request = try makeRequest("POST", "/api/mobile-history/draft-prompts", body: body)
        return try await send(request, as: MobileHistoryScope.self)
    }

    public func eraseMobileHistory(_ scope: MobileHistoryScope, language: String) async throws {
        let body: [String: Any] = ["account": scope.account, "historyGeneration": scope.historyGeneration,
                                   "confirm": "erase-standalone-history"]
        var request = try makeRequest("POST", "/api/mobile-history/erase", body: body)
        request.setValue(language, forHTTPHeaderField: "Accept-Language")
        try await send(request)
    }

    public func logout() async throws {
        try await send(makeRequest("POST", "/api/auth/logout"))
    }

    /// Resolve the multi-address invite before consuming its credential.
    ///
    /// Health probes are non-mutating and run together, so a dead protected
    /// route cannot sit in front of another protected route for twenty
    /// seconds. Cleartext LAN/Bonjour routes are deliberately excluded unless
    /// that exact route is the user's preferred, explicit choice; neither a
    /// pairing credential nor the later bearer token is sprayed onto the
    /// current wifi merely because a private address was once advertised.
    /// Only the first response that identifies itself as StartupBot receives
    /// the one-time pairing POST. The request id makes that redemption safely
    /// replayable by newer desktop builds if its response is lost in transit.
    public static func pairFirstReachable(
        connection: Connection,
        credential: String,
        deviceName: String,
        pairRequestId: String = UUID().uuidString,
        session: URLSession = .shared
    ) async throws -> PairingOutcome {
        let automaticEndpoints = connection.automaticEndpoints
        let candidates = automaticEndpoints.map(connection.dialing)
        let attemptedRoutes = automaticEndpoints.map(\.url)
        var remaining = candidates
        while !remaining.isEmpty {
            guard let winner = await firstHealthy(in: remaining, session: session) else {
                throw PairingRouteError(attemptedHosts: attemptedRoutes)
            }
            remaining.remove(at: winner.offset)
            do {
                let response = try await pair(
                    connection: winner.connection,
                    credential: credential,
                    deviceName: deviceName,
                    pairRequestId: pairRequestId,
                    session: session
                )
                return PairingOutcome(response: response, connection: winner.connection)
            } catch let error as APIError {
                // Credential/client errors are authoritative and must not be
                // sprayed at another address. Transport failures and gateway
                // errors belong to this route, though — the Mac may even have
                // committed the device before the proxy failed. New desktops
                // replay this exact request id safely through a fallback.
                if case .transport = error { continue }
                if ConnectionAdvice.shouldTryAnotherRoute(after: error) { continue }
                throw error
            } catch {
                continue
            }
        }
        throw PairingRouteError(attemptedHosts: attemptedRoutes)
    }

    /// Probe every candidate together, but respect the advertised security
    /// order. A quick cleartext LAN response must not outrank an encrypted
    /// tailnet route that answers a moment later. A lower-priority result is
    /// selected as soon as every route before it has conclusively failed.
    private static func firstHealthy(
        in candidates: [Connection],
        session: URLSession
    ) async -> (offset: Int, connection: Connection)? {
        await withTaskGroup(
            of: (Int, Bool).self,
            returning: (offset: Int, connection: Connection)?.self
        ) { group in
            for (offset, candidate) in candidates.enumerated() {
                group.addTask {
                    (offset, await healthy(candidate, session: session))
                }
            }
            var results = [Bool?](repeating: nil, count: candidates.count)
            for await (offset, isHealthy) in group {
                results[offset] = isHealthy
                for priority in candidates.indices {
                    guard let resolved = results[priority] else { break }
                    if resolved {
                        group.cancelAll()
                        return (priority, candidates[priority])
                    }
                }
            }
            return nil
        }
    }

    private struct HealthIdentity: Decodable {
        let app: String
    }

    private static func healthy(_ connection: Connection, session: URLSession) async -> Bool {
        do {
            let client = CompanionClient(connection: connection, token: nil, session: session)
            var request = try client.makeRequest("GET", "/api/health")
            request.timeoutInterval = 4
            let (data, response) = try await session.data(for: request, delegate: CompanionRedirectPolicy.shared)
            guard !Task.isCancelled,
                  let http = response as? HTTPURLResponse,
                  (200...299).contains(http.statusCode),
                  try JSONDecoder().decode(HealthIdentity.self, from: data).app == "openmausbot"
            else { return false }
            return true
        } catch {
            return false
        }
    }


    /// Refresh the routes this already-paired phone can use. The sidecar owns
    /// this small authenticated response; it is not forwarded to the harness
    /// and it contains no account or pairing credential.
    public func connectionMetadata() async throws -> CompanionConnectionMetadata {
        try await send(
            try makeRequest("GET", "/api/companion/endpoints"),
            as: CompanionConnectionMetadata.self
        )
    }

    public func fleet(messages: Int? = 50) async throws -> Fleet {
        let query = messages.map { [URLQueryItem(name: "messages", value: String($0))] } ?? []
        return try await send(try makeRequest("GET", "/api/bots", query: query), as: Fleet.self)
    }

    public func fleetForHydration(messages limit: Int = 50) async throws -> (
        fleet: Fleet, waitingThreads: [String: ThreadPage]
    ) {
        try Task.checkCancellation()
        let fleet = try await fleet(messages: limit)
        return (fleet, try await waitingPages(for: fleet, limit: limit))
    }

    public func waitingPages(for fleet: Fleet, limit: Int) async throws -> [String: ThreadPage] {
        var waitingThreads: [String: ThreadPage] = [:]
        let owners = fleet.bots.map { ($0.threadId, $0.tasks ?? []) }
            + fleet.groups.map { ($0.threadId, $0.tasks ?? []) }
        for (selectedThreadId, tasks) in owners {
            for task in tasks where task.activity == "waiting-on-you"
                && task.threadId != selectedThreadId && waitingThreads[task.threadId] == nil {
                try Task.checkCancellation()
                waitingThreads[task.threadId] = try await messages(threadId: task.threadId, limit: limit)
            }
        }
        try Task.checkCancellation()
        return waitingThreads
    }

    public struct ScopedSendRefusal: LocalizedError, Sendable {
        public let errorDescription: String?
    }

    public struct DraftScope: Codable, Hashable, Sendable {
        public let account: String
        public let historyGeneration: Int
        public let threadInstance: UUID
    }

    public func draftScope(threadId: String) async throws -> DraftScope {
        guard Self.validRouteID(threadId) else { throw APIError.badURL }
        let request = try makeRequest("GET", "/api/threads/\(threadId)/messages",
                                      query: [URLQueryItem(name: "limit", value: "1")])
        let scope = try await send(request, as: DraftScope.self)
        guard !scope.account.isEmpty, scope.historyGeneration >= 0 else { throw APIError.badURL }
        return scope
    }

    public func messages(threadId: String, before: String? = nil, limit: Int = 50) async throws -> ThreadPage {
        var query = [URLQueryItem(name: "limit", value: String(limit))]
        if let before { query.append(URLQueryItem(name: "before", value: before)) }
        return try await send(try makeRequest("GET", "/api/threads/\(threadId)/messages", query: query), as: ThreadPage.self)
    }

    public func messages(threadId: String, around messageId: String, limit: Int = 50) async throws -> ThreadPage {
        let query = [
            URLQueryItem(name: "limit", value: String(limit)),
            URLQueryItem(name: "around", value: messageId),
        ]
        return try await send(try makeRequest("GET", "/api/threads/\(threadId)/messages", query: query), as: ThreadPage.self)
    }

    private func reviewRoute(_ thread:String,_ message:String,publishing:Bool=false)throws->String{
        guard !connection.pairedWithServer,let token,!token.isEmpty,!token.hasPrefix("sb_mobile_"),[thread,message].allSatisfy({v in (1...128).contains(v.utf8.count)&&v.utf8.allSatisfy{(48...57).contains($0)||(65...90).contains($0)||(97...122).contains($0)||$0==45||$0==95}})else{throw APIError.badURL}
        return "/api/companion/threads/"+thread+"/messages/"+message+(publishing ? "/private-page-publication-requests":"/page-publication-requests")
    }
    public func pageReviewCandidate(thread:String,message:String,publishing:Bool=false)async throws->PageReviewCandidate{
        let q=try await send(makeRequest("GET",reviewRoute(thread,message,publishing:publishing)),as:PageReviewCandidate.self);guard q.isValid&&(!publishing||q.hasPrivateManifest) else{throw APIError.badURL};return q
    }
    public func requestPageReview(thread:String,message:String,id:UUID,doc:String,rev:Int,visibility:PageReviewVisibility,manifest:String?=nil,publishing:Bool=false)async throws->MobilePageReviewReceipt{
        let path=try reviewRoute(thread,message,publishing:publishing)
        var body:[String:Any]=["requestId":id.uuidString.lowercased(),"expectedDoc":doc,"expectedRev":rev,"visibility":visibility.rawValue]
        if publishing{guard visibility == .owner,let manifest else{throw APIError.badURL};body["expectedManifest"]=manifest}
        let q=try await send(makeRequest("POST",path,body:body),as:MobilePageReviewReceipt.self);guard q.valid(publishing:publishing)&&q.rev==rev&&q.visibility==visibility else{throw APIError.badURL};return q
    }
    public func pageReviewReceipt(_ id:UUID,publishing:Bool=false)async throws->MobilePageReviewReceipt{
        guard !connection.pairedWithServer,let token,!token.isEmpty,!token.hasPrefix("sb_mobile_")else{throw APIError.badURL}
        let q=try await send(makeRequest("GET",(publishing ? "/api/companion/private-page-publication-requests/":"/api/companion/page-publication-requests/")+id.uuidString.lowercased()),as:MobilePageReviewReceipt.self);guard q.valid(publishing:publishing)&&q.id==id else{throw APIError.badURL};return q
    }

    public func search(_ query: String, limit: Int = 40) async throws -> [SearchHit] {
        let items = [
            URLQueryItem(name: "q", value: query),
            URLQueryItem(name: "limit", value: String(limit)),
        ]
        return try await send(try makeRequest("GET", "/api/search", query: items), as: SearchResponse.self).hits
    }

    public var hasAccountExportSession: Bool {
        guard token?.hasPrefix("sb_mobile_") == true, let origin = connection.activeEndpoint?.url,
              origin.hasPrefix("https://") else { return false }
        return connection.serverEnvironmentId == "startupbot-mobile:" + origin
    }

    public func export(threadId: String, format: String,
                       beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> TranscriptExport {
        guard !threadId.isEmpty, threadId.utf8.allSatisfy({
            (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45 || $0 == 95
        }) else { throw APIError.badURL }
        let request = try makeRequest(
            "GET",
            "/api/threads/\(threadId)/export",
            query: [URLQueryItem(name: "format", value: format)]
        )
        let (data, response) = try await perform(request, beforeDispatch: beforeDispatch)
        try Self.check(response, data)
        let http = response as? HTTPURLResponse
        if !hasAccountExportSession,
           http?.value(forHTTPHeaderField: "X-StartupBot-Transcript") != "published-page-v1" {
            throw URLError(.cannotParseResponse)
        }
        let fallback = "transcript.\(format == "json" ? "json" : "md")"
        let disposition = http?.value(forHTTPHeaderField: "Content-Disposition") ?? ""
        let filenamePart = disposition
            .split(separator: ";")
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .first { $0.lowercased().hasPrefix("filename=") }
        let filename = filenamePart.map {
            String($0.dropFirst("filename=".count)).trimmingCharacters(in: CharacterSet(charactersIn: "\""))
        } ?? fallback
        return TranscriptExport(
            data: data,
            filename: filename,
            contentType: http?.value(forHTTPHeaderField: "Content-Type") ?? "application/octet-stream"
        )
    }

    public func instances() async throws -> [Instance] {
        try await send(try makeRequest("GET", "/api/instances"), as: InstanceList.self).instances
    }

    public func imageCapableInstanceIDs() async throws -> Set<String> {
        let response = try await send(
            try makeRequest("GET", "/api/instances"),
            as: InstanceCapabilityResponse.self
        )
        return Set(response.instances.compactMap { entry in
            entry.capabilities?.images == true ? entry.instanceId : nil
        })
    }

    private func protectedTwinClient() throws -> CompanionClient {
        if connection.baseURL != nil, connection.activeEndpoint?.protectsCredentials == true { return self }
        guard let endpoint = connection.orderedEndpoints.first(where: \.protectsCredentials) else {
            throw APIError.transport("Use HTTPS or Tailscale to open AI Twin.")
        }
        return CompanionClient(connection: connection.dialing(endpoint), token: token, session: session, requestTimeout: requestTimeout)
    }

    public func aiTwin() async throws -> AiTwinStatus {
        let client = try protectedTwinClient()
        var request = try client.makeRequest("GET", "/api/ai-twin")
        request.timeoutInterval = 130
        return try await client.send(request, as: AiTwinStatus.self)
    }

    public func askAiTwin(_ profile: AiTwinProfile, question: String,
                          action: AiTwinAction, provider: AiTwinProvider?) async throws -> AiTwinAnswer {
        let client = try protectedTwinClient()
        var body: [String: Any] = ["id": profile.id, "revision": profile.revision, "question": question]
        if action != .exact {
            guard let provider else { throw APIError.transport("AI Twin has no enabled provider.") }
            body["key"] = provider.key
            body["useProvider"] = true
        }
        if action == .draft { body["useMemory"] = true }
        let method = action == .draft ? "preview" : "lookup"
        var request = try client.makeRequest("POST", "/api/ai-twin/\(method)", body: body)
        request.timeoutInterval = action == .exact ? 130 : 200
        return try await client.send(request, as: AiTwinAnswer.self, recoverConflict: { body in
            guard body.error == "twin_source_verifying", let state = body.verification,
                  ["scanning", "workspace_changed", "incomplete"].contains(state) else { return nil }
            return AiTwinAnswer(lesson: nil, draft: nil, match: nil, verification: state)
        })
    }

    public func config() async throws -> ConfigStatus {
        try await send(try makeRequest("GET", "/api/config"), as: ConfigStatus.self)
    }

    public func workspaceSharedFiles(botID: String, beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> WorkspaceSharedFiles {
        guard connection.mayReadWorkspaceInventory, WorkspaceInventoryPath.isBotID(botID), let token, !token.isEmpty,
              !token.hasPrefix("sb_mobile_"), !connection.pairedWithServer || token.hasPrefix("omb_sess_") else {
            throw APIError.transport("Workspace inventory unavailable for this connection.")
        }
        var request = try makeRequest("GET", "/api/bots/\(botID)/library/inventory")
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        let response = try await send(request, as: WorkspaceSharedFiles.self, beforeDispatch: beforeDispatch)
        return WorkspaceSharedFiles(files: Array(response.files.prefix(200)), limited: response.limited || response.files.count > 200)
    }
    public func workspaceTeamFiles(folder: String, beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> WorkspaceTeamFiles {
        guard connection.mayReadTeamFileInventory, WorkspaceInventoryPath.isCanonical(folder), let token, token.hasPrefix("omb_sess_") else {
            throw APIError.transport("Team files unavailable for this connection.")
        }
        var request = try makeRequest("GET", "/api/team-files", query: [URLQueryItem(name: "path", value: folder)])
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        return try await send(request, as: TeamInventoryWire.self, beforeDispatch: beforeDispatch).projected(expected: folder)
    }

    public func dashboardSavedApps(beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> DashboardSavedApps {
        guard connection.mayReadAppsDashboard, let token, !token.isEmpty, !token.hasPrefix("sb_mobile_") else { throw APIError.transport("Dashboard unavailable for this connection.") }
        var request = try makeRequest("GET", "/api/local-apps")
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        return try await send(request, as: DashboardSavedApps.self, beforeDispatch: beforeDispatch)
    }

    public func dashboardPublishedSites(beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> DashboardPublishedSites {
        guard connection.mayReadAppsDashboard, let token, !token.isEmpty, !token.hasPrefix("sb_mobile_") else { throw APIError.transport("Dashboard unavailable for this connection.") }
        var request = try makeRequest("GET", "/api/published-apps")
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        return try await send(request, as: DashboardPublishedSites.self, beforeDispatch: beforeDispatch)
    }

    public func nativeDataSummary(botID: String, beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> NativeDataSummary {
        let result: NativeDataSummary = try await nativeDataRead(botID: botID, method: "GET", suffix: "summary", body: nil, beforeDispatch: beforeDispatch)
        guard result.valid(botID: botID) else { throw APIError.transport("Invalid data summary.") }
        return result
    }

    public func nativeDataPreview(botID: String, selected: NativeDataTable, beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> NativeDataPreview {
        guard selected.valid else { throw APIError.transport("Invalid data table.") }
        let result: NativeDataPreview = try await nativeDataRead(botID: botID, method: "POST", suffix: "preview", body: ["ref": selected.ref], beforeDispatch: beforeDispatch)
        guard result.valid(botID: botID, selected: selected) else { throw APIError.transport("Invalid data preview.") }
        return result
    }

    private func nativeDataRead<T: Decodable>(botID: String, method: String, suffix: String, body: [String: Any]?, beforeDispatch: @Sendable () async throws -> Void) async throws -> T {
        guard connection.mayReadNativeData, let token, !token.isEmpty, !token.hasPrefix("sb_mobile_"), NativeDataPolicy.botID(botID) else { throw APIError.transport("Data tables unavailable for this connection.") }
        var request = try makeRequest(method, "/api/bots/\(botID)/data-\(suffix)", body: body)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        let (data, response) = try await perform(request, maximumBytes: NativeDataPolicy.maximumBytes, beforeDispatch: beforeDispatch)
        try Self.check(response, data)
        guard (response as? HTTPURLResponse)?.mimeType?.lowercased() == "application/json" else { throw APIError.transport("Invalid data response.") }
        return try JSONDecoder().decode(T.self, from: data)
    }

    public func connectorCatalog(beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> ConnectorCatalog {
        var request = try makeRequest("GET", "/api/connectors/catalog")
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
        return try await send(request, as: ConnectorCatalog.self, beforeDispatch: beforeDispatch)
    }

    public func allConnectorStatuses(beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> ConnectorStatuses {
        var request = try makeRequest("GET", "/api/connectors/connected")
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
        return try await send(request, as: ConnectorStatuses.self, beforeDispatch: beforeDispatch)
    }

    public func image(threadId: String, messageId: String) async throws -> Data {
        let imageRequest = try makeRequest("GET", "/api/threads/\(threadId)/messages/\(messageId)/image")
        let (data, response) = try await perform(imageRequest)
        try Self.check(response, data)
        return data
    }

    /// Fetch an app-owned file mentioned by one transcript message. The path
    /// still names the file on the paired computer, so it is sent in an
    /// authenticated JSON body rather than placed in the URL. The server
    /// verifies both message provenance and its attachment roots.
    public func downloadFile(
        threadId: String,
        messageId: String,
        path rawPath: String
    ) async throws -> DownloadedFile {
        guard Self.validRouteID(threadId), Self.validRouteID(messageId),
              case let .desktopFile(path) = LocalMessageLink.resolve(rawPath)
        else { throw APIError.badURL }
        let request = try makeRequest(
            "POST",
            "/api/threads/\(threadId)/messages/\(messageId)/file",
            body: ["path": path]
        )
        let (data, response) = try await perform(request, maximumBytes: Self.maximumFileDownloadBytes)
        try Self.check(response, data)
        guard let http = response as? HTTPURLResponse else {
            throw APIError.transport("The computer sent something this app couldn't read.")
        }
        if http.expectedContentLength > Self.maximumFileDownloadBytes ||
            data.count > Self.maximumFileDownloadBytes {
            throw APIError.transport("That file is larger than 25 MB.")
        }
        let disposition = http.value(forHTTPHeaderField: "Content-Disposition")
        let filename = Self.downloadFilename(from: disposition, fallbackPath: path)
        let rawContentType = http.value(forHTTPHeaderField: "Content-Type") ?? ""
        let contentType = AttachmentPolicy.validMIME(rawContentType)
            ? AttachmentPolicy.normalizedMIME(rawContentType)
            : "application/octet-stream"
        return DownloadedFile(data: data, filename: filename, contentType: contentType)
    }

    public func downloadFileForReview(_ target: NativeFileReviewTarget) async throws -> NativeFileReviewSnapshot {
        guard !connection.pairedWithServer, let token, !token.isEmpty, !token.hasPrefix("sb_mobile_") else { throw APIError.badURL }
        let request = try makeRequest("POST", "/api/threads/\(target.threadId)/messages/\(target.messageId)/file", body: ["path": target.path])
        let (data, response) = try await perform(request, maximumBytes: NativeFileReviewSnapshot.maximumBytes)
        try Self.check(response, data)
        guard let http = response as? HTTPURLResponse,
              http.expectedContentLength <= NativeFileReviewSnapshot.maximumBytes,
              let snapshot = NativeFileReviewSnapshot(target: target, data: data,
                filename: Self.downloadFilename(from: http.value(forHTTPHeaderField: "Content-Disposition"), fallbackPath: target.path),
                contentType: http.value(forHTTPHeaderField: "Content-Type") ?? "") else { throw APIError.transport("This file cannot be reviewed.") }
        return snapshot
    }

    public func sendFileReview(_ review: NativeFileReviewSend) async throws -> SendReceipt {
        guard !connection.pairedWithServer, let token, !token.isEmpty, !token.hasPrefix("sb_mobile_") else { throw APIError.badURL }
        let request = try makeRequest("POST", "/api/bots/\(review.target.botId)/messages/file-comment", body: review.body)
        let (data, response) = try await perform(request)
        try Self.check(response, data)
        guard let ack = try? JSONDecoder().decode(NativeFileReviewAck.self, from: data), let receipt = ack.receipt(for: review) else {
            throw APIError.transport("File review receipt missing.")
        }
        return receipt
    }

    private static func downloadFilename(from disposition: String?, fallbackPath: String) -> String {
        let parameters = disposition?.split(separator: ";").map {
            $0.trimmingCharacters(in: .whitespacesAndNewlines)
        } ?? []
        let encoded = parameters.first(where: { $0.lowercased().hasPrefix("filename*=") })
            .map { String($0.dropFirst("filename*=".count)) }
        let ordinary = parameters.first(where: { $0.lowercased().hasPrefix("filename=") })
            .map { String($0.dropFirst("filename=".count)) }
        let decodedEncoded = encoded.flatMap { value -> String? in
            let unquoted = value.trimmingCharacters(in: CharacterSet(charactersIn: "\""))
            let payload = unquoted.split(separator: "'", maxSplits: 2, omittingEmptySubsequences: false)
            let encodedValue = payload.count == 3 ? String(payload[2]) : unquoted
            return encodedValue.removingPercentEncoding
        }
        let candidate = decodedEncoded
            ?? ordinary?.trimmingCharacters(in: CharacterSet(charactersIn: "\""))
            ?? fallbackPath.components(separatedBy: CharacterSet(charactersIn: "/\\"))
                .last(where: { !$0.isEmpty })
            ?? "file"
        let basename = candidate.components(separatedBy: CharacterSet(charactersIn: "/\\"))
            .last(where: { !$0.isEmpty }) ?? "file"
        let cleaned = basename.unicodeScalars.map { scalar -> String in
            let code = scalar.value
            let isBidiControl = (0x202A...0x202E).contains(code) || (0x2066...0x2069).contains(code)
            return CharacterSet.controlCharacters.contains(scalar) || isBidiControl ? " " : String(scalar)
        }.joined().trimmingCharacters(in: .whitespacesAndNewlines)
        let shortened = boundedFilename(cleaned)
        return shortened.isEmpty || shortened == "." || shortened == ".." ? "file" : shortened
    }

    private static func boundedFilename(_ value: String, maximumUTF8Bytes: Int = 180) -> String {
        guard value.utf8.count > maximumUTF8Bytes else { return value }
        let pathExtension = (value as NSString).pathExtension
        let suffix = pathExtension.isEmpty ? "" : ".\(pathExtension)"
        if !suffix.isEmpty,
           suffix.utf8.count <= 32,
           suffix.utf8.count < maximumUTF8Bytes {
            let stem = String(value.dropLast(suffix.count))
            let prefix = utf8Prefix(stem, maximumBytes: maximumUTF8Bytes - suffix.utf8.count)
            if !prefix.isEmpty { return prefix + suffix }
        }
        return utf8Prefix(value, maximumBytes: maximumUTF8Bytes)
    }

    private static func utf8Prefix(_ value: String, maximumBytes: Int) -> String {
        var result = ""
        var bytes = 0
        for character in value {
            let piece = String(character)
            let pieceBytes = piece.utf8.count
            guard bytes + pieceBytes <= maximumBytes else { break }
            result.append(character)
            bytes += pieceBytes
        }
        return result
    }

    /// Fetch an app-owned avatar with the paired-device bearer token. Custom
    /// avatars never go through `AsyncImage`, which cannot attach that token.
    public func avatar(path: String) async throws -> Data {
        guard Self.validAvatarPath(path) else { throw APIError.badURL }
        let request = try makeRequest("GET", path)
        let (data, response) = try await perform(request)
        try Self.check(response, data)
        return data
    }

    private static func validAvatarPath(_ path: String) -> Bool {
        let prefix = "/api/attachments/"
        guard path.hasPrefix(prefix) else { return false }
        let name = path.dropFirst(prefix.count)
        guard let dot = name.lastIndex(of: "."), dot != name.startIndex else { return false }
        let stem = name[..<dot]
        let ext = name[name.index(after: dot)...]
        let validStem = !stem.isEmpty && stem.utf8.allSatisfy { byte in
            (48...57).contains(byte)
                || (65...90).contains(byte)
                || (97...122).contains(byte)
                || byte == 45
        }
        return validStem && ["png", "jpg", "gif", "webp"].contains(String(ext))
    }

    public func voices() async throws -> [Voice] {
        try await send(try makeRequest("GET", "/api/tts/voices"), as: VoiceListResponse.self).voices
    }

    public func reportOffers(bot: String, beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> [BusinessReportOffer] {
        guard Self.validRouteID(bot), token?.hasPrefix("sb_mobile_") != true else { throw APIError.badURL }
        let request = try makeRequest("GET", "/api/routines", query: [URLQueryItem(name: "reportBot", value: bot)])
        return try await send(request, as: ReportOffersResponse.self, beforeDispatch: beforeDispatch).offers.filter { $0.access != nil }
    }

    public func saveReport(_ draft: BusinessReportDraft, beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> Routine {
        guard token?.hasPrefix("sb_mobile_") != true else { throw APIError.badURL }
        let request = try makeRequest("POST", "/api/routines", body: draft.body())
        return try await send(request, as: RoutineResponse.self, beforeDispatch: beforeDispatch).routine
    }

    public func routines(beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> (routines: [Routine], runs: [RoutineRun]) {
        let response = try await send(try makeRequest("GET", "/api/routines"), as: RoutinesResponse.self, beforeDispatch: beforeDispatch)
        return (response.routines, response.runs)
    }

    public func botMemoryUsage(botID: String, beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> BotMemoryUsage {
        guard connection.mayReadBotMemoryUsage, WorkspaceInventoryPath.isBotID(botID), let token, !token.isEmpty,
              !token.hasPrefix("sb_mobile_"), !connection.pairedWithServer || token.hasPrefix("omb_sess_") else {
            throw APIError.transport("Memory usage unavailable for this connection.")
        }
        var request = try makeRequest("GET", "/api/bots/\(botID)/memory/capacity-summary")
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        let wire = try await send(request, as: BotMemoryUsageWire.self, beforeDispatch: beforeDispatch)
        guard wire.index.isValid else { throw APIError.transport("Invalid memory usage counters.") }
        return wire.index
    }

    public func installedSkills(botId: String) async throws -> InstalledSkillsSummary {
        guard !connection.pairedWithServer, connection.canAdminister, let token, !token.isEmpty,
              !token.hasPrefix("sb_mobile_"), (1...200).contains(botId.utf8.count),
              botId.utf8.allSatisfy({ (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45 || $0 == 95 })
        else { throw APIError.badURL }
        let (data, response) = try await perform(try makeRequest("GET", "/api/bots/\(botId)/skills-summary"), maximumBytes: 128 * 1024)
        try Self.check(response, data)
        let result = try JSONDecoder().decode(InstalledSkillsSummary.self, from: data)
        guard let summary = result.validated(for: botId) else { throw APIError.transport("Installed skills receipt invalid.") }
        return summary
    }

    public func overview(botId: String) async throws -> BotOverview {
        guard Self.validRouteID(botId) else { throw APIError.badURL }
        return try await send(try makeRequest("GET", "/api/bots/\(botId)/overview"), as: BotOverview.self)
    }

    private func workspaceRequest(_ path: String) throws -> URLRequest {
        guard connection.mayReadAppsDashboard, let token, !token.isEmpty,
              !token.hasPrefix("sb_mobile_"), !connection.pairedWithServer || token.hasPrefix("omb_sess_") else {
            throw APIError.transport("Workspace resources unavailable for this connection.")
        }
        var request = try makeRequest("GET", path)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        return request
    }

    public func workspaceSkills(botID: String, beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> WorkspaceSkills {
        guard Self.validRouteID(botID) else { throw APIError.badURL }
        return try await send(workspaceRequest("/api/bots/\(botID)/skills"), as: WorkspaceSkills.self, beforeDispatch: beforeDispatch)
    }

    public func workspaceMemoryCapacity(botID: String, beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> WorkspaceMemoryCapacity {
        guard Self.validRouteID(botID) else { throw APIError.badURL }
        return try await send(workspaceRequest("/api/bots/\(botID)/memory/capacity"), as: WorkspaceMemoryCapacity.self, beforeDispatch: beforeDispatch)
    }

    public func workspaceVaultIndex(beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> WorkspaceVaultIndex {
        try await send(workspaceRequest("/api/vault"), as: WorkspaceVaultIndex.self, beforeDispatch: beforeDispatch)
    }

    public func createBot(language: String? = nil, councilAdvisor: Bool = false) async throws -> Bot {
        var request = try makeRequest("POST", "/api/bots", body: councilAdvisor ? ["councilAdvisor": true, "useDefaults": false] : nil)
        if let language { request.setValue(language, forHTTPHeaderField: "Accept-Language") }
        return try await send(request, as: CreatedBot.self).bot
    }

    /// The paired-device profile contract is deliberately narrower than the
    /// desktop's general bot PATCH. No execution policy or provider secret can
    /// be reached through this request.
    public func updateProfile(botId: String, patch: BotProfilePatch) async throws -> Bot {
        return try await send(
            try makeRequest("PATCH", "/api/bots/\(botId)/profile", encodedBody: patch),
            as: BotResponse.self
        ).bot
    }

    public func updateModel(botId: String, selection: ModelSelection, threadId: String? = nil, botDefault: Bool = false) async throws -> Bot {
        guard Self.validRouteID(botId) else { throw APIError.badURL }
        if let threadId {
            guard Self.validRouteID(threadId) else { throw APIError.badURL }
            let model = try JSONSerialization.jsonObject(with: JSONEncoder().encode(selection))
            if botDefault {
                if hasAccountExportSession {
                    return try await send(try makeRequest("PATCH", "/api/bots/\(botId)/model", encodedBody: selection), as: BotResponse.self).bot
                }
                return try await send(
                    try makeRequest("PATCH", "/api/bots/\(botId)", body: [
                        "modelSelection": model, "requireAvailableModel": true,
                        "threadId": threadId, "keepThreadModels": true,
                    ]), as: BotResponse.self
                ).bot
            }
            return try await send(
                try makeRequest("PATCH", "/api/bots/\(botId)/tasks/\(threadId)", body: [
                    "modelSelection": model, "requireAvailableModel": true,
                ]),
                as: BotResponse.self
            ).bot
        }
        return try await send(
            try makeRequest("PATCH", "/api/bots/\(botId)/model", encodedBody: selection),
            as: BotResponse.self
        ).bot
    }

    public func uploadImage(
        data: Data,
        mime: String,
        uploadId: String? = nil,
        beforeDispatch: @Sendable () async throws -> Void = {}
    ) async throws -> String {
        let normalizedMime = mime.lowercased()
        guard Self.validUploadID(uploadId) else { throw APIError.badURL }
        guard AttachmentPolicy.imageMIMETypes.contains(normalizedMime),
              data.count <= Self.maximumImageUploadBytes
        else {
            throw APIError.transport("Choose a PNG, JPEG, GIF, or WebP image up to 10 MB.")
        }
        var request = try makeRequest(
            "POST",
            "/api/attachments",
            query: uploadId.map { [URLQueryItem(name: "uploadId", value: $0)] } ?? []
        )
        request.setValue(normalizedMime, forHTTPHeaderField: "Content-Type")
        request.httpBody = data
        let saved = try await send(request, as: AttachmentResponse.self, beforeDispatch: beforeDispatch)
        guard Self.validUploadedPath(saved.path) else {
            throw APIError.transport("The uploaded image could not be used.")
        }
        return saved.path
    }

    public func uploadAvatar(data: Data, mime: String) async throws -> String {
        let path = try await uploadImage(data: data, mime: mime)
        let name = URL(fileURLWithPath: path).lastPathComponent
        guard !name.isEmpty, !name.contains("/") else { throw APIError.transport("The uploaded image could not be used.") }
        return "/api/attachments/\(name)"
    }

    public func uploadFile(
        data: Data,
        name: String,
        mime: String,
        uploadId: String? = nil,
        beforeDispatch: @Sendable () async throws -> Void = {}
    ) async throws -> UploadedFile {
        let displayName = URL(fileURLWithPath: name).lastPathComponent
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let normalizedMime = mime.lowercased()
        guard Self.validUploadID(uploadId) else { throw APIError.badURL }
        guard !displayName.isEmpty,
              displayName.utf8.count <= 255,
              Self.validUploadMime(normalizedMime),
              data.count <= Self.maximumFileUploadBytes
        else {
            throw APIError.transport("Choose a file up to 25 MB with a valid filename.")
        }
        var request = try makeRequest(
            "POST",
            "/api/files",
            query: [URLQueryItem(name: "name", value: displayName)]
                + (uploadId.map { [URLQueryItem(name: "uploadId", value: $0)] } ?? [])
        )
        request.setValue(normalizedMime, forHTTPHeaderField: "Content-Type")
        request.httpBody = data
        let saved = try await send(request, as: FileUploadResponse.self, beforeDispatch: beforeDispatch)
        let returnedName = saved.name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard Self.validUploadedPath(saved.path), Self.validUploadedName(returnedName) else {
            throw APIError.transport("The uploaded file could not be used.")
        }
        return UploadedFile(path: saved.path, name: returnedName)
    }

    private static func validUploadMime(_ mime: String) -> Bool {
        guard !mime.isEmpty, mime.utf8.count <= 127, mime.contains("/") else { return false }
        return mime.utf8.allSatisfy { byte in
            (48...57).contains(byte) || (65...90).contains(byte) || (97...122).contains(byte)
                || [33, 35, 36, 38, 43, 45, 46, 47, 94, 95].contains(byte)
        }
    }

    private static func validUploadID(_ uploadId: String?) -> Bool {
        guard let uploadId else { return true }
        return UUID(uuidString: uploadId)?.uuidString == uploadId.uppercased()
    }

    private static func validUploadedPath(_ path: String) -> Bool {
        !path.isEmpty && path.utf8.count <= 4_096 && !path.contains("\0")
    }

    private static func validUploadedName(_ name: String) -> Bool {
        !name.isEmpty && name.utf8.count <= 255
            && !name.contains("/") && !name.contains("\\")
            && !name.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains)
    }

    public func generateAvatar(botId: String, prompt: String) async throws -> Bot {
        var request = try makeRequest(
            "POST", "/api/bots/\(botId)/avatar/generate",
            body: ["prompt": String(prompt.prefix(400))]
        )
        request.timeoutInterval = 150
        return try await send(
            request,
            as: GeneratedAvatarResponse.self
        ).bot
    }

    public func previewVoice(text: String, voiceId: String) async throws -> Data {
        let request = try makeRequest(
            "POST", "/api/tts/speak",
            body: ["text": String(text.prefix(500)), "voiceId": voiceId]
        )
        let (data, response) = try await perform(request)
        try Self.check(response, data)
        return data
    }

    public func createRoutine(_ input: RoutineInput) async throws -> Routine {
        guard input.schedule.type != .unknown else {
            throw APIError.transport("Choose a supported schedule before saving this routine.")
        }
        return try await send(
            try makeRequest("POST", "/api/routines", body: Self.routineBody(input)),
            as: RoutineResponse.self
        ).routine
    }

    public func updateRoutine(id: String, input: RoutineInput) async throws -> Routine {
        guard input.schedule.type != .unknown else {
            throw APIError.transport("Choose a supported schedule before saving this routine.")
        }
        return try await send(
            try makeRequest("PATCH", "/api/routines/\(id)", body: Self.routineBody(input)),
            as: RoutineResponse.self
        ).routine
    }

    public func setRoutineEnabled(id: String, enabled: Bool) async throws -> Routine {
        try await send(
            try makeRequest("PATCH", "/api/routines/\(id)", body: ["enabled": enabled]),
            as: RoutineResponse.self
        ).routine
    }

    public func runRoutine(id: String) async throws -> RoutineRun {
        try await send(try makeRequest("POST", "/api/routines/\(id)/run"), as: RoutineRunResponse.self).run
    }

    /// Only the new bounded cached projection. Never fall back to raw instances or limits on an older host.
    public func providerDiagnostics(beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> ProviderDiagnostics {
        guard let token, !token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, !token.hasPrefix("sb_mobile_"), connection.canAdminister,
              connection.serverEnvironmentId?.hasPrefix("startupbot-mobile:") != true else { throw APIError.badURL }
        let request = try makeRequest("GET", "/api/provider-diagnostics")
        try await validateServerIdentity()
        try Task.checkCancellation()
        try await beforeDispatch()
        try Task.checkCancellation()
        let (data, response) = try await performUnchecked(request, maximumBytes: 128 * 1024)
        try Self.check(response, data)
        let value = try JSONDecoder().decode(ProviderDiagnostics.self, from: data)
        guard value.valid else { throw APIError.transport("Could not read provider diagnostics.") }
        return value
    }

    public func routineCalendar(range: RoutineCalendarRange, beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> RoutineCalendarSnapshot {
        guard let token, !token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, !token.hasPrefix("sb_mobile_"),
              connection.serverEnvironmentId?.hasPrefix("startupbot-mobile:") != true else { throw APIError.badURL }
        let request = try makeRequest("GET", "/api/routines", query: [
            URLQueryItem(name: "from", value: String(range.from)), URLQueryItem(name: "to", value: String(range.toInclusive))
        ])
        try await validateServerIdentity()
        try Task.checkCancellation(); try await beforeDispatch(); try Task.checkCancellation()
        let (data, response) = try await performUnchecked(request, maximumBytes: 16 * 1024 * 1024)
        try Self.check(response, data)
        return try JSONDecoder().decode(RoutineCalendarWire.self, from: data).snapshot(for: range)
    }

    public func changeRoutineRun(id: String, action: RoutineRunAction,
                                 beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> RoutineRun {
        guard let token, !token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, !token.hasPrefix("sb_mobile_"),
              Self.validRouteID(id), connection.serverEnvironmentId?.hasPrefix("startupbot-mobile:") != true else { throw APIError.badURL }
        let request = try makeRequest("POST", "/api/routine-runs/\(id)/\(action.rawValue)")
        try await validateServerIdentity()
        try Task.checkCancellation()
        try await beforeDispatch()
        try Task.checkCancellation()
        let (data, response) = try await performUnchecked(request)
        try Self.check(response, data)
        let run = try JSONDecoder().decode(RoutineRunResponse.self, from: data).run
        guard run.id == id, action.acknowledged(run) else { throw APIError.transport("Could not confirm this action. Refresh and check the source before trying again.") }
        return run
    }

    public func deleteRoutine(id: String) async throws {
        try await send(try makeRequest("DELETE", "/api/routines/\(id)"))
    }

    private static func routineBody(_ input: RoutineInput) -> [String: Any] {
        var schedule: [String: Any] = ["type": input.schedule.type.rawValue]
        if let at = input.schedule.at { schedule["at"] = at }
        if let time = input.schedule.time { schedule["time"] = time }
        if let weekdays = input.schedule.weekdays { schedule["weekdays"] = weekdays }
        if let everyMinutes = input.schedule.everyMinutes { schedule["everyMinutes"] = everyMinutes }
        if let anchorAt = input.schedule.anchorAt { schedule["anchorAt"] = anchorAt }
        var body: [String: Any] = [
            "name": input.name, "prompt": input.prompt, "botId": input.botId,
            "runOn": input.runOn, "schedule": schedule, "durationMinutes": input.durationMinutes,
        ]
        if let timeoutMinutes = input.timeoutMinutes { body["timeoutMinutes"] = timeoutMinutes }
        else if input.clearTimeout { body["timeoutMinutes"] = NSNull() }
        if let enabled = input.enabled { body["enabled"] = enabled }
        return body
    }

    public func addAdvisors(to room: Room, advisors: [Bot], tasks: [String: String] = [:]) async throws -> Room {
        let ids = advisors.map(\.id)
        let models = advisors.map { [$0.id, $0.modelSelection.instanceId, $0.modelSelection.model] }
        let body: [String: Any] = ["expectedMemberIds": room.memberIds, "memberIds": room.memberIds + ids.filter { !room.memberIds.contains($0) },
                    "expectedKenBoardIds": room.kenBoardIds ?? [], "kenBoardIds": ids,
                    "expectedKenBoardModels": models, "expectedKenBoardTasks": room.kenBoardTasks ?? [:], "kenBoardTasks": tasks]
        return try await send(try makeRequest("PATCH", "/api/groups/\(room.id)", body: body), as: RoomResponse.self).group
    }

    private func requireAccountWorkspace() throws {
        guard connection.serverEnvironmentId?.hasPrefix("startupbot-mobile:") == true,
              token?.hasPrefix("sb_mobile_") == true else { throw APIError.badURL }
        try connection.requireServerTransport()
    }

    public func accountAgentRoster(beforeDispatch: @Sendable () async throws -> Void) async throws -> AccountAgentRoster {
        try requireAccountWorkspace()
        let result = try await send(makeRequest("GET", "/api/account-agents"), as: AccountAgentRoster.self, beforeDispatch: beforeDispatch)
        guard result.supported, result.bots.allSatisfy({ AccountWorkspaceContract.validID($0.id) }),
              Set(result.bots.map(\.id)).count == result.bots.count else { throw APIError.badURL }
        return result
    }

    public func createAccountAgents(count: Int, mascotBody: String?, requestID: UUID, history: MobileHistoryScope,
                                    beforeDispatch: @Sendable () async throws -> Void) async throws {
        try requireAccountWorkspace()
        guard (2...100).contains(count), !history.account.isEmpty, history.historyGeneration >= 0 else { throw APIError.badURL }
        let id = requestID.uuidString.lowercased()
        var body: [String: Any] = ["count": count, "requestId": id, "account": history.account,
                                   "historyGeneration": history.historyGeneration]
        if let mascotBody {
            guard mascotBody.range(of: #"^animal-[a-z]{1,40}$"#, options: .regularExpression) != nil else { throw APIError.badURL }
            body["mascotBody"] = mascotBody
        }
        struct Receipt: Decodable { let createdCount: Int; let requestId: String }
        let request = try makeRequest("POST", "/api/account-agents", body: body)
        let (data, response) = try await perform(request, maximumBytes: 4_096, beforeDispatch: beforeDispatch)
        try Self.check(response, data)
        guard (response as? HTTPURLResponse)?.statusCode == 200,
              let receipt = try? JSONDecoder().decode(Receipt.self, from: data),
              receipt.createdCount == count, receipt.requestId == id else { throw APIError.badURL }
    }

    public func createAccountAgent(name: String, requestID: UUID,
                                   beforeDispatch: @Sendable () async throws -> Void) async throws -> Bot {
        try requireAccountWorkspace()
        guard let name = AccountWorkspaceContract.validName(name) else { throw APIError.badURL }
        let result = try await send(makeRequest("POST", "/api/account-agents",
            body: ["name": name, "requestId": requestID.uuidString.lowercased()]), as: AccountAgentCreateReceipt.self, beforeDispatch: beforeDispatch).bot
        guard AccountWorkspaceContract.validID(result.id), AccountWorkspaceContract.validID(result.threadId),
              result.name == name, result.chiefOfStaff != true else { throw APIError.badURL }
        return result
    }

    public func accountGroupRoster(beforeDispatch: @Sendable () async throws -> Void) async throws -> AccountGroupRoster {
        try requireAccountWorkspace()
        let result = try await send(makeRequest("GET", "/api/account-groups"), as: AccountGroupRoster.self, beforeDispatch: beforeDispatch)
        guard result.supported else { throw APIError.badURL }
        return result
    }

    public func createAccountGroup(name: String, members: [String], responder: String, requestID: UUID,
                                   beforeDispatch: @Sendable () async throws -> Void) async throws -> AccountGroupDescriptor {
        try requireAccountWorkspace()
        guard let name = AccountWorkspaceContract.validName(name), members.count >= 2,
              Set(members).count == members.count, members.allSatisfy(AccountWorkspaceContract.validID),
              members.contains(responder) else { throw APIError.badURL }
        let body: [String: Any] = ["name": name, "memberIds": members, "defaultResponderId": responder,
                                    "requestId": requestID.uuidString.lowercased()]
        let result = try await send(makeRequest("POST", "/api/account-groups", body: body), as: AccountGroupCreateReceipt.self, beforeDispatch: beforeDispatch).group
        guard result.supported, result.name == name, result.memberIds == members,
              result.defaultResponder.botId == responder else { throw APIError.badURL }
        return result
    }

    public func accountGroupMessages(groupID: String, before: String? = nil, around: String? = nil,
                                     beforeDispatch: @Sendable () async throws -> Void) async throws -> AccountGroupPage {
        try requireAccountWorkspace()
        guard AccountWorkspaceContract.validID(groupID), before.map({ !$0.isEmpty && $0.utf8.count <= 256 }) != false else { throw APIError.badURL }
        var query = [URLQueryItem(name: "limit", value: around == nil ? "50" : "1")]
        if let around {
            guard before == nil, AccountWorkspaceContract.validID(around) else { throw APIError.badURL }
            query.append(URLQueryItem(name: "around", value: around))
        }
        if let before { query.append(URLQueryItem(name: "before", value: before)) }
        let result = try await send(makeRequest("GET", "/api/account-groups/\(groupID)/messages", query: query), as: AccountGroupPage.self, beforeDispatch: beforeDispatch)
        guard result.group.supported, result.group.id == groupID else { throw APIError.badURL }
        return result
    }

    public func accountGroupConsent(account: String, groupID: String,
                                    beforeDispatch: @Sendable () async throws -> Void) async throws -> AccountGroupConsentReceipt {
        try requireAccountWorkspace()
        guard !account.isEmpty, AccountWorkspaceContract.validID(groupID) else { throw APIError.badURL }
        var request = try makeRequest("GET", "/api/account-groups/\(groupID)/consent")
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        let result = try await send(request, as: AccountGroupConsentReceipt.self, beforeDispatch: beforeDispatch)
        guard result.valid(for: account, groupID: groupID) else { throw APIError.badURL }
        return result
    }

    public func setAccountGroupConsent(_ prior: AccountGroupConsentReceipt, accepted: Bool, groupID: String,
                                       beforeDispatch: @Sendable () async throws -> Void) async throws -> AccountGroupConsentReceipt {
        try requireAccountWorkspace()
        guard prior.valid(for: prior.account, groupID: groupID) else { throw APIError.badURL }
        let body: [String: Any] = ["account": prior.account, "version": prior.version, "revision": prior.revision, "accepted": accepted]
        let result = try await send(makeRequest("POST", "/api/account-groups/\(groupID)/consent", body: body), as: AccountGroupConsentReceipt.self, beforeDispatch: beforeDispatch)
        guard result.valid(for: prior.account, groupID: groupID), result.accepted == accepted, result.revision != prior.revision,
              !accepted || result.grantId != prior.grantId else { throw APIError.badURL }
        return result
    }

    public func sendAccountGroupMessage(group: AccountGroupDescriptor, text: String, responder: String,
                                        sendID: UUID, consent: AccountGroupConsentReceipt,
                                        beforeDispatch: @Sendable () async throws -> Void) async throws -> AccountGroupSendReceipt {
        try requireAccountWorkspace()
        guard group.supported, AccountWorkspaceContract.validText(text), group.memberIds.contains(responder),
              consent.valid(for: consent.account, groupID: group.id), consent.accepted, let grant = consent.grantId else { throw APIError.badURL }
        let body: [String: Any] = ["threadId": group.threadId, "text": text, "sendId": sendID.uuidString.lowercased(), "responderId": responder,
                                   "consent": ["version": consent.version, "grantId": grant]]
        let request = try makeRequest("POST", "/api/account-groups/\(group.id)/messages", body: body)
        return try await sendAcknowledged(request, sendId: sendID.uuidString.lowercased(), threadId: group.threadId,
                                          draftScope: nil, beforeDispatch: beforeDispatch)
    }

    public func stopAccountGroupMessage(group: AccountGroupDescriptor, sendID: UUID,
                                        beforeDispatch: @Sendable () async throws -> Void) async throws {
        try requireAccountWorkspace()
        guard group.supported, group.busy, group.mobileTurnId == sendID.uuidString.lowercased() else { throw APIError.badURL }
        let result = try await send(makeRequest("POST", "/api/account-groups/\(group.id)/interrupt",
            body: ["threadId": group.threadId, "turnId": sendID.uuidString.lowercased()]), as: AccountGroupStopReceipt.self, beforeDispatch: beforeDispatch)
        guard result.ok else { throw APIError.badURL }
    }

    public func createRoom(name: String?, memberIds: [String]) async throws -> Room {
        var body: [String: Any] = ["memberIds": memberIds]
        if let name, !name.trimmingCharacters(in: .whitespaces).isEmpty { body["name"] = name }
        return try await send(try makeRequest("POST", "/api/groups", body: body), as: CreatedRoom.self).group
    }

    public func assignSection(name: String, botIds: [String]) async throws -> [Bot] {
        try await send(
            try makeRequest(
                "POST",
                "/api/sidebar-sections",
                body: ["name": name, "botIds": botIds]
            ),
            as: SidebarSectionResponse.self
        ).bots
    }

    @discardableResult
    public func send(text: String, toBot botId: String, threadId: String? = nil,
                     beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> SendReceipt {
        var body = ["text": text]
        if let threadId { body["threadId"] = threadId }
        return try await sendForReceipt(try makeRequest("POST", "/api/bots/\(botId)/messages", body: body), beforeDispatch: beforeDispatch)
    }

    @discardableResult
    public func send(text: String, toRoom groupId: String, threadId: String? = nil,
                     beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> SendReceipt {
        var body = ["text": text]
        if let threadId { body["threadId"] = threadId }
        return try await sendForReceipt(try makeRequest("POST", "/api/groups/\(groupId)/messages", body: body), beforeDispatch: beforeDispatch)
    }

    static let alreadyDrained = "no such queued message"

    private struct SteerReply: Decodable {
        let steered: Bool?
        let queued: Bool?
    }

    public func steerQueued(_ queueId: String, botId: String, threadId: String) async throws -> Bool {
        guard Self.validRouteID(queueId), Self.validRouteID(botId), !threadId.isEmpty else { throw APIError.badURL }
        let reply = try await send(try makeRequest("POST", "/api/bots/\(botId)/queue/\(queueId)/steer",
                                                   body: ["threadId": threadId]), as: SteerReply.self)
        return reply.steered == true && reply.queued != true
    }

    public func cancelQueued(_ queueId: String, to destination: MessageDestination) async throws {
        guard Self.validRouteID(queueId) else { throw APIError.badURL }
        let route: String
        let threadId: String
        switch destination {
        case let .bot(id, thread):
            threadId = thread
            guard Self.validRouteID(id) else { throw APIError.badURL }
            route = "/api/bots/\(id)/queue/\(queueId)"
        case let .room(id, thread):
            threadId = thread
            guard Self.validRouteID(id) else { throw APIError.badURL }
            route = "/api/groups/\(id)/queue/\(queueId)"
        }
        do {
            try await send(try makeRequest("DELETE", route, body: ["threadId": threadId]))
        } catch let APIError.status(code, message) where code == 404 &&
            message?.localizedCaseInsensitiveContains(Self.alreadyDrained) == true {
            return
        } catch APIError.status(code: 404, message: _) {
            throw APIError.status(
                code: 404,
                message: "This computer is too old to take back a queued message. Update StartupBot on it."
            )
        }
    }

    @discardableResult
    public func send(
        text: String,
        to destination: MessageDestination,
        sendId: String,
        draftScope: DraftScope? = nil,
        requireAcknowledgement: Bool = false,
        approvedModel: String? = nil,
        localMemory: [DeviceSource] = [],
        beforeDispatch: @Sendable () async throws -> Void = {}
    ) async throws -> SendReceipt {
        let route: String
        let threadId: String
        switch destination {
        case let .bot(id, selectedThreadId):
            guard Self.validRouteID(id) else { throw APIError.badURL }
            route = "/api/bots/\(id)/" + (draftScope == nil ? "messages" : "scoped-messages")
            threadId = selectedThreadId
        case let .room(id, selectedThreadId):
            guard draftScope == nil else { throw APIError.badURL }
            guard Self.validRouteID(id) else { throw APIError.badURL }
            route = "/api/groups/\(id)/messages"
            threadId = selectedThreadId
        }
        guard Self.validRouteID(threadId), Self.validSendID(sendId) else { throw APIError.badURL }
        var body: [String: Any] = ["text": text, "threadId": threadId, "sendId": sendId]
        if let approvedModel {
            guard case .bot = destination, requireAcknowledgement,
                  connection.serverEnvironmentId?.hasPrefix("startupbot-mobile:") == true,
                  !approvedModel.isEmpty else { throw APIError.badURL }
            body["model"] = approvedModel
        }
        if case .bot = destination, requireAcknowledgement, !localMemory.isEmpty,
           connection.serverEnvironmentId?.hasPrefix("startupbot-mobile:") == true, DeviceSource.allowsChatMemory(text) {
            body["localMemory"] = localMemory.filter { $0.scope == "ken" || $0.scope == "personal" }.map(\.wire)
        }
        if let draftScope {
            body["account"] = draftScope.account
            body["historyGeneration"] = draftScope.historyGeneration
            body["threadInstance"] = draftScope.threadInstance.uuidString.lowercased()
        }
        let request = try makeRequest("POST", route, body: body)
        guard draftScope != nil || requireAcknowledgement else {
            var evidence = ["sendId": sendId, "threadId": threadId]
            switch destination {
            case let .bot(id, _): evidence["botId"] = id
            case let .room(id, _): evidence["groupId"] = id
            }
            return try await sendForReceipt(request, pairedEvidence: evidence, beforeDispatch: beforeDispatch)
        }
        _ = try await sendAcknowledged(request, sendId: sendId, threadId: threadId, draftScope: draftScope,
                                       beforeDispatch: beforeDispatch)
        return .sent(threadId: threadId, steered: false)
    }

    private func sendAcknowledged(_ request: URLRequest, sendId: String, threadId: String, draftScope: DraftScope?,
                                  beforeDispatch: @Sendable () async throws -> Void) async throws -> AccountGroupSendReceipt {
        let (data, response) = try await perform(request, beforeDispatch: beforeDispatch)
        if draftScope != nil || connection.serverEnvironmentId?.hasPrefix("startupbot-mobile:") == true,
           let status = (response as? HTTPURLResponse)?.statusCode, [400, 402, 409].contains(status) {
            struct Refusal: Decodable {
                struct Evidence: Decodable {
                    let sendId: String
                    let threadId: String
                    let scope: DraftScope?
                }
                let error: String
                let unadmitted: Evidence
            }
            if let refusal = try? JSONDecoder().decode(Refusal.self, from: data),
               !refusal.error.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
               refusal.unadmitted.sendId == sendId, refusal.unadmitted.threadId == threadId,
               refusal.unadmitted.scope == draftScope {
                throw ScopedSendRefusal(errorDescription: refusal.error)
            }
        }
        try Self.check(response, data)
        guard (response as? HTTPURLResponse)?.statusCode == 200,
              let ack = try? JSONDecoder().decode(AccountGroupSendReceipt.self, from: data),
              ack.ok, ack.threadId == threadId else {
            throw APIError.transport("The computer sent something this app couldn't read.")
        }
        return ack
    }

    public struct PersonalSendNotDispatched: Error {
        public let cause: APIError?

        fileprivate init(_ cause: APIError? = nil) { self.cause = cause }
    }

    /// This endpoint only accepts a server-bound credential. The phone never receives the key.
    public func sendPersonalText(_ text: String, bot: String, thread: String, id: String,
                                 scope: DraftScope?, retry: Bool, authorize: @MainActor @Sendable () -> Bool) async throws -> SendReceipt {
        guard Self.validRouteID(bot), Self.validRouteID(thread), UUID(uuidString: id) != nil,
              text.utf8.count <= 8192, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw APIError.badURL
        }
        let target: DraftScope
        if let scope { target = scope } else {
            do { target = try await draftScope(threadId: thread) }
            catch let error as APIError where !retry && !error.isUnauthorized {
                throw PersonalSendNotDispatched(error)
            }
        }
        if retry {
            let query = [URLQueryItem(name: "around", value: id.lowercased()), URLQueryItem(name: "limit", value: "1")]
            let lookup = try makeRequest("GET", "/api/threads/\(thread)/messages", query: query)
            do {
                let page = try await send(lookup, as: PersonalDelivery.self)
                guard page.matches(scope: target, id: id, text: text), await authorize() else {
                    throw APIError.status(code: 409, message: nil)
                }
                return .sent(threadId: thread, steered: false)
            } catch APIError.status(code: 404, message: _) {
                // An absent anchor can still race admission. Reuse the exact send ID.
                guard await authorize() else { throw CancellationError() }
            }
        }
        let path = "/api/bots/\(bot)/personal-"
        let model = "gpt-4o-mini-2024-07-18"
        var body: [String: Any] = [
            "account": target.account, "threadId": thread, "threadInstance": target.threadInstance.uuidString.lowercased(),
            "historyGeneration": target.historyGeneration, "id": id.lowercased(), "prompt": text,
            "model": model, "provider": "openai-direct", "payer": "personal", "storedKey": true
        ]
        let request: URLRequest
        let expiry: Int64
        do {
            let quote = try await send(makeRequest("POST", path + "quote", body: body), as: PersonalQuote.self, beforeDispatch: {
                guard await authorize() else { throw PersonalSendNotDispatched() }
            })
            guard await authorize(), !Task.isCancelled, quote.matches(model) else { throw PersonalSendNotDispatched() }
            body["approval"] = try PersonalApproval.proof(quote.confirmation)
            guard await authorize(), !Task.isCancelled, quote.matches(model) else { throw PersonalSendNotDispatched() }
            body["confirmation"] = quote.confirmation
            expiry = quote.tariff.expiresAt
            request = try makeRequest("POST", path + "messages", body: body)
        } catch let error as APIError where !retry && !error.isUnauthorized {
            throw PersonalSendNotDispatched(error)
        }
        let receipt = try await send(request, as: PersonalReceipt.self, beforeDispatch: {
            guard await authorize(), expiry > Int64(Date().timeIntervalSince1970 * 1000) else { throw PersonalSendNotDispatched() }
        })
        guard receipt.ok, receipt.threadId == thread, receipt.id == id.lowercased(),
              receipt.payer == "personal", receipt.provider == "openai-direct", receipt.model == model else {
            throw APIError.transport("Check chat history before sending again.")
        }
        return .sent(threadId: thread, steered: false)
    }

    private static func validRouteID(_ value: String) -> Bool {
        !value.isEmpty && value.utf8.allSatisfy { byte in
            (48...57).contains(byte) || (65...90).contains(byte) || (97...122).contains(byte)
                || byte == 45 || byte == 95
        }
    }

    private static func validSendID(_ value: String) -> Bool {
        (16...80).contains(value.utf8.count) && validRouteID(value)
    }

    public func respond(
        threadId: String,
        requestId: String,
        behavior: String,
        message: String? = nil,
        reviewedSha256: String? = nil
    ) async throws {
        var body: [String: Any] = ["requestId": requestId, "behavior": behavior]
        if let message { body["message"] = message }
        if let reviewedSha256 { body["reviewedSha256"] = reviewedSha256 }
        try await send(try makeRequest("POST", "/api/threads/\(threadId)/respond", body: body))
    }

    /// Remember a grant so the same tool stops asking. The harness decides
    /// the key and puts it on the card; the phone never derives its own.
    public func alwaysAllow(botId: String, key: String, threadId: String? = nil) async throws {
        var body = ["allowKey": key]
        if let threadId { body["threadId"] = threadId }
        try await send(try makeRequest("POST", "/api/bots/\(botId)/always-allow", body: body))
    }

    private struct ConnectorRemoval: Decodable { let removed: Int }

    static func validConnectorAccountID(_ value: String) -> Bool {
        (1...128).contains(value.utf8.count) && !value.hasPrefix("-") && !value.hasPrefix("_") && validConnectorSlug(value)
    }

    /// A confirmed single-account request never falls back to removing the service.
    public func disconnectConnectorAccount(card: ConnectorCard, account: ConnectorAccount,
                                           beforeDispatch: @Sendable () async throws -> Void) async throws -> Bool {
        let slug = card.slug
        guard let token, !token.isEmpty, !token.hasPrefix("sb_mobile_"), connection.canAdminister,
              !connection.pairedWithServer || token.hasPrefix("omb_sess_"),
              connection.serverEnvironmentId?.hasPrefix("startupbot-mobile:") != true,
              Self.validConnectorSlug(slug), Self.validConnectorAccountID(account.id) else { throw APIError.badURL }
        let fresh = try await allConnectorStatuses(beforeDispatch: beforeDispatch)
        guard fresh.permitsDisconnect(slug: slug, account: account) else { return false }
        let catalog = try await connectorCatalog(beforeDispatch: beforeDispatch)
        guard catalog.configured, catalog.cards.filter({ $0.slug == slug }) == [card] else { return false }
        let request = try makeRequest("DELETE", "/api/connectors/\(slug)/accounts/\(account.id)")
        let receipt = try await send(request, as: ConnectorRemoval.self, beforeDispatch: beforeDispatch)
        return receipt.removed == 1
    }

    public func authorizeConnector(slug: String, alias: String?, beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> URL {
        guard Self.validConnectorSlug(slug) else { throw APIError.badURL }
        let trimmed = alias?.trimmingCharacters(in: .whitespacesAndNewlines)
        let body: [String: String]?
        if let trimmed, !trimmed.isEmpty {
            body = ["alias": trimmed]
        } else {
            body = nil
        }
        let response = try await send(
            try makeRequest("POST", "/api/connectors/\(slug)/authorize", body: body),
            as: ConnectorAuthorizationResponse.self, beforeDispatch: beforeDispatch
        )
        guard let url = URL(string: response.url),
              url.scheme == "https", url.host?.isEmpty == false,
              url.user == nil, url.password == nil,
              url.port.map({ (1...65535).contains($0) }) ?? true
        else { throw APIError.badURL }
        return url
    }

    /// Matches the companion's `[\w-]+` toolkit route component. JavaScript
    /// `\w` is ASCII here; Unicode letters must not become a confusing 404.
    static func validConnectorSlug(_ value: String) -> Bool {
        !value.isEmpty && value.utf8.allSatisfy {
            (48...57).contains($0) || (65...90).contains($0) ||
                (97...122).contains($0) || $0 == 95 || $0 == 45
        }
    }

    public func toggleReaction(threadId: String, messageId: String, emoji: String) async throws -> Message {
        try await send(
            try makeRequest(
                "POST",
                "/api/threads/\(threadId)/messages/\(messageId)/reactions",
                body: ["emoji": emoji]
            ),
            as: MessageResponse.self
        ).message
    }

    public func saveDraftBlock(threadId: String, messageId: String, text: String, baseEditedAt: Double? = nil, beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> DraftBlockSaveReceipt {
        var request = try makeRequest("POST", "/api/draft-block", body: [
            "threadId": threadId, "messageId": messageId, "text": text,
        ])
        guard let revision = Int64(exactly: baseEditedAt ?? 0), revision >= 0 else { throw CancellationError() }
        request.setValue("\"draft-\(revision)\"", forHTTPHeaderField: "If-Match")
        return try await send(request, as: DraftBlockSaveReceipt.self, beforeDispatch: beforeDispatch)
    }

    public func edit(botId: String, messageId: String, text: String, threadId: String? = nil) async throws {
        var body = ["text": text]
        if let threadId { body["threadId"] = threadId }
        try await send(try makeRequest("POST", "/api/bots/\(botId)/messages/\(messageId)/edit", body: body))
    }

    public func setActiveBranch(botId: String, messageId: String, threadId: String? = nil) async throws -> String {
        var body = ["messageId": messageId]
        if let threadId { body["threadId"] = threadId }
        return try await send(
            try makeRequest("POST", "/api/bots/\(botId)/active-branch", body: body),
            as: ActiveBranchResponse.self
        ).activeLeafId
    }

    public func createTask(botId: String, title: String? = nil) async throws -> Bot {
        var body: [String: Any] = [:]
        if let title, !title.isEmpty { body["title"] = title }
        return try await send(try makeRequest("POST", "/api/bots/\(botId)/tasks", body: body), as: BotResponse.self).bot
    }

    public func switchTask(botId: String, threadId: String,
                           beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> Bot {
        try await send(try makeRequest("POST", "/api/bots/\(botId)/tasks/\(threadId)"), as: BotResponse.self, beforeDispatch: beforeDispatch).bot
    }

    public func moveTaskFolder(botId: String, threadId: String, projectId: String?, beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> Bool {
        guard let token, !token.isEmpty, !token.hasPrefix("sb_mobile_"),
              connection.serverEnvironmentId?.hasPrefix("startupbot-mobile:") != true else { throw APIError.badURL }
        let valid = { (id: String) in
            !id.isEmpty && id.utf8.allSatisfy {
                ($0 >= 48 && $0 <= 57) || ($0 >= 65 && $0 <= 90) ||
                ($0 >= 97 && $0 <= 122) || $0 == 45 || $0 == 95
            }
        }
        guard valid(botId), valid(threadId), projectId.map(valid) != false else { throw APIError.badURL }
        let value: Any = projectId.map { $0 as Any } ?? NSNull()
        let receipt = try await send(
            try makeRequest("PATCH", "/api/bots/\(botId)/tasks/\(threadId)", body: ["projectId": value]),
            as: ThreadFolderMoveReceipt.self, beforeDispatch: beforeDispatch)
        guard let move = receipt.folderMove else { return false }
        return receipt.bot.id == botId && receipt.task.threadId == threadId && receipt.task.projectId == projectId &&
            move.botId == botId && move.threadId == threadId && move.projectId == projectId
    }

    public func renameTask(botId: String, threadId: String, title: String) async throws {
        try await send(try makeRequest("PATCH", "/api/bots/\(botId)/tasks/\(threadId)", body: ["title": title]))
    }

    public func setThreadPreference(botId: String, threadId: String, preference: ThreadPreference) async throws -> Bot {
        let request = try makeRequest("PATCH", "/api/bots/\(botId)/tasks/\(threadId)", body: preference.patch)
        return try await send(request, as: BotResponse.self).bot
    }

    public func deleteTask(botId: String, threadId: String) async throws -> Bot {
        try await send(try makeRequest("DELETE", "/api/bots/\(botId)/tasks/\(threadId)"), as: BotResponse.self).bot
    }

    public func createTask(groupId: String, title: String? = nil) async throws -> Room {
        var body: [String: Any] = [:]
        if let title, !title.isEmpty { body["title"] = title }
        return try await send(try makeRequest("POST", "/api/groups/\(groupId)/tasks", body: body), as: RoomResponse.self).group
    }

    public func switchTask(groupId: String, threadId: String,
                           beforeDispatch: @Sendable () async throws -> Void = {}) async throws -> Room {
        try await send(try makeRequest("POST", "/api/groups/\(groupId)/tasks/\(threadId)"), as: RoomResponse.self, beforeDispatch: beforeDispatch).group
    }

    public func renameTask(groupId: String, threadId: String, title: String) async throws {
        try await send(try makeRequest("PATCH", "/api/groups/\(groupId)/tasks/\(threadId)", body: ["title": title]))
    }

    public func deleteTask(groupId: String, threadId: String) async throws -> Room {
        try await send(try makeRequest("DELETE", "/api/groups/\(groupId)/tasks/\(threadId)"), as: RoomResponse.self).group
    }

    public func interrupt(botId: String, threadId: String? = nil, turnId: String? = nil, language: String? = nil) async throws {
        var body = threadId.map { ["threadId": $0] }
        if let turnId { body?["turnId"] = turnId }
        var request = try makeRequest("POST", "/api/bots/\(botId)/interrupt", body: body)
        if let language { request.setValue(language, forHTTPHeaderField: "Accept-Language") }
        try await send(request)
    }

    public func provideCredential(
        botId: String,
        messageId: String,
        envelope: PhoneSecretEnvelope
    ) async throws {
        var request = try makeRequest(
            "POST",
            "/api/bots/\(botId)/secret-cards/\(messageId)/provide",
            encodedBody: envelope
        )

        request.timeoutInterval = 115
        try await send(request)
    }

    /// Mint a fresh interactive viewer for an existing cloud computer. The
    /// response URL is a bearer credential: the caller presents it directly
    /// and never stores it. The sidecar additionally requires this paired
    /// device's cloud-desktop capability to be enabled on the Mac.
    public func cloudDesktop(botId: String) async throws -> CloudDesktopSession {
        try await send(
            try makeRequest("POST", "/api/bots/\(botId)/computer/join"),
            as: CloudDesktopSession.self
        )
    }

    public func markRead(botId: String, threadId: String? = nil, throughId: String? = nil,
                         beforeDispatch: @Sendable () async throws -> Void = {}) async throws {
        var body = threadId.map { ["threadId": $0] }
        if let throughId {
            guard threadId?.isEmpty == false, !throughId.isEmpty else { throw APIError.badURL }
            body?["throughId"] = throughId
            if token?.hasPrefix("sb_mobile_") != true, connection.serverEnvironmentId?.hasPrefix("startupbot-mobile:") != true {
                body?["reason"] = "seen"
            }
        }
        let request = try makeRequest("POST", "/api/bots/\(botId)/read", body: body)
        let (data, response) = try await perform(request, beforeDispatch: beforeDispatch)
        try Self.check(response, data)
    }

    public func markRead(roomId: String, threadId: String? = nil, throughId: String? = nil,
                         beforeDispatch: @Sendable () async throws -> Void = {}) async throws {
        var body = threadId.map { ["threadId": $0] }
        body?["throughId"] = throughId
        let request = try makeRequest("POST", "/api/groups/\(roomId)/read", body: body)
        let (data, response) = try await perform(request, beforeDispatch: beforeDispatch)
        try Self.check(response, data)
    }


    /// URLSession timeoutIntervalForRequest measures idle time between received bytes, not total stream duration.
    private static let streaming: URLSession = {
        let configuration = URLSessionConfiguration.default
        configuration.timeoutIntervalForRequest = 90
        configuration.waitsForConnectivity = true
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: configuration)
    }()

    public func events(
        since cursor: String?,
        screens: Bool = false,
        streamingSession: URLSession? = nil
    ) throws -> AsyncThrowingStream<StreamFrame, Error> {
        var query = [URLQueryItem(name: "screens", value: screens ? "on" : "off")]
        if token?.hasPrefix("sb_mobile_") == true { query.append(URLQueryItem(name: "mobileStream", value: "1")) }
        if let cursor { query.append(URLQueryItem(name: "since", value: cursor)) }
        var streamRequest = try makeRequest("GET", "/api/events", query: query)
        streamRequest.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        streamRequest.timeoutInterval = 90
        return eventStream(request: streamRequest, session: streamingSession ?? Self.streaming, beforeConnect: { try await validateServerIdentity() })
    }
}

public struct DailyReminderDraft {
    public private(set) var id = UUID().uuidString
    public var title = ""
    public var time = "09:00"
    public let zone: String

    private var account: String?

    public init(zone: String) { self.zone = zone == "GMT" ? "UTC" : zone }

    public mutating func bind(account: String?) {
        guard self.account != account else { return }
        self = DailyReminderDraft(zone: zone)
        self.account = account
    }

    public mutating func acknowledge(id: String, title: String, time: String, zone: String) {
        guard self.id == id else { return }
        self.id = UUID().uuidString
        let current = self.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let saved = title.trimmingCharacters(in: .whitespacesAndNewlines)
        if current.utf8.elementsEqual(saved.utf8), self.time == time, self.zone == zone {
            self.title = ""
        }
    }
}

public struct PendingReminderRemoval {
    public let ticket = UUID()
    public let id: String
    public let scope: CompanionClient.ReminderList
    private let client: UUID

    public init(id: String, scope: CompanionClient.ReminderList, client: UUID) {
        self.id = id
        self.scope = scope
        self.client = client
    }

    public func matches(ticket: UUID?, list: CompanionClient.ReminderList?, client: UUID) -> Bool {
        guard let list, let account = scope.account else { return false }
        return self.ticket == ticket && self.client == client && list.account == account && list.revision == scope.revision &&
            list.reminders.contains { $0.id == id }
    }
}

extension CompanionClient {
    public func personalRouter(account: String, operation: PersonalRouter.Operation) async throws -> PersonalRouter {
        guard let base = connection.baseURL, base.scheme == "https", token?.hasPrefix("sb_mobile_") == true,
              !account.isEmpty else { throw URLError(.badURL) }
        let origin = base.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let body = try PersonalRouter.request(operation, account: account, origin: origin)
        var request = try makeRequest("POST", "/api/mobile-openrouter", body: body)
        if case .ask = operation { request.timeoutInterval = 120 }
        let response = try await send(request, as: PersonalRouter.self, recoverConflict: { error in
            if case .ask = operation, error.computerNeeded == true { throw PersonalRouter.ComputerNeeded() }
            return nil
        })
        try response.validate(operation, owner: account, origin: origin)
        return response
    }
}
