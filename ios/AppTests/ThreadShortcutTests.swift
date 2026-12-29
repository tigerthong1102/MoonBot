import CompanionCore
import Speech
import SwiftUI
import XCTest
@testable import StartupBot

final class ThreadShortcutTests: XCTestCase {
    @MainActor
    func testNewGroupRetainsNameAndVisibleMembersAfterDeletion() {
        var draft = NewGroupSheet.Draft(name: "  Launch team  ", members: ["a", "b"])
        draft.retainVisibleMembers(["c", "a"])
        XCTAssertEqual(draft.name, "  Launch team  ")
        XCTAssertEqual(draft.members, ["a"])
        draft.retainVisibleMembers(["a", "b", "c"])
        XCTAssertEqual(draft.members, ["a"])
        draft.members.insert("c")
        XCTAssertEqual(draft.members, ["a", "c"])
        draft.retainVisibleMembers([])
        XCTAssertTrue(draft.members.isEmpty)
        XCTAssertEqual(draft.name, "  Launch team  ")
    }

    @MainActor
    func testWorkspaceDirectoryRequiresAnActualDestination() throws {
        var state = CompanionState()
        XCTAssertFalse(AgentWorkspaceDirectory.available(in: state, connectionCount: 1))
        XCTAssertTrue(AgentWorkspaceDirectory.available(in: state, connectionCount: 2))
        let url = try XCTUnwrap(Bundle.main.url(forResource: "ThreadPreview", withExtension: "json"))
        var bot = try XCTUnwrap(JSONDecoder().decode(Fleet.self, from: Data(contentsOf: url)).bots.first)
        bot.section = "Studio"
        bot.pinned = false
        bot.hidden = false
        state.bots = [bot]
        XCTAssertTrue(AgentWorkspaceDirectory.available(in: state, connectionCount: 1))
        state.bots[0].hidden = true
        XCTAssertFalse(AgentWorkspaceDirectory.available(in: state, connectionCount: 1))
    }

    @MainActor
    func testVoiceCaptionWaitsForPermissionAndIgnoresCancelledRequests() async {
        let caption = InboxVoiceCaption()
        for status in [SFSpeechRecognizerAuthorizationStatus.authorized, .denied, .restricted, .notDetermined] {
            let allowed = await withCheckedContinuation { continuation in
                caption.requestPermission(using: { status }) { continuation.resume(returning: $0) }
            }
            XCTAssertEqual(allowed, status == .authorized)
        }
        let next = await withCheckedContinuation { continuation in
            caption.requestPermission(using: {
                caption.stop()
                caption.requestPermission(using: { .denied }) { continuation.resume(returning: $0) }
                return .authorized
            }) { _ in XCTFail("A cancelled recording must not start recognition") }
        }
        XCTAssertFalse(next)
    }

    @MainActor
    func testVoiceCaptionKeepsLanguageAndScript() {
        let locales = Set(["en-US", "zh-Hans-CN", "zh-Hant-TW", "es-MX"].map { Locale(identifier: $0) })
        let options = InboxVoiceCaption.candidates("zh-TW", supported: locales)
        XCTAssertTrue(options.contains(Locale(identifier: "zh-Hant-TW")))
        XCTAssertFalse(options.contains(Locale(identifier: "zh-Hans-CN")))
        XCTAssertFalse(options.contains(Locale(identifier: "en-US")))
        XCTAssertTrue(InboxVoiceCaption.candidates("", supported: locales).isEmpty)
    }

    @MainActor
    func testPairedUnreadReplyBecomesEligibleOnActivationWithoutAnotherUnreadTransition() throws {
        let url = try XCTUnwrap(Bundle.main.url(forResource: "ThreadPreview", withExtension: "json"))
        var bot = try XCTUnwrap(JSONDecoder().decode(Fleet.self, from: Data(contentsOf: url)).bots.first)
        typealias Receipt = ChatView.PairedReceipt
        let revision = UUID()
        var state = CompanionState()
        bot.tasks?[0].unread = true
        state.hydrate(Fleet(bots: [bot], groups: []))
        func receipt(_ phase: ScenePhase, mobile: Bool = false, epoch: UInt64? = 1) -> Receipt? {
            Receipt(.bot(bot), state: state, revision: revision, streamEpoch: epoch, mobile: mobile, phase: phase)
        }
        bot.unread = false
        XCTAssertNil(receipt(.active))
        bot.unread = true
        XCTAssertNil(receipt(.inactive))
        XCTAssertNil(receipt(.background))
        XCTAssertNil(receipt(.active, epoch: nil))
        let active = try XCTUnwrap(receipt(.active))
        XCTAssertEqual(active.conversationID, Chat.bot(bot).conversationID)
        XCTAssertEqual(active.throughID, "preview-gmail-reply")
        XCTAssertEqual(active, receipt(.active))
        XCTAssertNotEqual(active, receipt(.active, epoch: 2))
        XCTAssertNotEqual(active, Receipt(.bot(bot), state: state, revision: UUID(), streamEpoch: 1, mobile: false, phase: .active))
        XCTAssertNil(receipt(.active, mobile: true))
        bot.threadId = "another"
        XCTAssertNil(receipt(.active))
    }

