// Modified for StartupBot.
import SwiftUI
import UserNotifications
import WebKit

struct InboxDestination: Identifiable {
    let id = UUID()
    let url: URL

    init?(room: String) {
        guard let identifier = UUID(uuidString: room), let origin = PersonalInboxView.origin,
              var parts = URLComponents(url: origin, resolvingAgainstBaseURL: false) else { return nil }
        parts.fragment = "room=" + identifier.uuidString.lowercased()
        guard let target = parts.url else { return nil }
        url = target
    }

    init?(link: URL) {
        guard let origin = PersonalInboxView.origin, link.user == nil, link.password == nil,
              link.fragment == nil, link.pathComponents.count >= 2 else { return nil }
        if link.scheme == "https", link.host == origin.host, (link.port ?? 443) == (origin.port ?? 443),
           link.pathComponents.count == 3, link.pathComponents[1] == "conversation" {
            self.init(room: link.lastPathComponent)
        } else if link.scheme == "startupbot", link.host == "messages", link.port == nil,
                  link.pathComponents.count == 2, link.query == nil {
            self.init(room: link.lastPathComponent)
        } else { return nil }
    }
}

private final class NoInboxRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

@MainActor
final class InboxDelivery: NSObject, ObservableObject, UIApplicationDelegate {
    static let shared = InboxDelivery()
    @Published var destination: InboxDestination?
    private var token: String?
    private var account: String?
    private var pending: Task<Void, Never>?

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        InboxDelivery.shared.token = deviceToken.map { String(format: "%02x", $0) }.joined()
        InboxDelivery.shared.refresh()
    }

    func refresh(account: String? = nil) {
        if let account { self.account = account }
        guard let user = self.account, let origin = PersonalInboxView.origin else { return }
        pending?.cancel()
        pending = Task {
            let settings = await UNUserNotificationCenter.current().notificationSettings()
            let allowed = [.authorized, .provisional, .ephemeral].contains(settings.authorizationStatus)
            if allowed && token == nil {
                UIApplication.shared.registerForRemoteNotifications()
                return
            }
            // Keep both the HttpOnly session and the device token out of page JavaScript.
            let cookies = await WKWebsiteDataStore.default().httpCookieStore.allCookies()
            let scoped = cookies.filter { $0.domain == origin.host && $0.isSecure }
            guard !Task.isCancelled, !scoped.isEmpty,
                  let endpoint = URL(string: allowed ? "/api/push-device" : "/api/push-device?remove=1", relativeTo: origin),
                  var components = URLComponents(url: origin, resolvingAgainstBaseURL: false) else { return }
            components.path = ""
            var request = URLRequest(url: endpoint.absoluteURL, timeoutInterval: 10)
            request.httpMethod = "POST"
            request.allHTTPHeaderFields = HTTPCookie.requestHeaderFields(with: scoped)
            request.setValue(components.string, forHTTPHeaderField: "Origin")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.setValue(user, forHTTPHeaderField: "X-Inbox-Sender")
            #if DEBUG
            let environment = "sandbox"
            #else
            let environment = "production"
            #endif
            let data: [String: Any] = ["v": 1, "platform": "apns", "environment": environment, "token": token ?? ""]
            request.httpBody = try? JSONSerialization.data(withJSONObject: allowed ? data : [:])
            let config = URLSessionConfiguration.ephemeral
            config.httpCookieStorage = nil
            let network = URLSession(configuration: config, delegate: NoInboxRedirect(), delegateQueue: nil)
            defer { network.finishTasksAndInvalidate() }
            _ = try? await network.data(for: request)
        }
    }
}
