import XCTest
import SwiftUI
import CompanionCore
@testable import StartupBot

final class LocalChatDraftTests: XCTestCase {
    func testCompanyPickerReservesLiteralOrdinalNamesBeforeFiltering() throws {
        let entries = [["id": "b", "name": "Studio"], ["id": "x", "name": "Studio · #1"],
                       ["id": "a", "name": "Studio"]]
        let data = try JSONSerialization.data(withJSONObject: ["version": 3, "companies": entries])
        let companies = try JSONDecoder().decode(CompanyIndex.self, from: data).companies
        for rows in [companies, Array(companies.reversed())] {
            let all = AgentDirectory.namedRows(rows, name: \.name, matching: "")
            XCTAssertEqual(Set(all.map(\.title)).count, 3)
            for (id, number) in [("x", 1), ("a", 2), ("b", 3)] {
                let title = "Studio · #\(number)"
                for term in ["#\(number)", title.lowercased()] {
                    let filtered = AgentDirectory.namedRows(rows, name: \.name, matching: term)
                    XCTAssertEqual(filtered.map(\.id), [id])
                    XCTAssertEqual(filtered.map(\.title), [title])
                }
            }
        }
    }

    @MainActor
    func testUsageLabelsMatchTheVisibleDirectoryWithoutDisplayingIdentifiers() throws {
        func agent(_ id: String, _ name: String) throws -> Bot {
            let json = """
            {"id":"\(id)","threadId":"thread","name":"\(name)","title":"","description":"","notifications":false,
             "color":"blue","unread":false,"modelSelection":{"instanceId":"test","model":"test"},"createdAt":0}
            """
            return try JSONDecoder().decode(Bot.self, from: Data(json.utf8))
        }
        var sales = try agent("secret-z", "Research")
        sales.section = "Sales"
        var hidden = try agent("hidden", "Research")
        hidden.hidden = true
        let bots = try [sales, agent("secret-a", "RESEARCH"), hidden, agent("private", "Research"), agent("solo", "Writer")]
        let expected = ["secret-z": "Research · #2 · Sales", "secret-a": "RESEARCH · #1", "solo": "Writer"]
        XCTAssertEqual(EngineQuotaButton.botNames(bots), expected)
        XCTAssertEqual(EngineQuotaButton.botNames(Array(bots.reversed())), expected)
    }

    func testCompanyPickerKeepsDistinctTargetsWhenFilteringAndReorderingDuplicateNames() throws {
        var entries = (1...120).map { ["id": String(format: "%03d", $0), "name": "Mây Studio"] }
        entries.append(["id": "121", "name": "Hà Nội"])
        let data = try JSONSerialization.data(withJSONObject: ["version": 1, "companies": entries])
        let index = try JSONDecoder().decode(CompanyIndex.self, from: data)
        let roster = AgentDirectory.namedRows(index.companies, name: \.name, matching: "")
        XCTAssertEqual(roster.map(\.id), index.companies.map(\.id))
        XCTAssertEqual(Set(roster.map(\.title)).count, 121)
        XCTAssertEqual(roster.last?.title, "Hà Nội")
        let filtered = AgentDirectory.namedRows(Array(index.companies.reversed()), name: \.name, matching: "  MAY STUDIO ")
        XCTAssertEqual(filtered.count, 120)
        XCTAssertEqual(filtered.first?.title, "Mây Studio · #120")
        let target = AgentDirectory.namedRows(Array(index.companies.reversed()), name: \.name, matching: "#12")
        XCTAssertEqual(target.map(\.id), ["012"])
        XCTAssertEqual(target.first?.title, "Mây Studio · #12")
        XCTAssertTrue(AgentDirectory.namedRows(index.companies, name: \.name, matching: "missing").isEmpty)
    }

    func testCouncilRoomLabelsOnlyDisambiguateMatchingNamesInIDOrder() {
        let rooms = [("z", "Studio", "Design"), ("a", " STUDIO ", "Sales"), ("b", "Finance", nil)]
        let labels = AgentDirectory.qualifiers(rooms)
        XCTAssertEqual(labels, ["a": "#1 · Sales", "z": "#2 · Design"])
        XCTAssertEqual(labels, AgentDirectory.qualifiers(Array(rooms.reversed())))
    }

    @MainActor
    func testDirectoryKeepsOneResultPerVisibleAgentAcrossTenWorkspaces() throws {
        for workspace in 1...10 {
            var state = CompanionState()
            state.bots = try (0...100).map { index in
                let json = """
                {"id":"agent-\(index)","threadId":"thread-\(workspace)-\(index)","name":"An","title":"Design","description":"","notifications":false,
                 "color":"blue","unread":false,"modelSelection":{"instanceId":"test","model":"test"},"createdAt":0,"hidden":\(index == 100),
                 "section":"Studio \(workspace)","tasks":[{"threadId":"first","title":"One","createdAt":0},{"threadId":"second","title":"Two","createdAt":1}]}
                """
                return try JSONDecoder().decode(Bot.self, from: Data(json.utf8))
            }
            let rows = state.chatSummaries()
            let matches = AgentDirectory.matches(rows + rows, name: "an")
            XCTAssertEqual(matches.count, 100)
            XCTAssertEqual(Set(matches.map(\.id)).count, 100)
            XCTAssertTrue(matches.allSatisfy { $0.chat.threadId.hasPrefix("thread-\(workspace)-") })
            let labels = AgentDirectory.qualifiers(matches)
            XCTAssertEqual(Set(labels.values).count, 100)
            XCTAssertTrue(labels.values.allSatisfy { $0.hasPrefix("#") && $0.hasSuffix(" · Studio \(workspace)") })
            XCTAssertEqual(AgentDirectory.qualifiers(Array(matches.reversed())), labels)
            let names = AgentDirectory.displayNames(state.bots)
            XCTAssertEqual(names.filter { $0.value.localizedCaseInsensitiveContains("#100") }.count, 1)
        }
    }

    @MainActor
    func testHomeHandoffDoesNotSurviveClearingAccountHistoryWithReusedIdentifiers() {
        let revision = UUID()
        let history = UUID()
        let context = HomeChatLaunch.Context(connectionID: "account", revision: revision,
                                             botID: "chief", threadID: "thread", clearRevision: nil,
                                             historyRevision: history)
        XCTAssertTrue(context.matches(connectionID: "account", revision: revision,
                                      botID: "chief", threadID: "thread", clearRevision: nil, historyRevision: history))
        XCTAssertFalse(context.matches(connectionID: "account", revision: revision,
                                       botID: "chief", threadID: "thread", clearRevision: nil, historyRevision: UUID()))
        XCTAssertFalse(context.matches(connectionID: "account", revision: revision,
                                       botID: "chief", threadID: "thread", clearRevision: nil))
    }

