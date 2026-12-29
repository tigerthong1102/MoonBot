// Modified for StartupBot; original copyright and license retained.
import Foundation
import UserNotifications
import UIKit
import CompanionCore

final class NotificationCoordinator: NSObject, UNUserNotificationCenterDelegate {
    static let shared = NotificationCoordinator()
    private let center = UNUserNotificationCenter.current()
    var responseHandler: ((NotificationTarget) -> Void)?

    private override init() {
        super.init()
        center.delegate = self
    }

    func authorizationStatus() async -> UNAuthorizationStatus {
        await center.notificationSettings().authorizationStatus
    }

    func requestAuthorization() async -> Bool {
        (try? await center.requestAuthorization(options: [.alert, .badge, .sound])) == true
    }

    func deliver(_ notification: NotificationFrame, sequence: Int?, connectionID: String, computerName: String, live: Bool) {
        center.add(Self.request(notification, sequence: sequence, connectionID: connectionID, computerName: computerName,
                                audible: UserDefaults.standard.bool(forKey: PrefKey.messageSound), live: live))
    }

    func playReplySound() {
        guard UserDefaults.standard.bool(forKey: PrefKey.messageSound) else { return }
        let content = UNMutableNotificationContent()
        content.sound = .default
        content.categoryIdentifier = "STARTUPBOT_REPLY_SOUND"
        center.add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
    }

    static func request(_ notification: NotificationFrame, sequence: Int?, connectionID: String, computerName: String = "", audible: Bool = false, live: Bool = true) -> UNNotificationRequest {
        let content = UNMutableNotificationContent()
        content.subtitle = String(computerName.trimmingCharacters(in: .whitespacesAndNewlines).prefix(80))
        content.title = notification.title
        content.body = notification.body
        content.sound = notification.isBlocking || (live && (notification.kind == "routine-failed" || audible)) ? .default : nil
        content.categoryIdentifier = notification.isBlocking ? "STARTUPBOT_APPROVAL" : "STARTUPBOT_UPDATE"
        let scope = [connectionID, notification.threadId].map { Data($0.utf8).base64EncodedString() }.joined(separator: ".")
        content.threadIdentifier = "startupbot.\(scope)"
        content.userInfo = [
            "threadId": notification.threadId,
            "botId": notification.botId,
            "kind": notification.kind,
            "connectionId": connectionID,
        ]
        if notification.isBlocking { content.interruptionLevel = .timeSensitive }

        let event = sequence.map { "seq:\($0)" } ?? "title:\(Data(notification.title.utf8).base64EncodedString())"
        return UNNotificationRequest(identifier: "\(content.threadIdentifier).\(event)", content: content, trigger: nil)
    }

    func setBadge(_ count: Int) {
        center.setBadgeCount(max(0, count))
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        let content = notification.request.content
        let optedIn = UserDefaults.standard.bool(forKey: PrefKey.messageSound)
        if content.categoryIdentifier == "STARTUPBOT_REPLY_SOUND" {
            completionHandler(optedIn ? [.sound] : [])
            return
        }
        completionHandler(Self.presentation(content, messageSound: optedIn))
    }

    static func presentation(_ content: UNNotificationContent, messageSound: Bool) -> UNNotificationPresentationOptions {
        let routine = content.userInfo["kind"] as? String == "routine-failed"
        let chat = content.userInfo["startupbotInboxRoom"] != nil || (content.categoryIdentifier == "STARTUPBOT_UPDATE" && !routine)
        var options: UNNotificationPresentationOptions = [.banner, .list, .badge]
        if content.sound != nil && (!chat || messageSound) { options.insert(.sound) }
        return options
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let strings = response.notification.request.content.userInfo.reduce(into: [String: String]()) { result, pair in
            guard let key = pair.key as? String, let value = pair.value as? String else { return }
            result[key] = value
        }
        if let room = strings["startupbotInboxRoom"] {
            Task { @MainActor in InboxDelivery.shared.destination = InboxDestination(room: room) }
        } else if let href = strings["startupbotArticle"], let url = articleURL(href) {
            Task { @MainActor in UIApplication.shared.open(url) }
        } else if let target = NotificationTarget(payload: strings) { responseHandler?(target) }
        completionHandler()
    }
}
