import XCTest
import CompanionCore
@testable import StartupBot

@MainActor
final class PhoneTwinAccountScopeTests: XCTestCase {
    private func account(_ suffix: String, issuer: String = "mobile.example.invalid", claimedIssuer: String? = nil) throws -> Connection {
        let endpoint = try XCTUnwrap(CompanionEndpoint(url: "https://" + issuer, kind: .hosted, priority: 1))
        return Connection(id: "mobile-" + String(repeating: suffix, count: 64), name: "Fixture",
                          host: issuer, port: 443, activeEndpoint: endpoint,
                          serverEnvironmentId: "startupbot-mobile:https://" + (claimedIssuer ?? issuer))
    }

    func testSeparateAccountsAndIssuersNeverOpenTheLegacyStore() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let legacy = root.appendingPathComponent("PhoneTwin/chat.sqlite")
        try FileManager.default.createDirectory(at: legacy.deletingLastPathComponent(), withIntermediateDirectories: true)
        let untouched = Data("unassigned synthetic lesson".utf8)
        try untouched.write(to: legacy)
        XCTAssertTrue(PhoneTwinOwner.hasUnassignedLegacyData(in: root))
        let a = try XCTUnwrap(PhoneTwinOwner(connection: account("a")))
        let b = try XCTUnwrap(PhoneTwinOwner(connection: account("b")))
        let otherIssuer = try XCTUnwrap(PhoneTwinOwner(connection: account("a", issuer: "different.example.invalid")))
        XCTAssertNotEqual(a, b); XCTAssertNotEqual(a, otherIssuer)
        let pathA = try a.database(in: root), pathB = try b.database(in: root)
        XCTAssertNotEqual(pathA, pathB); XCTAssertNotEqual(pathA, legacy)
        do {
            let store = try PhoneTwinChat(path: pathA.path)
            try store.saveProfile(name: "Synthetic owner", paused: false)
            try store.saveDraft("Synthetic A", parent: nil)
        }
        let storeB = try PhoneTwinChat(path: pathB.path)
        XCTAssertTrue(try storeB.draft().body.isEmpty)
        let again = try XCTUnwrap(PhoneTwinOwner(connection: account("a")))
        XCTAssertEqual(try again.database(in: root), pathA)
        XCTAssertEqual(try PhoneTwinChat(path: pathA.path).draft().body, "Synthetic A")
        XCTAssertEqual(try Data(contentsOf: legacy), untouched)
        XCTAssertNil(PhoneTwinOwner(connection: try account("a", claimedIssuer: "wrong.example.invalid")))
        XCTAssertNil(PhoneTwinOwner(connection: Connection(id: "old", name: "Desktop", host: "127.0.0.1", port: 1234)))
    }

#if DEBUG && targetEnvironment(simulator)
    func testReplacementInvalidatesPresentationWithoutLosingAccountIdentity() async throws {
        let a = try account("a"), b = try account("b")
        let bearer = "sb_mobile_fixture-only"
        let session = Session(fixtureClient: CompanionClient(connection: a, token: bearer), fixtureToken: bearer)
        let first = try XCTUnwrap(session.phoneTwinScope)
        // Hold a biometric-result equivalent until after the authenticated runtime is replaced.
        // ScopedPhoneTwinChatView checks this same current scope before opening its database.
        let (delayedPermission, completePermission) = AsyncStream<Void>.makeStream()
        let ready = expectation(description: "Old owner captured its scope before permission returns")
        let oldRequest = Task { @MainActor in
            ready.fulfill()
            for await _ in delayedPermission { break }
            return session.phoneTwinScope == first
        }
        await fulfillment(of: [ready], timeout: 5)
        session.replaceFixtureClient(CompanionClient(connection: a, token: "sb_mobile_replaced-fixture"), fixtureToken: "sb_mobile_replaced-fixture")
        completePermission.yield(())
        completePermission.finish()
        let oldMayOpen = await oldRequest.value
        XCTAssertFalse(oldMayOpen, "Delayed prior presentation cannot unlock even after a same-account credential rotation")
        let new = try XCTUnwrap(session.phoneTwinScope)
        XCTAssertEqual(first.owner, new.owner)
        XCTAssertNotEqual(first, new)
        session.replaceFixtureClient(CompanionClient(connection: b, token: "sb_mobile_other-fixture"), fixtureToken: "sb_mobile_other-fixture")
        XCTAssertNotEqual(session.phoneTwinScope, new, "Previous account's presentation is also invalid")
        XCTAssertNotEqual(try XCTUnwrap(session.phoneTwinScope).owner, first.owner)
        let desktop = Connection(id: "desktop", name: "Fixture", host: "127.0.0.1", port: 1234)
        session.replaceFixtureClient(CompanionClient(connection: desktop, token: "fixture"))
        XCTAssertNil(session.phoneTwinScope)
        let missingToken = Session(fixtureClient: CompanionClient(connection: a, token: nil))
        XCTAssertNil(missingToken.phoneTwinScope)
    }
#endif
}
