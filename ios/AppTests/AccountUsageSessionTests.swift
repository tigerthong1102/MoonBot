#if DEBUG && targetEnvironment(simulator)
import CompanionCore
import Foundation
import XCTest
@testable import StartupBot

extension AccountWorkspaceSessionTests {
    func testUsageKeepsBalanceWithoutQueryingLocalOnlyModels() throws {
        let decoder = JSONDecoder()
        var bot = try decoder.decode(Bot.self, from: Data("""
        {"id":"local","threadId":"local","name":"Offline","title":"","description":"",
         "notifications":false,"color":"green","unread":false,"createdAt":1,
         "modelSelection":{"instanceId":"desktopOllama","model":"ollama::local"}}
        """.utf8))
        XCTAssertNil(EngineQuota.settingsSelections([bot]))
        XCTAssertEqual(EngineQuota.settingsSelections([]), [])
        bot.tasks = [try decoder.decode(BotTask.self, from: Data("""
        {"threadId":"online","title":"","createdAt":1,"modelSelection":{"instanceId":"codex","model":"default"}}
        """.utf8))]
        XCTAssertEqual(EngineQuota.settingsSelections([bot]), [ModelSelection(instanceId: "codex", model: "default")])
    }

    private enum UsageRead { case balance, quota }
    private enum UsageReply { case current, replacedClient, restarted, disconnected, unavailable }

