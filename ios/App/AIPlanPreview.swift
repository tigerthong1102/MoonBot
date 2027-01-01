#if DEBUG && AI_PLAN_FIXTURE && targetEnvironment(simulator)
import Foundation
import CompanionCore

struct AIPlanPreview {
    let port: UInt16
    let scenario: String

    static var current: Self? {
        let process = ProcessInfo.processInfo
        guard process.arguments.contains("-store-preview"),
              process.arguments.contains("-standalone-threads-preview"),
              let scenario = process.environment["PLAN_TEST_SCENARIO"],
              let value = process.environment["PLAN_TEST_PORT"],
              let port = UInt16(value), port > 0 else { return nil }
        return Self(port: port, scenario: scenario)
    }

    func eligible(_ link: AIPlanLink, onTap: Bool) async -> Bool {
        guard link.origin == "https://ai-plans.startupbot.ai" else { return false }
        return await link.eligible {
            switch scenario {
            case "unknown": return nil
            case "abroad": return "VNM"
            case "changed" where onTap: return "CAN"
            default: return "USA"
            }
        }
    }

    func destination(_ target: MobileBillingTarget, locale: Locale) -> URL? {
        let lang = locale.language.languageCode?.identifier == "vi" ? "vi" : "en"
        return URL(string: "http://127.0.0.1:\(port)/?lang=\(lang)#\(target.identifier)")
    }

    func activePlan() async throws -> AIPlanStatus {
        guard let url = URL(string: "http://127.0.0.1:\(port)/status") else { throw URLError(.badURL) }
        let (data, response) = try await URLSession.shared.data(from: url)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        if http.statusCode == 503 { return .verified(.invoicesOnly) }
        if http.statusCode == 403 || http.statusCode == 404 { return .verified(.unavailable) }
        guard http.statusCode == 200 else { throw URLError(.badServerResponse) }
        if data.isEmpty { return .verified(.inactive) }
        let name = String(decoding: data, as: UTF8.self)
        let ends = Date(timeIntervalSince1970: 4_102_444_800)
        if name.hasPrefix("resume:") {
            guard let tier = StartupBotPlanTier(rawValue: String(name.dropFirst("resume:".count))) else { return .unavailable }
            return .verified(.resume(tier))
        }
        if name == "plus-pending-super" {
            return .managed("Startup AI Plus", ends: ends, terms: .pendingUpgrade(.super))
        }
        if name.hasPrefix("renewing:") {
            return .subscription(String(name.dropFirst("renewing:".count)), ends: ends, autoRenew: true)
        }
        return .available(name)
    }
}
#endif
