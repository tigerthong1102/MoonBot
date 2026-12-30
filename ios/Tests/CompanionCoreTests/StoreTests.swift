// Modified for StartupBot; original copyright and license retained.
import XCTest
@testable import CompanionCore

final class StoreTests: XCTestCase {
    func fleet() throws -> Fleet {
        let url = try XCTUnwrap(
            Bundle.module.url(forResource: "bots-paged", withExtension: "json", subdirectory: "Fixtures")
                ?? Bundle.module.url(forResource: "bots-paged", withExtension: "json")
        )
        return try JSONDecoder().decode(Fleet.self, from: try Data(contentsOf: url))
    }

    func message(_ id: String, at: Double = 1, text: String = "hello") -> Message {
        var message = Message(id: id, role: .user, kind: .text, at: at)
        message.text = text
        return message
    }

    func hydrated() throws -> CompanionState {
        var state = CompanionState()
        state.hydrate(try fleet())
        return state
    }


    func testHomeChatIdentifiesOnlyOneActualVisibleUnsectionedChief() throws {
        var state = CompanionState()
        var chief = try XCTUnwrap(fleet().bots.first)
        chief.id = "real-chief"
        chief.threadId = "real-chief-thread"
        chief.name = "Owner renamed chief"
        chief.hidden = false
        chief.chiefOfStaff = true
        chief.section = nil
        var sameNameImpostor = chief
        sameNameImpostor.id = "other"
        sameNameImpostor.threadId = "other-thread"
        sameNameImpostor.name = "Ken CEO"
        sameNameImpostor.chiefOfStaff = false
        var hidden = chief
        hidden.id = "hidden"
        hidden.hidden = true
        var departmental = chief
        departmental.id = "section-chief"
        departmental.section = "Operations"
        state.bots = [sameNameImpostor, departmental, hidden]
        XCTAssertNil(state.homeChatChief)
        state.bots.append(chief)
        XCTAssertEqual(state.homeChatChief?.id, chief.id)
        XCTAssertEqual(state.homeChatChief?.threadId, chief.threadId)
        var duplicate = chief
        duplicate.id = "duplicate"
        state.bots.append(duplicate)
        XCTAssertNil(state.homeChatChief)
        state.bots.removeLast()
        chief.threadId = ""
        state.bots[state.bots.count - 1] = chief
        XCTAssertNil(state.homeChatChief)
    }

    func testMobileReconnectReplaysOnlyTheCurrentTurnPrefix() throws {
        var bot = try XCTUnwrap(fleet().bots.first)
        let thread = bot.threadId
        let task = BotTask(threadId: thread, title: "First", createdAt: 0, busy: true, mobileTurnId: "current")
        bot.tasks = [task]
        var state = CompanionState()
        state.hydrate(Fleet(bots: [bot], groups: []))
        func fragment(_ turn: String, _ delta: String) throws -> Frame {
            let event = ["type":"content.delta","threadId":thread,"mobileTurnId":turn,"streamKind":"assistant_text","delta":delta]
            let data = try JSONSerialization.data(withJSONObject: ["kind":"runtime","event":event])
            return try JSONDecoder().decode(Frame.self, from: data)
        }
        state.apply(try fragment("current", "Xin "))
        state.apply(try fragment("old", "stale"))
        XCTAssertEqual(state.streaming[thread], "Xin ")
        state.resetCursor("new", replayMobileText: true)
        state.apply(try fragment("current", "Xin bạn"))
        XCTAssertEqual(state.streaming[thread], "Xin bạn")
        bot.tasks = []
        state.hydrate(Fleet(bots: [bot], groups: []))
        state.resetCursor("done", replayMobileText: true)
        state.apply(try fragment("current", "late"))
        XCTAssertNil(state.streaming[thread])
    }

    func testClearedFrameResetsOnlyItsThreadAndAcceptsNewMessages() throws {
        var state = CompanionState()
        state.hydrate(try fleet())
        let thread = try XCTUnwrap(state.bots.first?.threadId)
        let old = message("synthetic-old")
        state.merge(ThreadPage(messages: [old], hasMore: true, activeLeafId: old.id), intoThread: thread)
        state.apply(.message(threadId: "sibling", message: old))
        let data = try JSONSerialization.data(withJSONObject: ["kind": "messages.cleared", "threadId": thread])
        state.apply(try JSONDecoder().decode(Frame.self, from: data))
        XCTAssertEqual(state.clearRevisions[thread], 1)
        XCTAssertNil(state.clearRevisions["sibling"])
        XCTAssertTrue(state.visibleTranscript(forThread: thread).isEmpty)
        XCTAssertEqual(state.hasMore[thread], false)
        XCTAssertNil(state.activeLeafIds[thread])
        XCTAssertNil(state.bots.first?.activeLeafId)
        XCTAssertEqual(state.bots.first?.messages?.count, 0)
        XCTAssertEqual(state.transcript(forThread: "sibling").first?.id, old.id)
        state.apply(.message(threadId: thread, message: message("fresh")))
        XCTAssertEqual(state.visibleTranscript(forThread: thread).map(\.id), ["fresh"])
    }

    func testHydrateIndexesEveryThread() throws {
        let state = try hydrated()
        XCTAssertFalse(state.bots.isEmpty)
        for bot in state.bots {
            XCTAssertNotNil(state.messages[bot.threadId])
        }
        for room in state.rooms {
            XCTAssertEqual(state.transcript(forThread: room.threadId).count, room.messages?.count)
            XCTAssertEqual(state.hasMore[room.threadId], room.hasMore)
        }
    }

    func testBackgroundLiveTailStillNeedsItsInitialPage() throws {
        var state = try hydrated()
        let threadId = "background-thread"
        state.bots[0].tasks = [BotTask(threadId: threadId, title: "Background", createdAt: 1)]
        let latest = message("latest", at: 3)
        state.apply(.message(threadId: threadId, message: latest))

        XCTAssertEqual(state.transcript(forThread: threadId).map(\.id), ["latest"])
        XCTAssertFalse(state.hasLoadedPage(forThread: threadId), "A live tail does not contain the initial history.")
        state.merge(ThreadPage(messages: [message("old", at: 1), message("recent", at: 2)], hasMore: true),
                    intoThread: threadId)
        XCTAssertTrue(state.hasLoadedPage(forThread: threadId))
        XCTAssertEqual(state.transcript(forThread: threadId).map(\.id), ["old", "recent", "latest"])
        XCTAssertEqual(state.hasMore[threadId], true)
    }