    @MainActor
    func testPairedBotReceiptRequiresTheLoadedCurrentBranchAndRespectsHeldUnread() throws {
        let url = try XCTUnwrap(Bundle.main.url(forResource: "ThreadPreview", withExtension: "json"))
        var bot = try XCTUnwrap(JSONDecoder().decode(Fleet.self, from: Data(contentsOf: url)).bots.first)
        let thread = bot.threadId
        bot.tasks?[0].unread = true
        let chat = Chat.bot(bot)
        var state = CompanionState()
        state.hydrate(Fleet(bots: [bot], groups: []))
        state.hasMore[thread] = nil
        XCTAssertNil(state.unreadPairedBotTail(for: chat))
        state.hasMore[thread] = false
        state.activeLeafIds[thread] = "unloaded-leaf"
        XCTAssertNil(state.unreadPairedBotTail(for: chat))
        state.activeLeafIds[thread] = nil
        XCTAssertEqual(state.unreadPairedBotTail(for: chat), "preview-gmail-reply")
        for held in ["", "preview-gmail-reply"] {
            state.bots[0].tasks?[0].heldUnread = held
            XCTAssertNil(state.unreadPairedBotTail(for: chat))
        }
        state.bots[0].tasks?[0].heldUnread = nil
        state.bots[0].tasks?[1].heldUnread = "other-thread"
        let revision = UUID()
        func receipt() -> ChatView.PairedReceipt? {
            ChatView.PairedReceipt(chat, state: state, revision: revision, streamEpoch: 1, mobile: false, phase: .active)
        }
        let prior = try XCTUnwrap(receipt())
        state.messages[thread]?.append(try JSONDecoder().decode(Message.self, from: Data("""
        {"id":"new-reply","parentId":"preview-gmail-reply","role":"bot","kind":"text","text":"Next","at":1789088430001}
        """.utf8)))
        XCTAssertEqual(receipt(), prior)
        state.activeLeafIds[thread] = "new-reply"
        XCTAssertNotEqual(receipt(), prior)
        XCTAssertEqual(receipt()?.throughID, "new-reply")
        state.bots[0].tasks?[0].unread = false
        XCTAssertNil(receipt())
        state.bots[0].tasks?[0].unread = true
        state.messages[thread] = []
        XCTAssertNil(receipt())
        state.bots = []
        XCTAssertNil(receipt())
    }

    @MainActor
    func testHomeKeepsTheChiefUntilItsRootPageIsKnownToBeEmpty() throws {
        let store = ThreadShortcuts(Connection(id: "chief-test", name: "Demo", host: "127.0.0.1", port: 443))
        var chief = try JSONDecoder().decode(Bot.self, from: Data("""
        {"id":"chief","threadId":"chief","chiefOfStaff":true,"name":"Ken","title":"CEO","description":"",
         "notifications":true,"color":"blue","unread":true,"createdAt":1,"modelSelection":{"instanceId":"test","model":"test"},
         "tasks":[{"threadId":"chief","title":"StartupBot","createdAt":1,"unread":true}]}
        """.utf8))
        var state = CompanionState()
        state.hydrate(Fleet(bots: [chief], groups: []))
        XCTAssertFalse(state.hasLoadedPage(forThread: chief.id))
        XCTAssertEqual(state.messages[chief.id]?.count, 0)
        let recent = HomeChats.recentChats(store.snapshot(state), state: state, mobileChief: chief)
        XCTAssertEqual(recent.map(\.thread), [chief.id])
        XCTAssertEqual(state.unreadCount, 1)
        chief.unread = false
        chief.tasks?[0].unread = false
        chief.messages = []
        state.hydrate(Fleet(bots: [chief], groups: []))
        XCTAssertTrue(state.hasLoadedPage(forThread: chief.id))
        XCTAssertTrue(HomeChats.recentChats(store.snapshot(state), state: state, mobileChief: chief).isEmpty)
        XCTAssertEqual(HomeChats.recentChats(store.snapshot(state), state: state, mobileChief: nil).map(\.thread), [chief.id])
        chief.messages = try JSONDecoder().decode([Message].self, from: Data("""
        [{"id":"reply","role":"bot","kind":"text","text":"Ready","at":2}]
        """.utf8))
        state.hydrate(Fleet(bots: [chief], groups: []))
        XCTAssertEqual(HomeChats.recentChats(store.snapshot(state), state: state, mobileChief: chief).map(\.thread), [chief.id])
    }

