import Foundation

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
