import SwiftUI

// MISA AMIS Accounting, ACT Open API "connect". This one-shot check neither
// imports accounting data nor grants an agent access to the returned token.
enum AccountingAccess {
    static let endpoint = URL(string: "https://actapp.misa.vn/api/oauth/actopen/connect")!

    static func valid(_ value: String, limit: Int) -> Bool {
        !value.isEmpty && value.utf8.count <= limit && value.utf8.allSatisfy { (33...126).contains($0) }
    }

    static func pastedCodes(_ text: String) -> (appID: String, company: String, code: String)? {
        guard text.utf8.count <= 9216 else { return nil }
        let fields = text.trimmingCharacters(in: .whitespacesAndNewlines)
            .split(omittingEmptySubsequences: false, whereSeparator: { $0.isNewline || $0 == "\t" })
            .map { $0.trimmingCharacters(in: .whitespaces) }
        guard fields.count == 3, valid(fields[0], limit: 128), valid(fields[1], limit: 256),
              valid(fields[2], limit: 8192) else { return nil }
        return (fields[0], fields[1], fields[2])
    }

    static func request(appID: String, company: String, code: String) throws -> URLRequest {
        guard valid(appID, limit: 128), valid(company, limit: 256), valid(code, limit: 8192) else {
            throw URLError(.badURL)
        }
        var req = URLRequest(url: endpoint, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
        req.httpMethod = "POST"
        req.httpShouldHandleCookies = false
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        req.httpBody = try JSONEncoder().encode(["app_id": appID, "org_company_code": company, "access_code": code])
        return req
    }

    static func accepted(_ payload: Data, status: Int, now: Date = Date()) -> Bool {
        struct ResultBody: Decodable { let Success: Bool; let Data: String }
        struct Token: Decodable { let access_token: String; let expired_time_ticks: Int64 }
        guard status == 200, payload.count <= 65536,
              let envelope = try? JSONDecoder().decode(ResultBody.self, from: payload), envelope.Success,
              let token = try? JSONDecoder().decode(Token.self, from: Data(envelope.Data.utf8)),
              valid(token.access_token, limit: 16384) else { return false }
        let seconds = token.expired_time_ticks / 10_000_000 - 62_135_596_800
        let current = now.timeIntervalSince1970
        let whole = current.rounded(.down)
        if Double(seconds) != whole { return Double(seconds) > whole }
        return Double(token.expired_time_ticks % 10_000_000) / 10_000_000 > current - whole
    }

    static func verify(_ request: URLRequest) async -> Bool {
        guard request.url == endpoint, request.httpMethod == "POST" else { return false }
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.timeoutIntervalForResource = 20
        #if DEBUG && MOBILE_CHAT_FIXTURE && targetEnvironment(simulator)
        if ProcessInfo.processInfo.arguments.contains("-store-preview") {
            // Never send credentials from a simulator preview to the vendor.
            guard let body = request.httpBody,
                  let fields = try? JSONDecoder().decode([String: String].self, from: body),
                  fields == ["app_id": "sample", "org_company_code": "demo", "access_code": "synthetic"]
            else { return false }
            config.protocolClasses = [AccountingPreviewProtocol.self]
        }
        #endif
        // Share the direct provider transport's redirect rejection only.
        let session = URLSession(configuration: config, delegate: DirectChatTransport(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        do {
            try Task.checkCancellation()
            let (bytes, response) = try await session.bytes(for: request)
            guard let http = response as? HTTPURLResponse, http.url == endpoint, http.statusCode == 200 else { return false }
            var data = Data()
            for try await byte in bytes {
                guard data.count < 65536 else { return false }
                data.append(byte)
            }
            return accepted(data, status: http.statusCode)
        } catch { return false }
    }
}

#if DEBUG && MOBILE_CHAT_FIXTURE && targetEnvironment(simulator)
private final class AccountingPreviewProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        guard let url = request.url,
              let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil) else {
            client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
            return
        }
        let ok = ProcessInfo.processInfo.arguments.contains("--startupbot-test-accounting-success")
        let body = ok
            ? #"{"Success":true,"Data":"{\"access_token\":\"fixture\",\"expired_time_ticks\":4102444800000000000}"}"#
            : #"{"Success":false,"Data":""}"#
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}
#endif

struct ConnectorAPIMatches {
    let accounting: Bool
    let direct: Bool
    var any: Bool { accounting || direct }

    init(_ query: String, locale: Locale = AppLanguage.currentLocale) {
        let tokens = query.split(whereSeparator: { $0.isWhitespace })
        func matches(_ names: String) -> Bool {
            tokens.allSatisfy { names.localizedStandardContains(String($0)) }
        }
        let finance = String(localized: LocalizedStringResource("Finance", table: "ConnectorDirectory", locale: locale))
        accounting = matches("MISA AMIS Kế toán Accounting API Finance " + finance)
        direct = DirectProvider.allCases.contains { matches($0.rawValue + " API") }
    }
}

struct AccountingConnectorRow: View {
    let scope: Session.ConnectorScope