    @MainActor
    func testHomeHandoffRequiresOriginalConnectionChiefThreadRevisionAndHistory() {
        let revision = UUID()
        let context = HomeChatLaunch.Context(connectionID: "account-a", revision: revision,
                                             botID: "chief-a", threadID: "thread-a", clearRevision: 1)
        XCTAssertTrue(context.matches(connectionID: "account-a", revision: revision,
                                      botID: "chief-a", threadID: "thread-a", clearRevision: 1))
        XCTAssertFalse(context.matches(connectionID: "account-b", revision: revision,
                                       botID: "chief-a", threadID: "thread-a", clearRevision: 1))
        XCTAssertFalse(context.matches(connectionID: "account-a", revision: UUID(),
                                       botID: "chief-a", threadID: "thread-a", clearRevision: 1))
        XCTAssertFalse(context.matches(connectionID: "account-a", revision: revision,
                                       botID: "chief-b", threadID: "thread-a", clearRevision: 1))
        XCTAssertFalse(context.matches(connectionID: "account-a", revision: revision,
                                       botID: "chief-a", threadID: "thread-b", clearRevision: 1))
        XCTAssertFalse(context.matches(connectionID: "account-a", revision: revision,
                                       botID: "chief-a", threadID: "thread-a", clearRevision: 2))
        XCTAssertFalse(context.matches(connectionID: "account-a", revision: revision,
                                       botID: nil, threadID: nil, clearRevision: 1))
    }

    @MainActor
    func testHomeHandoffConsumesTextOnceAndNeverAutomaticallySendsMergedDrafts() {
        var consumed: [String] = []
        let payload = HomeChatLaunch.Payload(text: "Xin chào Ken") { consumed.append($0) }
        XCTAssertEqual(payload.take(), "Xin chào Ken")
        XCTAssertNil(payload.take())
        XCTAssertTrue(consumed.isEmpty)
        payload.stage("Xin chào Ken")
        payload.acknowledgeSend(submitted: "Xin chào Ken", ordinary: false)
        payload.acknowledgeSend(submitted: "Different message", ordinary: true)
        XCTAssertTrue(consumed.isEmpty)
        payload.acknowledgeSend(submitted: "Xin chào Ken", ordinary: true)
        payload.acknowledgeSend(submitted: "Xin chào Ken", ordinary: true)
        XCTAssertEqual(consumed, ["Xin chào Ken"])
        let abandoned = HomeChatLaunch.Payload(text: "private") { consumed.append($0) }
        XCTAssertEqual(abandoned.take(), "private")
        abandoned.discard()
        abandoned.acknowledgeSend(submitted: "private", ordinary: true)
        XCTAssertNil(abandoned.take())
        XCTAssertEqual(consumed, ["Xin chào Ken"])
        let fresh = HomeChatLaunch.combinedDraft(existing: "", incoming: "Xin chào Ken")
        XCTAssertEqual(fresh.text, "Xin chào Ken")
        XCTAssertTrue(fresh.send)
        XCTAssertTrue(HomeChatLaunch.combinedDraft(existing: fresh.text, incoming: fresh.text).send)
        let conflict = HomeChatLaunch.combinedDraft(existing: "Old draft", incoming: fresh.text)
        XCTAssertEqual(conflict.text, "Old draft\n\nXin chào Ken")
        XCTAssertFalse(conflict.send)
        let merged = HomeChatLaunch.Payload(text: fresh.text) { consumed.append($0) }
        XCTAssertEqual(merged.take(), fresh.text)
        merged.stage(conflict.text)
        merged.acknowledgeSend(submitted: "Old draft", ordinary: true)
        XCTAssertEqual(consumed, [fresh.text])
        merged.acknowledgeSend(submitted: conflict.text, ordinary: true)
        XCTAssertEqual(consumed, [fresh.text, fresh.text])
    }

    @MainActor
    func testHomeDraftRequiresReviewWhenChiefThreadOrHistoryChanges() {
        let revision = UUID()
        let original = HomeChatLaunch.Context(connectionID: "account", revision: revision,
                                              botID: "chief", threadID: "thread-a", clearRevision: 1)
        let next = HomeChatLaunch.Context(connectionID: "account", revision: revision,
                                          botID: "chief", threadID: "thread-b", clearRevision: 1)
        let cleared = HomeChatLaunch.Context(connectionID: "account", revision: revision,
                                             botID: "chief", threadID: "thread-a", clearRevision: 2)
        XCTAssertFalse(HomeChatLaunch.requiresReview(draft: "", bound: original, current: next))
        XCTAssertFalse(HomeChatLaunch.requiresReview(draft: "draft", bound: original, current: original))
        XCTAssertTrue(HomeChatLaunch.requiresReview(draft: "draft", bound: original, current: next))
        XCTAssertTrue(HomeChatLaunch.requiresReview(draft: "draft", bound: original, current: cleared))
        XCTAssertTrue(HomeChatLaunch.requiresReview(draft: "draft", bound: nil, current: original))
    }

    @MainActor
    func testOnlyAuthoritativeLegacyMobileRootUsesKenDisplayTitle() {
        typealias Launch = HomeChatLaunch
        func title(_ value: String = "StartupBot", thread: String = "root", name: String = "Ken",
                   role: String = "CEO", chief: Bool = true, mobile: Bool = true) -> String {
            Launch.legacyRootDisplayTitle(value, threadID: thread, botID: "root", botName: name,
                                         botTitle: role, isChief: chief, mobile: mobile)
        }
        XCTAssertEqual(title(), "Ken")
        XCTAssertEqual(title("My tasks"), "My tasks")
        XCTAssertEqual(title(thread: "child"), "StartupBot")
        XCTAssertEqual(title(name: "My assistant"), "StartupBot")
        XCTAssertEqual(title(role: "", chief: false), "StartupBot")
        XCTAssertEqual(title(mobile: false), "StartupBot")
    }

