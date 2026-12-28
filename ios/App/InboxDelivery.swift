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

struct InboxPushSender {
    let defaults: UserDefaults
    private let key: String

    init(origin: URL, defaults: UserDefaults = .standard) {
        self.defaults = defaults
        key = "companion.inbox.sender." + origin.absoluteString
    }

    func resolve(_ account: String? = nil) -> String? {
        guard let sender = account ?? defaults.string(forKey: key),
              (1...128).contains(sender.utf8.count),
              sender.utf8.allSatisfy({ (48...57).contains($0) || (65...90).contains($0) ||
                  (97...122).contains($0) || $0 == 45 || $0 == 95 }) else { return nil }
        if account != nil { defaults.set(sender, forKey: key) }
        return sender
    }

    func received(_ status: Int, for sender: String) {
        if (status == 401 || status == 403) && resolve() == sender { defaults.removeObject(forKey: key) }
    }
}

@MainActor
final class InboxDelivery: NSObject, ObservableObject, UIApplicationDelegate {
    static let shared: InboxDelivery = {
        let delivery = InboxDelivery()
        NotificationCenter.default.addObserver(delivery, selector: #selector(messageSoundChanged(_:)),
                                               name: Notification.Name("startupbot.messageSoundChanged"), object: nil)
        return delivery
    }()
    @Published var destination: InboxDestination?
    private var token: String?
    private var account: String?
    private var pending: Task<Void, Never>?
    private var refreshQueued = false

    @objc private nonisolated func messageSoundChanged(_ notification: Notification) {
        Task { @MainActor [weak self] in self?.refresh() }
    }

    static func setMessageSound(on request: inout URLRequest, defaults: UserDefaults = .standard) {
        let enabled = defaults.bool(forKey: PrefKey.messageSound)
        request.setValue(enabled ? "1" : "0", forHTTPHeaderField: "X-Inbox-Message-Sound")
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        InboxDelivery.shared.token = deviceToken.map { String(format: "%02x", $0) }.joined()
        InboxDelivery.shared.refresh()
    }

    func refresh(account: String? = nil) {
        guard let origin = PersonalInboxView.origin else { return }
        let sender = InboxPushSender(origin: origin)
        guard let user = sender.resolve(account) else { return }
        self.account = user
        if pending != nil {
            refreshQueued = true
            return
        }
        pending = Task {
            defer {
                pending = nil
                if refreshQueued {
                    refreshQueued = false
                    refresh()
                }
            }
            let settings = await UNUserNotificationCenter.current().notificationSettings()
            guard self.account == user else { return }
            let allowed = [.authorized, .provisional, .ephemeral].contains(settings.authorizationStatus)
            if allowed && token == nil {
                UIApplication.shared.registerForRemoteNotifications()
                return
            }
            // Keep both the HttpOnly session and the device token out of page JavaScript.
            let cookies = await WKWebsiteDataStore.default().httpCookieStore.allCookies()
            let scoped = cookies.filter { $0.domain == origin.host && $0.isSecure }
            guard self.account == user, !Task.isCancelled, !scoped.isEmpty,
                  let endpoint = URL(string: allowed ? "/api/push-device" : "/api/push-device?remove=1", relativeTo: origin),
                  var components = URLComponents(url: origin, resolvingAgainstBaseURL: false) else { return }
            components.path = ""
            var request = URLRequest(url: endpoint.absoluteURL, timeoutInterval: 10)
            request.httpMethod = "POST"
            request.allHTTPHeaderFields = HTTPCookie.requestHeaderFields(with: scoped)
            request.setValue(components.string, forHTTPHeaderField: "Origin")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.setValue(user, forHTTPHeaderField: "X-Inbox-Sender")
            if allowed { Self.setMessageSound(on: &request) }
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
            guard let (_, response) = try? await network.data(for: request),
                  let http = response as? HTTPURLResponse, self.account == user, !refreshQueued else { return }
            sender.received(http.statusCode, for: user)
        }
    }
}