    func testBackgroundPatchDoesNotCountAsAPageAndEmptyLegacyPageDoes() {
        var state = CompanionState()
        state.apply(.messagePatch(threadId: "thread", message: message("patched")))
        XCTAssertFalse(state.hasLoadedPage(forThread: "thread"))
        state.merge(ThreadPage(messages: []), intoThread: "thread")
        XCTAssertTrue(state.hasLoadedPage(forThread: "thread"))
        XCTAssertEqual(state.hasMore["thread"], false)
        XCTAssertEqual(state.transcript(forThread: "thread").map(\.id), ["patched"])

        state.merge(ThreadPage(messages: [], hasMore: true), intoThread: "thread")
        state.merge(ThreadPage(messages: []), intoThread: "thread")
        XCTAssertEqual(state.hasMore["thread"], true, "An unspecified landing-window boundary preserves known scrollback.")
    }

    func testMetadataOnlyFleetDoesNotCountAsLoadedButEmptyTranscriptsDo() throws {
        var source = try fleet()
        source.bots[0].messages = nil
        source.groups[0].messages = nil
        var state = CompanionState()
        state.hydrate(source)
        XCTAssertFalse(state.hasLoadedPage(forThread: source.bots[0].threadId))
        XCTAssertFalse(state.hasLoadedPage(forThread: source.groups[0].threadId))

        source.bots[0].messages = []
        source.groups[0].messages = []
        source.bots[0].hasMore = nil
        source.groups[0].hasMore = nil
        state.hydrate(source)
        XCTAssertTrue(state.hasLoadedPage(forThread: source.bots[0].threadId))
        XCTAssertTrue(state.hasLoadedPage(forThread: source.groups[0].threadId))
    }

    func testNewOwnerFramesOnlyCountAsLoadedWhenTheyContainAPage() throws {
        var source = try fleet()
        var bot = source.bots.removeFirst()
        var room = source.groups.removeFirst()
        bot.messages = nil
        room.messages = nil
        var state = CompanionState()
        state.apply(.bot(bot))
        state.apply(.room(room))
        XCTAssertFalse(state.hasLoadedPage(forThread: bot.threadId))
        XCTAssertFalse(state.hasLoadedPage(forThread: room.threadId))

        bot.messages = []
        room.messages = []
        state.apply(.bot(bot))
        state.apply(.room(room))
        XCTAssertTrue(state.hasLoadedPage(forThread: bot.threadId))
        XCTAssertTrue(state.hasLoadedPage(forThread: room.threadId))

        state = CompanionState()
        state.apply(.bot(bot))
        state.apply(.room(room))
        XCTAssertTrue(state.hasLoadedPage(forThread: bot.threadId))
        XCTAssertTrue(state.hasLoadedPage(forThread: room.threadId))
        state.apply(.botDeleted(botId: bot.id))
        state.apply(.roomDeleted(groupId: room.id))
        XCTAssertFalse(state.hasLoadedPage(forThread: bot.threadId))
        XCTAssertFalse(state.hasLoadedPage(forThread: room.threadId))
    }

    func testRemountSeesFinalDraftReceiptWithoutReinsertingDeletedMessages() throws {
        var state = CompanionState()
        let initial = #"{"id":"m1","role":"bot","kind":"text","at":1,"draftBlock":{"botId":"b1","text":"Before","editedAt":10}}"#
        let final = #"{"ok":true,"draftBlock":{"botId":"b1","title":"News","text":"After","editedAt":9007199254740991}}"#
        let receipt = try JSONDecoder().decode(DraftBlockSaveReceipt.self, from: Data(final.utf8))
        state.messages["t"] = [try JSONDecoder().decode(Message.self, from: Data(initial.utf8))]
        state.acceptDraftReceipt(receipt, threadId: "t", messageId: "m1")
        let row = try XCTUnwrap(state.messages["t"]?.first)
        XCTAssertEqual(row.text, "News\n\nAfter")
        XCTAssertEqual(row.draftBlock?.canAdvanceRevision, false)
        let late = final.replacingOccurrences(of: "9007199254740991", with: "11").replacingOccurrences(of: "After", with: "Other")
        let stale = try JSONDecoder().decode(DraftBlockSaveReceipt.self, from: Data(late.utf8))
        state.acceptDraftReceipt(stale, threadId: "t", messageId: "m1")
        XCTAssertEqual(state.messages["t"]?.first, row)
        var delayed = try JSONDecoder().decode(Message.self, from: Data(initial.utf8))
        delayed.at = 90
        state.apply(.messagePatch(threadId: "t", message: delayed))
        XCTAssertEqual(state.transcript(forThread: "t").first?.at, 90)
        XCTAssertEqual(state.transcript(forThread: "t").first?.draftBlock, receipt.draftBlock)
        state.merge(ThreadPage(messages: [delayed], hasMore: false), intoThread: "t")
        XCTAssertEqual(state.transcript(forThread: "t").first?.text, row.text)
        XCTAssertEqual(state.transcript(forThread: "t").first?.draftBlock?.canAdvanceRevision, false)
        var bot = try XCTUnwrap(fleet().bots.first)
        bot.id = "b1"
        bot.threadId = "t"
        bot.messages = [delayed]
        state.bots = [bot]
        state.apply(.bot(bot))
        XCTAssertEqual(state.transcript(forThread: "t").first?.draftBlock, receipt.draftBlock)
        let staleFleet = Fleet(bots: [bot], groups: [])
        XCTAssertTrue(state.hydrate(staleFleet, ifCursorMatches: nil, preservingLiveDraftEdits: true))
        XCTAssertEqual(state.transcript(forThread: "t").first?.draftBlock, receipt.draftBlock)
        XCTAssertEqual(state.bots.first?.messages?.first?.text, row.text)
        var revoked = state
        XCTAssertTrue(revoked.hydrate(Fleet(bots: [], groups: []), ifCursorMatches: nil, preservingLiveDraftEdits: true))
        XCTAssertTrue(revoked.transcript(forThread: "t").isEmpty)
        bot.messages = []
        var empty = state
        XCTAssertTrue(empty.hydrate(Fleet(bots: [bot], groups: []), ifCursorMatches: nil, preservingLiveDraftEdits: true))
        XCTAssertTrue(empty.transcript(forThread: "t").isEmpty)
        delayed.draftBlock = nil
        state.apply(.messagePatch(threadId: "t", message: delayed))
        XCTAssertNil(state.transcript(forThread: "t").first?.draftBlock)
        state.messages["t"] = nil
        state.acceptDraftReceipt(receipt, threadId: "t", messageId: "m1")
        XCTAssertNil(state.messages["t"])
    }

