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

    func testOnlyExplicitAndUnambiguousPairingIsEligible() throws {
        let owner = try XCTUnwrap(PhoneTwinOwner(connection: account("a")))
        let other = try XCTUnwrap(PhoneTwinOwner(connection: account("b")))
        let endpoint = try XCTUnwrap(CompanionEndpoint(url: "https://desktop.example.invalid", kind: .hosted, priority: 1))
        let device = Connection(name: "Office", host: "desktop.example.invalid", port: 443,
                                activeEndpoint: endpoint, companionDeviceId: "fixture")
        let saved = device.forNewPairing()
        let link = try XCTUnwrap(LinkedAIComputer.binding(saved, owner: owner))
        XCTAssertNil(LinkedAIComputer.binding(device, owner: owner))
        XCTAssertEqual(try LinkedAIComputer.unique([saved], owner: owner) { _ in link }, saved)
        XCTAssertNil(try LinkedAIComputer.unique([saved], owner: other) { _ in link })
        XCTAssertNil(try LinkedAIComputer.unique([saved.forNewPairing()], owner: owner) { _ in link })
        XCTAssertNil(try LinkedAIComputer.unique([saved], owner: owner) { _ in nil })
        var replaced = saved
        replaced.companionDeviceId = "different"
        XCTAssertNil(try LinkedAIComputer.unique([replaced], owner: owner) { _ in link })
        replaced.activeEndpoint = nil
        XCTAssertNil(LinkedAIComputer.binding(replaced, owner: owner))
        let second = device.forNewPairing()
        let secondLink = try XCTUnwrap(LinkedAIComputer.binding(second, owner: owner))
        let key = try XCTUnwrap(saved.localPairingId)
        XCTAssertNil(try LinkedAIComputer.unique([saved, second], owner: owner) { $0.hasSuffix(key) ? link : secondLink })
        XCTAssertNil(LinkedAIComputer.binding(try account("a").forNewPairing(), owner: owner))
    }

    func testSwitchStartsWithTheVerifiedEndpointAndLogoutClearsOnlyItsOwnerAfterFailover() throws {
        let mobile = try account("a")
        let owner = try XCTUnwrap(PhoneTwinOwner(connection: mobile))
        let other = try XCTUnwrap(PhoneTwinOwner(connection: account("b")))
        let live = try XCTUnwrap(CompanionEndpoint(url: "https://a.example.invalid", kind: .hosted, priority: 2))
        let first = try XCTUnwrap(CompanionEndpoint(url: "https://b.example.invalid", kind: .hosted, priority: 1))
        var saved = Connection(name: "Studio", host: live.host, port: 443, activeEndpoint: live,
                               endpoints: [first, live], companionDeviceId: "fixture").forNewPairing()
        let otherMachine = saved.forNewPairing()
        let link = try XCTUnwrap(LinkedAIComputer.binding(saved, owner: owner))
        let unrelated = try XCTUnwrap(LinkedAIComputer.binding(otherMachine, owner: other))
        let scope = PhoneTwinScope(owner: owner, clientRevision: UUID())
        let verified = LinkedAIComputer(computer: saved, scope: scope, liveRevision: UUID())
        XCTAssertEqual(saved.orderedEndpoints.first?.url, first.url)
        let routes = try XCTUnwrap(verified.verifiedRotation(for: saved))
        XCTAssertEqual(routes.endpoints.map(\.url), [live.url, first.url])
        saved.promote(first)
        XCTAssertNil(verified.verifiedRotation(for: saved))
        XCTAssertNil(try LinkedAIComputer.unique([saved], owner: owner) { _ in link })
        var removed = [Connection]()
        let pairing = try XCTUnwrap(saved.localPairingId)
        LinkedAIComputer.unlink(mobile, from: [saved, otherMachine],
                                read: { $0.hasSuffix(pairing) ? link : unrelated },
                                remove: { removed.append($0) })
        XCTAssertEqual(removed, [saved])
    }

