import Foundation
import CompanionCore

enum AccountDeletion {
    static func destination(configured: String?, active: String?, environment: String?) -> URL? {
        guard let configured,
              let gateway = CompanionEndpoint(url: configured, kind: .hosted, priority: 0),
              active == gateway.url, environment == "startupbot-mobile:" + gateway.url,
              let url = URL(string: gateway.url) else { return nil }
        return url.appending(path: "mobile", directoryHint: .notDirectory)
    }
}

#if DEBUG && MOBILE_CHAT_FIXTURE
final class DeletionPreviewProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    private var companyCommand: [String: Any]? {
        let value: Any?
        if let data = request.httpBody {
            value = try? JSONSerialization.jsonObject(with: data)
        } else if let stream = request.httpBodyStream {
            stream.open()
            defer { stream.close() }
            value = try? JSONSerialization.jsonObject(with: stream, options: [])
        } else { return nil }
        return value as? [String: Any]
    }
    override func startLoading() {
        guard let url = request.url, url.host == "mobile.example.invalid" else {
            client?.urlProtocol(self, didFailWithError: URLError(.badURL))
            return
        }
        let body: String
        var status = 200
        let arguments = ProcessInfo.processInfo.arguments
        switch (request.httpMethod, url.path) {
        case ("GET", "/.well-known/openmausbot/environment"):
            body = #"{"environmentId":"startupbot-mobile:https://mobile.example.invalid","label":"Fixture"}"#
        case ("GET", "/api/account-history") where ProcessInfo.processInfo.arguments.contains("-history-preview"):
            if URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.contains(where: { $0.name == "thread" }) == true {
                body = #"{"messages":[{"id":"one","role":"user","text":"Keep the orchard notes","at":1789088800000}]}"#
            } else {
                body = #"{"threads":[{"id":"b34a1fad-a9f6-4691-88de-35c5319c1b50","title":"Orchard plans","updated":1789088800000}]}"#
            }
        case ("GET", "/api/threads/preview-icloud/messages") where ProcessInfo.processInfo.arguments.contains("-consent-preview"):
            body = #"{"messages":[],"hasMore":false}"#
        case ("POST", "/api/bots/preview-pepper/messages") where ProcessInfo.processInfo.arguments.contains("-consent-preview"):
            body = #"{"ok":true,"threadId":"preview-icloud"}"#
        case ("GET", "/api/mobile-history"):
            body = #"{"account":"preview","historyGeneration":\#(CompanyPreview.shared.historyGeneration)}"#
        case ("GET", "/api/account-usage") where arguments.contains("-usage-preview"):
            switch request.value(forHTTPHeaderField: "X-StartupBot-Usage") {
            case "models-v1":
                body = #"{"account":"preview","unit":"microUSD","available":8250000,"expires":null,"byokTodayUTC":{"settled":500000,"pending":0},"byokPendingBeforeTodayUTC":0}"#
            case "quota-v1":
                let now = Int64(Date.now.timeIntervalSince1970 * 1000)
                body = #"{"account":"preview","unit":"microUSD","checkedAt":\#(now),"engines":[{"engine":"openrouter","driver":"openrouter","name":"OpenRouter","blocked":false,"usedPercent":25,"available":3000000,"cap":4000000,"reserved":500000,"resetsAt":\#(now + 3600000)}]}"#
            default:
                body = ""
            }
        case ("POST", "/api/opc") where arguments.contains("-company-preview"):
            if request.value(forHTTPHeaderField: "X-StartupBot-History-Generation") == String(CompanyPreview.shared.historyGeneration) {
                (status, body) = CompanyPreview.shared.response(to: companyCommand ?? [:])
            } else {
                status = 409
                body = #"{"error":"history_changed"}"#
            }
        case ("POST", "/api/account-deletion/preflight") where ProcessInfo.processInfo.arguments.contains("-deletion-available"):
            body = #"{"version":1,"acceptanceState":"external_review_required","maskedEmail":"a***@b***"}"#
        default:
            body = ""
        }
        guard let response = HTTPURLResponse(url: url, statusCode: body.isEmpty ? 404 : status, httpVersion: nil, headerFields: nil) else {
            client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
            return
        }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}
#endif
