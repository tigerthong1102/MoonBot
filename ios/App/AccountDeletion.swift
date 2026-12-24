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

#if DEBUG && MOBILE_CHAT_FIXTURE && targetEnvironment(simulator)
final class DeletionPreviewProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        guard let url = request.url, url.host == "mobile.example.invalid" else {
            client?.urlProtocol(self, didFailWithError: URLError(.badURL))
            return
        }
        let body: String
        switch (request.httpMethod, url.path) {
        case ("GET", "/.well-known/openmausbot/environment"):
            body = #"{"environmentId":"startupbot-mobile:https://mobile.example.invalid","label":"Fixture"}"#
        case ("GET", "/api/mobile-history"):
            body = #"{"account":"preview","historyGeneration":1}"#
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