    @MainActor
    func testChiefWithoutARootTaskUsesItsNameAndPreservesAssignedTitles() throws {
        let data = """
        {"id":"root","threadId":"root","name":"Ken","title":"CEO","description":"","notifications":false,
         "color":"blue","unread":false,"modelSelection":{"instanceId":"test","model":"test"},"createdAt":0}
        """
        var bot = try JSONDecoder().decode(Bot.self, from: Data(data.utf8))
        bot.chiefOfStaff = true
        let untitled = AppLanguage.message("Untitled thread")
        XCTAssertEqual(ChatView.displayedThreadTitle(.bot(bot), mobile: true), "Ken")
        XCTAssertEqual(ChatView.displayedThreadTitle(.bot(bot), mobile: false), untitled)
        XCTAssertEqual(HomeChatLaunch.displayThreadTitle("Project", threadID: "root", bot: bot, mobile: true), "Project")
        var task = try XCTUnwrap(bot.threadGroups().first?.tasks.first)
        XCTAssertEqual(bot.threadLabel(task, mobile: true), "Ken")
        task.title = "StartupBot"
        var child = task
        child.threadId = "child"
        bot.tasks = [task, child]
        XCTAssertEqual(bot.threadLabel(task, mobile: true), "Ken")
        XCTAssertEqual(bot.threadLabel(task, mobile: false), "StartupBot")
        XCTAssertEqual(bot.threadLabel(child, mobile: true), "StartupBot")
        XCTAssertEqual(bot.localizedThreadGroups(matching: "Ken", mobile: true).flatMap(\.tasks).map(\.threadId), ["root"])
        XCTAssertEqual(bot.localizedThreadGroups(matching: "StartupBot", mobile: true).flatMap(\.tasks).map(\.threadId), ["child"])
        XCTAssertTrue(bot.localizedThreadGroups(matching: "Ken", mobile: false).isEmpty)
        let renamed = try JSONDecoder().decode(BotTask.self, from: Data(
            #"{"threadId":"root","title":"StartupBot","titleMode":"manual","createdAt":1}"#.utf8
        ))
        bot.tasks = [renamed]
        XCTAssertEqual(bot.threadLabel(renamed, mobile: true), "StartupBot")
        XCTAssertEqual(ChatView.displayedThreadTitle(.bot(bot), mobile: true), "StartupBot")
        XCTAssertEqual(bot.localizedThreadGroups(matching: "StartupBot", mobile: true).flatMap(\.tasks).map(\.threadId), ["root"])
        task.title = untitled
        bot.tasks = [task]
        XCTAssertEqual(ChatView.displayedThreadTitle(.bot(bot), mobile: true), untitled)
        bot.tasks = nil
        bot.threadId = "other"
        XCTAssertEqual(ChatView.displayedThreadTitle(.bot(bot), mobile: true), untitled)
    }

    @MainActor
    func testShopReadOnlyFollowsOnlyTheSelectedTask() throws {
        let json = """
        {"id":"root","threadId":"root","name":"Ken","title":"CEO","description":"","notifications":false,
         "color":"blue","unread":false,"modelSelection":{"instanceId":"test","model":"test"},"createdAt":0,
         "tasks":[{"threadId":"root","title":"Ken","createdAt":0},
                  {"threadId":"shop","title":"Orders","createdAt":0,"shopReadOnly":true}]}
        """
        let bot = try JSONDecoder().decode(Bot.self, from: Data(json.utf8))
        let rows = try XCTUnwrap(bot.tasks)
        let root = try XCTUnwrap(rows.first)
        let orders = try XCTUnwrap(rows.last)
        XCTAssertFalse(TaskManagerView.hasWritableSibling(root, in: rows))
        XCTAssertFalse(TaskManagerView.hasWritableSibling(orders, in: rows))
        let extra = try JSONDecoder().decode(BotTask.self, from: Data(
            #"{"threadId":"extra","title":"New","createdAt":1}"#.utf8
        ))
        XCTAssertTrue(TaskManagerView.hasWritableSibling(root, in: rows + [extra]))
        XCTAssertFalse(Chat.bot(bot).shopReadOnly)
        let shop = try XCTUnwrap(bot.projected(forThread: "shop"))
        XCTAssertTrue(Chat.bot(shop).shopReadOnly)
        XCTAssertFalse(Chat.bot(try XCTUnwrap(shop.projected(forThread: "root"))).shopReadOnly)
    }

    @MainActor
    func testChatHeaderUsesSameCanonicalTitleWithoutChangingRoutes() throws {
        let json = """
        {"id":"root","threadId":"root","name":"Ken","title":"CEO","description":"","notifications":false,"color":"blue","unread":false,"chiefOfStaff":true,"modelSelection":{"instanceId":"test","model":"test"},"createdAt":0,"tasks":[{"threadId":"root","title":"StartupBot","createdAt":0},{"threadId":"child","title":"StartupBot","createdAt":0},{"threadId":"custom","title":"Custom project","createdAt":0}]}
        """
        let bot = try JSONDecoder().decode(Bot.self, from: Data(json.utf8))
        let root = Chat.bot(bot)
        XCTAssertEqual(ChatView.displayedThreadTitle(root, mobile: true), "Ken")
        XCTAssertEqual(root.threadTitle, "StartupBot")
        XCTAssertEqual(root.threadId, "root")
        XCTAssertEqual(ChatView.displayedThreadTitle(root, mobile: false), "StartupBot")
        let child = Chat.bot(try XCTUnwrap(bot.projected(forThread: "child")))
        XCTAssertEqual(ChatView.displayedThreadTitle(child, mobile: true), "StartupBot")
        let custom = Chat.bot(try XCTUnwrap(bot.projected(forThread: "custom")))
        XCTAssertEqual(ChatView.displayedThreadTitle(custom, mobile: true), "Custom project")
        var renamed = bot
        renamed.name = "Custom assistant"
        XCTAssertEqual(ChatView.displayedThreadTitle(.bot(renamed), mobile: true), "StartupBot")
        var ambiguous = bot
        ambiguous.chiefOfStaff = false
        XCTAssertEqual(ChatView.displayedThreadTitle(.bot(ambiguous), mobile: true), "StartupBot")
    }

    @MainActor
    func testPermissionContinuesOnlyTheOriginalSendOnce() throws {
        typealias Approval = ChatView.SendApproval
        let revision = UUID()
        let request = ChatView.DraftRequest(store: nil, revision: revision, thread: "thread", active: true, retry: 0)
        let context = Approval.Context(request: request, scope: nil, conversation: "bot:one:thread",
                                       draft: Data("/s".utf8), attachments: [], council: .off)
        let original = Approval(context: context, explicitText: "/summary", commandQuery: "/s")
        var pending: Approval? = original
        XCTAssertNil(Approval.take(&pending, id: UUID(), context: context))
        let accepted = try XCTUnwrap(Approval.take(&pending, id: original.id, context: context))
        XCTAssertEqual(accepted.explicitText, "/summary")
        XCTAssertEqual(accepted.commandQuery, "/s")
        XCTAssertNil(Approval.take(&pending, id: original.id, context: context))
        XCTAssertNil(pending)
    }

