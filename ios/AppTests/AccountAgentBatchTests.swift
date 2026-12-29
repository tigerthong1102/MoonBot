#if DEBUG && targetEnvironment(simulator)
import CompanionCore
import Foundation
import XCTest
@testable import StartupBot

extension AccountWorkspaceSessionTests {
    func testExplicitBatchCommandsMatchWholeVietnameseAndEnglishInstructions() {
        let dogs = AccountAgentBatch.Command.create(.init(count: 100, mascotBody: "animal-dog"))
        XCTAssertEqual(AccountAgentBatch.providerCommand("tạo 100 bot hình chó", mobileAccount: true), dogs)
        XCTAssertEqual(AccountAgentBatch.providerCommand(" \u{FEFF} tạo 100 bot hình chó\u{FEFF} ", mobileAccount: true), dogs)
        XCTAssertEqual(AccountAgentBatch.providerCommand("\u{FEFF}create 101 bots", mobileAccount: true), .invalid)
        XCTAssertEqual(AccountAgentBatch.providerCommand("create 101 bots", mobileAccount: true), .invalid)
        XCTAssertEqual(AccountAgentBatch.providerCommand("create 100 bots", mobileAccount: false), .ordinary)
        XCTAssertEqual(AccountAgentBatch.providerCommand("Tell me about bots", mobileAccount: true), .ordinary)
        for text in ["tạo cho tôi 100 AI Agent /bot với icon chó hết", "tạo 100 bot hình chó",
                     "Ken, hãy tạo cho mình 100 AI agents/bots với biểu tượng con chó tất cả!",
                     "tao 100 bot icon cun", "Create 100 AI agents with dog icons",
                     "Ken: please create for me 100 bots all with a puppy avatar."] {
            XCTAssertEqual(AccountAgentBatch.parse(text), dogs, text)
        }
        XCTAssertEqual(AccountAgentBatch.parse("create 100 bots"), .create(.init(count: 100, mascotBody: nil)))
        XCTAssertEqual(AccountAgentBatch.parse("Tạo 2 bot hình gấu trúc"), .create(.init(count: 2, mascotBody: "animal-panda")))
        XCTAssertEqual(AccountAgentBatch.parse("Create 7 bots with cat mascots!"), .create(.init(count: 7, mascotBody: "animal-cat")))
        for text in ["create 0 bots", "create 1 bot", "create 101 bots", "create 002 bots", "create 2.5 bots",
                     "create 100 bots?", "create 100 bots with dog or cat icons", "create 100 bots with unknown icons",
                     "create 2 bots and delete the rest", "tạo 100 bot hình chó\nhết", "Tạo 2 bot hình ch"] {
            XCTAssertEqual(AccountAgentBatch.parse(text), .invalid, text)
        }
        for text in [#""create 100 bots""#, "> tạo 100 bot hình chó", "Explain how to create 100 bots",
                     "Đừng tạo 100 bot", "Can you create 100 bots?", "Hello Ken"] {
            XCTAssertEqual(AccountAgentBatch.parse(text), .ordinary, text)
        }
    }

    private func prepareBatch(_ text: String, session: Session, chat: Chat) async throws -> AccountBatchReview {
        guard case let .create(batch) = AccountAgentBatch.parse(text) else { throw APIError.badURL }
        let request = ChatView.DraftRequest(store: nil, revision: session.clientRevision, thread: chat.threadId,
                                            active: true, retry: 0)
        let context = ChatView.SendApproval.Context(request: request, scope: nil, conversation: chat.conversationID,
                                                   draft: Data(text.utf8), attachments: [], council: .off,
                                                   liveRevision: session.liveChatRevision)
        return try await AccountBatchReview.prepare(batch, chat: chat, session: session, context: context)
    }