    var body: some View {
        NavigationLink {
            AccountingCheck(scope: scope)
        } label: {
            HStack(spacing: CompanionSpacing.row) {
                VStack(alignment: .leading) {
                    Text(verbatim: "MISA AMIS Kế toán")
                    Text("Test connection", tableName: "ConnectAPI").font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                Image(systemName: "plus").accessibilityHidden(true)
            }
            .frame(minHeight: CompanionSpacing.tapTarget)
            .contentShape(Rectangle())
        }
        .accessibilityIdentifier("catalog-misa-api")
    }
}

struct ConnectorAPIRows: View {
    @EnvironmentObject private var session: Session
    let query: String
    let openDirect: (Session.ConnectorScope) -> Void
    var body: some View {
        if let scope = session.apiEntryScope, ConnectorAPIMatches(query).direct {
            Section {
                Button { openDirect(scope) } label: {
                    Label {
                        Text("Chat with your API key", tableName: "DirectChat")
                    } icon: { Image(systemName: "plus.circle") }
                        .frame(maxWidth: .infinity, minHeight: CompanionSpacing.tapTarget, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .accessibilityIdentifier("direct-chat-open")
            } header: { Text(verbatim: "API") }
        }
    }
}

private struct AccountingCheck: View {
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var phase
    @Environment(\.dismiss) private var dismiss
    @State private var original: Session.ConnectorScope
    @AccessibilityFocusState private var resultFocused: Bool

    init(scope: Session.ConnectorScope) {
        _original = State(initialValue: scope)
    }
    @State private var appID = ""
    @State private var company = ""
    @State private var code = ""
    @State private var operation: Task<Void, Never>?
    @State private var verified: Bool?
    @State private var pasteFailed = false
    @State private var pasteID = UUID()

    private func clear() {
        pasteID = UUID()
        pasteFailed = false
        operation?.cancel()
        operation = nil
        appID = ""
        company = ""
        code = ""
        verified = nil
    }

    private func test() {
        guard operation == nil, phase == .active, session.apiEntryScope == original,
              let req = try? AccountingAccess.request(appID: appID, company: company, code: code) else { return }
        clear()
        operation = Task { @MainActor in
            guard !Task.isCancelled, phase == .active, session.apiEntryScope == original else { return }
            let result = await AccountingAccess.verify(req)
            guard !Task.isCancelled, phase == .active, session.apiEntryScope == original else { return }
            verified = result
            operation = nil
        }
    }

    private var setupHelp: some View {
        let generation = pasteID
        return Section {
            HStack {
                Text("Paste all three codes at once, one per line in the order shown.", tableName: "ConnectAPI")
                    .font(.callout)
                Spacer()
                PasteButton(payloadType: String.self) { items in
                    guard generation == pasteID, phase == .active, session.apiEntryScope == original,
                          operation == nil, appID.isEmpty, company.isEmpty, code.isEmpty else { return }
                    verified = nil
                    guard items.count == 1, let fields = AccountingAccess.pastedCodes(items[0]) else {
                        pasteFailed = true
                        return
                    }
                    pasteFailed = false
                    (appID, company, code) = fields
                }
                .disabled(!appID.isEmpty || !company.isEmpty || !code.isEmpty)
                .accessibilityIdentifier("misa-paste")
            }
            if pasteFailed {
                Text("Check that you copied all three codes, one per line.", tableName: "ConnectAPI")
                    .font(.callout.weight(.medium))
            }
            Link(destination: URL(string: "https://helpact.misa.vn/kb/lap-chung-tu-hach-toan-tu-du-lieu-ket-noi-voi-cac-ung-dung-khac-qua-api/")!) {
                Text("Where do I find the codes?", tableName: "ConnectAPI")
            }
            .disabled(!appID.isEmpty || !company.isEmpty || !code.isEmpty)
        }
    }

    var body: some View {
        Form {
            if operation == nil && verified != true {
                setupHelp
            }
            Section {
                SecureField(text: $appID) { Text("App ID", tableName: "ConnectAPI") }.accessibilityIdentifier("misa-app")
                SecureField(text: $company) { Text("Company code", tableName: "ConnectAPI") }.accessibilityIdentifier("misa-company")
                SecureField(text: $code) { Text("Connection code", tableName: "ConnectAPI") }.accessibilityIdentifier("misa-code")
            } footer: {
                Text("Send these codes to MISA once to verify access. No codes or tokens are saved.", tableName: "ConnectAPI")
            }
            .disabled(operation != nil)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            if operation != nil {
                ProgressView { Text("Test connection", tableName: "ConnectAPI") }
                Button("Cancel") { clear() }
            } else {
                Button(action: test) { Text("Test connection", tableName: "ConnectAPI") }
                    .accessibilityIdentifier("misa-test")
                    .disabled(!AccountingAccess.valid(appID, limit: 128) || !AccountingAccess.valid(company, limit: 256)
                              || !AccountingAccess.valid(code, limit: 8192) || session.apiEntryScope != original)
                if let verified, appID.isEmpty, company.isEmpty, code.isEmpty {
                    Group {
                        if verified { Text("Access verified. Nothing was saved.", tableName: "ConnectAPI") }
                        else { Text("Could not verify access. Check the codes and try again.", tableName: "ConnectAPI") }
                    }
                    .accessibilityFocused($resultFocused)
                    .onAppear { resultFocused = true }
                }
            }
        }
        .navigationTitle(Text(verbatim: "MISA AMIS Kế toán"))
        .navigationBarTitleDisplayMode(.inline)
        .privacySensitive()
        .opacity(phase == .active ? 1 : 0)
        .onChange(of: appID) { _, v in if !v.isEmpty { verified = nil; pasteFailed = false } }
        .onChange(of: company) { _, v in if !v.isEmpty { verified = nil; pasteFailed = false } }
        .onChange(of: code) { _, v in if !v.isEmpty { verified = nil; pasteFailed = false } }
        .onDisappear { clear() }
        .onChange(of: phase) { _, current in if current != .active { clear() } }
        .onChange(of: session.apiEntryScope, initial: true) { _, current in
            if current != original { clear(); dismiss() }
        }
    }
}
