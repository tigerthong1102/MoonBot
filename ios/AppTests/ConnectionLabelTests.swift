// Modified for StartupBot; original copyright and license retained.
import CompanionCore
import XCTest
@testable import StartupBot

final class ConnectionLabelTests: XCTestCase {
#if DEBUG && targetEnvironment(simulator)
    @MainActor
    func testConfirmationExpiresWhenOnlySessionChanges() {
        let active = Connection(name: "StartupBot", host: "fixture.invalid", port: 443)
        let saved = Connection(name: "Saved", host: "other.invalid", port: 443)
        let session = Session(fixtureClient: CompanionClient(connection: active, token: "fixture-one"),
                              savedConnections: [active, saved])
        let editOrRemove = session.settingsTarget(for: active)
        let forget = session.settingsTarget(for: saved)
        XCTAssertTrue(session.matchesSettingsTarget(editOrRemove, active: true))
        XCTAssertTrue(session.matchesSettingsTarget(forget, active: false))
        XCTAssertFalse(session.matchesSettingsTarget(editOrRemove, active: false))
        XCTAssertFalse(session.matchesSettingsTarget(forget, active: true))

        session.replaceFixtureClient(CompanionClient(connection: active, token: "fixture-two"))
        XCTAssertEqual(session.connection, active)
        XCTAssertFalse(session.matchesSettingsTarget(editOrRemove, active: true))
        XCTAssertFalse(session.matchesSettingsTarget(forget, active: false))
        XCTAssertTrue(session.matchesSettingsTarget(session.settingsTarget(for: active), active: true))
        XCTAssertTrue(session.matchesSettingsTarget(session.settingsTarget(for: saved), active: false))
    }
#endif

    @MainActor
    func testKindUsesEnvironmentEvenWhenNamesMatch() {
        var connection = Connection(name: "StartupBot", host: "fixture.invalid", port: 443)
        let desktopNotice = connection.removalNotice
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
        XCTAssertTrue(AppLanguage.message(desktopNotice).contains("paired computer"))
        XCTAssertEqual(AppLanguage.message(connection.settingsKind), "Cloud account")
        defaults.set("vi", forKey: PrefKey.language)
        XCTAssertTrue(AppLanguage.message(desktopNotice).contains("máy tính đã ghép nối"))
        XCTAssertEqual(AppLanguage.message(connection.settingsKind), "Tài khoản đám mây")
        XCTAssertTrue(AppLanguage.message(connection.removalNotice).contains("kết thúc phiên trên máy chủ"))
        defaults.set("pt-BR", forKey: PrefKey.language)
        XCTAssertTrue(AppLanguage.message(desktopNotice).contains("computador emparelhado"))
    }
}
