// Modified for StartupBot; original copyright and license retained.
import XCTest
@testable import CompanionCore

final class RosterPreviewTests: XCTestCase {
    func testRecipientUsesRouteRatherThanGuessingFromTheModel() throws {
        func account(_ route: String, _ model: String) -> String? {
            ModelSelection(instanceId: route, model: model).accountRecipient
        }
        XCTAssertEqual(account("startupbot-text", "deepseek/deepseek-chat"), "DeepSeek (OpenRouter)")
        XCTAssertEqual(account("startupbot-text", "anthropic/claude-sonnet"), "Claude (OpenRouter)")
        XCTAssertEqual(account("startupbot-text", "openai/gpt-5"), "OpenAI (OpenRouter)")
        XCTAssertEqual(account("startupbot-text", "other/provider/deepseek"), "OpenRouter")
        XCTAssertNil(account("unknown", "deepseek/deepseek-chat"))
        XCTAssertEqual(account("openai-personal", "gpt-5"), "OpenAI")
        XCTAssertEqual(account("openai-direct", "gpt-5"), "OpenAI")
    }

    func testPairedRecipientFollowsVerifiedDriverAndSubscriptionNotDisplayName() throws {
        let json = #"{"instanceId":"claude","driverKind":"openai-compat","displayName":"Claude","snapshot":{"state":"available"},"models":{"default":"claude","options":[]}}"#
        var engine = try JSONDecoder().decode(Instance.self, from: Data(json.utf8))
        XCTAssertNil(engine.pairedRecipient)
        for extra in [#""policy":{}"#, #""managed":{}"#, #""customHeaders":{}"#, #""claudeBedrock":{}"#,
                      #""claudeEndpoint":{}"#, #""codexEndpoint":{}"#, #""url":"https://relay.example.invalid/v1""#] {
            let custom = json.replacingOccurrences(of: #""driverKind":"openai-compat""#, with: #""driverKind":"claudeAgent","# + extra)
            XCTAssertNil(try JSONDecoder().decode(Instance.self, from: Data(custom.utf8)).pairedRecipient)
        }
        let router = json.replacingOccurrences(of: #""displayName":"Claude""#, with: #""url":"https://openrouter.ai/api/v1/""#)
        XCTAssertEqual(try JSONDecoder().decode(Instance.self, from: Data(router.utf8)).pairedRecipient, "OpenRouter")
        for (driver, recipient) in [("claudeAgent", "Claude"), ("grokAgent", "Grok"), ("deepseekAgent", "DeepSeek"),
                                    ("antigravityAgent", "Gemini"), ("kimiAgent", "Kimi"), ("codex", "OpenAI")] {
            engine.driverKind = driver
            XCTAssertEqual(engine.pairedRecipient, recipient)
        }
        engine.snapshot.billing = "subscription"
        engine.snapshot.authenticated = true
        XCTAssertEqual(engine.pairedRecipient, "OpenAI")
        engine.snapshot.chatgptPlan = true
        XCTAssertEqual(engine.pairedRecipient, "ChatGPT")
        engine.readOnly = true
        XCTAssertNil(engine.pairedRecipient)
        engine.readOnly = false
        engine.snapshot.unverified = true
        XCTAssertNil(engine.pairedRecipient)
        engine.snapshot.unverified = false
        engine.snapshot.authenticated = false
        XCTAssertNil(engine.pairedRecipient)
        engine.snapshot.authenticated = true
        engine.modelsUnconfirmed = true
        XCTAssertNil(engine.pairedRecipient)
    }

    func testPairedDisclosureNamesOnlyConfirmedModelsOnTheirOriginalRoute() throws {
        let source = #"""
        {"instanceId":"engine","driverKind":"codex","snapshot":{"state":"available"},
         "models":{"default":"plain","options":[
            {"id":"plain","label":"Verified"},
            {"id":"routed::plain","label":"Via another service"},
            {"id":"ollama::model","label":"On device"},
            {"id":"omlx-model","label":"Local"},
            {"id":"custom","label":"Custom","custom":true},
            {"id":"malformed","label":"Missing metadata","custom":"false"},
            {"id":"blocked","label":"Blocked","orgBlocked":true},
            {"id":"duplicate","label":"Ambiguous"}],
            "otherModels":[{"id":"duplicate","label":"Alternate","custom":true}]}}
        """#
        var engine = try JSONDecoder().decode(Instance.self, from: Data(source.utf8))
        XCTAssertEqual(engine.pairedModelRecipients, ["plain": "OpenAI"])
        XCTAssertNil(engine.pairedModelRecipients["unknown"])
        engine.driverKind = "grokAgent"
        XCTAssertEqual(engine.pairedModelRecipients, ["plain": "Grok"])
        engine.modelsUnconfirmed = true
        XCTAssertTrue(engine.pairedModelRecipients.isEmpty)
    }

    private func accountBot(_ task: BotTask, hidden: Bool = false) -> Bot {
        Bot(id: "agent", threadId: "primary", name: "Scout", title: "Researcher",
            description: "", notifications: false, color: "green", unread: false,
            modelSelection: ModelSelection(instanceId: "engine", model: "default"),
            createdAt: 1, hidden: hidden, tasks: [task])
    }

    private func accountState(_ task: BotTask, hidden: Bool = false, messages: [String: [Message]] = [:]) -> CompanionState {
        var state = CompanionState()
        state.bots = [accountBot(task, hidden: hidden)]
        state.messages = messages
        return state
    }

    func testOnlyAnUnloadedSiblingMaySoundWithoutAVisibleReply() {
        var task = BotTask(threadId: "chat", title: "Topic", createdAt: 1)
        let original = accountState(task)
        task.unread = true
        task.unreadThroughId = "new-answer"
        task.unreadThroughAt = 20
        task.unreadCount = 1
        func arrived(_ change: (inout CompanionState) -> Void) -> Bool {
            var stream = LiveReplyNotices()
            XCTAssertFalse(stream.refresh(original, now: 10))
            var current = accountState(task)
            change(&current)
            return stream.refresh(current, now: 25)
        }
        let reply = text("new-answer", "Right reply", at: 20)
        XCTAssertTrue(arrived { _ in })
        XCTAssertTrue(arrived { $0.messages["chat"] = [reply] })
        XCTAssertFalse(arrived { $0.bots[0].threadId = "chat" })
        XCTAssertFalse(arrived { $0.hasMore["chat"] = false })
        XCTAssertFalse(arrived { $0.messages["chat"] = [] })
        XCTAssertFalse(arrived { $0.messages["chat"] = [text("other-answer", "Other", at: 20)] })
        XCTAssertFalse(arrived { $0.messages["chat"] = [text("new-answer", "Mismatched", at: 19)] })
        XCTAssertFalse(arrived {
            $0.messages["chat"] = [reply]
            $0.activeLeafIds["chat"] = "edited-branch"
        })
    }

    func testSoundRequiresANewLiveReplyRatherThanHistoryOrReadReceipts() {
        var task = BotTask(threadId: "chat", title: "Chat", createdAt: 1, unread: true, unreadCount: 1,
                           unreadThroughId: "old-answer", unreadThroughAt: 1)
        var stream = LiveReplyNotices()
        XCTAssertFalse(stream.refresh(accountState(task), now: 10))
        XCTAssertFalse(stream.refresh(accountState(task), now: 11))
        task.unread = false
        task.unreadThroughId = nil
        XCTAssertFalse(stream.refresh(accountState(task), now: 12))
        task.unread = true
        task.unreadThroughId = "second-answer"
        task.unreadThroughAt = 13
        XCTAssertTrue(stream.refresh(accountState(task), now: 14))
        XCTAssertFalse(stream.refresh(accountState(task), now: 15))
        task.unreadThroughId = "third-answer"
        task.unreadThroughAt = nil
        let loaded = ["chat": [text("third-answer", "Ready", at: 16)]]
        XCTAssertTrue(stream.refresh(accountState(task, messages: loaded), now: 17))
        var reconnect = LiveReplyNotices()
        XCTAssertFalse(reconnect.refresh(accountState(task, messages: loaded), now: 18))
        XCTAssertFalse(LiveReplyNotices.isLive(sequence: 8, after: 9))
        XCTAssertFalse(LiveReplyNotices.isLive(sequence: 9, after: 9))
        XCTAssertFalse(LiveReplyNotices.isLive(sequence: nil, after: 9))
        XCTAssertTrue(LiveReplyNotices.isLive(sequence: 10, after: 9))
    }

    func testLiveReplyClockSkewIsBoundedAndNeverReplaysTheSameAnswer() {
        let initial = BotTask(threadId: "chat", title: "Chat", createdAt: 1)
        for at: Double in [4_999, 5_000, 8_000, 12_000, 15_000, 15_001] {
            let expected = (5_000.0...15_000.0).contains(at)
            var task = initial
            task.unread = true
            task.unreadCount = 1
            task.unreadThroughId = "new-answer"
            task.unreadThroughAt = at
            let reply = text("new-answer", "Ready", at: at)
            for messages: [String: [Message]] in [[:], ["chat": [reply]]] {
                var stream = LiveReplyNotices()
                let next = accountState(task, messages: messages)
                XCTAssertFalse(stream.refresh(accountState(initial), now: 10_000))
                XCTAssertEqual(stream.refresh(next, now: 10_000), expected)
                XCTAssertFalse(stream.refresh(next, now: 11_000))
                if expected {
                    XCTAssertFalse(stream.refresh(accountState(initial), now: 11_001))
                    XCTAssertFalse(stream.refresh(next, now: 11_002))
                }
            }
        }
    }

    func testLiveRepliesStayQuietForIneligibleAndSnoozedConversations() {
        let baseline = BotTask(threadId: "chat", title: "Chat", createdAt: 1)
        var reply = baseline
        reply.unread = true
        reply.unreadThroughId = "new-answer"
        reply.unreadThroughAt = 10_015
        reply.unreadCount = 1
        func audible(_ update: (inout BotTask) -> Void, hidden: Bool = false, snooze: Double? = nil) -> Bool {
            var initial = baseline
            initial.snoozedUntil = snooze
            var stream = LiveReplyNotices()
            XCTAssertFalse(stream.refresh(accountState(initial), now: 10_010))
            var task = reply
            update(&task)
            return stream.refresh(accountState(task, hidden: hidden), now: 10_020)
        }
        XCTAssertFalse(audible({ _ in }, hidden: true))
        XCTAssertFalse(audible { $0.private = true })
        XCTAssertFalse(audible { $0.shopReadOnly = true })
        XCTAssertFalse(audible { $0.routineRunId = "run" })
        XCTAssertFalse(audible { $0.archivedAt = 11 })
        XCTAssertFalse(audible { $0.heldUnread = "hold" })
        XCTAssertFalse(audible { $0.unreadCount = 0 })
        XCTAssertFalse(audible { $0.unreadThroughAt = 5_009 })
        XCTAssertFalse(audible { $0.unreadThroughAt = 15_021 })
        XCTAssertFalse(audible { $0.snoozedUntil = 0 })
        XCTAssertFalse(audible({ _ in }, snooze: 10_018))
        XCTAssertTrue(audible({ _ in }, snooze: 0))
        XCTAssertTrue(audible({ _ in }, snooze: 10_012))
    }

    func testRoomRepliesSurviveFetchAndLiveDeliveryInBothOrders() throws {
        let room = try JSONDecoder().decode(Room.self, from: Data(#"""
        {"id":"studio","threadId":"a","name":"Studio","memberIds":[],"defaultResponder":{"kind":"all"},
         "bulletin":"","unread":false,"createdAt":1,"tasks":[{"threadId":"b","title":"Other","createdAt":2,"unread":true}]}
        """#.utf8))
        let page = ThreadPage(messages: [text("root", "First", at: 1)], hasMore: false, activeLeafId: "root")
        var child = text("child", "Second", at: 2)
        child.parentId = "root"
        var reply = text("last", "Third", at: 3)
        reply.parentId = "child"
        for fetchFirst in [true, false] {
            var state = CompanionState()
            state.rooms = [room]
            if fetchFirst { state.merge(page, intoThread: "b") }
            state.apply(.message(threadId: "b", message: child))
            state.apply(.message(threadId: "b", message: reply))
            if !fetchFirst { state.merge(page, intoThread: "b") }
            XCTAssertEqual(state.activeLeafIds["b"], "last")
            XCTAssertEqual(state.visibleTranscript(forThread: "b").map(\.id), ["root", "child", "last"])
            XCTAssertEqual(state.rooms.first?.threadId, "a")
        }
        var live = CompanionState()
        live.rooms = [room]
        live.merge(page, intoThread: "b")
        var reversed = live
        reversed.apply(.message(threadId: "b", message: reply))
        reversed.apply(.message(threadId: "b", message: child))
        XCTAssertEqual(reversed.activeLeafIds["b"], "last")
        XCTAssertEqual(reversed.visibleTranscript(forThread: "b").map(\.id), ["root", "child", "last"])
        live.apply(.message(threadId: "b", message: child))
        var landing = SearchLanding(threadID: "b", messageID: "root")
        let newer = ThreadPage(messages: page.messages + [child, reply], hasMore: false, activeLeafId: "last")
        let result = landing.mergeSnapshot(newer, into: live, leafAtRequest: "root")
        XCTAssertEqual(result.activeLeafIds["b"], "last")
        XCTAssertEqual(result.visibleTranscript(forThread: "b").map(\.id), ["root", "child", "last"])
        XCTAssertEqual(result.rooms.first?.threadId, "a")
        XCTAssertEqual(try landing.merge(newer, into: live, leafAtRequest: "root").activeLeafIds["b"], "last")
        live.apply(.message(threadId: "b", message: reply))
        let stale = ThreadPage(messages: page.messages + [child], hasMore: true, activeLeafId: "child")
        XCTAssertEqual(try landing.merge(stale, into: live, leafAtRequest: "root").activeLeafIds["b"], "last")
        var partial = live
        partial.messages["b"] = page.messages + [child]
        partial.activeLeafIds["b"] = "child"
        let window = ThreadPage(messages: page.messages, hasMore: true, activeLeafId: "last")
        let pending = try landing.merge(window, into: partial, leafAtRequest: "root")
        XCTAssertFalse(landing.isRendered(in: pending))
        XCTAssertEqual(try landing.next(in: pending), .latest)
        let refreshed = try landing.merge(newer, into: pending, leafAtRequest: "last")
        XCTAssertTrue(landing.isRendered(in: refreshed))
        XCTAssertEqual(refreshed.activeLeafIds["b"], "last")
    }

    func testActivitySearchHitHasItsOwnRowWithoutChangingOtherActivityPreferences() {
        let steps = ["start", "match", "finish"].map { Message(id: $0, role: .bot, kind: .activity, at: 1) }
        XCTAssertEqual(transcriptRows(steps, detail: .hidden, revealing: "match").map(\.id), ["match"])
        XCTAssertEqual(transcriptRows(steps, detail: .reduced, revealing: "match").map(\.id), ["start", "match", "finish"])
        XCTAssertEqual(transcriptRows(steps, detail: .reduced).map(\.id), ["run.start"])
        XCTAssertTrue(transcriptRows(steps, detail: .hidden).isEmpty)
    }

    private func text(_ id: String, _ body: String, at: Double = 1) -> Message {
        var message = Message(id: id, role: .bot, kind: .text, at: at)
        message.text = body
        return message
    }

    private func activity(_ id: String, _ name: String, at: Double = 1, ok: Bool? = true) -> Message {
        var message = Message(id: id, role: .bot, kind: .activity, at: at)
        message.tool = ToolActivity(name: name, ok: ok)
        return message
    }

    private func card(_ id: String, title: String, subtitle: String, at: Double = 1, pending: Bool = true) -> Message {
        var message = Message(id: id, role: .bot, kind: .options, at: at)
        var card = OptionCard(title: title, subtitle: subtitle, options: ["Allow", "Deny"])
        if pending { card.requestId = "req-\(id)" }
        message.card = card
        return message
    }


    func testFullShowsTheToolNameWhenActivityLanded() {
        let messages = [text("a", "hello"), activity("b", "auto-approved shell: export PATH=…")]
        XCTAssertEqual(rosterPreview(messages, detail: .full), "auto-approved shell: export PATH=…")
    }


    func testHiddenFallsBackToTheLastRealMessage() {
        let messages = [text("a", "Deployed to staging"), activity("b", "auto-approved shell: export PATH=…")]
        XCTAssertEqual(rosterPreview(messages, detail: .hidden), "Deployed to staging")
    }

    func testHiddenSkipsAWholeTrailOfActivity() {
        let messages = [
            text("a", "Deployed to staging"),
            activity("b", "shell"), activity("c", "read"), activity("d", "write"),
        ]
        XCTAssertEqual(rosterPreview(messages, detail: .hidden), "Deployed to staging")
    }

    func testHiddenShowsNothingWhenTheThreadIsOnlyActivity() {
        let messages = [activity("a", "shell"), activity("b", "read")]
        XCTAssertEqual(rosterPreview(messages, detail: .hidden), "")
    }

    func testHiddenStillShowsAPendingCard() {
        let messages = [activity("a", "shell"), card("b", title: "Run this?", subtitle: "rm -rf build")]
        XCTAssertEqual(rosterPreview(messages, detail: .hidden), "rm -rf build")
    }

    func testAnAnsweredCardPreviewsAsItsTitle() {
        let messages = [card("a", title: "Run this?", subtitle: "rm -rf build", pending: false)]
        XCTAssertEqual(rosterPreview(messages, detail: .hidden), "Run this?")
    }


    func testReducedSummarisesATrailingRun() {
        let messages = [text("a", "hi"), activity("b", "shell"), activity("c", "read"), activity("d", "write")]
        XCTAssertEqual(rosterPreview(messages, detail: .reduced), "Ran 3 steps")
    }

    func testReducedSaysRunningWhileAStepIsUnfinished() {
        let messages = [activity("a", "shell"), activity("b", "read", ok: nil)]
        XCTAssertEqual(rosterPreview(messages, detail: .reduced), "Running 2 steps")
    }

    func testReducedLeavesALoneActivityAsItsToolName() {
        let messages = [text("a", "hi"), activity("b", "shell")]
        XCTAssertEqual(rosterPreview(messages, detail: .reduced), "shell")
    }

    func testReducedStillShowsAFailureRatherThanFoldingIt() {
        let messages = [activity("a", "shell"), activity("b", "deploy", ok: false)]
        XCTAssertEqual(rosterPreview(messages, detail: .reduced), "deploy")
    }


    func testTextAndScreenReadTheSameAtEveryLevel() {
        var screen = Message(id: "s", role: .bot, kind: .screen, at: 2)
        screen.text = nil
        for detail in ActivityDetail.allCases {
            XCTAssertEqual(rosterPreview([text("a", "plain words")], detail: detail), "plain words")
            XCTAssertEqual(rosterPreview([screen], detail: detail), "Screenshot")
        }
    }

    func testLatestVisiblePreviewAcrossLanguagesAndActivityModes() {
        for body in ["Review the invoice", "مراجعة الفاتورة", "请审核发票", "Cafe\u{301}"] {
            let turn = [text("1", body), activity("2", "review"), activity("3", "save")]
            XCTAssertEqual(rosterPreview(turn, detail: .full), "save")
            XCTAssertEqual(rosterPreview(turn, detail: .reduced), "Ran 2 steps")
            XCTAssertEqual(rosterPreview(turn, detail: .hidden), body)
            for detail in ActivityDetail.allCases {
                XCTAssertEqual(rosterPreview(turn + [text("4", body)], detail: detail), body)
            }
        }
    }

    func testEmptyThreadPreviewsAsEmptyAtEveryLevel() {
        for detail in ActivityDetail.allCases {
            XCTAssertEqual(rosterPreview([], detail: detail), "")
        }
    }

    func testFiveRepliesHaveOneTimestampAndExcludeMyMessageAndActivity() throws {
        var state = CompanionState()
        let task = try JSONDecoder().decode(BotTask.self, from: Data("""
        {"threadId":"work","title":"Work","createdAt":1,"unread":true,"lastReadMessageId":"seen"}
        """.utf8))
        var own = text("self", "my message")
        own.role = .user
        var lines = [text("seen", "earlier"), own]
        for i in 1...5 { lines.append(text("m-\(i)", "Line\n  \(i)", at: Double(i) * 1_000)) }
        lines.append(activity("tool", "internal action", at: 6_000))
        state.messages["work"] = lines
        let row = state.messageLine(threadID: "work", task: task, unread: false)
        XCTAssertEqual(row.text, "Line 5")
        XCTAssertEqual(row.at, 5_000)
        XCTAssertEqual(row.notice, .unread(5))
        XCTAssertEqual(state.notices(tasks: [task], threadID: "work", unread: true, roomCursor: "m-3"), .unread(2))
        XCTAssertEqual(state.notices(tasks: [task], threadID: "other", unread: true, roomCursor: "m-3"), .unread(5))
        XCTAssertEqual(state.notices(tasks: [task], threadID: "work", unread: true, excluding: "work"), .read)
        var paged = task
        paged.unreadCount = 23
        XCTAssertEqual(state.messageLine(threadID: "work", task: paged, unread: true).notice, .unread(23))
        paged.shopReadOnly = true
        XCTAssertEqual(state.messageLine(threadID: "work", task: paged, unread: true).text, "")
        var read = task
        read.unread = false
        XCTAssertEqual(state.messageLine(threadID: "work", task: read, unread: true).notice, .read)
        read.unread = true
        read.heldUnread = ""
        XCTAssertEqual(state.messageLine(threadID: "work", task: read, unread: true).notice, .unread(nil))
    }

    func testRosterDoesNotInventCountsOrExposeOtherBranchesAndSecretPrompts() {
        var state = CompanionState()
        var reply = text("reply", "Right branch")
        reply.parentId = "seen"
        state.messages["work"] = [text("seen", "Read"), reply, text("fork", "Other branch")]
        state.activeLeafIds["work"] = "reply"
        let line = state.messageLine(threadID: "work", task: nil, unread: true, roomCursor: "seen")
        XCTAssertEqual(line.text, "Right branch")
        XCTAssertEqual(line.notice, .unread(1))
        XCTAssertEqual(state.messageLine(threadID: "work", task: nil, unread: true, roomCursor: "fork").notice, .unread(nil))
        state.activeLeafIds["work"] = "not-paged"
        XCTAssertEqual(state.messageLine(threadID: "work", task: nil, unread: true).text, "")
        var secret = text("secret", "private")
        secret.kind = .secret
        XCTAssertEqual(MessageLine(messages: [secret], unread: true, lastReadID: nil).text, "")
        var total = MessageNotice.read
        total.include(.unread(5))
        total.include(.unread(3))
        XCTAssertEqual(total.count, 8)
        XCTAssertEqual(total.badgeCount(unreadConversations: 2), 8)
        total.include(.unread(nil))
        XCTAssertEqual(total, .unread(nil))
        XCTAssertEqual(total.badgeCount(unreadConversations: 3), 3)
        XCTAssertEqual(total.badgeCount(unreadConversations: 0), 1)
        XCTAssertEqual(MessageNotice.read.badgeCount(unreadConversations: 3), 0)
    }

    func testSearchPreviewChecksTheUnclippedSourceAndCurrentTaskWithoutLosingTheTarget() throws {
        let task = BotTask(threadId: "chat", title: "Topic", createdAt: 1)
        let state = accountState(task)
        var hit = try JSONDecoder().decode(SearchHit.self, from: Data(#"""
        {"threadId":"chat","messageId":"older","at":8,"role":"bot","kind":"text","snippet":"invoice.pdf",
         "matchStart":0,"matchLength":7,"botId":"agent","name":"Scout","onActivePath":true,"previewSafe":true}
        """#.utf8))
        XCTAssertEqual(state.searchPreview(for: hit), "invoice.pdf")
        XCTAssertTrue(accountState(task, hidden: true).searchPreview(for: hit).isEmpty)
        var restricted = task
        restricted.private = true
        XCTAssertFalse(accountState(restricted).allowsSearchTarget(hit))
        XCTAssertTrue(accountState(restricted).searchPreview(for: hit).isEmpty)
        for text in ["<ATTACHED-file />", "<file-ref />"] {
            let known = accountState(task, messages: ["chat": [self.text("older", text)]])
            XCTAssertTrue(known.allowsSearchTarget(hit))
            XCTAssertTrue(known.searchPreview(for: hit).isEmpty)
            var tagged = hit
            tagged.snippet = text
            XCTAssertTrue(state.searchPreview(for: tagged).isEmpty)
        }
        let cached = accountState(task, messages: ["chat": [text("older", "invoice.pdf")]])
        hit.previewSafe = false
        XCTAssertTrue(state.allowsSearchTarget(hit))
        XCTAssertTrue(cached.searchPreview(for: hit).isEmpty)
        hit.previewSafe = nil
        XCTAssertTrue(state.allowsSearchTarget(hit))
        XCTAssertTrue(state.searchPreview(for: hit).isEmpty)
        XCTAssertEqual(cached.searchPreview(for: hit), "invoice.pdf")
        for prefix in ["/api/published-pages/", "/api/owner-page-files/", "omb_page_code="] {
            let source = prefix + String(repeating: "directory/", count: 12) + "invoice.pdf"
            let legacy = accountState(task, messages: ["chat": [text("older", source)]])
            XCTAssertTrue(legacy.searchPreview(for: hit).isEmpty)
            XCTAssertTrue(legacy.messageLine(threadID: "chat", task: task, unread: false).text.isEmpty)
        }
    }

    func testMessageLineNeverFallsBackToAnOwnerAddress() throws {
        let address = String(repeating: "a", count: 350) + "/API/OWNER-PAGE-FILES/private"
        var message = text("latest", address)
        func line(_ value: Message) -> String {
            MessageLine(messages: [value], unread: true, lastReadID: nil).text
        }
        XCTAssertEqual(line(message), "")
        XCTAssertEqual(previewText(of: message), "")
        message.publishedPage = try JSONDecoder().decode(PublishedPagePreview.self, from: Data("null".utf8))
        XCTAssertEqual(line(message), "")
        let receipt = #"{"title":"Report","state":"live","visibility":"owner"}"#
        message.publishedPage = try JSONDecoder().decode(PublishedPagePreview.self, from: Data(receipt.utf8))
        XCTAssertEqual(line(message), "Report")
    }

    func testActivitySearchKeepsRoomNavigationForHiddenAndReducedViews() throws {
        let room = try JSONDecoder().decode(Room.self, from: Data(#"""
        {"id":"studio","threadId":"a","name":"Studio","memberIds":[],"defaultResponder":{"kind":"all"},
         "bulletin":"","unread":false,"createdAt":1,"tasks":[{"threadId":"b","title":"Other","createdAt":2}]}
        """#.utf8))
        let hit = try JSONDecoder().decode(SearchHit.self, from: Data(#"""
        {"threadId":"b","messageId":"step","at":5,"role":"bot","kind":"activity","snippet":"Build",
         "matchStart":0,"matchLength":5,"groupId":"studio","name":"Studio","onActivePath":true,"previewSafe":true}
        """#.utf8))
        var state = CompanionState()
        state.rooms = [room]
        XCTAssertTrue(state.allowsSearchTarget(hit))
        XCTAssertEqual(state.searchPreview(for: hit), "Build")
        state.rooms = []
        XCTAssertFalse(state.allowsSearchTarget(hit))
        XCTAssertTrue(state.searchPreview(for: hit).isEmpty)
    }

    func testVisibleTerminalReplyWithAFileCanBeReadWithoutExposingItInPreviews() {
        for body in ["See <file-ref id='sample'>", "Result <ATTACHED-file>"] {
            var reply = text("reply", body)
            XCTAssertTrue(reply.canAcknowledgeReply)
            reply.turnId = "turn"
            XCTAssertFalse(reply.canAcknowledgeReply)
            reply.turnTerminal = true
            XCTAssertTrue(reply.canAcknowledgeReply)
            XCTAssertFalse(reply.canPreviewInList)
            let line = MessageLine(messages: [text("previous", "Safe"), reply], unread: true, lastReadID: "previous")
            XCTAssertEqual(line.text, "Safe")
            reply.role = .user
            XCTAssertFalse(reply.canAcknowledgeReply)
        }
        XCTAssertFalse(text("empty", "").canAcknowledgeReply)
        XCTAssertFalse(activity("tool", "Result").canAcknowledgeReply)
    }

    func testListNeverUsesRoutedOrPrivateContent() throws {
        for route in [#""inbox":{}"#, #""relay":{}"#, #""peerAsk":{}"#, #""aside":true"#, #""webhookPost":true"#, #""automated":true"#] {
            let entry = try JSONDecoder().decode(Message.self, from: Data("""
            {"id":"r","role":"bot","kind":"text","text":"Hidden","at":8,\(route)}
            """.utf8))
            let line = MessageLine(messages: [text("visible","Safe"),entry], unread: true, lastReadID: "visible")
            XCTAssertEqual(line.text, "Safe")
            XCTAssertNil(line.notice.count)
            let cached = try JSONDecoder().decode(Message.self, from: JSONEncoder().encode(entry))
            XCTAssertFalse(cached.canPreviewInList)
            XCTAssertFalse(cached.canAcknowledgeReply)
        }
        let task = try JSONDecoder().decode(BotTask.self, from: Data("""
        {"threadId":"work","title":"Work","createdAt":1,"unread":true,"private":true}
        """.utf8))
        var state = CompanionState()
        state.messages["work"] = [text("private", "Hidden")]
        XCTAssertTrue(state.messageLine(threadID: "work", task: task, unread: true).text.isEmpty)
    }
}