    func testRoomRevocationEvictsChildPagesWithoutTouchingAnotherRoom() throws {
        var state = try hydrated()
        var room = try XCTUnwrap(state.rooms.first)
        var other = room
        other.id = "unrelated"
        other.threadId = "retained"
        other.tasks = nil
        room.tasks = try JSONDecoder().decode([BotTask].self, from: Data(#"[{"threadId":"child-a","title":"One","createdAt":1},{"threadId":"child-b","title":"Two","createdAt":2}]"#.utf8))
        state.rooms = [room, other]
        let removed = [room.threadId, "child-a", "child-b"]
        for thread in removed + [other.threadId] {
            state.messages[thread] = [message(thread)]
            state.hasMore[thread] = true
            state.activeLeafIds[thread] = thread
            state.streaming[thread] = "Partial"
            state.reasoning[thread] = "Pending"
        }
        state.apply(.roomDeleted(groupId: room.id))
        for thread in removed {
            XCTAssertNil(state.room(forThread: thread))
            XCTAssertNil(state.messages[thread])
            XCTAssertNil(state.hasMore[thread])
            XCTAssertNil(state.activeLeafIds[thread])
            XCTAssertNil(state.streaming[thread])
            XCTAssertNil(state.reasoning[thread])
        }
        XCTAssertEqual(state.room(forThread: other.threadId)?.id, other.id)
        XCTAssertEqual(state.messages[other.threadId]?.first?.id, other.threadId)
        XCTAssertEqual(state.streaming[other.threadId], "Partial")
    }

    func testSidebarSectionsGroupBotsAndChannelsInNaturalOrder() throws {
        let source = try fleet()
        var researchBot = try XCTUnwrap(source.bots.first)
        researchBot.id = "research-1"
        researchBot.section = "Research"

        var personalBot = researchBot
        personalBot.id = "personal-1"
        personalBot.section = "Personal"

        var secondResearchBot = researchBot
        secondResearchBot.id = "research-2"
        secondResearchBot.pinned = true

        var researchChief = researchBot
        researchChief.id = "research-chief"
        researchChief.chiefOfStaff = true
        researchChief.pinned = true

        var unsectionedChief = researchBot
        unsectionedChief.id = "default-chief"
        unsectionedChief.section = nil
        unsectionedChief.chiefOfStaff = true

        var pinnedOnlyBot = researchBot
        pinnedOnlyBot.id = "pinned-only"
        pinnedOnlyBot.section = "Pinned only"
        pinnedOnlyBot.pinned = true

        var hiddenBot = researchBot
        hiddenBot.id = "hidden"
        hiddenBot.section = "Secret"
        hiddenBot.hidden = true

        var researchChannel = try XCTUnwrap(source.groups.first)
        researchChannel.id = "research-channel"
        researchChannel.section = "Research"

        var generalChannel = researchChannel
        generalChannel.id = "general-channel"
        generalChannel.section = "  "

        var directChat = researchChannel
        directChat.id = "direct-chat"
        directChat.dm = true

        var state = CompanionState()
        state.bots = [
            researchChief, researchBot, personalBot, secondResearchBot,
            pinnedOnlyBot, unsectionedChief, hiddenBot,
        ]
        state.rooms = [generalChannel, researchChannel, directChat]

        XCTAssertEqual(state.sidebarSections.map(\.name), ["Research", "Personal"])
        XCTAssertEqual(state.sidebarSections[0].chiefs.map(\.id), ["research-chief"])
        XCTAssertEqual(state.sidebarSections[0].bots.map(\.id), ["research-1"])
        XCTAssertEqual(state.sidebarSections[0].channels.map(\.id), ["research-channel"])
        XCTAssertTrue(state.sidebarSections[1].channels.isEmpty)
        XCTAssertEqual(state.unsectionedChief?.id, "default-chief")
        XCTAssertTrue(state.unsectionedBots.isEmpty)
        XCTAssertEqual(state.pinnedBots.map(\.id), ["research-2", "pinned-only"])
        XCTAssertEqual(state.unsectionedChannels.map(\.id), ["general-channel"])
        XCTAssertEqual(state.botChats.map(\.id), ["direct-chat"])
    }


    func testAppendsAndPatchesInPlace() throws {
        var state = try hydrated()
        let threadId = try XCTUnwrap(state.bots.first).threadId
        let before = state.transcript(forThread: threadId).count

        state.apply(.message(threadId: threadId, message: message("new-1")))
        XCTAssertEqual(state.transcript(forThread: threadId).count, before + 1)

        var patched = message("new-1")
        patched.text = "edited"
        state.apply(.messagePatch(threadId: threadId, message: patched))
        XCTAssertEqual(state.transcript(forThread: threadId).count, before + 1, "a patch must not append")
        XCTAssertEqual(state.transcript(forThread: threadId).last?.text, "edited")
    }

    func testAReplayedMessageDoesNotAppearTwice() throws {
        var state = try hydrated()
        let threadId = try XCTUnwrap(state.bots.first).threadId
        let before = state.transcript(forThread: threadId).count

        state.apply(.message(threadId: threadId, message: message("dupe")))
        state.apply(.message(threadId: threadId, message: message("dupe")))
        XCTAssertEqual(state.transcript(forThread: threadId).count, before + 1)
    }

    func testAccountScrollbackSurvivesRepeatedPageShiftsUntilCleared() throws {
        var bot = try XCTUnwrap(fleet().bots.first)
        let id = bot.threadId
        let all = (0..<250).map { index in
            var row = message("m\(index)", at: Double(index))
            if index > 0 { row.parentId = "m\(index - 1)" }
            return row
        }
        bot.messages = Array(all[100..<150])
        bot.hasMore = true
        bot.activeLeafId = "m149"
        var state = CompanionState()
        state.hydrate(Fleet(bots: [bot], groups: []))
        state.prepend(ThreadPage(messages: Array(all.prefix(100)), hasMore: false), toThread: id)
        for end in 151...250 {
            bot.messages = Array(all[(end - 50)..<end])
            bot.activeLeafId = bot.messages?.last?.id
            XCTAssertTrue(state.hydrate(Fleet(bots: [bot], groups: []), ifCursorMatches: nil, retainingAccountHistory: true))
            XCTAssertEqual(state.visibleTranscript(forThread: id).map(\.id), all.prefix(end).map(\.id))
            XCTAssertEqual(state.hasMore[id], false)
        }
        bot.messages = []
        bot.activeLeafId = nil
        bot.hasMore = false
        XCTAssertTrue(state.hydrate(Fleet(bots: [bot], groups: []), ifCursorMatches: nil, retainingAccountHistory: true))
        XCTAssertTrue(state.transcript(forThread: id).isEmpty)
    }

    func testInterruptedAccountSearchCannotCloseTheGapOnRefresh() throws {
        var bot = try XCTUnwrap(fleet().bots.first)
        let id = bot.threadId
        bot.tasks = [BotTask(threadId: id, title: "First", createdAt: 1)]
        var d = message("d", at: 4)
        d.parentId = "c"
        var e = message("e", at: 5)
        e.parentId = "d"
        bot.messages = [d, e]
        bot.activeLeafId = "e"
        bot.hasMore = true
        var state = CompanionState()
        state.hydrate(Fleet(bots: [bot], groups: []))
        let landing = SearchLanding(threadID: id, messageID: "a")
        state = try landing.merge(ThreadPage(messages: [message("a")], hasMore: false, activeLeafId: "e"), into: state)
        XCTAssertEqual(state.messages[id]?.map(\.id), ["a", "d", "e"])
        var updated = bot
        var f = message("f", at: 6)
        f.parentId = "e"
        updated.messages = [e, f]
        updated.activeLeafId = "f"
        var sibling = bot
        sibling.threadId = "other"
        sibling.messages = []
        var switched = state
        XCTAssertTrue(switched.hydrate(Fleet(bots: [sibling], groups: []), ifCursorMatches: nil, retainingAccountHistory: true))
        XCTAssertFalse(switched.hasLoadedPage(forThread: id))
        XCTAssertTrue(state.hydrate(Fleet(bots: [updated], groups: []), ifCursorMatches: nil, retainingAccountHistory: true))
        XCTAssertEqual(state.messages[id]?.map(\.id), ["e", "f"])
        XCTAssertEqual(state.hasMore[id], true)
    }

    func testSelectedAccountThreadRetainsScrollbackOnlyWhenItsPageIsDeferredAndTaskUnchanged() throws {
        var bot = try XCTUnwrap(fleet().bots.first)
        let id = bot.threadId
        var task = BotTask(threadId: id, title: "Chat", createdAt: 1)
        bot.tasks = [task]
        bot.messages = nil
        bot.hasMore = nil
        bot.activeLeafId = nil
        var state = CompanionState()
        state.hydrate(Fleet(bots: [bot], groups: []))
        XCTAssertFalse(state.hasLoadedPage(forThread: id))
        var reply = message("reply", at: 2)
        reply.parentId = "older"
        state.merge(ThreadPage(messages: [reply], hasMore: true, activeLeafId: reply.id), intoThread: id)
        state.prepend(ThreadPage(messages: [message("older")], hasMore: false), toThread: id)
        func refresh(_ next: Bot) -> CompanionState {
            var refreshed = state
            XCTAssertTrue(refreshed.hydrate(Fleet(bots: [next], groups: []), ifCursorMatches: nil, retainingAccountHistory: true))
            return refreshed
        }
        let retained = refresh(bot)
        XCTAssertEqual(retained.visibleTranscript(forThread: id).map(\.id), ["older", "reply"])
        XCTAssertEqual(retained.activeLeafIds[id], reply.id)
        XCTAssertEqual(retained.hasMore[id], false)

        var cleared = bot
        cleared.messages = []
        cleared.hasMore = false
        let empty = refresh(cleared)
        XCTAssertTrue(empty.hasLoadedPage(forThread: id))
        XCTAssertTrue(empty.transcript(forThread: id).isEmpty)
        XCTAssertNil(empty.activeLeafIds[id])

        var changed = bot
        task.updatedAt = 3
        changed.tasks = [task]
        var removed = bot
        removed.tasks = []
        var hidden = bot
        hidden.hidden = true
        var replaced = bot
        replaced.id = "another-bot"
        for next in [changed, removed, hidden, replaced] {
            let refreshed = refresh(next)
            XCTAssertFalse(refreshed.hasLoadedPage(forThread: id))
            XCTAssertTrue(refreshed.transcript(forThread: id).isEmpty)
            XCTAssertNil(refreshed.activeLeafIds[id])
        }
    }

    func testReadingASiblingRetainsItsPagesUntilTheTranscriptChanges() throws {
        var bot = try XCTUnwrap(fleet().bots.first)
        let id = bot.threadId
        var task = BotTask(threadId: id, title: "Chat", createdAt: 1, unread: true, unreadCount: 2,
                           unreadThroughId: "b-answer", unreadThroughAt: 2)
        var reply = message("b-answer", at: 2)
        reply.parentId = "a"
        bot.tasks = [task]
        bot.messages = [reply]
        bot.hasMore = true
        bot.activeLeafId = reply.id
        var state = CompanionState()
        state.hydrate(Fleet(bots: [bot], groups: []))
        state.prepend(ThreadPage(messages: [message("a")], hasMore: false), toThread: id)
        bot.threadId = "other"
        bot.messages = []
        bot.activeLeafId = nil
        func refresh(_ next: BotTask) -> CompanionState {
            var refreshed = state
            bot.tasks = [next]
            XCTAssertTrue(refreshed.hydrate(Fleet(bots: [bot], groups: []), ifCursorMatches: nil, retainingAccountHistory: true))
            return refreshed
        }
        task.unreadCount = 1
        task.lastReadMessageId = "a"
        state = refresh(task)
        XCTAssertEqual(state.messages[id]?.map(\.id), ["a", "b-answer"])
        task.unread = false
        task.lastReadMessageId = reply.id
        task.unreadCount = nil
        task.unreadThroughId = nil
        task.unreadThroughAt = nil
        state = refresh(task)
        XCTAssertEqual(state.messages[id]?.map(\.id), ["a", "b-answer"])
        XCTAssertEqual(state.hasMore[id], false)
        XCTAssertEqual(state.activeLeafIds[id], reply.id)
        XCTAssertEqual(state.bots.first?.tasks?.first?.unread, false)
        var changed = task
        changed.updatedAt = 3
        XCTAssertFalse(refresh(changed).hasLoadedPage(forThread: id))
        task.unread = true
        task.unreadThroughId = "new-answer"
        XCTAssertFalse(refresh(task).hasLoadedPage(forThread: id))
    }

    func testAccountRefreshKeepsLoadedPagesOnlyAcrossMatchingHistory() throws {
        var bot = try XCTUnwrap(fleet().bots.first)
        let id = bot.threadId
        bot.tasks = [BotTask(threadId: id, title: "First", createdAt: 1)]
        var b = message("b"), c = message("c"), d = message("d")
        b.parentId = "a"
        c.parentId = "b"
        d.parentId = "c"
        bot.messages = [b, c]
        bot.hasMore = true
        bot.activeLeafId = "c"
        var state = CompanionState()
        state.hydrate(Fleet(bots: [bot], groups: []))
        state.prepend(ThreadPage(messages: [message("a")], hasMore: false), toThread: id)
        func update(_ next: Bot) {
            XCTAssertTrue(state.hydrate(Fleet(bots: [next], groups: []), ifCursorMatches: nil, retainingAccountHistory: true))
        }
        c.text = "updated"
        bot.messages = [c, d]
        bot.activeLeafId = "d"
        update(bot)
        XCTAssertEqual(state.messages[id]?.map(\.id), ["a", "b", "c", "d"])
        XCTAssertEqual(state.messages[id]?[2].text, "updated")
        XCTAssertEqual(state.activeLeafIds[id], "d")
        XCTAssertEqual(state.hasMore[id], false)
        var sibling = bot
        sibling.threadId = "other"
        sibling.messages = [message("new")]
        sibling.activeLeafId = "new"
        update(sibling)
        XCTAssertEqual(state.messages[id]?.map(\.id), ["a", "b", "c", "d"])
        XCTAssertEqual(state.activeLeafIds[id], "d")
        update(bot)
        bot.messages = [message("unrelated")]
        update(bot)
        XCTAssertEqual(state.messages[id]?.map(\.id), ["unrelated"])
        XCTAssertEqual(state.hasMore[id], true)
        bot.messages = []
        bot.hasMore = false
        bot.activeLeafId = nil
        update(bot)
        XCTAssertEqual(state.messages[id], [])
        sibling.tasks = []
        update(sibling)
        XCTAssertNil(state.messages[id])
    }

    func testScrollbackPrependsWithoutDuplicating() throws {
        var state = CompanionState()
        state.messages["t1"] = [message("c"), message("d")]
        state.prepend(ThreadPage(messages: [message("a"), message("b"), message("c")], hasMore: true), toThread: "t1")

        XCTAssertEqual(state.transcript(forThread: "t1").map(\.id), ["a", "b", "c", "d"])
        XCTAssertEqual(state.hasMore["t1"], true)
    }

    func testSearchWindowMergesAndOrdersWithoutDuplicating() {
        var state = CompanionState()
        state.messages["t1"] = [message("d", at: 4), message("e", at: 5)]
        state.merge(
            ThreadPage(messages: [message("b", at: 2), message("c", at: 3), message("d", at: 4)], hasMore: true),
            intoThread: "t1"
        )
        XCTAssertEqual(state.transcript(forThread: "t1").map(\.id), ["b", "c", "d", "e"])
        XCTAssertEqual(state.hasMore["t1"], true)
    }


    func testABotFrameMergesRatherThanWipingTheTranscript() throws {
        var state = try hydrated()
        var bot = try XCTUnwrap(state.bots.first)
        let threadId = bot.threadId
        state.apply(.message(threadId: threadId, message: message("keep-me")))
        let count = state.transcript(forThread: threadId).count

        bot.messages = nil
        bot.busy = true
        bot.unread = true
        state.apply(.bot(bot))

        XCTAssertEqual(state.bot(bot.id)?.busy, true)
        XCTAssertEqual(state.transcript(forThread: threadId).count, count)
        XCTAssertNotNil(state.bot(bot.id)?.messages, "the merged bot keeps the transcript it had")
    }

    func testATaskSwitchReplacesTheActiveTranscript() throws {
        var state = try hydrated()
        var bot = try XCTUnwrap(state.bots.first)
        let previousThread = bot.threadId
        state.apply(.message(threadId: previousThread, message: message("old-tail")))

        bot.threadId = "another-task"
        bot.messages = [message("new-root", text: "new task")]
        bot.activeLeafId = "new-root"
        state.apply(.bot(bot))

        XCTAssertEqual(state.bot(bot.id)?.threadId, "another-task")
        XCTAssertEqual(state.transcript(forThread: "another-task").map(\.id), ["new-root"])
        XCTAssertFalse(state.transcript(forThread: "another-task").contains { $0.id == "old-tail" })
    }

    func testPinnedTaskKeepsItsModelRunAndBranchWhenAnotherDeviceSwitches() throws {
        var state = CompanionState()
        var bot = try XCTUnwrap(try fleet().bots.first)
        bot.threadId = "thread-a"
        bot.modelSelection = ModelSelection(instanceId: "codex", model: "profile-default")
        bot.tasks = [
            BotTask(threadId: "thread-a", title: "A", createdAt: 1, modelSelection: ModelSelection(instanceId: "codex", model: "model-a"), busy: true, unread: true),
            BotTask(threadId: "thread-b", title: "B", createdAt: 2, modelSelection: ModelSelection(instanceId: "claude", model: "model-b"), busy: false, unread: false),
        ]
        var leafA = message("leaf-a")
        leafA.parentId = "root-a"
        var alternativeA = message("alternative-a")
        alternativeA.parentId = "root-a"
        bot.messages = [message("root-a"), leafA, alternativeA]
        bot.activeLeafId = "leaf-a"
        state.apply(.bot(bot))
        state.apply(.runtime(RuntimeEvent(type: "content.delta", threadId: "thread-a", delta: "still running", streamKind: "assistant_text")))

        bot.threadId = "thread-b"
        bot.busy = true
        bot.messages = [message("root-b")]
        bot.activeLeafId = "root-b"
        state.apply(.bot(bot))
        XCTAssertEqual(state.bot(bot.id)?.threadId, "thread-b")
        XCTAssertEqual(state.bot(bot.id)?.modelSelection.model, "profile-default")
        let pinned = try XCTUnwrap(state.bot(forThread: "thread-a"))
        XCTAssertEqual(pinned.threadId, "thread-a")
        XCTAssertEqual(pinned.modelSelection.model, "model-a")
        XCTAssertEqual(pinned.busy, true)
        XCTAssertEqual(pinned.unread, true)
        XCTAssertEqual(state.bot(forThread: "thread-b")?.busy, false)
        XCTAssertEqual(state.streaming["thread-a"], "still running")
        XCTAssertEqual(state.visibleTranscript(forThread: "thread-a").map(\.id), ["root-a", "leaf-a"])
        state.apply(.thread(threadId: "thread-a", activeLeafId: "alternative-a"))
        XCTAssertEqual(state.visibleTranscript(forThread: "thread-a").map(\.id), ["root-a", "alternative-a"])
        XCTAssertEqual(state.visibleTranscript(forThread: "thread-b").map(\.id), ["root-b"])
        XCTAssertNil(bot.projected(forThread: "not-owned"))
    }

    func testRoutineExecutionsAreHiddenOnlyFromTheThreadPicker() throws {
        var bot = try XCTUnwrap(try fleet().bots.first)
        bot.threadId = "results"
        bot.tasks = [
            BotTask(threadId: "legacy", title: "Routine: old run", createdAt: 1),
            BotTask(threadId: "results", title: "Brief results", createdAt: 2, busy: false),
            BotTask(threadId: "run-thread", title: "Brief", createdAt: 3, busy: true,
                    activity: "waiting-on-you", approvalMode: "ask", routineRunId: "run-1"),
        ]
        var approval = Message(id: "approval", role: .bot, kind: .options, at: 4)
        approval.card = OptionCard(title: "Approve?", subtitle: "Read", options: ["Approve", "Deny"], requestId: "request")
        var state = CompanionState()
        state.apply(.bot(bot))
        state.merge(ThreadPage(messages: [approval], activeLeafId: "approval"), intoThread: "run-thread")

        XCTAssertEqual(bot.visibleTasks.map(\.threadId), ["legacy", "results"])
        XCTAssertEqual(state.bot(bot.id)?.tasks?.count, 3)
        let execution = try XCTUnwrap(state.bot(forThread: "run-thread"))
        XCTAssertEqual(execution.threadId, "run-thread")
        XCTAssertEqual(execution.currentTaskBusy, true)
        XCTAssertEqual(execution.approvalMode, "ask")
        XCTAssertEqual(state.visibleTranscript(forThread: "run-thread").map(\.id), ["approval"])
        XCTAssertEqual(state.pendingApprovals.map(\.threadId), ["run-thread"])

        bot.tasks = nil
        XCTAssertTrue(bot.visibleTasks.isEmpty)
    }

    func testColdBackgroundPageCarriesItsOwnBranchHead() {
        var state = CompanionState()
        var leaf = message("chosen")
        leaf.parentId = "root"
        state.merge(ThreadPage(messages: [message("root"), leaf, message("other")], hasMore: false, activeLeafId: "chosen"), intoThread: "thread-a")
        XCTAssertEqual(state.visibleTranscript(forThread: "thread-a").map(\.id), ["root", "chosen"])
    }

    func testAChannelTaskSwitchReplacesTheActiveTranscript() throws {
        var state = try hydrated()
        var room = try XCTUnwrap(state.rooms.first)
        let previousThread = room.threadId
        state.apply(.message(threadId: previousThread, message: message("old-room-tail")))

        room.threadId = "another-room-task"
        room.messages = [message("new-room-root", text: "new channel task")]
        state.apply(.room(room))

        XCTAssertEqual(state.rooms.first(where: { $0.id == room.id })?.threadId, "another-room-task")
        XCTAssertEqual(state.transcript(forThread: "another-room-task").map(\.id), ["new-room-root"])
        XCTAssertFalse(state.transcript(forThread: "another-room-task").contains { $0.id == "old-room-tail" })
    }

    func testVisibleTranscriptFollowsTheActiveBranch() throws {
        var state = try hydrated()
        let bot = try XCTUnwrap(state.bots.first)
        let root = message("root")
        var first = message("first", at: 2)
        first.parentId = root.id
        var fork = message("fork", at: 3)
        fork.parentId = root.id
        var tail = message("tail", at: 4)
        tail.parentId = fork.id
        state.messages[bot.threadId] = [root, first, fork, tail]

        state.apply(.thread(threadId: bot.threadId, activeLeafId: tail.id))
        XCTAssertEqual(state.visibleTranscript(forThread: bot.threadId).map(\.id), ["root", "fork", "tail"])
    }

    func testVersionsAreUserMessagesWithTheSameParent() {
        var state = CompanionState()
        let root = message("root")
        var first = message("first", at: 2)
        first.parentId = root.id
        var second = message("second", at: 3)
        second.parentId = root.id
        var reply = message("reply", at: 4)
        reply.role = .bot
        reply.parentId = root.id
        state.messages["t1"] = [root, second, reply, first]

        XCTAssertEqual(state.versions(of: first, inThread: "t1").map(\.id), ["first", "second"])
    }

    func testMessageAppendMovesTheLeafAndBranchSwitchClearsLiveText() throws {
        var state = try hydrated()
        let bot = try XCTUnwrap(state.bots.first)
        state.apply(.runtime(RuntimeEvent(
            type: "content.delta", threadId: bot.threadId, delta: "old branch", streamKind: "assistant_text"
        )))
        state.apply(.thread(threadId: bot.threadId, activeLeafId: "other"))
        XCTAssertNil(state.streaming[bot.threadId])

        var latest = message("latest")
        latest.parentId = "other"
        state.apply(.message(threadId: bot.threadId, message: latest))
        XCTAssertEqual(state.bot(bot.id)?.activeLeafId, "latest")
    }

    func testMessagesOnOtherBranchesDoNotMoveSelectedOrBackgroundThreadHeads() throws {
        for selected in [true, false] {
            var state = CompanionState()
            var bot = try XCTUnwrap(try fleet().bots.first)
            bot.threadId = selected ? "thread-a" : "thread-b"
            bot.tasks = [BotTask(threadId: "thread-a", title: "A", createdAt: 1),
                         BotTask(threadId: "thread-b", title: "B", createdAt: 2)]
            bot.activeLeafId = selected ? "chosen" : "sibling"
            state.apply(.bot(bot))
            var chosen = message("chosen")
            chosen.parentId = "root"
            state.merge(ThreadPage(messages: [message("root"), chosen], hasMore: false, activeLeafId: "chosen"),
                        intoThread: "thread-a")
            var alternative = message("alternative")
            alternative.parentId = "root"
            state.apply(.message(threadId: "thread-a", message: alternative))
            XCTAssertEqual(state.bot(forThread: "thread-a")?.activeLeafId, "chosen")
            XCTAssertEqual(state.bot(bot.id)?.activeLeafId, selected ? "chosen" : "sibling")
            XCTAssertEqual(state.visibleTranscript(forThread: "thread-a").map(\.id), ["root", "chosen"])

            var tail = message("tail")
            tail.parentId = "chosen"
            state.apply(.message(threadId: "thread-a", message: tail))
            XCTAssertEqual(state.visibleTranscript(forThread: "thread-a").map(\.id), ["root", "chosen", "tail"])
            state.apply(.message(threadId: "thread-a", message: chosen))
            XCTAssertEqual(state.bot(forThread: "thread-a")?.activeLeafId, "tail")
            state.apply(.thread(threadId: "thread-a", activeLeafId: "alternative"))
            XCTAssertEqual(state.visibleTranscript(forThread: "thread-a").map(\.id), ["root", "alternative"])
        }
    }

    func testDeletingABotTakesItsTranscriptWithIt() throws {
        var state = try hydrated()
        let bot = try XCTUnwrap(state.bots.first)
        state.apply(.botDeleted(botId: bot.id))

        XCTAssertNil(state.bot(bot.id))
        XCTAssertTrue(state.transcript(forThread: bot.threadId).isEmpty)
        XCTAssertNil(state.hasMore[bot.threadId])
    }

    func testAnUnknownBotFrameAddsIt() throws {
        var state = CompanionState()
        var bot = try XCTUnwrap(try hydrated().bots.first)
        bot.id = "brand-new"
        bot.threadId = "brand-new-thread"
        state.apply(.bot(bot))
        XCTAssertEqual(state.bots.count, 1)
        XCTAssertNotNil(state.messages["brand-new-thread"])
    }


    func testPendingApprovalsAreTheUnansweredOnesNewestFirst() throws {
        var state = try hydrated()
        let firstThread = try XCTUnwrap(state.bots.first?.threadId)
        let secondThread = try XCTUnwrap(state.rooms.first?.threadId)
        func card(_ id: String, at: Double, requestId: String?, answered: String? = nil) -> Message {
            var message = Message(id: id, role: .bot, kind: .options, at: at)
            message.card = OptionCard(
                title: "Approval needed", subtitle: "rm -rf ./build", options: ["Allow", "Deny"],
                answered: answered, dismissed: nil, requestId: requestId, tool: "Bash",
                held: nil, allowKey: "Bash:rm"
            )
            return message
        }
        state.messages[firstThread] = [
            card("old", at: 1, requestId: "r1"),
            card("answered", at: 2, requestId: "r2", answered: "Allow"),
            card("history", at: 3, requestId: nil),
        ]
        state.messages[secondThread] = [card("new", at: 9, requestId: "r3")]

        let pending = state.pendingApprovals
        XCTAssertEqual(pending.map(\.message.id), ["new", "old"])
        XCTAssertEqual(pending.first?.threadId, secondThread)
    }


    func testTheCursorFollowsTheStreamAndKeepsItsStreamId() {
        var state = CompanionState()
        state.apply(.hello(cursor: "abc12345:7", resumed: true))
        XCTAssertNil(state.cursor, "hello is not committed before its replay or hydration")

        state.resetCursor("abc12345:7")
        XCTAssertEqual(state.cursor, "abc12345:7")

        state.advance(to: 8)
        XCTAssertEqual(state.cursor, "abc12345:8", "the stream id is what stops a stale replay")

        state.advance(to: nil)
        XCTAssertEqual(state.cursor, "abc12345:8")
    }

    func testAdvancingBeforeAnyHelloDoesNothing() {
        var state = CompanionState()
        state.advance(to: 4)
        XCTAssertNil(state.cursor, "without a stream id there is no cursor worth keeping")
    }


    func testNotificationsCollectInOrder() {
        var state = CompanionState()
        let approval = NotificationFrame(
            kind: "approval", botId: "b1", botName: "Scout", threadId: "t1",
            title: "Scout needs approval", body: "rm -rf"
        )
        let done = NotificationFrame(
            kind: "done", botId: "b1", botName: "Scout", threadId: "t1",
            title: "Scout finished", body: "pushed"
        )
        state.apply(.notify(approval))
        state.apply(.notify(done))

        XCTAssertEqual(state.notifications.count, 2)
        XCTAssertTrue(state.notifications[0].isBlocking)
        XCTAssertFalse(state.notifications[1].isBlocking)
    }

    func testNotificationsKeepOnlyARecentWindow() {
        var state = CompanionState()
        for index in 0..<120 {
            state.apply(.notify(NotificationFrame(
                kind: "done", botId: "b1", botName: "Scout", threadId: "t1",
                title: "Done \(index)", body: "body"
            )))
        }
        XCTAssertEqual(state.notifications.count, 100)
        XCTAssertEqual(state.notifications.first?.title, "Done 20")
    }


    func testFramesThisClientIgnoresAreHarmless() throws {
        var state = try hydrated()
        let before = state.bots.count
        state.apply(.screen(botId: "b1", png: "AAAA", mime: "image/png"))
        state.apply(.computer(botId: "b1", state: "provisioning"))
        state.apply(.config)
        state.apply(.runtime(RuntimeEvent(type: "content.delta", threadId: "t1", delta: "hi", streamKind: "assistant_text")))
        state.apply(.unknown(kind: "routine.run"))
        XCTAssertEqual(state.bots.count, before)
    }
}

final class StreamingTests: XCTestCase {
    private func delta(_ text: String, thread: String = "t1", kind: String = "assistant_text") -> Frame {
        .runtime(RuntimeEvent(type: "content.delta", threadId: thread, delta: text, streamKind: kind))
    }

    func testDeltasAccumulateIntoLiveText() {
        var state = CompanionState()
        state.apply(delta("Hel"))
        state.apply(delta("lo, "))
        state.apply(delta("world"))
        XCTAssertEqual(state.streaming["t1"], "Hello, world")
    }

    func testReasoningIsKeptApartFromTheAnswer() {
        var state = CompanionState()
        state.apply(delta("thinking…", kind: "reasoning_text"))
        state.apply(delta("the answer"))
        XCTAssertEqual(state.reasoning["t1"], "thinking…")
        XCTAssertEqual(state.streaming["t1"], "the answer")
    }

    func testAnUnknownStreamKindIsDroppedRatherThanGuessedAt() {
        var state = CompanionState()
        state.apply(delta("???", kind: "some_future_kind"))
        XCTAssertNil(state.streaming["t1"])
        XCTAssertNil(state.reasoning["t1"])
    }

    func testASettledReplyReplacesTheLiveText() {
        var state = CompanionState()
        state.apply(delta("partial answer"))
        XCTAssertNotNil(state.streaming["t1"])

        state.apply(.message(threadId: "t1", message: Message(
            id: "m1", role: .bot, kind: .text, at: 1, text: "partial answer, completed"
        )))
        XCTAssertNil(state.streaming["t1"], "the settled message already contains those tokens")
        XCTAssertEqual(state.transcript(forThread: "t1").count, 1)
    }

    func testOnlyASettledBotReplyClearsIt() {
        var state = CompanionState()
        state.apply(delta("mid-answer"))
        state.apply(.message(threadId: "t1", message: Message(
            id: "u1", role: .user, kind: .text, at: 1, text: "another question"
        )))
        state.apply(.message(threadId: "t1", message: Message(
            id: "a1", role: .bot, kind: .activity, at: 2
        )))
        XCTAssertEqual(state.streaming["t1"], "mid-answer", "neither of those is the reply")
    }

    func testTheTurnEndingClearsEvenWithoutASettledMessage() {
        for ending in ["turn.completed", "turn.failed", "turn.aborted"] {
            var state = CompanionState()
            state.apply(delta("half a sentence"))
            state.apply(.runtime(RuntimeEvent(type: ending, threadId: "t1", delta: nil, streamKind: nil)))
            XCTAssertNil(state.streaming["t1"], "\(ending) should end the live bubble")
        }
    }

    func testOnlyAnExplicitPlanOnlyAccountReplacesTheEmptyRoster() throws {
        var state = CompanionState()
        let plan = try JSONDecoder().decode(Fleet.self, from: Data(#"{"bots":[],"groups":[],"planOnly":true}"#.utf8))
        state.hydrate(plan)
        XCTAssertTrue(state.planOnly)
        for json in [#"{"bots":[],"groups":[]}"#, #"{"planOnly":"true"}"#] {
            state.hydrate(try JSONDecoder().decode(Fleet.self, from: Data(json.utf8)))
            XCTAssertFalse(state.planOnly)
        }
    }

    func testDelayedCompletionCannotClearTheNextTurn() throws {
        var state = CompanionState()
        let start = try JSONDecoder().decode(RuntimeEvent.self, from: Data(
            #"{"type":"turn.started","threadId":"t1","turnId":"B"}"#.utf8))
        state.apply(.runtime(RuntimeEvent(type: "turn.started", threadId: "t1", turnId: "A")))
        state.apply(delta("Reply A"))
        state.apply(.runtime(start))
        state.apply(delta("Reply B"))
        state.apply(.runtime(start))
        state.apply(.runtime(RuntimeEvent(type: "turn.completed", threadId: "t1", turnId: "A")))
        XCTAssertEqual(state.liveTurns["t1"], "B")
        XCTAssertEqual(state.streaming["t1"], "Reply B")
        state.apply(.runtime(RuntimeEvent(type: "turn.completed", threadId: "t1", turnId: "B")))
        XCTAssertNil(state.liveTurns["t1"])
        state.apply(.runtime(start))
        state.resetCursor("new:0")
        XCTAssertTrue(state.liveTurns.isEmpty)
    }

    func testThreadsStreamIndependently() {
        var state = CompanionState()
        state.apply(delta("for one", thread: "t1"))
        state.apply(delta("for two", thread: "t2"))
        state.apply(.runtime(RuntimeEvent(type: "turn.completed", threadId: "t1", delta: nil, streamKind: nil)))
        XCTAssertNil(state.streaming["t1"])
        XCTAssertEqual(state.streaming["t2"], "for two", "one bot finishing must not silence another")
    }
}

final class ScreenTests: XCTestCase {
    private func frame(_ png: String, bot: String = "b1") -> Frame {
        .screen(botId: bot, png: png, mime: "image/png")
    }

    func testOnlyTheNewestFrameIsKept() {
        var state = CompanionState()
        state.apply(frame("AAAA"))
        state.apply(frame("BBBB"))
        state.apply(frame("CCCC"))
        XCTAssertEqual(state.screens["b1"]?.png, "CCCC")
        XCTAssertEqual(state.screens.count, 1)
    }

    func testBotsAreTrackedSeparately() {
        var state = CompanionState()
        state.apply(frame("one", bot: "b1"))
        state.apply(frame("two", bot: "b2"))
        XCTAssertEqual(state.screens["b1"]?.png, "one")
        XCTAssertEqual(state.screens["b2"]?.png, "two")
    }

    func testClosingThePanelForgetsTheFrame() {
        var state = CompanionState()
        state.apply(frame("stale"))
        state.clearScreen("b1")
        XCTAssertNil(state.screens["b1"])
    }

    func testBadBase64DecodesToNilRatherThanCrashing() {
        let good = ScreenFrame(png: "aGVsbG8=", mime: "image/png")
        XCTAssertEqual(good.data.flatMap { String(bytes: $0, encoding: .utf8) }, "hello")
        XCTAssertNil(ScreenFrame(png: "not base64 at all!!", mime: "image/png").data)
    }
}
