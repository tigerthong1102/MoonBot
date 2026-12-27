// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.core

import kotlinx.serialization.decodeFromString
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ThreadNavigationTest {
    @Test
    fun folderMovePolicyUsesCurrentSameBotVisibleThreadOnly() {
        val regular = task("t1")
        val main = task("main")
        val routine = task("routine").copy(routineRunId = "r1")
        val host = bot.copy(tasks = listOf(regular, main, routine), projects = listOf(BotProject("folder", "Reports")),
            mainThreadId = "main")
        assertEquals(true, ThreadFolderMovePolicy.accepts(host, regular, "folder"))
        assertEquals(false, ThreadFolderMovePolicy.accepts(host, regular, null))
        assertEquals(false, ThreadFolderMovePolicy.accepts(host, regular, "foreign"))
        assertEquals(false, ThreadFolderMovePolicy.canOffer(host, main))
        assertEquals(false, ThreadFolderMovePolicy.canOffer(host, routine))
        assertEquals(false, ThreadFolderMovePolicy.canOffer(host, task("missing")))
        val moved = regular.copy(projectId = "folder")
        val updated = host.copy(tasks = listOf(moved, main, routine))
        assertTrue(ThreadFolderMovePolicy.confirms(host, "t1", null))
        assertFalse(ThreadFolderMovePolicy.confirms(host, "t1", "folder"))
        assertTrue(ThreadFolderMovePolicy.confirms(updated, "t1", "folder"))
        assertFalse(ThreadFolderMovePolicy.confirms(updated, "t1", null))
        for (id in listOf("missing", "main", "routine")) assertFalse(ThreadFolderMovePolicy.confirms(host, id, null))
        assertFalse(ThreadFolderMovePolicy.confirms(host.copy(tasks = listOf(regular, regular)), "t1", null))
        assertEquals(false, ThreadFolderMovePolicy.accepts(updated, regular, "folder"))
        assertEquals(true, ThreadFolderMovePolicy.accepts(updated, moved, null))
        val scope = ThreadFolderMoveScope("paired", 1L, 1L)
        assertEquals(true, scope.authorizes(scope))
        assertEquals(false, scope.authorizes(ThreadFolderMoveScope("other", 1L, 1L)))
        assertEquals(false, scope.authorizes(ThreadFolderMoveScope("paired", 2L, 1L)))
        assertEquals(false, scope.authorizes(ThreadFolderMoveScope("paired", 1L, 2L)))
        val unpaired = ThreadFolderMoveScope(null, 1L, 1L)
        assertEquals(false, unpaired.authorizes(unpaired))
        assertEquals(false, ThreadFolderMovePolicy.canOffer(updated.copy(mainThreadId = null), moved))
    }

    @Test
    fun statusUsesTheViewedTaskWhenAnotherDeviceChangesTheRoomThread() {
        val first = BotTask(threadId = "a", title = "Orders", createdAt = 1.0,
            kenBrief = KenBrief(1.0, "Packed", "", "Dispatch"))
        val second = first.copy(threadId = "b", kenBrief = KenBrief(2.0, "Paused", "Deposit", "Call"))
        val room = Room("work", "b", "ABC", emptyList(), GroupResponder("all"), "", true, 1.0,
            tasks = listOf(second, first))
        val selected = requireNotNull(room.forTask("a"))
        assertEquals(first.kenBrief, selected.tasks?.first { it.threadId == selected.threadId }?.kenBrief)
        assertNull(room.copy(tasks = listOf(second)).forTask("a"))
    }

    private val bot = Bot(
        "scout", "current", "Scout", "Researcher", "", true, "blue", false,
        ModelSelection("default", "default"), 1.0,
    )
    private fun task(id: String, title: String = id, folder: String? = null) =
        BotTask(id, title, 1.0, projectId = folder)
    private val closer = ThreadCloser("helper", "Helper", 4.0)

    @Test
    fun loadingWorkShowsSelectedAndBackgroundWorkWithoutHiddenOrRoutineThreads() {
        val visible = bot.copy(tasks = listOf(task("current"), task("idle"), task("queued").copy(activity = "queued"),
            task("working").copy(busy = true), task("private").copy(busy = true, routineRunId = "run")))
        val fleet = Fleet(listOf(visible, bot.copy(hidden = true, name = "Hidden")), emptyList())
        assertEquals(listOf("Scout · current", "Scout · queued", "Scout · working"), fleet.loadingWork())
    }

    @Test
    fun savedFolderAndThreadOrderSurviveDuplicatesEmptyAndMissingFolders() {
        val folders = listOf(
            BotProject("second", "Second", "📚"), BotProject("first", "First"),
            BotProject("second", "Duplicate"), BotProject("empty", "Empty"),
        )
        val groups = bot.copy(
            projects = folders,
            tasks = listOf(task("first-thread", folder = "first"), task("s2", folder = "second"),
                task("missing", folder = "gone"), task("unfiled"), task("s1", folder = "second")),
        ).threadGroups()

        assertEquals(listOf("project:second", "project:first", "unfiled"), groups.map { it.id })
        assertEquals(listOf("s2", "s1"), groups[0].tasks.map { it.threadId })
        assertEquals("📚", groups[0].project?.emoji)
        assertEquals(listOf("missing", "unfiled"), groups[2].tasks.map { it.threadId })
    }

    @Test
    fun searchMatchesFolderNamesOrTrimmedThreadTitlesAndIncludesClosedThreads() {
        val grouped = bot.copy(
            projects = listOf(BotProject("research", "Research")),
            tasks = listOf(task("a", " Reading ", "research"),
                task("b", "Finished", "research").copy(closedBy = closer), task("blank", "  \n")),
        )
        assertEquals(listOf("a", "b"), grouped.threadGroups("  RESEARCH ").single().tasks.map { it.threadId })
        assertEquals(listOf("a"), grouped.threadGroups("reading").single().tasks.map { it.threadId })
        assertEquals(listOf("b"), grouped.threadGroups("finished").single().tasks.map { it.threadId })
        assertEquals("Untitled thread", grouped.threadGroups("untitled").single().tasks.single().displayTitle)
        assertTrue(grouped.threadGroups("nothing").isEmpty())
    }

    @Test
    fun localizedFallbackMatchesOnlyBlankTitlesAndPreservesNamedThreads() {
        val label = "Luồng chưa đặt tên"
        val blank = task("current", " \n")
        val named = task("named", " Untitled thread ")
        val grouped = bot.copy(tasks = listOf(blank, named))
        assertEquals(listOf(blank), grouped.threadGroups("CHƯA ĐẶT", untitled = label).single().tasks)
        assertEquals(listOf(named), grouped.threadGroups("untitled", untitled = label).single().tasks)
        assertEquals(label, Chat.BotChat(grouped).threadTitle(label, "Trò chuyện"))
        assertEquals(label, Chat.BotChat(bot).threadTitle(label, "Trò chuyện"))
        assertEquals("Untitled thread", Chat.BotChat(grouped.copy(threadId = "named")).threadTitle(label, "Trò chuyện"))
        val room = Room("room", "current", "Room", emptyList(), GroupResponder("all"), "", false, 0.0)
        assertEquals("Trò chuyện", Chat.RoomChat(room).threadTitle(label, "Trò chuyện"))
        assertEquals(label, Chat.RoomChat(room.copy(tasks = listOf(blank))).threadTitle(label, "Trò chuyện"))
    }

    @Test
    fun closedThreadsRemainAccessibleWhenCurrentUnreadRunningWaitingOrManaging() {
        val closed = listOf("quiet", "current", "unread", "busy", "waiting", "queued").map {
            task(it).copy(closedBy = closer, unread = it == "unread", busy = it == "busy",
                activity = when (it) { "waiting" -> "waiting-on-you"; "queued" -> "queued"; else -> "idle" })
        }
        val grouped = bot.copy(tasks = closed + task("run").copy(routineRunId = "internal"))
        val listed = grouped.threadGroups().single().tasks
        assertEquals(listOf("current", "unread", "busy", "waiting", "queued"), listed.map { it.threadId })
        assertEquals(listOf("waiting", "busy", "queued", "unread", "current"),
            orderedThreads(listed, grouped.threadId).map { it.threadId })
        assertEquals(listOf("quiet", "current", "unread", "busy", "waiting", "queued"),
            grouped.threadGroups(includingClosed = true).single().tasks.map { it.threadId })
        assertTrue(grouped.threadGroups("run").isEmpty())
        assertEquals("run", grouped.forTask("run")?.threadId)
    }

    @Test
    fun snoozedThreadsFoldAwayUntilTheirClockRunsOutOrTheyNeedThePerson() {
        val snoozed = listOf("asleep", "timed", "expired", "unread", "working").map {
            task(it).copy(
                snoozedUntil = when (it) { "timed" -> 900.0; "expired" -> 100.0; else -> 0.0 },
                unread = it == "unread",
                activity = if (it == "working") "working" else "idle",
            )
        }
        val grouped = bot.copy(tasks = snoozed + task("current").copy(snoozedUntil = 0.0))
        assertEquals(listOf("expired", "unread", "working", "current"),
            grouped.threadGroups(now = 500L).single().tasks.map { it.threadId })
        assertEquals(6, grouped.threadGroups(includingClosed = true, now = 500L).single().tasks.size)
        val pinned = grouped.copy(tasks = grouped.tasks!!.map {
            when (it.threadId) {
                "asleep" -> it.copy(pinned = true)
                "unread" -> it.copy(updatedAt = 100.0)
                else -> it
            }
        })
        assertEquals(listOf("asleep", "unread", "expired", "working", "current"),
            pinned.threadGroups(now = 500L).single().tasks.map { it.threadId })
    }

    @Test
    fun theNextWakeTickIgnoresSentinelsAndExpiredSnoozes() {
        val tasks = listOf(
            task("asleep").copy(snoozedUntil = 0.0),
            task("past").copy(snoozedUntil = 100.0),
            task("soon").copy(snoozedUntil = 900.0),
            task("later").copy(snoozedUntil = 1200.0),
        )
        assertEquals(900L, nextSnoozeExpiry(tasks, now = 500L))
        assertNull(nextSnoozeExpiry(listOf(tasks[0], tasks[1]), now = 500L))
    }

    @Test
    fun waitingOnATeammateIsAWaitNotWorkAndKeepsTheThreadVisible() {
        val wait = task("dispatch").copy(busy = false, activity = "idle", waitingOnTeammate = true)
        assertTrue(wait.isWaitingOnTeammate)
        assertFalse(wait.isWorking)
        assertTrue(wait.demandsAttention())

        val painted = wait.copy(busy = true, activity = "working")
        assertTrue(painted.isWorking)
        assertTrue(painted.isWaitingOnTeammate)

        assertTrue(wait.copy(activity = "running", busy = false, waitingOnTeammate = null).demandsAttention())
        assertTrue(wait.copy(activity = "waiting", busy = false, waitingOnTeammate = null).demandsAttention())

        val decoded = CompanionJson.decodeFromString<BotTask>(
            """{"threadId":"dispatch","title":"Dispatch","createdAt":0,"waitingOnTeammate":true}"""
        )
        assertTrue(decoded.waitingOnTeammate == true)
        val legacy = bot.copy(busy = false, activity = "idle", waitingOnTeammate = true)
        val thread = legacy.threadGroups().single().tasks.single()
        assertEquals("current", thread.threadId)
        assertTrue(thread.isWaitingOnTeammate)
    }

    @Test
    fun pinsLeadAndNewerUpdatesRiseAboveOlderWaitingThreads() {
        val threads = listOf(
            task("stale").copy(updatedAt = 10.0, activity = "waiting-on-you"),
            task("pinned-old").copy(pinned = true, updatedAt = 5.0),
            task("fresh").copy(updatedAt = 30.0),
            task("pinned-new").copy(pinned = true, updatedAt = 20.0),
        )
        assertEquals(
            listOf("pinned-new", "pinned-old", "fresh", "stale"),
            bot.copy(tasks = threads).threadGroups().single().tasks.map { it.threadId },
        )
    }

    @Test
    fun listKeepsStoredOrderWhileAttentionHelperStillRanks() {
        val threads = listOf(
            task("old-1"), task("unread").copy(unread = true), task("old-2"),
            task("queued").copy(activity = "queued"), task("working").copy(busy = true),
            task("waiting").copy(activity = "waiting-on-you"), task("idle"),
        )
        val grouped = bot.copy(tasks = threads)

        assertEquals(
            listOf("old-1", "unread", "old-2", "queued", "working", "waiting", "idle"),
            grouped.threadGroups().single().tasks.map { it.threadId },
        )
        assertEquals(
            listOf("waiting", "working", "queued", "unread", "old-1", "old-2", "idle"),
            orderedThreads(threads, grouped.threadId).map { it.threadId },
        )
    }

    @Test
    fun equalStampsKeepStoredOrderAndSearchKeepsThatOrder() {
        val threads = listOf(
            task("idle-b"), task("busy").copy(busy = true), task("idle-a"),
            task("current"), task("in-folder", folder = "plans"),
        )
        val grouped = bot.copy(
            projects = listOf(BotProject("plans", "Plans")),
            tasks = threads,
        )

        assertEquals(
            listOf("idle-b", "busy", "idle-a", "current"),
            grouped.threadGroups().single { it.id == "unfiled" }.tasks.map { it.threadId },
        )
        assertEquals(
            listOf("idle-b", "idle-a"),
            grouped.threadGroups("idle").single().tasks.map { it.threadId },
        )
    }

    @Test
    fun archivedThreadsFoldAwayUnlessTheyDemandAttentionOrAreCurrent() {
        val archived = listOf("quiet", "current", "unread", "busy", "waiting", "open").map {
            task(it).copy(
                archivedAt = if (it == "open") null else 0.0,
                unread = it == "unread", busy = it == "busy",
                activity = if (it == "waiting") "waiting-on-you" else "idle",
            )
        }
        val grouped = bot.copy(tasks = archived)
        assertEquals(listOf("current", "unread", "busy", "waiting", "open"),
            grouped.threadGroups().single().tasks.map { it.threadId })
        assertEquals(6, grouped.threadGroups(includingClosed = true).single().tasks.size)
        assertEquals(listOf("quiet"), grouped.threadGroups("quiet").single().tasks.map { it.threadId })
    }

    @Test
    fun aHeldSendKeepsAClosedRowInTheList() {
        val closed = task("held").copy(closedBy = closer)
        val grouped = bot.copy(tasks = listOf(closed, task("open")))
        assertEquals(listOf("open"), grouped.threadGroups().single().tasks.map { it.threadId })
        assertEquals(
            listOf("held", "open"),
            grouped.threadGroups(queuedThreadIds = setOf("held")).single().tasks.map { it.threadId },
        )
        assertTrue(task("dead").copy(activity = "queued").demandsAttention())
        assertTrue(task("held").demandsAttention(queued = true))
    }

    @Test
    fun missingTaskMetadataHasALegacyConversationButAnExplicitEmptyListDoesNot() {
        val legacy = bot.copy(unread = true, busy = true)
        val thread = legacy.threadGroups().single().tasks.single()
        assertEquals("current", thread.threadId)
        assertEquals("Untitled thread", thread.displayTitle)
        assertTrue(thread.demandsAttention())
        assertTrue(bot.copy(tasks = emptyList()).threadGroups().isEmpty())
        assertTrue(bot.copy(tasks = listOf(task("run").copy(routineRunId = "internal"))).threadGroups().isEmpty())
    }

    @Test
    fun projectsDecodeWithoutChangingOlderPayloads() {
        val projects = CompanionJson.decodeFromString<BotProject>("""{"id":"p","name":"Plans"}""")
        assertNull(projects.emoji)
        assertEquals("p", projects.id)
        assertNull(bot.projects)
    }

    @Test
    fun summariesKeepSiblingIdentityRuntimeUnreadAndBranchPreviewsSeparate() {
        val left = task("a", "Alpha").copy(unread = true, busy = true, activity = "waiting-on-you")
        val right = task("b", "Beta").copy(unread = false, busy = false, activity = "idle")
        val root = Message("root", Message.Role.USER, Message.Kind.TEXT, 1.0, text = "Question")
        val chosen = Message("chosen", Message.Role.BOT, Message.Kind.TEXT, 2.0, text = "Chosen", parentId = "root")
        val alternate = chosen.copy(id = "alternate", at = 3.0, text = "Other branch")
        val state = CompanionState(
            bots = listOf(bot.copy(threadId = "b", tasks = listOf(left, right), unread = true, busy = true)),
            messages = mapOf("a" to listOf(root, chosen, alternate), "b" to emptyList()),
            activeLeafIds = mapOf("a" to "chosen"),
        )
        val a = requireNotNull(state.chatSummary(ChatTarget.Bot("scout", "a")))
        val b = requireNotNull(state.chatSummary(ChatTarget.Bot("scout", "b")))
        assertNotEquals(a.conversationId, b.conversationId)
        assertEquals("bot:scout:a", a.conversationId)
        assertEquals("Alpha", a.chat.threadTitle)
        assertTrue(a.chat.busy)
        assertTrue(a.chat.unread)
        assertFalse(b.chat.busy)
        assertFalse(b.chat.unread)
        assertEquals("Chosen", a.preview)
        assertEquals(2.0, a.lastActivity)
        assertEquals("chosen", state.botForThread("a")?.activeLeafId)
        assertEquals("b", state.bot("scout")?.threadId)
    }

    @Test
    fun unreadBadgeCountsVisibleConversationsWithLegacyAggregateFallback() {
        val modern = bot.copy(unread = true, tasks = listOf(task("a").copy(unread = true),
            task("b").copy(unread = true), task("run").copy(unread = true, routineRunId = "internal")))
        assertEquals(2, CompanionState(bots = listOf(modern)).unreadCount)
        assertEquals(0, CompanionState(bots = listOf(modern.copy(hidden = true))).unreadCount)
        assertEquals(1, CompanionState(bots = listOf(bot.copy(unread = true))).unreadCount)
        assertEquals(1, CompanionState(bots = listOf(bot.copy(unread = true, tasks = listOf(task("a"))))).unreadCount)
        assertEquals(0, CompanionState(bots = listOf(bot.copy(unread = true, tasks = emptyList()))).unreadCount)
    }
}
