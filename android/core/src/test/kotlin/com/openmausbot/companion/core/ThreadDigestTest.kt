package com.openmausbot.companion.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ThreadDigestTest {
    @Test
    fun groupKeepsActivePreviewAndTotalsUnreadRepliesFromItsOtherThreads() {
        val tasks = listOf("active", "sibling", "other").map { BotTask(it, it, 1.0) }
        val room = Room("r", "active", "R", emptyList(), GroupResponder("auto"), "", false, 1.0, tasks = tasks)
        val active = ThreadDigest(text = "Active", at = 50L)
        val rows = mapOf("active" to active, "sibling" to ThreadDigest(unread = true, count = 5),
            "other" to ThreadDigest(unread = true, count = 2))
        assertEquals(active.copy(unread = true, count = 7), rows.roomPreview(room))
        assertEquals(active.copy(unread = true), (rows + ("other" to ThreadDigest(unread = true))).roomPreview(room))
        assertEquals(active, mapOf("active" to active).roomPreview(room))
        assertEquals(active.copy(unread = true), mapOf("active" to active).roomPreview(room.copy(unread = true)))
    }

    private val task = BotTask("thread", "Answer", 1.0, unread = true, lastReadMessageId = "seen")
    private val bot = Bot("chief", "thread", "Ken", "CEO", "", false, "", true,
        ModelSelection("startupbot-text", "fixture"), 0.0, tasks = listOf(task))
    private fun line(id: String, at: Double, parent: String? = null) =
        Message(id, Message.Role.BOT, Message.Kind.TEXT, at, text = id, parentId = parent)
    private val page = listOf(line("seen", 1.0), line("mine", 2.0, "seen").copy(role = Message.Role.USER),
        line("other-branch", 3.0, "mine"), line("a", 4.0, "mine"), line("b", 5.0, "a"),
        line("c", 6.0, "b"), line("d", 7.0, "c"), line("e", 8.0, "d"),
        line("tool", 9.0, "e").copy(kind = Message.Kind.ACTIVITY))
    private val state = CompanionState(bots = listOf(bot), messages = mapOf("thread" to page),
        hasMore = mapOf("thread" to true), activeLeafIds = mapOf("thread" to "tool"))
    private fun row(chosen: BotTask) = state.copy(bots = listOf(bot.copy(tasks = listOf(chosen)))).threadDigests().getValue("thread")

    @Test fun headerDoesNotInspectCurrentReadOrAlreadyCountedTranscriptsWhileStreaming() {
        val untouched = object : AbstractList<Message>() {
            override val size: Int get() = error("unexpected transcript access")
            override fun get(index: Int): Message = error("unexpected message access")
        }
        val tasks = listOf(task, task.copy(threadId = "read", unread = false),
            task.copy(threadId = "trusted", unreadCount = 3), task.copy(threadId = "current"))
        val snapshot = state.copy(bots = listOf(bot.copy(tasks = tasks)), messages = state.messages +
            mapOf("read" to untouched, "trusted" to untouched, "current" to untouched))
        assertEquals(8, snapshot.unreadElsewhere("current"))
        val delta = snapshot.copy(streaming = mapOf("current" to "text"), reasoning = mapOf("current" to "more"))
        assertEquals(8, delta.unreadElsewhere("current"))
        assertNull(delta.copy(activeLeafIds = mapOf("thread" to "unknown")).unreadElsewhere("current"))
        assertNull(delta.copy(bots = listOf(bot.copy(tasks = tasks + task.copy(unread = false)))).unreadElsewhere("current"))
    }

    @Test fun fiveMeansFiveIncomingVisibleMessagesAfterTheReadBoundary() {
        val rows = state.threadDigests()
        assertEquals(ThreadDigest("e", 8, true, 5), rows["thread"])
        assertEquals(5, rows.unreadMessages())
        assertEquals(0, rows.unreadMessages(except = "thread"))
        assertEquals(ThreadDigest("e", 8, false, null), row(task.copy(unread = false, busy = true)))
        for (cursor in listOf(null, "", "missing", "other-branch", "e")) {
            assertNull(row(task.copy(lastReadMessageId = cursor)).count)
        }
        assertNull(row(task.copy(heldUnread = "")).count)
        assertNull(row(task.copy(updatedAt = 100.0)).count)
        val room = Room("r", "room", "R", emptyList(), GroupResponder("auto"), "", true, 1.0,
            lastReadMessageId = "first")
        val withRoom = state.copy(rooms = listOf(room), messages = state.messages +
            ("room" to listOf(line("first", 10.0), line("last", 11.0))))
        assertEquals(6, withRoom.threadDigests().unreadMessages())
        assertNull(withRoom.copy(rooms = listOf(room.copy(lastReadMessageId = null))).threadDigests().unreadMessages())
    }

    @Test fun groupUsesTheViewersCursorOnlyForItsCurrentThread() {
        val other = task.copy(threadId = "other", lastReadMessageId = "fork")
        val room = Room("r", "thread", "R", emptyList(), GroupResponder("auto"), "", true, 1.0,
            tasks = listOf(task, other), lastReadMessageId = "c")
        val current = state.copy(bots = emptyList(), rooms = listOf(room), messages = state.messages +
            ("other" to listOf(line("fork", 1.0), line("second", 2.0))))
        val rows = current.threadDigests()
        assertEquals(2, rows.getValue("thread").count)
        assertEquals(1, rows.getValue("other").count)
        assertEquals(3, rows.unreadMessages())
        assertEquals("c", room.forTask("thread")?.lastReadMessageId)
        assertEquals("fork", room.forTask("other")?.lastReadMessageId)
        val absent = room.copy(tasks = listOf(task.copy(lastReadMessageId = null), other))
        assertEquals(3, current.copy(rooms = listOf(absent)).threadDigests().unreadMessages())
    }

    @Test fun collapsedBellIncludesSiblingsWithoutReplacingTheSelectedPreview() {
        val first = task.copy(unread = false)
        val second = task.copy(threadId = "other", unreadCount = 5)
        val room = Room("r", "room", "R", emptyList(), GroupResponder("auto"), "", true, 1.0)
        val chosen = bot.copy(tasks = listOf(first, second))
        val chat = Chat.BotChat(chosen)
        val snapshot = state.copy(bots = listOf(chosen), rooms = listOf(room))
        val rows = snapshot.threadDigests()
        assertEquals("e", rows[chat.threadId]?.text)
        assertEquals(5, rows.rosterUnread(chat, collapsed = true))
        assertEquals(0, rows.rosterUnread(chat, collapsed = false))
        assertNull(rows.unreadMessages(except = chat.threadId))
        assertEquals(5, rows.unreadMessages(except = room.threadId))
        val both = state.copy(bots = listOf(chosen.copy(tasks = listOf(task, second)))).threadDigests()
        assertEquals(10, both.rosterUnread(chat, collapsed = true))
        assertEquals(5, both.rosterUnread(chat, collapsed = false))
        val unknown = both + ("other" to ThreadDigest(unread = true))
        assertNull(unknown.rosterUnread(chat, collapsed = true))
    }

    @Test fun missingHiddenPrivateOrAmbiguousSnapshotsDoNotExposeMessages() {
        val decoded = CompanionJson.decodeFromString(BotTask.serializer(),
            """{"threadId":"thread","title":"P","createdAt":1,"private":true,"unread":true,"lastReadMessageId":"seen"}""")
        assertEquals(ThreadDigest(unread = true), row(decoded))
        assertEquals(ThreadDigest(unread = true), row(task.copy(shopReadOnly = true)))
        val hit = SearchHit("thread", "e", 8.0, Message.Role.BOT, Message.Kind.TEXT, "Reply",
            0, 5, botId = "chief", name = "Ken", onActivePath = true)
        assertTrue(state.allowsSearchPreview(hit))
        assertTrue(!state.allowsSearchPreview(hit.copy(messageId = "unknown", kind = Message.Kind.ACTIVITY)))
        assertTrue(!state.allowsSearchPreview(hit.copy(botId = "another")))
        for (restricted in listOf(decoded, task.copy(shopReadOnly = true), task.copy(routineRunId = "job"))) {
            val scoped = state.copy(bots = listOf(bot.copy(tasks = listOf(restricted))))
            assertTrue(!scoped.allowsSearchPreview(hit))
            assertTrue(!scoped.allowsSearchPreview(hit.copy(messageId = "not-in-loaded-page")))
        }
        assertTrue(state.copy(bots = listOf(bot.copy(hidden = true))).threadDigests().isEmpty())
        assertTrue(state.copy(bots = listOf(bot.copy(tasks = listOf(task.copy(routineRunId = "private"))))).threadDigests().isEmpty())
        for (snapshot in listOf(
            state.copy(activeLeafIds = mapOf("thread" to "missing")),
            state.copy(pendingEdits = mapOf("thread" to PendingEdit("e", "draft"))),
            state.copy(messages = emptyMap()),
            state.copy(bots = listOf(bot, bot.copy(id = "second"))),
        )) assertEquals(ThreadDigest(unread = true), snapshot.threadDigests()["thread"])
    }

    @Test fun searchRevealsOnlyTheSelectedStepInHiddenAndGroupedTranscripts() {
        val steps = (1..5).map { line("step$it", it.toDouble()).copy(kind = Message.Kind.ACTIVITY) }
        for (detail in ActivityDetail.entries) {
            val rows = transcriptRows(steps, detail, revealing = "step3")
            assertEquals(steps[2], rows.filterIsInstance<TranscriptRow.Single>().single { it.id == "step3" }.message)
            assertEquals(1, rows.count { it.containsMessage("step3") })
            if (detail == ActivityDetail.HIDDEN) assertEquals(1, rows.size)
            if (detail == ActivityDetail.REDUCED) assertEquals(3, rows.size)
        }
        assertTrue(transcriptRows(steps, ActivityDetail.HIDDEN).isEmpty())
    }

    @Test fun latestPreviewUsesOnlyTheReceiptTitleAndNeverAnOwnerAddress() {
        fun digest(message: Message) = state.copy(messages = mapOf("thread" to listOf(message)),
            activeLeafIds = mapOf("thread" to message.id)).threadDigests().getValue("thread")
        val source = """{"id":"last","role":"bot","kind":"text","at":8,"text":"/api/published-pages/private?omb_page_code=fixture"}"""
        val plain = CompanionJson.decodeFromString<Message>(source)
        for (row in listOf(plain, CompanionJson.decodeFromString<Message>(source.dropLast(1) + ""","publishedPage":null}"""),
            plain.copy(text = "x".repeat(530) + "/API/OWNER-PAGE-FILES/private"))) {
            assertEquals("", digest(row).text)
            assertEquals(8L, digest(row).at)
            assertEquals("", rosterPreview(listOf(row), ActivityDetail.REDUCED))
        }
        val titled = CompanionJson.decodeFromString<Message>(source.dropLast(1) +
            ""","publishedPage":{"title":"Report","state":"live","visibility":"owner"}}""")
        assertEquals("Report", digest(titled).text)
    }

    @Test fun clippedSearchMatchesKeepNavigationAndRequireCurrentPreviewEvidence() {
        val hit = SearchHit("thread", "older", 8.0, Message.Role.BOT, Message.Kind.TEXT, "invoice.pdf",
            0, 7, botId = "chief", name = "Ken", onActivePath = true)
        val safe = hit.copy(previewSafe = true)
        val withheld = hit.copy(previewSafe = false)
        assertTrue(state.allowsSearchTarget(hit))
        assertTrue(state.allowsSearchTarget(withheld))
        assertTrue(!state.allowsSearchPreview(hit))
        assertTrue(!state.allowsSearchPreview(withheld))
        assertTrue(state.allowsSearchPreview(safe))
        assertTrue(!state.allowsSearchPreview(safe.copy(snippet = "<ATTACHED-file />")))
        assertTrue(!state.allowsSearchPreview(safe.copy(snippet = "<file-ref />")))
        val restricted = state.copy(bots = listOf(bot.copy(tasks = listOf(task.copy(privateConversation = true)))))
        assertTrue(!restricted.allowsSearchPreview(safe))
        assertTrue(!restricted.allowsSearchTarget(safe))
        for (kind in listOf(Message.Kind.ACTIVITY, Message.Kind.APP)) {
            val target = withheld.copy(kind = kind)
            assertTrue(state.allowsSearchTarget(target))
            assertTrue(!restricted.allowsSearchTarget(target))
            assertTrue(!state.allowsSearchPreview(target))
            assertTrue(!state.allowsSearchPreview(target.copy(previewSafe = true)))
        }
        assertTrue(!state.allowsSearchTarget(hit.copy(messageId = "")))
        assertTrue(!state.allowsSearchTarget(hit.copy(kind = Message.Kind.UNKNOWN)))
        val row = line("older", 8.0)
        val cached = state.copy(messages = mapOf("thread" to listOf(row)))
        assertTrue(cached.allowsSearchPreview(hit))
        for (prefix in listOf("/api/published-pages/", "/api/owner-page-files/", "omb_page_code=")) {
            val source = row.copy(text = prefix + "directory/".repeat(12) + "invoice.pdf")
            assertEquals("", hit.copy(snippet = "invoice.pdf").displayedPublishedPageSnippet(source))
        }
        assertTrue(!cached.allowsSearchPreview(withheld))
        for (message in listOf(row.copy(text = "<file-ref />"), row.copy(automated = true))) {
            val current = cached.copy(messages = mapOf("thread" to listOf(message)))
            assertTrue(current.allowsSearchTarget(safe))
            assertTrue(!current.allowsSearchPreview(safe))
        }
    }

    @Test fun visibleTerminalRepliesWithFileTagsAreReadableButNeverPreviewed() {
        val answer = line("turn-answer", 100.0)
        val selected = task.copy(unreadThroughId = answer.id, unreadCount = 1)
        val active = bot.copy(tasks = listOf(selected))
        val chat = Chat.BotChat(active)
        val hit = SearchHit("thread", answer.id, answer.at, Message.Role.BOT, Message.Kind.TEXT, "Reply",
            0, 5, botId = "chief", name = "Ken", onActivePath = true)
        fun snapshot(message: Message) = CompanionState(bots = listOf(active),
            messages = mapOf("thread" to listOf(message)), activeLeafIds = mapOf("thread" to answer.id))
        for (tag in listOf("<file-ref id=\"fixture\"/>", "<attached-file path=\"fixture.pdf\" />")) {
            val reply = answer.copy(text = "Your report is ready.\n$tag")
            val visible = snapshot(reply)
            assertTrue(visible.hasReadBoundary(chat))
            assertEquals(ThreadDigest(unread = true, count = 1), visible.threadDigests()["thread"])
            assertTrue(!visible.allowsSearchPreview(hit))
            assertTrue(!visible.copy(activeLeafIds = mapOf("thread" to "other")).hasReadBoundary(chat))
            assertTrue(!visible.copy(pendingEdits = mapOf("thread" to PendingEdit(answer.id, "draft"))).hasReadBoundary(chat))
            for (invalid in listOf(reply.copy(role = Message.Role.USER), reply.copy(automated = true),
                reply.copy(turnId = "turn", turnTerminal = false), reply.copy(aside = true), reply.copy(relayed = true))) {
                assertTrue(!snapshot(invalid).hasReadBoundary(chat))
            }
        }
    }

    @Test fun accountSoundsRequireFreshIncomingReplyOnTheSameKnownThread() {
        val watch = MobileReplyWatch(started = 5_090)
        val reply = line("turn-answer", 5_100.0)
        val next = task.copy(unreadCount = 1, unreadThroughId = reply.id)
        fun snapshot(selected: BotTask = next, message: Message = reply) = CompanionState(
            bots = listOf(bot.copy(tasks = listOf(selected))),
            messages = mapOf("thread" to listOf(message)))
        assertNull(watch.changed(CompanionState(), snapshot()))
        assertNull(watch.changed(state, snapshot(message = reply.copy(at = 89.0))))
        assertNull(watch.changed(state, snapshot(message = reply.copy(role = Message.Role.USER))))
        assertNull(watch.changed(state, snapshot(message = reply.copy(automated = true))))
        for (selected in listOf(next.copy(heldUnread = ""), next.copy(unread = false), next.copy(privateConversation = true),
            next.copy(routineRunId = "private"), next.copy(shopReadOnly = true), next.copy(unreadCount = null))) {
            assertNull(watch.changed(state, snapshot(selected)))
        }
        assertNull(watch.changed(snapshot(), snapshot()))
        assertEquals(5_100L, watch.changed(state, snapshot()))
        assertNull(watch.changed(state, snapshot()))
        assertNull(MobileReplyWatch(10_110).changed(state, snapshot()))
    }

    @Test fun liveReplyClockSkewIsBoundedAndNeverReplaysTheSameAnswer() {
        for (at in listOf(4_999L, 5_000L, 8_000L, 12_000L, 15_000L, 15_001L)) {
            val reply = line("new-answer", at.toDouble())
            val next = task.copy(unreadCount = 1, unreadThroughId = reply.id, unreadThroughAt = at)
            for (loaded in listOf(false, true)) {
                val selected = if (loaded) task.threadId else "other"
                fun snapshot(row: BotTask, rows: List<Message>) = CompanionState(
                    bots = listOf(bot.copy(threadId = selected, tasks = listOf(row))),
                    messages = mapOf(selected to rows),
                )
                val before = snapshot(task, emptyList())
                val after = snapshot(next, if (loaded) listOf(reply) else emptyList())
                val watch = MobileReplyWatch(started = 10_000)
                val expected = at.takeIf { it in 5_000L..15_000L }
                assertEquals(expected, watch.changed(before, after, now = 10_000))
                assertNull(watch.changed(after, after, now = 11_000))
                if (expected != null) assertNull(watch.changed(before, after, now = 11_001))
            }
        }
        val signal = MobileReplySignal(at = 8_000, epoch = 1, greeting = 1)
        assertTrue(signal.arrivedSince(10_000))
        assertTrue(!signal.arrivedSince(13_001))
    }

    @Test fun aNewReplyOnAnUnloadedSiblingCanSoundOnceWithoutAcknowledgingIt() {
        val watch = MobileReplyWatch(started = 90)
        val other = BotTask("other", "Selected", 1.0, unread = false)
        val pending = task.copy(unread = false, busy = true)
        val reply = CompanionJson.decodeFromString(BotTask.serializer(),
            """{"threadId":"thread","title":"Reply","createdAt":1,"unread":true,"unreadCount":1,
                "unreadThroughId":"turn-answer","unreadThroughAt":100}""")
        fun snapshot(row: BotTask) = CompanionState(bots = listOf(
            bot.copy(threadId = other.threadId, tasks = listOf(other, row))),
            messages = mapOf("other" to emptyList()), hasMore = mapOf("other" to false))
        val before = snapshot(pending)
        val after = snapshot(reply)
        val sibling = Chat.BotChat(checkNotNull(after.bots.single().forTask(reply.threadId)))
        assertTrue(!after.hasReadBoundary(sibling))
        assertNull(watch.changed(CompanionState(), after, now = 101))
        for (invalid in listOf(reply.copy(unreadThroughAt = null), reply.copy(unreadThroughAt = 0),
            reply.copy(unreadThroughAt = 5_102), reply.copy(unreadThroughId = "not-a-reply"),
            reply.copy(heldUnread = ""), reply.copy(unreadCount = 0), reply.copy(privateConversation = true),
            reply.copy(routineRunId = "job"), reply.copy(shopReadOnly = true), reply.copy(archivedAt = 0.0),
            reply.copy(snoozedUntil = 0.0), reply.copy(snoozedUntil = 101.0))) {
            assertNull(watch.changed(before, snapshot(invalid), now = 101))
        }
        assertNull(watch.changed(before, after.copy(messages = mapOf("thread" to emptyList())), now = 101))
        assertNull(watch.changed(before, after.copy(pendingEdits = mapOf("thread" to PendingEdit("e", "draft"))), now = 101))
        assertNull(watch.changed(snapshot(pending.copy(archivedAt = 1.0)), after, now = 101))
        assertEquals(100L, watch.changed(before, after, now = 101))
        assertNull(watch.changed(before, after, now = 101))
        assertNull(watch.changed(after, snapshot(reply.copy(unread = false)), now = 101))
    }

    @Test fun newActivityWakesTheThreadOnceAndTheNextReplyStillSounds() {
        val watch = MobileReplyWatch(started = 90)
        val asleep = task.copy(snoozedUntil = 0.0, unread = false)
        fun snapshot(row: BotTask, vararg arrivals: Message) =
            CompanionState(bots = listOf(bot.copy(tasks = listOf(row))), messages = mapOf("thread" to arrivals.toList()))
        val first = line("one-answer", 100.0)
        val second = line("two-answer", 110.0)
        val awake = task.copy(unreadCount = 1, unreadThroughId = first.id, unreadThroughAt = 100)
        val next = awake.copy(unreadCount = 2, unreadThroughId = second.id, unreadThroughAt = 110)
        val firstPage = snapshot(awake, first)
        assertNull(watch.changed(snapshot(asleep), snapshot(awake.copy(snoozedUntil = 0.0), first), now = 101))
        assertEquals(100L, watch.changed(snapshot(asleep), firstPage, now = 101))
        assertNull(watch.changed(firstPage, firstPage, now = 103))
        assertEquals(110L, watch.changed(firstPage, snapshot(next, first, second), now = 111))
    }

    @Test fun selectedRepliesRespectArchiveAndSnoozeAtTheTimeOfArrival() {
        val reply = line("turn-answer", 100.0)
        val current = task.copy(unreadCount = 1, unreadThroughId = reply.id)
        fun sound(row: BotTask, now: Long = 105) = MobileReplyWatch(started = 90).changed(state,
            CompanionState(bots = listOf(bot.copy(tasks = listOf(row))), messages = mapOf("thread" to listOf(reply))),
            now = now)
        assertEquals(100L, sound(current.copy(unreadThroughAt = 100, snoozedUntil = 98.0), now = 95))
        assertEquals(100L, sound(current.copy(unreadThroughAt = 100), now = 100))
        assertNull(sound(current.copy(archivedAt = 0.0)))
        assertNull(sound(current.copy(snoozedUntil = 0.0)))
        assertNull(sound(current.copy(snoozedUntil = 104.0)))
        assertNull(sound(current.copy(unreadThroughAt = 99)))
        assertEquals(100L, sound(current.copy(snoozedUntil = 99.0)))
    }

    @Test fun serverCountPrecedesCursorEvenWhenHistoryIsNotLoaded() {
        val decoded = CompanionJson.decodeFromString(BotTask.serializer(),
            """{"threadId":"thread","title":"T","createdAt":1,"unread":true,"unreadCount":12,"lastReadMessageId":"seen"}""")
        assertEquals(12, row(decoded).count)
        assertEquals(5, row(decoded.copy(unreadCount = 0)).count)
        assertNull(row(decoded.copy(heldUnread = "e")).count)
        assertNull(row(decoded.copy(unread = false)).count)
        val noPage = state.copy(bots = listOf(bot.copy(tasks = listOf(decoded))), messages = emptyMap())
        assertEquals(12, noPage.threadDigests().unreadMessages())
    }

    @Test fun onlyVisibleConversationTextIsPreviewedAndEachThreadKeepsItsOwnReadState() {
        val other = BotTask("second", "Older", 1.0, unread = false, busy = true)
        val rows = listOf(line("correct", 1.0), line("image", 2.0).copy(text = "<attached-file path='private' />"),
            line("unknown", 3.0).copy(role = Message.Role.UNKNOWN), line("invalid", Double.NaN),
            line("running", 4.0).copy(turnId = "turn", turnTerminal = false),
            line("empty", 5.0).copy(text = "  "), line("metadata", 6.0).copy(kind = Message.Kind.UNKNOWN))
        val snapshot = state.copy(bots = listOf(bot.copy(tasks = listOf(task, other))),
            messages = state.messages + ("second" to rows))
        assertEquals(ThreadDigest("correct", 1), snapshot.threadDigests()["second"])
        assertEquals(5, snapshot.threadDigests()["thread"]?.count)
    }

    @Test fun privateRoutingMetadataAndAutomatedMessagesAreNotPreviews() {
        val routed = CompanionJson.decodeFromString(Message.serializer(),
            """{"id":"hidden","role":"user","kind":"text","text":"private","at":3,"peerAsk":{"name":"hidden"},"relay":{"email":"not-shown"},"inbox":{"from":"hidden"}}""")
        assertEquals(RoutedLine, routed.inbox)
        assertTrue(!routed.toString().contains("not-shown"))
        val messages = listOf(line("visible", 1.0), line("auto", 2.0).copy(automated = true), routed)
        val clean = state.copy(messages = mapOf("thread" to messages), activeLeafIds = emptyMap())
        assertEquals("visible", clean.threadDigests()["thread"]?.text)
        assertNull(state.copy(activeLeafIds = emptyMap()).threadDigests()["thread"]?.at)
    }
}