    @MainActor
    func testPersonalSendWaitsForFreshApprovalAfterOfflineDraft() throws {
        typealias Approval = ChatView.SendApproval
        let request = ChatView.DraftRequest(store: nil, revision: UUID(), thread: "thread", active: true, retry: 0)
        var context = Approval.Context(request: request, scope: nil, conversation: "bot:one:thread",
                                       draft: Data("draft".utf8), attachments: [], council: .off)
        XCTAssertNil(Approval.personal(context: context, explicitText: nil, commandQuery: nil))
        context.liveRevision = UUID()
        let first = try XCTUnwrap(Approval.personal(context: context, explicitText: nil, commandQuery: nil))
        var pending: Approval? = first
        context.liveRevision = UUID()
        XCTAssertNil(Approval.take(&pending, id: first.id, context: context))
        let fresh = try XCTUnwrap(Approval.personal(context: context, explicitText: nil, commandQuery: nil))
        XCTAssertEqual(fresh.context.draft, Data("draft".utf8))
        XCTAssertNotEqual(first.id, fresh.id)
    }

    @MainActor
    func testPermissionCannotSendAfterDraftAccountOrDestinationChanges() throws {
        typealias Approval = ChatView.SendApproval
        let revision = UUID()
        let file = PendingMessageAttachment(data: Data([1]), name: "one.txt", mime: "text/plain", kind: .file)
        func context(client: UUID? = nil, active: Bool = true, target: String = "bot:one:thread",
                     text: String = "\u{00e9}", attached: Bool = true, mode: RoomCouncilMode = .off,
                     scope: CompanionClient.DraftScope? = nil) -> Approval.Context {
            let request = ChatView.DraftRequest(store: nil, revision: client ?? revision, thread: "thread", active: active, retry: 0)
            return .init(request: request, scope: scope, conversation: target, draft: Data(text.utf8),
                         attachments: attached ? [file] : [], council: mode)
        }
        let scope = try JSONDecoder().decode(CompanionClient.DraftScope.self, from: JSONSerialization.data(
            withJSONObject: ["account": "alice", "historyGeneration": 0, "threadInstance": UUID().uuidString]))
        for changed in [context(client: UUID()), context(active: false), context(target: "room:one:thread"),
                        context(text: "e\u{0301}"), context(attached: false), context(mode: .critique), context(scope: scope)] {
            let original = Approval(context: context(), explicitText: nil, commandQuery: nil)
            var pending: Approval? = original
            XCTAssertNil(Approval.take(&pending, id: original.id, context: changed))
            XCTAssertNil(Approval.take(&pending, id: original.id, context: context()))
        }
    }