#if DEBUG && targetEnvironment(simulator)
    func testReauthenticationAfterRejectionRequiresNewDesktopLinkOnlyForThatOwner() async throws {
        let mobile = try account("a")
        let owner = try XCTUnwrap(PhoneTwinOwner(connection: mobile))
        let other = try XCTUnwrap(PhoneTwinOwner(connection: account("b")))
        let endpoint = try XCTUnwrap(CompanionEndpoint(url: "https://desktop.example.invalid", kind: .hosted, priority: 1))
        let saved = Connection(name: "Studio", host: endpoint.host, port: 443, activeEndpoint: endpoint,
                               companionDeviceId: "fixture").forNewPairing()
        let second = Connection(id: "fixture-other-desktop", name: "Other studio", host: endpoint.host,
                                port: 443, activeEndpoint: endpoint, companionDeviceId: "other-fixture").forNewPairing()
        XCTAssertNotEqual(saved.id, second.id)
        let machines = [saved, second]
        defer { machines.forEach { LinkedAIComputer.forget($0) } }
        LinkedAIComputer.remember(saved, for: owner)
        LinkedAIComputer.remember(second, for: other)
        XCTAssertEqual(try LinkedAIComputer.unique(machines, owner: owner), saved)
        XCTAssertEqual(try LinkedAIComputer.unique(machines, owner: other), second)
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        let client = CompanionClient(connection: mobile, token: "fixture", session: transport)
        let session = Session(fixtureClient: client, fixtureComputers: machines)
        let revision = session.clientRevision
        let started = expectation(description: "Appearance requested")
        DeferredResponseProtocol.started = { started.fulfill() }
        let pending = Task { try? await session.requestIcons(revision) }
        await fulfillment(of: [started], timeout: 5)
        try DeferredResponseProtocol.finish(status: 401, body: "{}")
        let value = await pending.value
        XCTAssertNil(value)
        XCTAssertEqual(session.status, .unauthorized)
        session.replaceFixtureClient(CompanionClient(connection: mobile, token: "renewed", session: transport))
        XCTAssertEqual(session.status, .live)
        XCTAssertNotEqual(session.clientRevision, revision)
        let restoredOwner = try XCTUnwrap(session.connection.flatMap { PhoneTwinOwner(connection: $0) })
        XCTAssertEqual(restoredOwner, owner)
        XCTAssertNil(try LinkedAIComputer.unique(machines, owner: restoredOwner))
        XCTAssertEqual(try LinkedAIComputer.unique(machines, owner: other), second)
    }
#endif

    func testDiscoveryNeedsPairedAdminAndFreshHealth() throws {
        let owner = try XCTUnwrap(PhoneTwinOwner(connection: account("a")))
        let endpoint = try XCTUnwrap(CompanionEndpoint(url: "https://desktop.example.invalid", kind: .hosted, priority: 1))
        var server = Connection(name: "Office", host: "desktop.example.invalid", port: 443, activeEndpoint: endpoint,
                                serverEnvironmentId: "desktop", serverScopes: ["admin"]).forNewPairing()
        let identity = try XCTUnwrap(LinkedAIComputer.binding(server, owner: owner))
        let scope = PhoneTwinScope(owner: owner, clientRevision: UUID())
        let revision = UUID()
        let match = LinkedAIComputer(computer: server, scope: scope, liveRevision: revision)
        XCTAssertTrue(match.isCurrent(account: scope, revision: revision, computers: [server]))
        XCTAssertFalse(match.isCurrent(account: scope, revision: UUID(), computers: [server]))
        XCTAssertFalse(match.isCurrent(account: nil, revision: revision, computers: [server]))
        XCTAssertFalse(match.isCurrent(account: scope, revision: revision, computers: [server.forNewPairing()]))
        server.serverEnvironmentId = "other"
        XCTAssertNotEqual(LinkedAIComputer.binding(server, owner: owner), identity)
        for permission in ["client", "chat"] {
            server.serverScopes = [permission]
            XCTAssertNil(LinkedAIComputer.binding(server, owner: owner))
        }
        for state in ["available", "unknown", "stale", "unavailable"] {
            let json = #"{"version":1,"cachedAt":100,"truncated":false,"providers":[{"provider":"Codex","ordinal":1,"healthAt":99,"healthState":"\#(state)","usageState":"unknown","windows":[]}]}"#
            let snapshot = try JSONDecoder().decode(ProviderDiagnostics.self, from: Data(json.utf8))
            XCTAssertEqual(LinkedAIComputer.available(snapshot, now: 100), state == "available")
            XCTAssertFalse(LinkedAIComputer.available(snapshot, now: 900_101))
            XCTAssertFalse(LinkedAIComputer.available(snapshot, now: 900_100))
            XCTAssertFalse(LinkedAIComputer.available(snapshot, now: -4_901))
        }
    }

#if DEBUG && targetEnvironment(simulator)
    func testReplacementInvalidatesPresentationWithoutLosingAccountIdentity() async throws {
        let a = try account("a"), b = try account("b")
        let bearer = "sb_mobile_fixture-only"
        let session = Session(fixtureClient: CompanionClient(connection: a, token: bearer), fixtureToken: bearer)
        let first = try XCTUnwrap(session.phoneTwinScope)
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