    func testHomeOrdersVisibleThreadsByActivityAndOmitsHiddenBots() throws {
        let connection = Connection(id: "test", name: "Demo", host: "127.0.0.1", port: 443)
        let url = try XCTUnwrap(Bundle.main.url(forResource: "ThreadPreview", withExtension: "json"))
        let fixture = try JSONDecoder().decode(Fleet.self, from: Data(contentsOf: url))
        var state = CompanionState()
        state.hydrate(fixture)
        state.bots[0].tasks?[0].updatedAt = 4_102_444_800_000
        let store = ThreadShortcuts(connection)
        let rows = store.snapshot(state).recentChats
        XCTAssertEqual(rows.map(\.thread), ["preview-gmail", "preview-weekend", "preview-icloud"])
        state.bots[0].hidden = true
        XCTAssertTrue(store.snapshot(state).recentChats.isEmpty)
    }

    func testQuickSwitchRespectsDesktopClosuresAndSnoozes() throws {
        let connection = Connection(id: "filter-test", name: "Demo", host: "127.0.0.1", port: 443)
        let url = try XCTUnwrap(Bundle.main.url(forResource: "ThreadPreview", withExtension: "json"))
        let fixture = try JSONDecoder().decode(Fleet.self, from: Data(contentsOf: url))
        var bot = try XCTUnwrap(fixture.bots.first)
        let payload = """
        [
            {"threadId":"bot","title":"bot","createdAt":1,"closedBy":{"botId":"pm","name":"Parker","at":2}},
            {"threadId":"room","title":"room","createdAt":1,"closedAt":5,"closedBy":{"kind":"person","id":"p","name":"Pat"}},
            {"threadId":"closed-at","title":"Timestamp only","createdAt":1,"closedAt":5},
            {"threadId":"until-active","title":"until-active","createdAt":1,"snoozedUntil":0},
            {"threadId":"future","title":"future","createdAt":1,"snoozedUntil":4102444800000},
            {"threadId":"expired","title":"expired","createdAt":1,"snoozedUntil":1},
            {"threadId":"pinned","title":"pinned","createdAt":1,"pinned":true,"snoozedUntil":0},
            {"threadId":"archived","title":"archived","createdAt":1,"pinned":true,"archivedAt":0},
            {"threadId":"routine","title":"routine","createdAt":1,"pinned":true,"routineRunId":"id"}
        ]
        """
        bot.tasks = try JSONDecoder().decode([BotTask].self, from: Data(payload.utf8))
        var state = CompanionState()
        state.bots = [bot]
        let store = ThreadShortcuts(connection)
        let initial = store.snapshot(state, now: 0)
        XCTAssertEqual(initial.entries.map(\.thread), ["pinned"])
        XCTAssertEqual(initial.nextSnooze, 1)
        let first = store.snapshot(state, now: 1)
        XCTAssertEqual(first.entries.map(\.thread), ["expired", "pinned"])
        XCTAssertEqual(first.nextSnooze, 4_102_444_800_000)
        let last = store.snapshot(state, now: 4_102_444_800_000)
        XCTAssertEqual(last.entries.map(\.thread), ["future", "expired", "pinned"])
        XCTAssertNil(last.nextSnooze)
    }

