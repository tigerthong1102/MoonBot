import Foundation
import CryptoKit

struct AnalyticsIdentity: Equatable {
    let userID: String?
    let detailScope: String

    init(connectionID: String?, mobile: Bool) {
        guard let id = connectionID else {
            userID = nil
            detailScope = "local"
            return
        }
        func digest(_ prefix: String) -> String {
            SHA256.hash(data: Data((prefix + id).utf8)).map { String(format: "%02x", $0) }.joined()
        }
        detailScope = digest(mobile ? "startupbot-ai-consent-v1:" : "startupbot-paired-consent-v1:")
        userID = mobile && id.count == 71 && id.range(of: "^mobile-[a-f0-9]{64}$", options: .regularExpression) != nil
            ? digest("startupbot-ga4-v1:") : nil
    }
}

enum AnalyticsBuild {
    static func environment(
        development: Bool, variables: [String: String],
        bundleID: String?, receipt: String?, firebaseID: String?
    ) -> String? {
        guard variables["XCTestConfigurationFilePath"] == nil,
              variables["XCTestBundlePath"] == nil,
              variables["CI"] == nil,
              variables["STARTUPBOT_ANALYTICS_EXCLUDE"] != "1" else { return nil }
        if development {
            return variables["STARTUPBOT_GA4_QA"] == "1" &&
                firebaseID == "1:138385562076:ios:caa59eba6964ba0cf89719" ? "testing" : nil
        }
        guard variables["STARTUPBOT_GA4_QA"] != "1",
              variables["CODEX_CI"] == nil, variables["PLAYWRIGHT_TEST_BASE_URL"] == nil,
              variables["TEST_WORKER_INDEX"] == nil, variables["PLAYWRIGHT_WORKER_INDEX"] == nil,
              variables["VITEST"] == nil,
              variables["CODEX_THREAD_ID"] == nil, variables["OMB_SMOKE_TEST"] != "1",
              bundleID == "ai.startupbot.ios", receipt == "receipt",
              firebaseID == "1:534033596003:ios:31edd2cc8c73e68b7fc256" else { return nil }
        return "production"
    }
}
