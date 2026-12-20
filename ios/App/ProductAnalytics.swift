import Foundation
import FirebaseCore
import FirebaseAnalytics
import CryptoKit

@MainActor
enum ProductAnalytics {
    enum Event: String {
        case message = "message_sent", agent = "agent_profile_opened", computer = "computer_use_opened"
        case connectors = "connectors_opened", automation = "automations_opened", twin = "ai_twin_opened"
        case localTwin = "local_twin_opened"
    }

    static let preference = "startupbot.ga4.optIn"
    private static var account: String?
    private static var active = false
    static var isAvailable: Bool { environment != nil }
    private static var environment: String? {
        #if DEBUG || targetEnvironment(simulator)
        guard ProcessInfo.processInfo.environment["STARTUPBOT_GA4_QA"] == "1",
              FirebaseOptions.defaultOptions()?.googleAppID == "1:138385562076:ios:caa59eba6964ba0cf89719" else { return nil }
        return "testing"
        #else
        guard ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] == nil
            && Bundle.main.bundleIdentifier == "ai.startupbot.ios"
            && Bundle.main.appStoreReceiptURL?.lastPathComponent != "sandboxReceipt"
            && FirebaseOptions.defaultOptions()?.googleAppID == "1:534033596003:ios:31edd2cc8c73e68b7fc256" else { return nil }
        return "production"
        #endif
    }

    static func updateAccount(_ id: String?) {
        if let id, id.count == 71, id.range(of: "^mobile-[a-f0-9]{64}$", options: .regularExpression) != nil {
            account = SHA256.hash(data: Data(("startupbot-ga4-v1:" + id).utf8)).map { String(format: "%02x", $0) }.joined()
        } else {
            account = nil
        }
        if active { Analytics.setUserID(account) }
    }

    static func configure(_ enabled: Bool) {
        if !enabled {
            guard active else { return }
            active = false
            Analytics.setAnalyticsCollectionEnabled(false)
            Analytics.setUserID(nil)
            Analytics.resetAnalyticsData()
            return
        }
        guard !active, let environment else { return }
        if FirebaseApp.app() == nil { FirebaseApp.configure() }
        Analytics.setConsent([.adStorage: .denied, .adUserData: .denied, .adPersonalization: .denied, .analyticsStorage: .granted])
        Analytics.setUserID(account)
        Analytics.setDefaultEventParameters(["surface":"mobile", "app_os":"ios", "environment":environment])
        Analytics.setAnalyticsCollectionEnabled(true)
        active = true
        Analytics.logEvent("app_opened", parameters: nil)
    }

    static func log(_ event: Event) {
        if active { Analytics.logEvent(event.rawValue, parameters: nil) }
    }
}
