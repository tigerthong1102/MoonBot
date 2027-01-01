import XCTest
@testable import StartupBot

final class AnalyticsBuildTests: XCTestCase {
    func testPairedComputersHaveSeparateConsentButNoAnalyticsUserID() throws {
        let local = AnalyticsIdentity(connectionID: nil, mobile: false)
        let id = "mobile-" + String(repeating: "a", count: 64)
        let first = AnalyticsIdentity(connectionID: id, mobile: false)
        let second = AnalyticsIdentity(connectionID: "other", mobile: false)
        let mobile = AnalyticsIdentity(connectionID: id, mobile: true)
        XCTAssertEqual(Set([first, second, local, mobile].map(\.detailScope)).count, 4)
        XCTAssertEqual(first, AnalyticsIdentity(connectionID: id, mobile: false))
        XCTAssertNil(first.userID)
        XCTAssertNil(second.userID)
        XCTAssertNil(local.userID)
        XCTAssertNotEqual(try XCTUnwrap(mobile.userID), mobile.detailScope)
        XCTAssertNil(AnalyticsIdentity(connectionID: "not-an-account", mobile: true).userID)
    }

    func testOnlyStoreBuildsCanSendToProduction() {
        func route(_ variables: [String: String] = [:], receipt: String? = "receipt",
                   bundleID: String = "ai.startupbot.ios", development: Bool = false) -> String? {
            AnalyticsBuild.environment(development: development, variables: variables,
                bundleID: bundleID, receipt: receipt, firebaseID: "1:534033596003:ios:31edd2cc8c73e68b7fc256")
        }
        XCTAssertEqual(route(), "production")
        XCTAssertNil(route(receipt: "sandboxReceipt"))
        XCTAssertNil(route(receipt: nil))
        XCTAssertNil(route(bundleID: "ai.startupbot.ios.preview"))
        XCTAssertNil(route(development: true))
        for key in ["CI", "CODEX_THREAD_ID", "CODEX_CI", "PLAYWRIGHT_TEST_BASE_URL", "TEST_WORKER_INDEX",
                    "PLAYWRIGHT_WORKER_INDEX", "VITEST", "STARTUPBOT_GA4_QA", "XCTestConfigurationFilePath",
                    "XCTestBundlePath", "OMB_SMOKE_TEST", "STARTUPBOT_ANALYTICS_EXCLUDE"] {
            XCTAssertNil(route([key: "1"]))
        }
    }

    func testPreviewNeedsBothQaProjectAndExplicitFlag() {
        for development in [true, false] {
            for qa in [true, false] {
                let result = AnalyticsBuild.environment(development: development,
                    variables: qa ? ["STARTUPBOT_GA4_QA": "1"] : [:],
                    bundleID: "ai.startupbot.ios", receipt: "receipt",
                    firebaseID: "1:138385562076:ios:caa59eba6964ba0cf89719")
                XCTAssertEqual(result, development && qa ? "testing" : nil)
            }
        }
    }
}
