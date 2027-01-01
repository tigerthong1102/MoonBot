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
    static let detailPreference = "startupbot.ga4.aiUsageOptIn"
    private(set) static var detailScope = "local"
    private static var detailsAllowed: Bool {
        UserDefaults.standard.string(forKey: detailPreference) == detailScope
    }
    private static var consent = AIUsageConsent()
    private static var account: String?
    private static var active = false
    static var isAvailable: Bool { environment != nil }
    private static var environment: String? {
        #if DEBUG || targetEnvironment(simulator)
        let development = true
        #else
        let development = false
        #endif
        return AnalyticsBuild.environment(
            development: development, variables: ProcessInfo.processInfo.environment,
            bundleID: Bundle.main.bundleIdentifier, receipt: Bundle.main.appStoreReceiptURL?.lastPathComponent,
            firebaseID: FirebaseOptions.defaultOptions()?.googleAppID
        )
    }

    static func updateAccount(_ id: String?) {
        consent.invalidate()
        if let id, id.count == 71, id.range(of: "^mobile-[a-f0-9]{64}$", options: .regularExpression) != nil {
            account = SHA256.hash(data: Data(("startupbot-ga4-v1:" + id).utf8)).map { String(format: "%02x", $0) }.joined()
            detailScope = SHA256.hash(data: Data(("startupbot-ai-consent-v1:" + id).utf8)).map { String(format: "%02x", $0) }.joined()
        } else {
            account = nil
            detailScope = "local"
        }
        if !detailsAllowed { setAIUsage(false) }
        if active { Analytics.setUserID(account) }
    }

    static func configure(_ enabled: Bool) {
        if !enabled {
            consent.invalidate()
            setAIUsage(false)
            guard active else { return }
            active = false
            Analytics.setAnalyticsCollectionEnabled(false)
            Analytics.setConsent([.analyticsStorage: .denied])
            Analytics.setUserID(nil)
            Analytics.resetAnalyticsData()
            return
        }
        guard !active, let environment else { return }
        if FirebaseApp.app() == nil { FirebaseApp.configure() }
        Analytics.setConsent([.adStorage: .denied, .adUserData: .denied, .adPersonalization: .denied, .analyticsStorage: .granted])
        Analytics.setUserID(account)
        var fields = ["surface":"mobile", "app_os":"ios", "environment":environment]
        if let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String {
            fields["product_version"] = version
        }
        Analytics.setDefaultEventParameters(fields)
        Analytics.setAnalyticsCollectionEnabled(true)
        active = true
        consent.set(detailsAllowed)
        Analytics.logEvent("app_opened", parameters: nil)
    }

    static func setAIUsage(_ enabled: Bool) {
        let allowed = enabled && active && UserDefaults.standard.bool(forKey: preference)
        consent.set(allowed)
        if allowed { UserDefaults.standard.set(detailScope, forKey: detailPreference) }
        else { UserDefaults.standard.removeObject(forKey: detailPreference) }
    }

    private static var generalAllowed: Bool {
        active && UserDefaults.standard.bool(forKey: preference)
    }

    static func startMessage() -> AIUsageConsent.Ticket? {
        consent.beginMessage(analyticsEnabled: generalAllowed)
    }

    static func finishMessage(_ ticket: AIUsageConsent.Ticket?) {
        guard let ticket, generalAllowed, consent.accepts(ticket) else { return }
        log(.message)
    }

    static func startAI(_ source: AIUsageEvent.Source) -> AIUsageConsent.Ticket? {
        consent.begin(source, analyticsEnabled: generalAllowed)
    }

    static func finishAI(_ ticket: AIUsageConsent.Ticket?, model: String, outcome: AIUsageEvent.Outcome,
                         counts: AIUsageCounts = .init()) {
        guard let ticket, generalAllowed, consent.accepts(ticket) else { return }
        if ticket.recordsMessage(outcome) { log(.message) }
        guard let detail = ticket.detail, consent.permits(detail.generation), detailsAllowed else { return }
        Analytics.logEvent("ai_turn", parameters: detail.parameters(model: model, outcome: outcome, counts: counts))
    }

    static func log(_ event: Event) {
        if active { Analytics.logEvent(event.rawValue, parameters: nil) }
    }
}
