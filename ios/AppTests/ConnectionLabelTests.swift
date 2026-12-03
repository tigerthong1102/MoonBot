// Modified for StartupBot; original copyright and license retained.
import CompanionCore
import XCTest
@testable import StartupBot

final class ConnectionLabelTests: XCTestCase {
    @MainActor
    func testKindUsesEnvironmentEvenWhenNamesMatch() {
        var connection = Connection(name: "StartupBot", host: "fixture.invalid", port: 443)
        XCTAssertFalse(connection.removalNotice.key.contains("server session"))
        XCTAssertEqual(connection.settingsKind.key, "Computer")
        XCTAssertEqual(connection.settingsSymbol, "laptopcomputer")
        connection.serverEnvironmentId = "other-startupbot-mobile:example"
        XCTAssertTrue(connection.removalNotice.key.contains("server session"))
        XCTAssertEqual(connection.settingsKind.key, "Server")
        XCTAssertFalse(connection.isStandaloneAccount)
        XCTAssertEqual(connection.settingsSymbol, "server.rack")
        connection.serverEnvironmentId = "startupbot-mobile:https://fixture.invalid"
        XCTAssertTrue(connection.isStandaloneAccount)
        XCTAssertEqual(connection.settingsSymbol, "cloud")
        let defaults = UserDefaults.standard
        let previous = defaults.object(forKey: PrefKey.language)
        defer { defaults.set(previous, forKey: PrefKey.language) }
        defaults.set("en", forKey: PrefKey.language)
        XCTAssertEqual(AppLanguage.message(connection.settingsKind), "Cloud account")
        defaults.set("vi", forKey: PrefKey.language)
        XCTAssertEqual(AppLanguage.message(connection.settingsKind), "Tài khoản đám mây")
        XCTAssertTrue(AppLanguage.message(connection.removalNotice).contains("kết thúc phiên trên máy chủ"))
    }
}
