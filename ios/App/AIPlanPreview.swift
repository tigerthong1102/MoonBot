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

    func activePlan() async throws -> String? {
        guard let url = URL(string: "http://127.0.0.1:\(port)/status") else { throw URLError(.badURL) }
        let (data, response) = try await URLSession.shared.data(from: url)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
        return data.isEmpty ? nil : String(decoding: data, as: UTF8.self)
    }
}
#endif
