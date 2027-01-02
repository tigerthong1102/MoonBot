package com.openmausbot.companion.ui

import android.content.Context
import androidx.activity.ComponentActivity
import androidx.lifecycle.ViewModelProvider
import androidx.test.core.app.ActivityScenario
import com.openmausbot.companion.core.PendingMessageAttachment
import androidx.compose.ui.graphics.vector.PathParser
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.BotTask
import com.openmausbot.companion.core.Chat
import com.openmausbot.companion.core.CompanionJson
import com.openmausbot.companion.core.CompanionState
import com.openmausbot.companion.core.BusinessRegistration
import com.openmausbot.companion.core.CompanyIndex
import com.openmausbot.companion.core.CompanyProfileInput
import com.openmausbot.companion.core.CompanyRegistration
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.Fleet
import com.openmausbot.companion.core.GroupResponder
import com.openmausbot.companion.core.Message
import com.openmausbot.companion.core.ModelSelection
import com.openmausbot.companion.core.PhoneProvider
import com.openmausbot.companion.core.Room
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.storage.ThreadShortcuts
import com.openmausbot.companion.storage.hasLegacyChiefTitle
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class MobileHomeTest {
    @Test fun companyEntryRequiresVerifiedLiveMobileAccountOutsidePlanOnly() {
        assertTrue(companyEntryAllowed(true, false, Session.Status.Live, "verified"))
        assertFalse(companyEntryAllowed(false, false, Session.Status.Live, "verified"))
        assertFalse(companyEntryAllowed(true, true, Session.Status.Live, "verified"))
        assertFalse(companyEntryAllowed(true, false, Session.Status.Unauthorized, "verified"))
        assertFalse(companyEntryAllowed(true, false, Session.Status.Offline("offline"), "verified"))
        assertFalse(companyEntryAllowed(true, false, Session.Status.Live, null))
        assertFalse(companyEntryAllowed(true, false, Session.Status.Live, " "))
    }

    @Test fun companyEntryLabelsStayDistinctWhenAnActualNameLooksNumbered() {
        val entries = listOf(CompanyIndex.Entry("id-z", "Studio"), CompanyIndex.Entry("id-a", "Studio"),
            CompanyIndex.Entry("id-b", "#1 · Studio"), CompanyIndex.Entry("id-c", "#1 · Studio · #2"))
        val labels = NewGroupRules.companyLabels(entries)
        assertEquals(entries.size, labels.values.toSet().size)
        assertEquals(labels, NewGroupRules.companyLabels(entries.reversed()))
        assertTrue(labels.values.none { "id-" in it })
    }

    @Test fun companyEntryRetainsPrivateDraftsOnlyInMemoryForTheSameVerifiedAccountAfterRecreation() {
        val session = WiringScene().session
        val index = CompanyIndex(8, listOf(CompanyIndex.Entry("id", "Studio")), false)
        val profile = CompanyProfileInput(name = "Draft studio")
        val legal = CompanyRegistration("id", 3, BusinessRegistration("Private legal name"))
        ActivityScenario.launch(ComponentActivity::class.java).use { activity ->
            activity.onActivity {
                val model = ViewModelProvider(it)[CompanyDraftModel::class.java]
                val draft = model.forConnection(session, "account", 1)
                draft.authorize("owner", index)
                draft.input = profile
                draft.registrations["id"] = legal
                draft.beginCreate(profile, index)
            }
            activity.recreate()
            activity.onActivity {
                val model = ViewModelProvider(it)[CompanyDraftModel::class.java]
                val draft = model.forConnection(session, "account", 1)
                draft.authorize("owner", index)
                assertEquals(profile, draft.input)
                assertEquals(legal, draft.registrations["id"])
                assertTrue(draft.uncertain)
                draft.authorize("owner", index.copy(companies = emptyList()))
                assertTrue(draft.registrations.isEmpty())
                assertEquals(profile, draft.input)
                draft.authorize("other", index)
                assertFalse(draft.edited)
                assertFalse(draft.uncertain)
                draft.registrations["id"] = legal
                draft.authorize("other", index.copy(reviewOnly = true))
                assertFalse(draft.edited)
                draft.input = profile
                assertFalse(model.forConnection(session, "account", 2).edited)
                assertFalse(draft.edited)
                model.clear()
                assertFalse(model.edited)
            }
        }
    }

    @Test fun cancelledProviderVerificationCannotPersistAndCancelledCommitStillBindsOnce() = runBlocking {
        val events = mutableListOf<String>()
        launch {
            cancel()
            commitVerifiedPhoneProvider({ events += "unexpected commit" }) { events += "unexpected bind" }
        }.join()
        assertTrue(events.isEmpty())

        val persisted = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val save = launch {
            commitVerifiedPhoneProvider({
                events += "persisted"
                persisted.complete(Unit)
                release.await()
            }) { events += "bound" }
        }
        persisted.await()
        save.cancel()
        release.complete(Unit)
        save.join()
        assertTrue(save.isCancelled)
        assertEquals(listOf("persisted", "bound"), events)
        val failure = runCatching {
            commitVerifiedPhoneProvider({ error("failed commit") }) { events += "unexpected bind" }
        }
        assertTrue(failure.isFailure)
        assertEquals(listOf("persisted", "bound"), events)
    }

    @Test fun welcomeResumesOnlyTheMatchingGuestProviderAndSettingsStillOpensSetup() {
        val saved = PhoneProvider.OPENAI
        assertFalse(shouldEditPhoneProvider(account = null, requested = saved, saved = saved))
        assertTrue(shouldEditPhoneProvider(account = null, requested = PhoneProvider.CLAUDE, saved = saved))
        assertTrue(shouldEditPhoneProvider(account = null, requested = saved, saved = null))
        assertTrue(shouldEditPhoneProvider(account = "account", requested = saved, saved = saved))
        assertFalse(shouldEditPhoneProvider(account = "account", requested = null, saved = saved))
        assertFalse(shouldEditPhoneProvider(account = null, requested = null, saved = saved))
    }

    @Test fun inboxVoiceOnlyAcceptsTheVisibleTrustedPageAndMicrophoneAlone() {
        val valid = "https://inbox.example.invalid"
        val other = "https://other.example.invalid"
        val origin = checkNotNull(personalInboxOrigin(valid))
        val microphone = android.webkit.PermissionRequest.RESOURCE_AUDIO_CAPTURE
        fun allowed(document: String?, requester: String, vararg resources: String, visible: Boolean = true) =
            canRequestInboxMicrophone(origin, document, android.net.Uri.parse(requester), resources, visible)
        assertTrue(allowed("$valid/path", valid, microphone))
        assertFalse(allowed(valid, valid, microphone, visible = false))
        assertFalse(allowed(null, valid, microphone))
        assertFalse(allowed(other, valid, microphone))
        assertFalse(allowed(valid, other, microphone))
        assertFalse(allowed(valid, "$valid:3000", microphone))
        assertFalse(allowed(valid, valid, microphone, android.webkit.PermissionRequest.RESOURCE_VIDEO_CAPTURE))
        assertFalse(allowed(valid, valid))
    }
    private val chief = Bot("bot", "thread", "My chief", "CEO", "", false, "", false,
        ModelSelection("startupbot-text", "fixture"), 0.0, chiefOfStaff = true)

    private fun chiefChat(title: String, mode: String? = null, thread: String = chief.id) =
        Chat.BotChat(chief.copy(threadId = thread, name = "Ken", tasks = listOf(BotTask(thread, title, 1.0, titleMode = mode))))

    @Test fun mobileHeaderShowsKenOnceForTheAutomaticRootOnly() {
        val root = chiefChat("Ken")
        assertEquals("", root.namePillSubtitle(root.threadTitle, mobile = true))
        assertEquals("Ken", root.namePillSubtitle(root.threadTitle, mobile = false))
        val child = chiefChat("Ken", thread = "child")
        assertEquals("Ken", child.namePillSubtitle(child.threadTitle, mobile = true))
        val room = Chat.RoomChat(Room("room", "room", "Ken", listOf(chief.id), GroupResponder("member", chief.id),
            "", false, 1.0, tasks = listOf(BotTask("room", "Ken", 1.0))))
        assertEquals("Ken", room.namePillSubtitle(room.threadTitle, mobile = true))
    }

    @Test fun mobileHeaderStillHidesTheLegacyChiefRootTitle() {
        val root = chiefChat("StartupBot")
        assertEquals("", root.namePillSubtitle(root.threadTitle, mobile = true))
        assertEquals("StartupBot", root.namePillSubtitle(root.threadTitle, mobile = false))
    }

    @Test fun mobileHeaderKeepsManuallyChosenChiefTitles() {
        for (title in listOf("StartupBot", "Ken", "Project")) {
            val renamed = chiefChat(title, mode = "manual")
            assertEquals(title, renamed.namePillSubtitle(renamed.threadTitle, mobile = true))
        }
    }

    @Test fun recentChatsKeepTheChiefUntilItsRootPageIsKnownToBeEmpty() {
        val prefs = RuntimeEnvironment.getApplication().getSharedPreferences("chief-test", Context.MODE_PRIVATE)
        val paired = Connection(id = "chief-test", name = "Demo", host = "127.0.0.1", port = 443)
        val store = ThreadShortcuts(prefs, paired.copy(serverEnvironmentId = "startupbot-mobile:fixture"))
        val task = BotTask(chief.id, "StartupBot", 1.0, unread = true)
        val root = chief.copy(threadId = chief.id, name = "Ken", unread = true, tasks = listOf(task))
        fun hydrate(bot: Bot) = CompanionState().hydrate(Fleet(listOf(bot), emptyList()))
        val pending = hydrate(root)
        assertEquals("Ken", store.entries(pending).single().title)
        assertEquals("StartupBot", ThreadShortcuts(prefs, paired).entries(pending).single().title)
        assertEquals("StartupBot", store.entries(hydrate(root.copy(chiefOfStaff = false))).single().title)
        assertEquals("Project", store.entries(hydrate(root.copy(tasks = listOf(task.copy(title = "Project"))))).single().title)
        val manual = CompanionJson.decodeFromString(BotTask.serializer(),
            """{"threadId":"bot","title":"StartupBot","titleMode":"manual","createdAt":1}""")
        val renamed = root.copy(tasks = listOf(manual))
        assertTrue(root.hasLegacyChiefTitle(task))
        assertFalse(renamed.hasLegacyChiefTitle(manual))
        assertEquals("StartupBot", store.homeEntries(hydrate(renamed), renamed, mobile = true, now = 2L).single().title)
        val child = task.copy(threadId = "child")
        val both = store.entries(hydrate(root.copy(tasks = listOf(task, child))))
        assertEquals(listOf("Ken", "StartupBot"), both.map { it.title })
        assertFalse(pending.hasLoadedPage(root.id))
        assertTrue(pending.messages.getValue(root.id).isEmpty())
        val entry = store.homeEntries(pending, root, mobile = true, now = 2L).single()
        assertEquals(root.id, entry.chat.threadId)
        assertEquals("Ken", entry.title)
        assertTrue(entry.line?.unread == true)
        val empty = root.copy(unread = false, tasks = listOf(task.copy(unread = false)), messages = emptyList())
        val loaded = hydrate(empty)
        assertTrue(loaded.hasLoadedPage(root.id))
        assertTrue(store.homeEntries(loaded, empty, mobile = true, now = 2L).isEmpty())
        assertEquals(root.id, store.homeEntries(loaded, empty, mobile = false, now = 2L).single().chat.threadId)
        val populated = root.copy(messages = listOf(Message("reply", Message.Role.BOT, Message.Kind.TEXT, 2.0, "Ready")))
        assertEquals(root.id, store.homeEntries(hydrate(populated), populated, mobile = true, now = 2L).single().chat.threadId)
    }

    @Test fun chiefIsARoleAndDraftCannotMoveToAnotherAccountOrHistory() {
        val namedKen = chief.copy(name = "Ken", chiefOfStaff = false, id = "other")
        assertNull(listOf(namedKen).homeChief())
        assertNull(listOf(chief, chief.copy(id = "another")).homeChief())
        assertNull(listOf(chief.copy(threadId = " ")).homeChief())
        assertNull(listOf(chief.copy(hidden = true)).homeChief())
        assertNull(listOf(chief.copy(section = "Team")).homeChief())
        val state = CompanionState(bots = listOf(namedKen, chief))
        assertEquals(chief, state.bots.homeChief())
        val owner = state.homeOwner("original", 4)
        assertNotNull(owner)
        assertNull(state.homeOwner(null, 4))
        assertNotEquals(owner, state.homeOwner("changed", 4))
        assertNotEquals(owner, state.homeOwner("original", 5))
        assertNotEquals(owner, state.copy(clearRevisions = mapOf("thread" to 1L)).homeOwner("original", 4))
        assertNotEquals(owner, state.copy(bots = listOf(chief.copy(threadId = "new"))).homeOwner("original", 4))
    }

    @Test fun tasksAndActivityRecreationRetainSeparateVolatileDrafts() {
        val first = HomeOwner("account", 7L, "chief", "first", null)
        val second = first.copy(thread = "second")
        val file = PendingMessageAttachment(data = byteArrayOf(1), name = "example.txt",
            mime = "text/plain", kind = PendingMessageAttachment.Kind.FILE)
        ActivityScenario.launch(ComponentActivity::class.java).use { activity ->
            activity.onActivity {
                val model = ViewModelProvider(it)[HomeDraftModel::class.java]
                val a = model.forOwner(1, first, emptyMap())
                a.composer(first.thread).onTypedChange("First message")
                a.attachments(first.thread).items.add(file)
                val b = model.forOwner(1, second, emptyMap())
                assertTrue(b.attachments(second.thread).items.isEmpty())
                b.composer(second.thread).onTypedChange("Second message")
                assertEquals("First message", model.forOwner(1, first, emptyMap()).composer(first.thread).text)
            }
            activity.recreate()
            activity.onActivity {
                val model = ViewModelProvider(it)[HomeDraftModel::class.java]
                val restored = model.forOwner(1, first, emptyMap())
                assertEquals("First message", restored.composer(first.thread).text)
                assertSame(file, restored.attachments(first.thread).items.single())
                val cleared = mapOf(first.thread to 1L)
                assertEquals("Second message", model.forOwner(1, second, cleared).composer(second.thread).text)
                val fresh = model.forOwner(1, first.copy(cleared = 1L), cleared)
                assertTrue(fresh.composer(first.thread).text.isEmpty())
                assertTrue(fresh.attachments(first.thread).items.isEmpty())
                model.forOwner(1, second.copy(connection = "another account"), emptyMap())
                assertTrue(model.forOwner(1, second, emptyMap()).composer(second.thread).text.isEmpty())
            }
        }
    }

    @Test fun lateReceiptCannotClearAnEditedDraftOrRestoreItAcrossABond() {
        val model = HomeDraftModel()
        val owner = HomeOwner("account", 1L, "chief", "thread", null)
        val draft = model.forOwner(1, owner, emptyMap()).composer(owner.thread)
        draft.onTypedChange("Question")
        val revision = draft.editRevision
        draft.onTypedChange("Next draft")
        assertFalse(draft.onSendResult(true, "Question", revision))
        assertEquals("Next draft", draft.text)
        draft.onTypedChange("Question")
        assertFalse(draft.onSendResult(true, "Question", revision))
        assertFalse(draft.onSendResult(false, "Question", draft.editRevision))
        assertEquals("Question", draft.text)
        assertTrue(draft.onSendResult(true, "Question", draft.editRevision))
        draft.onDictation("Private audio")
        assertTrue(model.forOwner(2, owner, emptyMap()).composer(owner.thread).text.isEmpty())
        model.forOwner(2, owner, emptyMap()).composer(owner.thread).onTypedChange("A")
        assertTrue(model.forOwner(2, owner.copy(epoch = 2L), emptyMap()).composer(owner.thread).text.isEmpty())
    }

    @Test fun packagedCatalogRetainsDistinctVectorsAndPrivateSelection() = runBlocking {
        val context: Context = RuntimeEnvironment.getApplication()
        val settings = HomePreferences(context)
        settings.prepare()
        val catalog = requireNotNull(settings.catalog)
        assertEquals(69, catalog.regions.count { it.value.size == 3 })
        val paths = mutableSetOf<String>()
        for ((code, choices) in catalog.regions) {
            for (house in choices) {
                assertEquals(house.id, catalog.select(code, house.id, "seed").id)
                val layers = house.vector.getJSONArray("paths")
                assertTrue(paths.add(layers.toString()))
                repeat(layers.length()) {
                    assertFalse(PathParser().parsePathString(layers.getJSONObject(it).getString("path")).toPath().isEmpty)
                }
                for (mode in listOf("light", "dark")) {
                    val palette = house.vector.getJSONObject("colors").getJSONObject(mode)
                    for (name in listOf("stroke", "roof", "wall", "accent")) {
                        assertTrue(palette.getString(name).matches(Regex("[a-fA-F0-9]{6}")))
                    }
                }
            }
        }
        assertEquals(208, paths.size)
        assertEquals("001", catalog.select("ZZ", "VN:ignored", "seed").region)
        assertEquals("JP", catalog.select("jp", catalog.regions.getValue("VN").first().id, "seed").region)
        val villa = catalog.regions.getValue("VN").first()
        settings.choose("VN", villa.id)
        val restored = HomePreferences(context)
        assertEquals(settings.seed, restored.seed)
        assertEquals(villa, catalog.select(restored.region, restored.style, restored.seed))
        restored.choose("")
        assertEquals("", restored.style)
    }
}
