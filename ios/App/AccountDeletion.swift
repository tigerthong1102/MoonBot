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
    private var isCompanyList: Bool {
        let value: Any?
        if let data = request.httpBody {
            value = try? JSONSerialization.jsonObject(with: data)
        } else if let stream = request.httpBodyStream {
            stream.open()
            defer { stream.close() }
            value = try? JSONSerialization.jsonObject(with: stream, options: [])
        } else { return false }
        return value as? [String: String] == ["action": "list", "account": "preview"]
    }
    override func startLoading() {
        guard let url = request.url, url.host == "mobile.example.invalid" else {
            client?.urlProtocol(self, didFailWithError: URLError(.badURL))
            return
        }
        let body: String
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
            body = #"{"account":"preview","historyGeneration":1}"#
        case ("GET", "/api/today") where arguments.contains("-company-preview"):
            body = #"{"opcAccount":"preview","lines":[],"moreLines":0,"reminders":[]}"#
        case ("GET", "/api/reminders") where arguments.contains("-company-preview"):
            body = #"{"account":"preview","revision":1,"reminders":[]}"#
        case ("POST", "/api/opc") where arguments.contains("-company-preview") && isCompanyList:
            if arguments.contains("-company-count-0") {
                body = #"{"version":1,"companies":[]}"#
            } else if arguments.contains("-company-count-1") {
                body = #"{"version":1,"companies":[{"id":"one","name":"Maple Studio"}]}"#
            } else {
                body = #"{"version":1,"companies":[{"id":"one","name":"Maple Studio"},{"id":"two","name":"River Studio"},{"id":"three","name":"Orchard Studio"}]}"#
            }
        case ("POST", "/api/account-deletion/preflight") where ProcessInfo.processInfo.arguments.contains("-deletion-available"):
            body = #"{"version":1,"acceptanceState":"external_review_required","maskedEmail":"a***@b***"}"#
        default:
            body = ""
        }
        guard let response = HTTPURLResponse(url: url, statusCode: body.isEmpty ? 404 : 200, httpVersion: nil, headerFields: nil) else {
            client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
            return
        }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}
#endif