    func testExportCleanupIsScopedAndExpiresAbandonedShares() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let first = try ChatExportFiles.write(Data(), name: "one.txt", in: root)
        let second = try ChatExportFiles.write(Data(), name: "two.json", in: root)
        XCTAssertThrowsError(try ChatExportFiles.write(Data(), name: "../file", in: root))
        ChatExportFiles.remove(first, in: root)
        ChatExportFiles.purgeExpired(in: root)
        XCTAssertFalse(FileManager.default.fileExists(atPath: first.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: second.path))
        ChatExportFiles.purgeExpired(in: root, now: Date().addingTimeInterval(90_000))
        XCTAssertFalse(FileManager.default.fileExists(atPath: second.path))
    }

    @MainActor
    func testComposerPersistsEachVerifiedEditBeforeReturning() throws {
        let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        let id = UUID().uuidString
        func open() -> LocalChatDrafts {
            LocalChatDrafts(connection: id, origin: "https://qa.invalid", session: "one", root: root)
        }
        defer {
            LocalChatDrafts.forget(id, root: root)
            try? FileManager.default.removeItem(at: root)
        }
        let scope = try JSONDecoder().decode(CompanionClient.DraftScope.self, from: JSONSerialization.data(
            withJSONObject: ["account": "alice", "historyGeneration": 0, "threadInstance": UUID().uuidString]))
        let store = open()
        try store.setEnabled(true)
        var text = "", lineBreak = false, current = true, submits = 0
        let input = ChatView.composerBinding(
            text: Binding(get: { text }, set: { text = $0 }),
            lineBreak: Binding(get: { lineBreak }, set: { lineBreak = $0 }),
            isCurrent: { current },
            byteLimit: LocalChatDrafts.maxBytes,
            save: { value in
                do { try store.save(value, thread: "qa", scope: scope) }
                catch { XCTFail("Could not save the test draft: \(error)") }
            },
            submit: { submits += 1 })
        input.wrappedValue = "ab"
        input.wrappedValue = "abc"
        input.wrappedValue = String(repeating: "🙂", count: 8193)
        XCTAssertEqual(text, "abc")
        XCTAssertEqual(try open().restore("qa", scope: scope), "abc")

        current = false
        input.wrappedValue = "late"
        XCTAssertEqual(text, "abc")
        XCTAssertEqual(try open().restore("qa", scope: scope), "abc")

        current = true
        input.wrappedValue = "abc\n"
        XCTAssertEqual(submits, 1)
        XCTAssertEqual(try open().restore("qa", scope: scope), "abc")
        lineBreak = true
        input.wrappedValue = "abc\n"
        XCTAssertFalse(lineBreak)
        XCTAssertEqual(try open().restore("qa", scope: scope), "abc\n")
        input.wrappedValue = ""
        XCTAssertNil(try open().restore("qa", scope: scope))
    }

    @MainActor
    func testLateReceiptPreservesNewBytesInVisibleAndSwitchedDrafts() {
        let submitted = "\u{00E9}", replacement = "e\u{0301}"
        XCTAssertEqual(submitted, replacement)
        var text = replacement
        var council = RoomCouncilMode.off
        var snapshots = ["thread": ChatView.ComposerSnapshot(text: replacement)]
        ChatView.acknowledge(submitted, text: &text, council: &council)
        snapshots["thread"]?.acknowledge(submitted)
        XCTAssertEqual(Array(text.utf8), Array(replacement.utf8))
        XCTAssertEqual(snapshots["thread"].map { Array($0.text.utf8) }, Array(replacement.utf8))

        ChatView.acknowledge(replacement, text: &text, council: &council)
        snapshots["thread"]?.acknowledge(replacement)
        XCTAssertEqual(text, "")
        XCTAssertEqual(snapshots["thread"]?.text, "")
    }

    @MainActor
    func testManualCommandsPreserveUnsentComposerAndSelectedFiles() throws {
        let commands = CommandSkillHUDView.defaultCommands
        let threads = try XCTUnwrap(commands.first { $0.id == "tasks" })
        let retryCommand = try XCTUnwrap(commands.first { $0.id == "retry" })
        let file = PendingMessageAttachment(data: Data([1]), name: "private.txt", mime: "text/plain", kind: .file)
        let privateText = "Unsent personal draft"
        XCTAssertNil(ChatView.selectedCommandQuery(nil, draft: privateText, command: threads))
        XCTAssertNil(ChatView.selectedCommandQuery(nil, draft: "/threads", command: threads))
        XCTAssertNil(ChatView.selectedCommandQuery("/th", draft: "edited", command: threads))
        XCTAssertEqual(ChatView.selectedCommandQuery("/th", draft: "/th", command: threads), "/th")
        let retry = ChatView.ComposerSubmission(draft: privateText, attachments: [file],
                                                explicitText: "Please retry the last turn", commandQuery: nil)
        XCTAssertEqual(retry.text, "Please retry the last turn")
        XCTAssertNil(retry.submittedDraft)
        XCTAssertTrue(retry.attachments.isEmpty)
        let query = ChatView.selectedCommandQuery("/re", draft: "/re", command: retryCommand)
        let typed = ChatView.ComposerSubmission(draft: "/re", attachments: [file], explicitText: retry.text, commandQuery: query)
        XCTAssertEqual(typed.submittedDraft, "/re")
        XCTAssertTrue(typed.attachments.isEmpty)
        let ordinary = ChatView.ComposerSubmission(draft: privateText, attachments: [file], explicitText: nil, commandQuery: nil)
        XCTAssertEqual(ordinary.submittedDraft, privateText)
        XCTAssertEqual(ordinary.attachments, [file])
    }

    @MainActor
    func testSelectedCommandConsumesSubstringAndDescriptionQueriesOnlyForTheExactDraft() {
        let command = CommandSkillItem(id: "tasks", title: "/threads", description: "Review café",
                                      iconName: "folder", brandColor: .blue, command: "/threads")
        for query in ["/read", "/CAFÉ", "/"] {
            XCTAssertEqual(ChatView.selectedCommandQuery(query, draft: query, command: command), query)
        }
        XCTAssertNil(ChatView.selectedCommandQuery("/café", draft: "/cafe\u{301}", command: command))
        XCTAssertNil(ChatView.selectedCommandQuery("/other", draft: "/other", command: command))
    }

    func testOnlyTheOriginalExcludedFileAcceptsAnUnadmittedDraft() throws {
        let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        let id = UUID().uuidString
        defer { LocalChatDrafts.forget(id, root: root); try? FileManager.default.removeItem(at: root) }
        let store = LocalChatDrafts(connection: id, origin: "https://qa.invalid", session: "one", root: root)
        let scope = try JSONDecoder().decode(CompanionClient.DraftScope.self, from: Data("""
        {"account":"fixture","historyGeneration":0,"threadInstance":"\(UUID().uuidString)"}
        """.utf8))
        try store.setEnabled(true)
        let start = Date(timeIntervalSince1970: 1_000_000)
        func exclude(_ text: String, _ elapsed: TimeInterval) throws -> UUID? {
            try store.excludeForSend(text, thread: "thread", scope: scope, now: start.addingTimeInterval(elapsed))
        }
        func recover(_ text: String, _ submission: UUID, _ elapsed: TimeInterval) throws {
            try store.restoreUnadmitted(text, thread: "thread", scope: scope, submission: submission, now: start.addingTimeInterval(elapsed))
        }
        func read(_ elapsed: TimeInterval) throws -> String? {
            try store.restore("thread", scope: scope, now: start.addingTimeInterval(elapsed))
        }
        XCTAssertNil(try exclude("original", 0))
        try store.save("original", thread: "thread", scope: scope, now: start)
        XCTAssertNil(try exclude("another scene", 1))
        XCTAssertEqual(try read(1), "original")
        let first = try XCTUnwrap(exclude("original", 86_390))
        XCTAssertNil(try read(86_391))
        try recover("original", first, 86_395)
        XCTAssertEqual(try read(86_399), "original")
        let fm = FileManager.default
        let folder = root.appending(path: "LocalChatDrafts")
        let owner = try XCTUnwrap(fm.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil).first)
        let active = try XCTUnwrap(fm.contentsOfDirectory(at: owner, includingPropertiesForKeys: nil).first)
        let recovered = try XCTUnwrap(fm.contentsOfDirectory(at: active, includingPropertiesForKeys: nil).first)
        let incomplete = active.appending(path: ".recover-" + UUID().uuidString)
        try Data("fixture interrupted write".utf8).write(to: incomplete)
        LocalChatDrafts.sweep(root: root, now: start.addingTimeInterval(86_399))
        XCTAssertTrue(fm.fileExists(atPath: recovered.path))
        LocalChatDrafts.sweep(root: root, now: start.addingTimeInterval(86_400))
        XCTAssertFalse(fm.fileExists(atPath: recovered.path))
        XCTAssertFalse(fm.fileExists(atPath: incomplete.path))
        XCTAssertNil(try read(86_400))
        try store.save("original", thread: "thread", scope: scope, now: start)
        let expired = try XCTUnwrap(exclude("original", 86_399))
        try recover("original", expired, 86_400)
        XCTAssertNil(try read(86_400))
        try store.save("A", thread: "thread", scope: scope, now: start)
        let second = try XCTUnwrap(exclude("A", 0))
        try store.save("B", thread: "thread", scope: scope, now: start)
        try store.save("A", thread: "thread", scope: scope, now: start)
        try recover("stale", second, 1)
        XCTAssertEqual(try read(1), "A")
        let third = try XCTUnwrap(exclude("A", 1))
        XCTAssertNil(try exclude("A", 1))
        try recover("stale", third, 2)
        XCTAssertNil(try read(2))
        try store.save("A", thread: "thread", scope: scope, now: start)
        let fourth = try XCTUnwrap(exclude("A", 1))
        try store.setEnabled(false)
        try store.setEnabled(true)
        try recover("stale", fourth, 2)
        XCTAssertNil(try read(2))
    }

    func testRetryKeepsItsModelUntilAcknowledgedOrProvenUnadmitted() throws {
        for model: String? in [nil, "first"] {
            var ids = MobileSendIDs<Int>()
            let revision = UUID(), attempt = UUID()
            let first = try XCTUnwrap(ids.reserve(1, scope: nil, revision: revision, approvedModel: model))
            XCTAssertFalse(ids.permitsModel("second", message: 1, scope: nil, revision: revision))
            XCTAssertNil(ids.reserve(1, scope: nil, revision: revision, approvedModel: "second"))
            if model != nil { XCTAssertNil(ids.reserve(1, scope: nil, revision: revision)) }
            XCTAssertEqual(ids.reserve(1, scope: nil, revision: revision, approvedModel: model), first)
            ids.acknowledge(first.id, message: 1, scope: nil, revision: revision)
            let next = try XCTUnwrap(ids.reserve(1, scope: nil, revision: revision, attempt: attempt, approvedModel: "second"))
            XCTAssertNotEqual(first.id, next.id)
            XCTAssertEqual(next.approvedModel, "second")
            XCTAssertTrue(ids.confirmUnadmitted(1, scope: nil, revision: revision, attempt: attempt))
            XCTAssertEqual(ids.reserve(1, scope: nil, revision: revision, approvedModel: model)?.approvedModel, model)
        }
    }

    func testPairedRetryKeepsIDsAcrossTransportAttemptsUntilThePairingEnds() throws {
        var ids = PairedSendIDs<Int>()
        let originals = try (0..<20).map { try XCTUnwrap(ids.reserve($0, attempt: UUID())) }
        XCTAssertNil(ids.reserve(20, attempt: UUID()))
        for (draft, previous) in originals.enumerated() {
            XCTAssertEqual(ids.reserve(draft, attempt: UUID()), previous)
        }
        ids.acknowledge(originals[1], message: 1)
        XCTAssertNotNil(ids.reserve(20, attempt: UUID()))
        ids = .init()
        let next = try XCTUnwrap(ids.reserve(0, attempt: UUID()))
        XCTAssertNotEqual(next, originals[0])
        ids.acknowledge(originals[0], message: 0)
        XCTAssertEqual(ids.reserve(0, attempt: UUID()), next)
    }

    func testRevokedUnsentMessagesWithoutDraftStorageDoNotConsumeRetrySlots() throws {
        var ids = MobileSendIDs<String>()
        let revision = UUID()
        for i in 0..<25 {
            let attempt = UUID(), text = "draft-\(i)"
            XCTAssertNotNil(ids.reserve(text, scope: nil, revision: revision, attempt: attempt))
            XCTAssertTrue(ids.confirmUnadmitted(text, scope: nil, revision: revision, attempt: attempt))
            XCTAssertFalse(ids.needsModeConfirmation)
        }
        let first = UUID()
        let id = try XCTUnwrap(ids.reserve("uncertain", scope: nil, revision: revision, attempt: first))
        XCTAssertEqual(ids.reserve("uncertain", scope: nil, revision: revision), id)
        XCTAssertFalse(ids.confirmUnadmitted("uncertain", scope: nil, revision: revision, attempt: first))
        XCTAssertTrue(ids.needsModeConfirmation)
    }

    func testUnadmittedAttemptsKeepTheirIDAndNeverCertifyAnOverlappingOrUnknownAttempt() throws {
        var ids = MobileSendIDs<String>()
        let scope = try JSONDecoder().decode(CompanionClient.DraftScope.self, from: Data("""
        {"account":"fixture","historyGeneration":0,"threadInstance":"\(UUID().uuidString)"}
        """.utf8))
        let revision = UUID(), a = UUID(), b = UUID(), c = UUID()
        let first = try XCTUnwrap(ids.reserve("message", scope: scope, revision: revision, attempt: a))
        XCTAssertTrue(ids.confirmUnadmitted("message", scope: scope, revision: revision, attempt: a))
        XCTAssertFalse(ids.confirmUnadmitted("message", scope: scope, revision: revision, attempt: a))
        XCTAssertEqual(ids.reserve("message", scope: scope, revision: revision, attempt: b), first)
        XCTAssertEqual(ids.reserve("message", scope: scope, revision: revision, attempt: c), first)
        XCTAssertFalse(ids.confirmUnadmitted("message", scope: scope, revision: revision, attempt: b))
        XCTAssertFalse(ids.confirmUnadmitted("message", scope: scope, revision: revision, attempt: c))
        XCTAssertEqual(ids.reserve("message", scope: scope, revision: revision), first)
        XCTAssertTrue(ids.needsModeConfirmation)
    }

    func testCapacityReclaimsOnlyProvenUnadmittedIDs() throws {
        let scope = try JSONDecoder().decode(CompanionClient.DraftScope.self, from: Data("""
        {"account":"fixture","historyGeneration":0,"threadInstance":"\(UUID().uuidString)"}
        """.utf8))
        let revision = UUID()
        for recoverable in [0, 1, 20] {
            var ids = MobileSendIDs<Int>()
            var original: [MobileSendIDs<Int>.Reservation] = []
            for message in 0..<20 {
                let attempt = UUID()
                let id = try XCTUnwrap(ids.reserve(message, scope: scope, revision: revision, attempt: attempt))
                original.append(id)
                if message < recoverable {
                    XCTAssertTrue(ids.confirmUnadmitted(message, scope: scope, revision: revision, attempt: attempt))
                } else if message.isMultiple(of: 2) {
                    XCTAssertEqual(ids.reserve(message, scope: scope, revision: revision), id)
                }
            }
            XCTAssertEqual(ids.needsModeConfirmation, recoverable < 20)
            XCTAssertEqual(ids.canReserve(20, scope: scope, revision: revision), recoverable > 0)
            XCTAssertEqual(ids.reserve(20, scope: scope, revision: revision) != nil, recoverable > 0)
            for message in recoverable..<20 {
                XCTAssertEqual(ids.reserve(message, scope: scope, revision: revision), original[message])
            }
        }
    }

    func testForegroundSweepRemovesExpiredAndOrphanFilesWithoutOpeningThreads() throws {
        let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        let id = UUID().uuidString
        defer {
            LocalChatDrafts.forget(id, root: root)
            try? FileManager.default.removeItem(at: root)
        }
        let fm = FileManager.default
        let store = LocalChatDrafts(connection: id, origin: "https://qa.invalid", session: "one", root: root)
        let data = try JSONSerialization.data(withJSONObject: [
            "account": "alice", "historyGeneration": 1, "threadInstance": UUID().uuidString
        ])
        let scope = try JSONDecoder().decode(CompanionClient.DraftScope.self, from: data)
        try store.setEnabled(true)
        try store.save("expired", thread: "old", scope: scope)
        let base = root.appending(path: "LocalChatDrafts")
        let owner = try XCTUnwrap(fm.contentsOfDirectory(at: base, includingPropertiesForKeys: nil).first)
        let active = try XCTUnwrap(fm.contentsOfDirectory(at: owner, includingPropertiesForKeys: nil).first)
        let old = try XCTUnwrap(fm.contentsOfDirectory(at: active, includingPropertiesForKeys: nil).first)
        try fm.setAttributes([.modificationDate: Date().addingTimeInterval(-86401)], ofItemAtPath: old.path)
        let orphan = owner.appending(path: "previous")
        try fm.copyItem(at: active, to: orphan)
        try store.save("fresh", thread: "new", scope: scope)
        LocalChatDrafts.sweep(root: root)
        XCTAssertFalse(fm.fileExists(atPath: old.path))
        XCTAssertFalse(fm.fileExists(atPath: orphan.path))
        XCTAssertEqual(try store.restore("new", scope: scope), "fresh")
        LocalChatDrafts.forget(id, root: root)
        XCTAssertFalse(fm.fileExists(atPath: owner.path))
    }

    func testOversizedMessagesNeverNeedAReservationAndDoNotDisplaceUnknownSends() throws {
        var ids = MobileSendIDs<Int>()
        let revision = UUID()
        let limit = String(repeating: "🙂", count: 2048)
        for key in 0..<20 {
            XCTAssertEqual(ids.admission(text: limit + "a", message: key, scope: nil, revision: revision), .oversized)
        }
        XCTAssertFalse(ids.needsModeConfirmation)
        XCTAssertEqual(ids.admission(text: limit, message: 20, scope: nil, revision: revision), .ready)
        let original = try XCTUnwrap(ids.reserve(20, scope: nil, revision: revision))
        XCTAssertEqual(ids.admission(text: limit + "ế", message: 20, scope: nil, revision: revision), .oversized)
        XCTAssertEqual(ids.reserve(20, scope: nil, revision: revision), original)
    }

    func testMobileOffDoesNotLoseUnknownSendOrModeWarningAtCapacity() throws {
        var ids = MobileSendIDs<Int>()
        let revision = UUID()
        let first = try XCTUnwrap(ids.reserve(0, scope: nil, revision: revision))
        for i in 1..<20 { XCTAssertNotNil(ids.reserve(i, scope: nil, revision: revision)) }
        XCTAssertEqual(ids.admission(text: "new", message: 20, scope: nil, revision: revision), .full)
        XCTAssertEqual(ids.admission(text: "retry", message: 0, scope: nil, revision: revision), .ready)
        ids.acknowledge(UUID().uuidString, message: 0, scope: nil, revision: revision)
        XCTAssertFalse(ids.canReserve(20, scope: nil, revision: revision))
        XCTAssertNil(ids.reserve(20, scope: nil, revision: revision))
        XCTAssertTrue(ids.needsModeConfirmation)
        XCTAssertEqual(ids.reserve(0, scope: nil, revision: revision), first)
        ids.acknowledge(first.id, message: 0, scope: nil, revision: revision)
        XCTAssertEqual(ids.admission(text: "new", message: 20, scope: nil, revision: revision), .ready)
        let next = try XCTUnwrap(ids.reserve(0, scope: nil, revision: revision))
        ids.acknowledge(first.id, message: 0, scope: nil, revision: revision)
        XCTAssertEqual(ids.reserve(0, scope: nil, revision: revision), next)
        for i in 1..<20 {
            let id = try XCTUnwrap(ids.reserve(i, scope: nil, revision: revision))
            ids.acknowledge(id.id, message: i, scope: nil, revision: revision)
        }
        XCTAssertTrue(ids.needsModeConfirmation)
        ids.acknowledge(next.id, message: 0, scope: nil, revision: revision)
        XCTAssertFalse(ids.needsModeConfirmation)
    }

    func testScopedRetryCapacityLateAcknowledgementAndRotation() throws {
        func scope() throws -> CompanionClient.DraftScope {
            let data = try JSONSerialization.data(withJSONObject: [
                "account": "alice", "historyGeneration": 1, "threadInstance": UUID().uuidString
            ])
            return try JSONDecoder().decode(CompanionClient.DraftScope.self, from: data)
        }
        let a = try scope(), b = try scope(), revision = UUID()
        var ids = MobileSendIDs<Int>()
        XCTAssertFalse(ids.needsModeConfirmation)
        let probe = try XCTUnwrap(ids.reserve(0, scope: a, revision: revision))
        XCTAssertTrue(ids.needsModeConfirmation)
        ids.acknowledge(probe.id, message: 0, scope: a, revision: revision)
        XCTAssertFalse(ids.needsModeConfirmation)
        let first = try XCTUnwrap(ids.reserve(0, scope: a, revision: revision))
        for i in 1..<20 { XCTAssertNotNil(ids.reserve(i, scope: a, revision: revision)) }
        XCTAssertTrue(ids.canReserve(0, scope: a, revision: revision))
        XCTAssertFalse(ids.canReserve(20, scope: a, revision: revision))
        XCTAssertNil(ids.reserve(20, scope: a, revision: revision))
        XCTAssertEqual(ids.reserve(0, scope: a, revision: revision), first)
        ids.acknowledge(first.id, message: 0, scope: a, revision: revision)
        let next = try XCTUnwrap(ids.reserve(0, scope: a, revision: revision))
        XCTAssertNotEqual(first, next)
        ids.acknowledge(first.id, message: 0, scope: a, revision: revision)
        XCTAssertEqual(ids.reserve(0, scope: a, revision: revision), next)
        ids = .init()
        let old = try XCTUnwrap(ids.reserve(0, scope: a, revision: revision))
        XCTAssertNotEqual(old, next)
        XCTAssertNotEqual(try XCTUnwrap(ids.reserve(0, scope: b, revision: revision)), old)
        XCTAssertNotEqual(try XCTUnwrap(ids.reserve(0, scope: a, revision: UUID())), old)
    }

    func testTemporaryTextNeverOverwritesRecoveryOrMovesAcrossThreadsOrInstances() throws {
        func scope() throws -> CompanionClient.DraftScope {
            let data = try JSONSerialization.data(withJSONObject: [
                "account": "alice", "historyGeneration": 1, "threadInstance": UUID().uuidString
            ])
            return try JSONDecoder().decode(CompanionClient.DraftScope.self, from: data)
        }
        let original = try scope(), replaced = try scope()
        let store = LocalChatDrafts(connection: "same", origin: "https://qa.invalid", session: "alice")
        let other = LocalChatDrafts(connection: "same", origin: "https://qa.invalid", session: "bob")
        let revision = UUID()
        let a = TemporaryChatText.Key(store: store, revision: revision, thread: "a")
        let b = TemporaryChatText.Key(store: store, revision: revision, thread: "b")
        var temporary = TemporaryChatText()
        let limit = String(repeating: "🙂", count: 8192)
        temporary.edit(limit + "a", key: a, original: original)
        XCTAssertNil(temporary.take(key: a, verified: original, composer: ""))
        XCTAssertEqual(temporary.text(for: a), limit + "a")
        temporary.edit(limit, key: a, original: original)
        XCTAssertEqual(temporary.take(key: a, verified: original, composer: ""), limit)
        temporary.edit("offline", key: a, original: original)
        temporary.edit("other", key: b, original: nil)
        XCTAssertNil(temporary.take(key: a, verified: nil, composer: ""))
        XCTAssertNil(temporary.take(key: a, verified: original, composer: "saved"))
        temporary.edit("edited", key: a, original: replaced)
        XCTAssertNil(temporary.take(key: a, verified: replaced, composer: ""))
        XCTAssertEqual(temporary.text(for: a), "edited")
        XCTAssertEqual(temporary.take(key: a, verified: original, composer: ""), "edited")
        XCTAssertNil(temporary.take(key: a, verified: original, composer: ""))
        XCTAssertEqual(temporary.text(for: b), "other")
        XCTAssertNil(temporary.take(key: b, verified: replaced, composer: ""))
        XCTAssertEqual(temporary.text(for: b), "other")
        temporary.edit("old", key: a, original: original)
        temporary.revalidate(a, scope: replaced)
        XCTAssertEqual(temporary.text(for: a), "")
        temporary.reject(a, text: "edited during send")
        XCTAssertTrue(temporary.blocked.contains(a))
        temporary.retry(a)
        temporary.revalidate(a, scope: replaced)
        XCTAssertFalse(temporary.blocked.contains(a))
        XCTAssertEqual(temporary.copies[a], ["old", "edited during send"])
        XCTAssertNil(temporary.take(key: a, verified: replaced, composer: ""))
        for next in [TemporaryChatText.Key(store: other, revision: revision, thread: "a"),
                     TemporaryChatText.Key(store: store, revision: UUID(), thread: "a")] {
            temporary.edit("private", key: a, original: original)
            XCTAssertEqual(temporary.text(for: next), "")
            XCTAssertNil(temporary.take(key: next, verified: original, composer: ""))
            temporary.reject(a, text: "private")
            temporary.retainSession(of: next)
            XCTAssertNil(temporary.copies[a])
            XCTAssertFalse(temporary.blocked.contains(a))
            XCTAssertEqual(temporary.text(for: a), "")
            XCTAssertEqual(temporary.text(for: b), "")
        }
    }

    func testRestartIsolationExpiryAndPreDispatchRemoval() throws {
        let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        let id = UUID().uuidString
        defer {
            LocalChatDrafts.forget(id, root: root)
            try? FileManager.default.removeItem(at: root)
        }
        func store(_ session: String = "one", origin: String = "https://qa.invalid") -> LocalChatDrafts {
            LocalChatDrafts(connection: id, origin: origin, session: session, root: root)
        }
        let instance = UUID()
        func scope(_ account: String = "alice", generation: Int = 1, thread: UUID? = nil) throws -> CompanionClient.DraftScope {
            let data = try JSONSerialization.data(withJSONObject: [
                "account": account, "historyGeneration": generation, "threadInstance": (thread ?? instance).uuidString
            ])
            return try JSONDecoder().decode(CompanionClient.DraftScope.self, from: data)
        }
        let a = try scope()
        let text = "Nháp 🐈"
        XCTAssertFalse(store().enabled)
        XCTAssertThrowsError(try store().save(text, thread: "a", scope: a))
        try store().setEnabled(true)
        try store().save(text, thread: "a", scope: a)
        XCTAssertEqual(try store().restore("a", scope: a), text)
        XCTAssertNil(try store().restore("b", scope: a))
        XCTAssertNil(try store("two").restore("a", scope: a))
        XCTAssertNil(try store(origin: "https://other.invalid").restore("a", scope: a))
        for other in [try scope("bob"), try scope(generation: 2), try scope(thread: UUID())] {
            try store().save(text, thread: "a", scope: a)
            XCTAssertNil(try store().restore("a", scope: other))
            XCTAssertEqual(try store().restore("a", scope: a), text)
        }
        let deleteAck = store().pendingThreadRemoval("a")
        let recreated = try scope(thread: UUID())
        try store().save("replacement", thread: "a", scope: recreated)
        deleteAck()
        XCTAssertNil(try store().restore("a", scope: a))
        XCTAssertEqual(try store().restore("a", scope: recreated), "replacement")
        let newer = try scope(generation: 2, thread: UUID())
        try store().save("new generation", thread: "a", scope: newer)
        store().removeHistory(account: "alice", generation: 1)
        store().removeHistory(account: "alice", generation: 1)
        XCTAssertTrue(store().enabled)
        XCTAssertNil(try store().restore("a", scope: recreated))
        XCTAssertEqual(try store().restore("a", scope: newer), "new generation")
        try store().save(text, thread: "a", scope: a)
        XCTAssertNil(try store().restore("a", scope: a, now: Date().addingTimeInterval(86401)))
        try store().save(text, thread: "a", scope: a)
        try store().clear("a", scope: a)
        XCTAssertNil(try store().restore("a", scope: a))
        try store().save(text, thread: "a", scope: a)
        let full = String(repeating: "🙂", count: 8192)
        try store().save(full, thread: "a", scope: a)
        let tooLong = Dictation.draft(base: full, transcript: "hello")
        XCTAssertFalse(LocalChatDrafts.accepts(tooLong))
        XCTAssertTrue(LocalChatDrafts.accepts(tooLong, limit: nil))
        XCTAssertThrowsError(try store().save(tooLong, thread: "a", scope: a))
        XCTAssertEqual(try store().restore("a", scope: a), full)
        try store().save(text, thread: "a", scope: a)
        try store().setEnabled(false)
        try store().setEnabled(true)
        XCTAssertNil(try store().restore("a", scope: a))
        LocalChatDrafts.forget(id, root: root)
        XCTAssertFalse(store().enabled)
    }
}