    func testReplacementPairingDoesNotInheritSharedThreadSelections() throws {
        let name = "switch-pair-" + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        let legacy = Connection(id: "same", name: "Lab", host: "127.0.0.1", port: 443, serverEnvironmentId: "env")
        let url = try XCTUnwrap(Bundle.main.url(forResource: "ThreadPreview", withExtension: "json"))
        let bot = try XCTUnwrap(JSONDecoder().decode(Fleet.self, from: Data(contentsOf: url)).bots.first)
        let chat = Chat.bot(bot)
        for prior in [legacy, legacy.forNewPairing()] {
            let original = ThreadShortcuts(prior, defaults: defaults)
            original.visited(chat)
            let key = try XCTUnwrap(original.recent.first)
            original.toggle(key)
            let same = try JSONDecoder().decode(Connection.self, from: JSONEncoder().encode(prior))
            let restored = ThreadShortcuts(same, defaults: defaults)
            XCTAssertEqual(restored.saved, [key])
            XCTAssertEqual(restored.recent, [key])
            let replacement = prior.forNewPairing()
            XCTAssertEqual(replacement.id, prior.id)
            XCTAssertNotEqual(replacement.localPairingId, prior.localPairingId)
            let next = ThreadShortcuts(replacement, defaults: defaults)
            XCTAssertTrue(next.recent.isEmpty && next.saved.isEmpty)
            next.visited(chat)
            XCTAssertNotEqual(next.recent.first, key)
            let relaunched = try JSONDecoder().decode(Connection.self, from: JSONEncoder().encode(replacement))
            let reopened = ThreadShortcuts(relaunched, defaults: defaults)
            XCTAssertEqual(reopened.recent, next.recent)
            XCTAssertTrue(reopened.saved.isEmpty)
        }
    }

    func testScopeRetentionAndFiltering() throws {
        let name = "switch-tests-" + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        var connection = Connection(id: "private-connection", name: "Demo", host: "127.0.0.1", port: 443)
        let store = ThreadShortcuts(connection, defaults: defaults)
        let url = try XCTUnwrap(Bundle.main.url(forResource: "ThreadPreview", withExtension: "json"))
        let fixture = try JSONDecoder().decode(Fleet.self, from: Data(contentsOf: url))
        var state = CompanionState()
        var bot = try XCTUnwrap(fixture.bots.first)
        state.bots = [bot]
        let items = store.entries(state)
        let first = try XCTUnwrap(items.first { $0.thread == "preview-gmail" })
        XCTAssertFalse(items.contains { $0.thread == "preview-routine" })
        let firstChat = try XCTUnwrap(first.parent.projected(in: state, forThread: first.thread))
        store.visited(firstChat)
        store.visited(firstChat)
        XCTAssertEqual(store.recent, [first.id])
        store.toggle(first.id)
        XCTAssertEqual(ThreadShortcuts(connection, defaults: defaults).saved, [first.id])
        connection.serverEnvironmentId = "other"
        let other = ThreadShortcuts(connection, defaults: defaults)
        XCTAssertTrue(other.saved.isEmpty && other.recent.isEmpty)
        for i in 0..<12 {
            var later = bot
            later.threadId = "private-thread-\(i)"
            store.visited(.bot(later))
        }
        XCTAssertEqual(store.recent.count, 8)
        let stored = String(describing: defaults.persistentDomain(forName: name))
        XCTAssertFalse(stored.contains("private-") || stored.contains(first.title) || stored.contains(first.thread))
        store.clearRecent()
        XCTAssertTrue(store.recent.isEmpty)
        XCTAssertEqual(store.saved, [first.id])
        bot.hidden = true
        state.bots = [bot]
        XCTAssertTrue(store.entries(state).isEmpty)
        bot.hidden = false
        var task = try XCTUnwrap(bot.tasks?.first)
        task.archivedAt = 0
        bot.tasks = [task]
        state.bots = [bot]
        XCTAssertTrue(store.entries(state).isEmpty)
        bot.tasks = []
        state.bots = [bot]
        XCTAssertTrue(store.entries(state).isEmpty)
        bot.tasks = nil
        state.bots = [bot]
        XCTAssertEqual(store.entries(state).map(\.thread), [bot.threadId])
        state.bots = []
        XCTAssertTrue(store.entries(state).isEmpty)
        store.toggle(first.id)
        XCTAssertTrue(store.saved.isEmpty)
        store.toggle(first.id)
        store.visited(firstChat)
        other.visited(firstChat)
        store.forget()
        XCTAssertTrue(store.saved.isEmpty && store.recent.isEmpty)
        XCTAssertEqual(other.recent.count, 1)
    }
}