    func testBYOKChiefBatchUsesOnlyConfirmedManagementRequestAndReusesUncertainID() async throws {
        AccountWorkspaceFixture.reset(failOnce: true)
        let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        let (connection, transport, client) = try newClient()
        defer {
            transport.invalidateAndCancel()
            AccountSharingPreference.forget(connection.id)
            try? FileManager.default.removeItem(at: root)
        }
        var fleet = try AccountWorkspaceFixture.batchFleet()
        fleet.bots[0].modelSelection = ModelSelection(instanceId: "openai-personal", model: "fixture")
        let session = Session(fixtureClient: client, fleet: fleet, fixtureToken: "sb_mobile_fixture_synthetic")
        let chat = Chat.bot(fleet.bots[0])
        let text = "Tạo 100 bot hình chó"
        XCTAssertTrue(chat.personalOpenAI)
        let source = try XCTUnwrap(session.providerHomeScope)
        let pending = try await AccountBatchReview.prepareForHome(text, session: session, scope: source)
        XCTAssertFalse(session.allowsAI)
        XCTAssertEqual(pending.context.draft, Data(text.utf8))
        do {
            _ = try await pending.create(session, root: root) { false }
            XCTFail("Cancelled creation")
        } catch { XCTAssertTrue(error is CancellationError) }
        XCTAssertFalse(AccountWorkspaceFixture.captures().contains { $0.method == "POST" })
        session.allowAI(true, for: session.clientRevision)
        await session.send(text, to: chat)
        let sent = await session.send(text: text, attachments: [], to: chat, personalApproved: true)
        XCTAssertFalse(sent)
        XCTAssertFalse(AccountWorkspaceFixture.captures().contains { $0.method == "POST" })
        session.allowAI(false, for: session.clientRevision)
        do {
            _ = try await pending.create(session, root: root) { true }
            XCTFail("Unconfirmed creation")
        } catch {}
        AccountWorkspaceFixture.changeBatchOwner(invalidReceipt: true)
        let retry = try await prepareBatch("create 100 bots with dog icons", session: session, chat: chat)
        do {
            _ = try await retry.create(session, root: root) { true }
            XCTFail("Mismatched receipt")
        } catch {}
        AccountWorkspaceFixture.changeBatchOwner()
        let confirmed = try await retry.create(session, root: root) { true }
        let posts = AccountWorkspaceFixture.captures().filter { $0.method == "POST" }
        XCTAssertEqual(posts.count, 3)
        for post in posts {
            XCTAssertEqual(post.path, "/api/account-agents")
            XCTAssertEqual(Set(post.body.keys), ["requestId", "count", "mascotBody", "account", "historyGeneration"])
            XCTAssertEqual(post.body["requestId"] as? String, confirmed.id.uuidString.lowercased())
            XCTAssertEqual(post.body["account"] as? String, AccountWorkspaceFixture.consentAccount)
            XCTAssertEqual(post.body["historyGeneration"] as? Int, 0)
            XCTAssertEqual(post.body["count"] as? Int, 100)
            XCTAssertEqual(post.body["mascotBody"] as? String, "animal-dog")
        }
        confirmed.acknowledge()
        let next = try PendingAgentBatch(retry.batch, history: retry.history, origin: try XCTUnwrap(connection.serverEnvironmentId), root: root)
        XCTAssertNotEqual(next.id, confirmed.id)
    }

    func testBatchCreationRechecksChiefAccountHistoryAndClientBeforePosting() async throws {
        AccountWorkspaceFixture.reset()
        let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        let (connection, transport, client) = try newClient()
        defer {
            transport.invalidateAndCancel()
            AccountSharingPreference.forget(connection.id)
            try? FileManager.default.removeItem(at: root)
        }
        let fleet = try AccountWorkspaceFixture.batchFleet()
        let session = Session(fixtureClient: client, fleet: fleet, fixtureToken: "sb_mobile_fixture_synthetic")
        do {
            _ = try await prepareBatch("create 100 bots", session: session, chat: .bot(fleet.bots[1]))
            XCTFail("Non-chief creation")
        } catch { XCTAssertTrue(error is CancellationError) }
        let review = try await prepareBatch("create 100 bots", session: session, chat: .bot(fleet.bots[0]))
        for change in 0..<3 {
            if change == 0 { AccountWorkspaceFixture.changeBatchOwner(account: "other") }
            if change == 1 { AccountWorkspaceFixture.changeBatchOwner(history: 1) }
            if change == 2 {
                AccountWorkspaceFixture.changeBatchOwner()
                session.replaceFixtureClient(client, restartRuntime: false)
            }
            do {
                _ = try await review.create(session, root: root) { true }
                XCTFail("Stale approval")
            } catch { XCTAssertTrue(error is CancellationError) }
        }
        XCTAssertFalse(AccountWorkspaceFixture.captures().contains { $0.method == "POST" })
        let random = try await prepareBatch("create 2 bots", session: session, chat: .bot(fleet.bots[0]))
        _ = try await random.create(session, root: root) { true }
        let post = try XCTUnwrap(AccountWorkspaceFixture.captures().last)
        XCTAssertEqual(post.method, "POST")
        XCTAssertEqual(post.body["count"] as? Int, 2)
        XCTAssertNil(post.body["mascotBody"])
    }
}
#endif