    private func waitForUsageRequests(_ paths: [String]) async throws {
        let deadline = ContinuousClock.now.advanced(by: .seconds(3))
        while AccountWorkspaceFixture.captures().count < paths.count && ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(20))
        }
        let requests = AccountWorkspaceFixture.captures()
        XCTAssertEqual(requests.map(\.path), paths)
        XCTAssertTrue(requests.allSatisfy { $0.authorized && $0.method == "GET" })
        guard requests.map(\.path) == paths else { throw CancellationError() }
    }

    private func readUsage(_ read: UsageRead, session: Session, connectionID: String, revision: UUID) async throws {
        switch read {
        case .balance:
            _ = try await session.accountUsage(connectionID: connectionID, revision: revision)
        case .quota:
            _ = try await session.accountQuota(connectionID: connectionID, revision: revision)
        }
    }

    private func checkUsageFailure(_ read: UsageRead, at path: String, reply: UsageReply) async throws {
        AccountWorkspaceFixture.reset()
        let (connection, transport, client) = try newClient()
        defer {
            transport.invalidateAndCancel()
            AccountSharingPreference.forget(connection.id)
            AccountWorkspaceFixture.reset()
        }
        let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture_synthetic")
        let revision = session.clientRevision
        let original = try XCTUnwrap(session.accountWorkspaceScope)
        AccountWorkspaceFixture.delayRead(path)
        let request = Task {
            try await readUsage(read, session: session, connectionID: connection.id, revision: revision)
        }
        defer { request.cancel() }
        let paths = path == "/api/mobile-history" ? [path] : ["/api/mobile-history", path]
        try await waitForUsageRequests(paths)
        switch reply {
        case .replacedClient, .restarted:
            session.replaceFixtureClient(client, restartRuntime: reply == .restarted)
            XCTAssertNotEqual(session.clientRevision, revision)
            XCTAssertEqual(session.connection?.id, connection.id)
        case .disconnected:
            session.disconnect()
            XCTAssertEqual(session.clientRevision, revision)
            XCTAssertNotEqual(session.workspaceLiveRevision, original.liveRevision)
        case .current, .unavailable:
            XCTAssertEqual(session.accountWorkspaceScope, original)
        }
        let status = session.status
        let identity = session.accountWorkspaceIdentity
        let code = reply == .unavailable ? 503 : 401
        XCTAssertTrue(AccountWorkspaceFixture.finishDelayedRead(code, payload: ["error": code == 401 ? "signed_out" : "busy"]))
        do {
            try await request.value
            XCTFail("A failed usage read returned a snapshot")
        } catch let APIError.status(received, _) {
            XCTAssertTrue(reply == .current || reply == .unavailable)
            XCTAssertEqual(received, code)
        } catch is CancellationError {
            XCTAssertTrue(reply == .replacedClient || reply == .restarted || reply == .disconnected)
        }
        if reply == .current {
            XCTAssertEqual(session.status, .unauthorized)
            XCTAssertNil(session.accountWorkspaceIdentity)
            XCTAssertNil(session.accountWorkspaceScope)
            for next in [UsageRead.balance, .quota] {
                do {
                    try await readUsage(next, session: session, connectionID: connection.id, revision: revision)
                    XCTFail("A rejected mobile session must not resume polling")
                } catch is CancellationError {}
            }
        } else {
            XCTAssertEqual(session.status, status)
            XCTAssertEqual(session.accountWorkspaceIdentity, identity)
        }
        XCTAssertEqual(AccountWorkspaceFixture.captures().map(\.path), paths)
    }

    func testBalanceAndQuotaRejectCurrentMobile401AndStopPolling() async throws {
        for read in [UsageRead.balance, .quota] {
            for path in ["/api/mobile-history", "/api/account-usage"] {
                try await checkUsageFailure(read, at: path, reply: .current)
            }
        }
    }

    func testBalanceAndQuotaKeepOtherClientsAndDisconnectedSessionsAfterLate401() async throws {
        for read in [UsageRead.balance, .quota] {
            for reply in [UsageReply.replacedClient, .restarted, .disconnected] {
                try await checkUsageFailure(read, at: "/api/account-usage", reply: reply)
            }
        }
    }

    func testBalanceAndQuotaPreserveTheMobileSessionOn503() async throws {
        for read in [UsageRead.balance, .quota] {
            for path in ["/api/mobile-history", "/api/account-usage"] {
                try await checkUsageFailure(read, at: path, reply: .unavailable)
            }
        }
    }

    func testUnauthorizedFinalCommercialHistoryCheckRejectsMobileSession() async throws {
        AccountWorkspaceFixture.reset()
        let (connection, transport, client) = try newClient()
        defer {
            transport.invalidateAndCancel()
            AccountSharingPreference.forget(connection.id)
            AccountWorkspaceFixture.reset()
        }
        let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture_synthetic")
        AccountWorkspaceFixture.delayRead("/api/account-usage")
        let request = Task { try await session.accountUsage(connectionID: connection.id, revision: session.clientRevision) }
        defer { request.cancel() }
        try await waitForUsageRequests(["/api/mobile-history", "/api/account-usage"])
        AccountWorkspaceFixture.delayRead("/api/mobile-history")
        XCTAssertTrue(AccountWorkspaceFixture.finishDelayedRead(200, payload: [
            "account": AccountWorkspaceFixture.consentAccount, "unit": "microUSD", "available": 10, "expires": NSNull(),
            "byokTodayUTC": ["settled": 0, "pending": 0],
            "commercial": ["name": "Test", "models": ["test"], "period": "dec", "end": 100,
                           "allowance": 10, "used": 0, "pending": 0, "remaining": 10, "active": true] as [String: Any]
        ]))
        try await waitForUsageRequests(["/api/mobile-history", "/api/account-usage", "/api/mobile-history"])
        XCTAssertTrue(AccountWorkspaceFixture.finishDelayedRead(401, payload: ["error": "signed_out"]))
        do {
            _ = try await request.value
            XCTFail("Usage cannot be shown after the history recheck was rejected")
        } catch let error as APIError {
            XCTAssertTrue(error.isUnauthorized)
        }
        XCTAssertEqual(session.status, .unauthorized)
    }

    func testQuota401DoesNotSignOutAPairedComputer() async throws {
        AccountWorkspaceFixture.reset()
        let (original, transport, _) = try newClient()
        defer {
            transport.invalidateAndCancel()
            AccountSharingPreference.forget(original.id)
            AccountWorkspaceFixture.reset()
        }
        var computer = original
        computer.serverEnvironmentId = "fixture-desktop"
        computer.serverScopes = ["admin"]
        let client = CompanionClient(connection: computer, token: "omb_sess_fixture_signed_out", session: transport)
        let session = Session(fixtureClient: client)
        XCTAssertFalse(session.isMobileAccount)
        XCTAssertTrue(session.canAdminister)
        do {
            _ = try await session.readQuota(connectionID: computer.id) { try await $0.engineQuota(account: nil, refresh: true) }
            XCTFail("A rejected paired quota read returned a snapshot")
        } catch let error as APIError {
            XCTAssertTrue(error.isUnauthorized)
        }
        XCTAssertEqual(AccountWorkspaceFixture.captures().map(\.path), ["/api/limit-resets"])
        XCTAssertEqual(session.status, .live)
    }
}
#endif
