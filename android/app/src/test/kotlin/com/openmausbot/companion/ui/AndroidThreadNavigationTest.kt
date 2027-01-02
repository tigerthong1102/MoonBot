// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.compose.LocalLifecycleOwner
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.height
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsNotFocused
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.isEnabled
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import com.openmausbot.companion.R
import com.openmausbot.companion.core.AccountAgentCapabilities
import com.openmausbot.companion.core.AccountAgentWorkspace
import com.openmausbot.companion.core.AccountWorkspaceScope
import com.openmausbot.companion.core.PhoneTwinOwner
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.BotTask
import com.openmausbot.companion.core.Chat
import com.openmausbot.companion.core.ChatTarget
import com.openmausbot.companion.core.APIError
import com.openmausbot.companion.core.BusinessRegistration
import com.openmausbot.companion.core.CompanyProfileInput
import com.openmausbot.companion.core.CompanyIndex
import com.openmausbot.companion.core.CompanyOperation
import com.openmausbot.companion.core.CompanyRecord
import com.openmausbot.companion.core.CompanyRegistration
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import com.openmausbot.companion.core.CompanionEndpoint
import com.openmausbot.companion.core.CompanionJson
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.sharing.LoadedShareItems
import com.openmausbot.companion.sharing.LocalShareAttachment
import com.openmausbot.companion.sharing.ShareInbox
import com.openmausbot.companion.sharing.SharePayload
import com.openmausbot.companion.sharing.SharePreparedDelivery
import com.openmausbot.companion.sharing.ShareSheetPhase
import com.openmausbot.companion.storage.ThreadShortcuts
import com.openmausbot.companion.core.Fleet
import com.openmausbot.companion.core.AskQuestion
import com.openmausbot.companion.core.AskQuestionOption
import com.openmausbot.companion.core.QuestionRequestCardData
import com.openmausbot.companion.core.OptionCard
import com.openmausbot.companion.core.QuestionSelections
import com.openmausbot.companion.core.Message
import com.openmausbot.companion.core.ActivityDetail
import com.openmausbot.companion.core.transcriptRows
import com.openmausbot.companion.core.ModelSelection
import com.openmausbot.companion.core.PendingMessageAttachment
import com.openmausbot.companion.core.hasReadBoundary
import com.openmausbot.companion.core.threadDigests
import com.openmausbot.companion.core.Frame
import com.openmausbot.companion.core.QueuedSend
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.StreamFrame
import com.openmausbot.companion.core.ThreadPage
import com.openmausbot.companion.core.target
import com.openmausbot.companion.dictation.DictationAudioFocus
import com.openmausbot.companion.dictation.EngineOpener
import com.openmausbot.companion.dictation.RecognitionRequest
import com.openmausbot.companion.dictation.SpeechDictation
import com.openmausbot.companion.dictation.SpeechEngine
import java.util.Calendar
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.flow
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@OptIn(ExperimentalTestApi::class)
class AndroidThreadNavigationTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>(
        effectContext = object : MotionDurationScale { override val scaleFactor = 0f },
    )

    @Test
    fun updatesLabelOperatesItsNamedSwitch() {
        val checked = androidx.compose.runtime.mutableStateOf(false)
        compose.setContent {
            UpdateToggle("Follow this topic", checked.value) { checked.value = it }
        }
        compose.onNodeWithText("Follow this topic").assertIsOff().performClick()
        compose.onNodeWithText("Follow this topic").assertIsOn()
    }

    @Test
    @org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
    fun `narrow transfer chooser wraps every listener suffix and selects the exact machine`() {
        val names = listOf("aaaaaaaa", "bbbbbbbb", "cccccccc").map {
            "Accounting workstation in the shared meeting room · $it"
        }
        var selected: String? = null
        compose.setContent {
            androidx.compose.foundation.layout.Box(Modifier.width(220.dp)) {
                TransferOptions(names, true) { selected = it }
            }
        }
        val bounds = names.map { name ->
            val node = compose.onNodeWithText(name)
            val layouts = mutableListOf<TextLayoutResult>()
            node.performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(layouts) }
            val text = layouts.single()
            kotlin.test.assertTrue(text.lineCount > 1 && !text.hasVisualOverflow, "lines=${text.lineCount}, overflow=${text.hasVisualOverflow}, size=${text.size}")
            assertEquals(name.length, text.getLineEnd(text.lineCount - 1, visibleEnd = true))
            node.fetchSemanticsNode().boundsInRoot
        }
        kotlin.test.assertTrue(bounds.zipWithNext().all { (a, b) -> a.bottom <= b.top && a.width == b.width })
        compose.onNodeWithText(names.last()).performClick()
        compose.runOnIdle { assertEquals(names.last(), selected) }
    }

    private lateinit var server: MockWebServer
    private lateinit var scene: WiringScene
    private val requests = ConcurrentLinkedQueue<RecordedRequest>()
    @Volatile private var panelLoad: Pair<String, CountDownLatch>? = null
    private var instanceCatalog = """{"instances":[]}"""
    @Volatile private var historyAccount = "alice"
    @Volatile private var historyGeneration = 1
    @Volatile private var reminderListing = """{"account":"alice","revision":7,"reminders":[{"id":"fixture-id","title":"Morning","time":"09:30","timeZone":"UTC","nextAt":1000}]}"""
    private var answerAction: (RecordedRequest) -> MockResponse = { MockResponse().setResponseCode(503) }
    private var answerHistory: () -> MockResponse = { json("""{"messages":[],"hasMore":false}""") }
    private var answerSearch: () -> MockResponse = { MockResponse().setResponseCode(404) }
    private val unavailable = "The computer answered with an error (503)."
    private val fixture = bot().copy(
        threadId = "first",
        messages = emptyList(),
        tasks = listOf(
            BotTask(threadId = "first", title = "First thread", createdAt = 0.0),
            BotTask(threadId = "second", title = "Second thread", createdAt = 0.0),
        ),
    )

    @Before
    fun startServer() {
        server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                requests.add(request)
                panelLoad?.let { (path, opened) ->
                    if (request.path == path && !opened.await(5, TimeUnit.SECONDS)) return MockResponse().setResponseCode(504)
                }
                return when {
                    request.method != "GET" -> answerAction(request)
                    request.path == "/.well-known/openmausbot/environment" -> json("""{"environmentId":"startupbot-mobile:fixture","label":"Fixture"}""")
                    request.path?.startsWith("/api/today?since=") == true -> json("""{"lines":[{"id":"r","title":"Finished chat","at":1000}],"moreLines":0,"reminders":[]}""")
                    request.path == "/api/mobile-history" -> json("""{"account":"$historyAccount","historyGeneration":$historyGeneration}""")
                    request.path == "/api/workspace-review" -> json(
                        """{"revision":"b1899fc7-6893-4819-a05c-719a2d587abd","folded":false,"notes":[],
                           "pins":[{"key":"bot:${fixture.id}","label":"Review fixture"}]}""",
                    )
                    request.path == "/api/account-usage" -> answerAction(request)
                    request.path?.startsWith("/api/account-history") == true -> answerAction(request)
                    request.path == "/api/reminders" -> json(reminderListing)
                    request.path == "/api/instances" -> json(instanceCatalog)
                    request.path?.startsWith("/api/search?") == true -> answerSearch()
                    request.path?.startsWith("/api/threads/") == true -> answerHistory()
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
        server.start()
    }

    @After
    fun stopServer() {
        if (::scene.isInitialized) scene.session.disconnect()
        server.shutdown()
    }

    @Test @Config(qualifiers = "w390dp-h900dp-mdpi")
    fun departmentDisclosureCountsChiefRoomAndBotAndAtSearchStillOpensTheCorrectIdentity() {
        val navigator = CompanionNavigator()
        val chief = bot("bot-1", "Lin", "Lead").copy(section = "Studio QA", chiefOfStaff = true)
        val colleague = bot("bot-2", "Lin", "Support").copy(section = "Studio QA")
        val group = room().copy(section = "Studio QA")
        mount(bot = chief, others = listOf(colleague), rooms = listOf(group)) {
            RosterScreen(navigator, agentsTab = true)
        }
        val department = compose.onNode(hasText("Studio QA") and hasText("3"))
        val bounds = department.assertIsDisplayed().getUnclippedBoundsInRoot()
        assertTrue(bounds.bottom - bounds.top >= 48.dp)
        compose.onNodeWithText(group.name).assertIsDisplayed()
        department.performClick()
        department.assertIsDisplayed()
        assertEquals(compose.activity.getString(R.string.ui_collapsed),
            department.fetchSemanticsNode().config[androidx.compose.ui.semantics.SemanticsProperties.StateDescription])
        compose.onNodeWithText("Lin").assertDoesNotExist()
        compose.onNodeWithText(group.name).assertDoesNotExist()
        department.performClick()
        assertEquals(compose.activity.getString(R.string.ui_expanded),
            department.fetchSemanticsNode().config[androidx.compose.ui.semantics.SemanticsProperties.StateDescription])
        compose.onNodeWithText(group.name).assertIsDisplayed()
        department.performClick()
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_search)).performClick()
        compose.onNode(hasSetTextAction()).performTextInput("@Lin")
        compose.onNode(hasText("Lin") and hasText("#1 · Studio QA · Lead")).assertIsDisplayed()
        compose.onNode(hasText("Lin") and hasText("#2 · Studio QA · Support")).assertIsDisplayed().performClick()
        assertEquals(Destination.Chat(Chat.BotChat(colleague).target), navigator.current)
        assertTrue(requests.none { it.path?.startsWith("/api/search") == true })
    }

    @Test @Config(qualifiers = "w320dp-h640dp-mdpi")
    fun agentsWorkspaceSwitchNeedsConfirmationAndClearsPreviousSearchOnSuccess() {
        val navigator = CompanionNavigator()
        val office = Connection(id = "second-space", name = "Other office", host = "127.0.0.1", port = server.port)
        mount(additionalConnections = mapOf(office to "second-fixture")) { RosterScreen(navigator, agentsTab = true) }
        val heading = compose.onNodeWithText(AI_AGENTS_TITLE)
        heading.assertIsDisplayed().performClick()
        compose.onNodeWithText(office.name).performScrollTo().performClick()
        assertEquals("thread-fixture", scene.session.connection.value?.id)
        compose.onNodeWithText(compose.activity.getString(R.string.ui_cancel)).performClick()
        compose.onNodeWithText(compose.activity.getString(R.string.ui_workspace)).assertDoesNotExist()
        assertEquals("thread-fixture", scene.session.connection.value?.id)
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_search)).performClick()
        compose.onNode(hasSetTextAction()).performTextInput("@Scout")
        heading.performClick()
        compose.onNodeWithText(office.name).performScrollTo().performClick()
        compose.onNodeWithText(compose.activity.getString(R.string.ui_use, office.name)).performClick()
        compose.waitUntil(5_000) { scene.session.connection.value?.id == office.id }
        compose.waitForIdle()
        compose.onNode(hasSetTextAction()).assertDoesNotExist()
        assertEquals(Destination.Roster, navigator.current)
    }

    @Test fun settingsSwitchProtectsHomeTextOnCancelAndSwitchesOnlyAfterDiscard() {
        val office = Connection(id = "other", name = "Other office", host = "127.0.0.1", port = server.port)
        val holder = HomeDraftModel()
        val draft = holder.forOwner(1, HomeOwner("thread-fixture", 1L, "chief", "main", null), emptyMap())
        draft.composer("main").onTypedChange("Keep this draft")
        mount(additionalConnections = mapOf(office to "second-fixture")) {
            SettingsScreen(onBack = {}, hasHomeDraft = holder::hasUnsentContent)
        }
        val use = compose.onNodeWithText(compose.activity.getString(R.string.ui_use, office.name))
        use.performScrollTo().performClick()
        compose.onNodeWithText("Cancel").performClick()
        assertEquals("Keep this draft", draft.composer("main").text)
        assertEquals("thread-fixture", scene.session.connection.value?.id)
        use.performScrollTo().performClick()
        compose.onNodeWithText("Discard changes").performClick()
        compose.waitUntil(5_000) { scene.session.connection.value?.id == office.id }
    }

    @Test fun workspaceSwitchWithHomeAttachmentRequiresDiscardBeforeChangingAccounts() {
        val navigator = CompanionNavigator()
        val office = Connection(id = "other", name = "Other office", host = "127.0.0.1", port = server.port)
        val holder = HomeDraftModel()
        val owner = HomeOwner("thread-fixture", 1L, "chief", "main", null)
        val draft = holder.forOwner(1, owner, emptyMap())
        draft.attachments("main").preparing.value = true
        mount(additionalConnections = mapOf(office to "second-fixture")) {
            RosterScreen(navigator, agentsTab = true, hasHomeDraft = holder::hasUnsentContent)
        }
        compose.onNodeWithText(AI_AGENTS_TITLE).performClick()
        compose.onNodeWithText(office.name).performScrollTo().performClick()
        val use = compose.onNodeWithText(compose.activity.getString(R.string.ui_use, office.name))
        use.performClick()
        val title = compose.activity.getString(R.string.ui_discard_changes)
        compose.onNodeWithText(title).assertIsDisplayed()
        compose.onNodeWithTag("discard-edits-cancel").assertTextEquals(compose.activity.getString(R.string.ui_cancel))
            .assertIsDisplayed().performClick()
        compose.onNodeWithText(title).assertDoesNotExist()
        use.assertIsDisplayed()
        assertTrue(holder.hasUnsentContent())
        assertEquals("thread-fixture", scene.session.connection.value?.id)
        use.performClick()
        compose.onNodeWithText("Discard changes").performClick()
        compose.waitUntil(5_000) { scene.session.connection.value?.id == office.id }
    }

    @Test fun agentsWorkspaceSwitchProtectsAnUnsentCompanyDraftWithoutAHomeDraft() {
        val office = Connection(id = "other", name = "Other office", host = "127.0.0.1", port = server.port)
        val home = HomeDraftModel()
        lateinit var profiles: CompanyDraftModel
        mount(bot = fixture.copy(chiefOfStaff = false), mobile = true, startStream = true,
            additionalConnections = mapOf(office to "second-fixture")) {
            profiles = androidx.lifecycle.viewmodel.compose.viewModel()
            PairedScreen(null, 1, home) { _, _ -> }
        }
        val session = scene.session
        val draft = compose.runOnIdle {
            profiles.forConnection(session, session.connection.value?.id, session.clientEpoch.value).also {
                it.input = CompanyProfileInput(name = "Unsent company")
            }
        }
        assertFalse(home.hasUnsentContent())
        val agentsHeading = hasText(AI_AGENTS_TITLE) and androidx.compose.ui.test.SemanticsMatcher.keyIsDefined(
            androidx.compose.ui.semantics.SemanticsProperties.Heading,
        )
        compose.waitUntil(5_000) { compose.onAllNodes(agentsHeading).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(agentsHeading).performClick()
        compose.onNodeWithText(office.name).performScrollTo().performClick()
        val use = compose.onNodeWithText(compose.activity.getString(R.string.ui_use, office.name))
        use.performClick()
        compose.onNodeWithTag("discard-edits-cancel").performClick()
        assertEquals("thread-fixture", session.connection.value?.id)
        assertEquals("Unsent company", draft.input?.name)
        use.performClick()
        compose.onNodeWithTag("discard-edits-confirm").performClick()
        compose.waitUntil(5_000) { session.connection.value?.id == office.id }
        compose.runOnIdle { assertFalse(draft.edited) }
    }

    @Test @Config(qualifiers = "w390dp-h844dp-mdpi")
    fun settingsSwitchProtectsAClosedPlanChatAndCancelRestoresTheMessage() {
        val office = Connection(id = "other", name = "Other office", host = "127.0.0.1", port = server.port)
        val home = HomeDraftModel()
        answerAction = { planUsage("period") }
        mount(mobile = true, startStream = true, planOnly = true, additionalConnections = mapOf(office to "second-fixture")) {
            PairedScreen(null, 1, home) { _, _ -> }
        }
        val chat = compose.onNodeWithText(compose.activity.getString(R.string.ui_chat))
        val close = compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_close))
        val settings = compose.onNodeWithText(compose.activity.getString(R.string.ui_settings))
        val use = compose.onNodeWithText(compose.activity.getString(R.string.ui_use, office.name))
        chat.performClick()
        awaitUsage("Message")
        compose.onNodeWithText("Message").performScrollTo().performTextInput("Keep this plan message")
        close.performScrollTo().performClick()
        assertFalse(home.hasUnsentContent())
        settings.performClick()
        use.performScrollTo().performClick()
        compose.onNodeWithTag("discard-edits-cancel").performClick()
        assertEquals("thread-fixture", scene.session.connection.value?.id)
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_back)).performClick()
        chat.performClick()
        awaitUsage("Keep this plan message")
        close.performScrollTo().performClick()
        settings.performClick()
        use.performScrollTo().performClick()
        compose.onNodeWithTag("discard-edits-confirm").performClick()
        compose.waitUntil(5_000) {
            compose.waitForIdle()
            scene.session.connection.value?.id == office.id
        }
        assertTrue(requests.none { it.path?.startsWith("/api/commercial-") == true })
    }

    @Test @Config(qualifiers = "vi-rVN")
    fun workspaceSearchFindsLocalizedUntitledThreadInOneLargeProject() {
        val navigator = CompanionNavigator()
        val agent = fixture.copy(
            projects = listOf(com.openmausbot.companion.core.BotProject("project", "Launch")),
            threadId = "launch-1",
            tasks = (1..100).map { index ->
                BotTask("launch-$index", if (index == 100) "" else "Thread $index", index.toDouble(), projectId = "project")
            },
        )
        mount(bot = agent) { RosterScreen(navigator, agentsTab = true) }
        compose.onNodeWithText(AI_AGENTS_TITLE).performClick()
        compose.onNode(hasSetTextAction()).performTextInput(compose.activity.getString(R.string.ui_thread_untitled))
        compose.onNodeWithText("📁 Launch").performClick()
        compose.onNodeWithTag("directory-thread.launch-100").performScrollTo().performClick()
        assertEquals(Destination.Chat(ChatTarget.Bot(agent.id, "launch-100")), navigator.current)
    }

    @Test @Config(qualifiers = "w390dp-h900dp-mdpi")
    @org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
    fun tenWorkspacesAndHundredAgentsKeepDuplicateProjectOwnersAndThreadTargetsDistinct() {
        val navigator = CompanionNavigator()
        val offices = (1..9).associate { index ->
            Connection(id = "office-$index", name = "Studio", host = "127.0.0.1", port = server.port) to "fixture-$index"
        }
        val agents = (1..100).map { index ->
            val id = "agent-" + index.toString().padStart(3, '0')
            val agent = bot(id, "Lin", "Analyst").copy(section = if (index <= 50) "Finance" else "Design")
            if (index != 5 && index != 100) agent else agent.copy(
                projects = listOf(com.openmausbot.companion.core.BotProject("project", "Launch")),
                tasks = listOf(BotTask(agent.threadId, "Main", 1.0),
                    BotTask("launch-$index", "Release", 2.0, projectId = "project")),
            )
        }
        val rooms = listOf("b", "a").map { id ->
            room().copy(id = id, threadId = "room-$id", name = "Review", section = "Team")
        }
        mount(bot = agents.first(), others = agents.drop(1), rooms = rooms, additionalConnections = offices) {
            RosterScreen(navigator, agentsTab = true)
        }
        val computer = compose.activity.getString(R.string.ui_computer)
        val heading = compose.onNodeWithText(AI_AGENTS_TITLE)
        heading.assertTextContains("$computer #10 · Studio", substring = true)
        compose.runOnIdle { compose.activity.renderFixture("agents-workspaces-10-100") }
        heading.performClick()
        val search = compose.onNode(hasSetTextAction())
        search.performTextReplacement("$computer #5")
        val fifth = "$computer #5 · Studio"
        compose.onNodeWithText(fifth).performScrollTo().performClick()
        compose.onNodeWithText(compose.activity.getString(R.string.ui_use, fifth)).assertIsDisplayed()
        compose.onNodeWithText(compose.activity.getString(R.string.ui_cancel)).performClick()
        assertEquals("thread-fixture", scene.session.connection.value?.id)
        heading.performClick()
        search.performTextReplacement("unmatched fixture")
        compose.onNodeWithText(compose.activity.getString(R.string.ui_nothing_matches)).assertIsDisplayed()
        search.performTextReplacement("#2 · Review")
        compose.onNode(hasText("Team") and hasText("2")).performClick()
        compose.onNode(hasText("#2 · Review") and hasClickAction() and !hasSetTextAction()).assertIsDisplayed()
        compose.onNodeWithText("#1 · Review").assertDoesNotExist()
        search.performTextReplacement("#100")
        compose.onNode(hasText("Design") and hasText("50")).performClick()
        compose.onNode(hasText("Lin") and hasText("#100 · Design · Analyst")).assertIsDisplayed()
        search.performTextReplacement("Launch")
        compose.onNode(hasText("📁 Launch") and hasText("Lin · #5 · Finance · Analyst")).assertIsDisplayed()
        compose.onNode(hasText("📁 Launch") and hasText("Lin · #100 · Design · Analyst")).performScrollTo().performClick()
        compose.onNodeWithTag("directory-thread.launch-100").performScrollTo().assertIsDisplayed().performClick()
        assertEquals(Destination.Chat(ChatTarget.Bot("agent-100", "launch-100")), navigator.current)
        assertEquals("thread-fixture", scene.session.connection.value?.id)
    }

    @Test fun signedInPhoneProviderDraftKeepsManagementCommandsOutOfPaidChat() {
        val conversation = PhoneDraftModel.Draft(Any(), "fixture", 1L)
        conversation.text.value = "Create 100 AI agents with dog icons"
        assertTrue(conversation.requiresBatchConfirmation)
        conversation.text.value = "Create 101 bots"
        assertTrue(conversation.requiresBatchConfirmation)
        conversation.text.value = "Discuss creating 100 bots"
        assertFalse(conversation.requiresBatchConfirmation)
        assertTrue(conversation.transcript.value.visible.isEmpty())
        val local = PhoneDraftModel.Draft(Any(), null, 1L)
        local.text.value = "Create 100 bots"
        assertFalse(local.requiresBatchConfirmation)
    }

    @Test fun cancellingChiefBatchPreservesTextAndNeverEnablesAiSharing() {
        val chief = fixture.copy(name = "Ken", title = "CEO", chiefOfStaff = true)
        mount(bot = chief, mobile = true, startStream = true) {
            val state by scene.session.state.collectAsState()
            if (state.bot(chief.id) != null) {
                ChatScreen(Destination.Chat(ChatTarget.Bot(chief.id, chief.threadId)), onResolved = {},
                    onBack = {}, onOpenComputer = {}, onOpenOverview = {})
            }
        }
        val command = "Create 100 AI agents with dog icons"
        compose.onNode(hasSetTextAction()).performTextInput(command)
        compose.onNodeWithText("Allow and send").assertDoesNotExist()
        compose.onNodeWithContentDescription("Send").performClick()
        val title = compose.activity.getString(R.string.account_group_count, 100)
        compose.waitUntil(5_000) { compose.onAllNodesWithText(title).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText(compose.activity.getString(R.string.ui_cancel)).performClick()
        compose.onNode(hasSetTextAction()).assertTextContains(command)
        assertFalse(checkNotNull(scene.session.mobileSharing.choice.value).allowed)
        assertTrue(requests.none { it.method == "POST" })
    }

    @Test
    fun editingSearchWhileHistoryLoadsCannotOpenTheOldChat() {
        val release = CountDownLatch(1)
        val arrived = CountDownLatch(1)
        answerSearch = {
            json("""{"hits":[{"threadId":"second","messageId":"stale","at":2,"role":"bot","kind":"text",
                "snippet":"needle","matchStart":0,"matchLength":6,"botId":"${fixture.id}",
                "name":"Matched agent","onActivePath":true,"previewSafe":true}]}""")
        }
        answerHistory = {
            arrived.countDown()
            check(release.await(10, TimeUnit.SECONDS))
            json("""{"messages":[{"id":"stale","role":"bot","kind":"text","at":2,"text":"needle"}],"hasMore":false}""")
        }
        val navigator = CompanionNavigator()
        mount { RosterScreen(navigator, initialSearch = true) }
        try {
            compose.onNode(hasSetTextAction()).performTextInput("needle")
            compose.waitUntil(5_000) { compose.onAllNodesWithText("Matched agent").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithText("Matched agent").performClick()
            compose.waitUntil(5_000) { arrived.count == 0L }
            compose.onNode(hasSetTextAction()).performTextReplacement("x")
        } finally { release.countDown() }
        compose.waitUntil(5_000) { scene.httpIdle }
        compose.runOnIdle {
            assertNull(scene.session.focusedMessageId.value)
            assertEquals(Destination.Roster, navigator.current)
        }
    }

    private fun mountShareSheet(uncertain: Boolean) {
        val payload = LoadedShareItems(listOf("shared text"), emptyList(), emptyList(), 0,
            java.io.File(compose.activity.cacheDir, "fixture-android-share"))
        val pending = ShareInbox.PendingShare(501, SharePayload.Ready(payload))
        mount {
            androidx.compose.runtime.remember {
                scene.environment.shareInbox.sessionFor(pending.generation).apply {
                    bootstrapped = true
                    items = payload
                    preview = SharePolicy.SharePreview(textCount = 1)
                    computers = (1..60).map { SharePolicy.ShareComputer("pc-$it", "Computer $it", ShareText(R.string.share_automatic)) }
                    selectedComputerId = computers.first().id
                    val base = SharePolicy.destinations(Fleet(listOf(fixture), emptyList()), emptySet()).first()
                    destinations = (1..60).map { base.copy(id = "bot-$it", name = "Recipient $it") }
                    selectedDestinationId = destinations.first().id
                    if (uncertain) {
                        phase = ShareSheetPhase.FAILED
                        pendingDelivery = SharePreparedDelivery("original with file", destinations.first(), "same-id")
                    } else phase = ShareSheetPhase.READY
                }
            }
            ShareSheet(pending) {}
        }
    }

    @Test fun mobilePdfShareRequiresChoosingEvenTheOnlyPairedComputerBeforeConsent() {
        val desktop = Connection(id = "desktop", name = "Paired Mac", host = "192.168.1.20", port = 8810)
        val dir = java.io.File(compose.activity.cacheDir, "fixture-mobile-share")
        val file = LocalShareAttachment("pdf", java.io.File(dir, "invoice.pdf"), "invoice.pdf",
            "application/pdf", 1, LocalShareAttachment.Kind.FILE)
        val payload = LoadedShareItems(listOf("caption"), emptyList(), listOf(file), 0, dir)
        val pending = ShareInbox.PendingShare(502, SharePayload.Ready(payload))
        mount(mobile = true, additionalConnections = mapOf(desktop to "paired-fixture")) { ShareSheet(pending) {} }

        compose.onNodeWithText(compose.activity.getString(R.string.startupbot_chat_disclosure)).assertDoesNotExist()
        compose.onNodeWithText(compose.activity.getString(R.string.startupbot_paired_examples)).assertDoesNotExist()
        compose.onNodeWithText(compose.activity.getString(R.string.ui_send)).assertIsNotEnabled()
        compose.runOnIdle {
            val sheet = scene.environment.shareInbox.sessionFor(502)
            assertEquals(null, sheet.selectedComputerId)
            assertEquals(listOf(desktop.id), sheet.computers.map { it.id })
            assertEquals(payload, sheet.items)
            assertEquals(0, server.requestCount)
        }
        compose.onNodeWithText(compose.activity.getString(R.string.ui_choose_a_computer)).performScrollTo().performClick()
        compose.onNodeWithText(desktop.name).assertIsDisplayed()
        compose.onNodeWithText("Studio").assertDoesNotExist()
    }

    @Test fun unconfirmedShareAllowsOnlyRetryOrCancellation() {
        mountShareSheet(uncertain = true)
        compose.onNodeWithText("Computer 1").assertIsNotEnabled()
        compose.onNodeWithText("Recipient 1").assertIsNotEnabled()
        compose.onNodeWithText(compose.activity.getString(R.string.ui_retry_send)).assertIsEnabled()
        compose.onNodeWithText(compose.activity.getString(R.string.ui_send)).assertDoesNotExist()
        assertEquals("same-id", scene.environment.shareInbox.sessionFor(501).pendingDelivery?.sendId)
    }

    @Test @Config(qualifiers = "w320dp-h480dp-mdpi")
    fun shareChoosersCanScrollToTheFinalComputerAndRecipient() {
        mountShareSheet(uncertain = false)
        compose.onNodeWithText("Computer 1").performScrollTo().performClick()
        compose.onNodeWithText("Computer 60").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText(compose.activity.getString(R.string.ui_cancel)).performClick()
        compose.onNodeWithText("Recipient 1").performScrollTo().performClick()
        compose.onNodeWithText("Recipient 60").performScrollTo().assertIsDisplayed().performClick()
        compose.onNodeWithText("Recipient 1").assertDoesNotExist()
        compose.onNodeWithText("Recipient 60").performScrollTo().assertIsDisplayed()
        compose.runOnIdle {
            assertEquals("bot-60", scene.environment.shareInbox.sessionFor(501).selectedDestinationId)
        }
    }

    @Test
    fun `standalone model sheet applies the chosen model to the opened thread`() {
        val selection = com.openmausbot.companion.core.ModelSelection("startupbot-text", "fixture/first")
        val opened = fixture.copy(modelSelection = selection)
        instanceCatalog = """{"instances":[{"instanceId":"startupbot-text","driverKind":"openrouter",
            "snapshot":{"state":"available"},"models":{"default":"fixture/first",
            "options":[{"id":"fixture/first","label":"First model"},{"id":"fixture/second","label":"Second model"}]}}]}"""
        answerAction = {
            val result = opened.copy(modelSelection = selection.copy(model = "fixture/second"))
            json("""{"bot":${CompanionJson.encodeToString(Bot.serializer(), result)}}""")
        }
        mount(bot = opened) { AgentProfileSheet(opened, modelOnly = true, onDismiss = {}, onOpenOverview = {}) }
        // The closed picker announces the field and its current model in one button.
        fun trigger(name: String) = hasClickAction() and hasText(name, substring = true)
        compose.waitUntil(5_000) { compose.onAllNodes(trigger("First model")).fetchSemanticsNodes().size == 1 }
        compose.onNode(trigger("First model")).assertIsEnabled().performClick()
        compose.onNodeWithText("First model").assertIsSelected()
        compose.onNodeWithText("Second model").assertIsNotSelected().performClick()
        compose.onNode(trigger("Second model")).assertIsDisplayed()
        compose.onNodeWithText("Apply model").assertIsEnabled().performClick()
        compose.waitUntil(5_000) { requests.any { it.method == "PATCH" } }
        val patch = requests.single { it.method == "PATCH" }
        assertEquals("/api/bots/${opened.id}/tasks/first", patch.path)
        val payload = org.json.JSONObject(patch.body.readUtf8())
        val chosen = payload.getJSONObject("modelSelection")
        assertEquals(selection.instanceId, chosen.getString("instanceId"))
        assertEquals("fixture/second", chosen.getString("model"))
        assertTrue(payload.getBoolean("requireAvailableModel"))
        assertTrue(requests.none { it.path == "/api/config" || it.path == "/api/voices" })
    }

    @Test
    fun `native Today preserves newer edits on delayed acknowledgement and rotates the consumed ID once`() {
        val original = DailyReminderDraft("UTC", title = "First")
        for (edited in listOf(original, original.copy(title = "Second"), original.copy(time = "12:30"))) {
            val next = edited.acknowledge(original.id, original.title, original.time, original.zone)
            kotlin.test.assertNotEquals(original.id, next.id)
            assertEquals(if (edited == original) "" else edited.title, next.title)
            assertEquals(edited.time, next.time)
            assertEquals(next, next.acknowledge(original.id, edited.title, edited.time, edited.zone))
        }
    }

    @Test
    fun accountUsageClosesOnPauseEvenWhenResumePrecedesRecomposition() = checkUsagePause(delayed = false)

    @Test
    fun accountUsageDiscardsDelayedResponseAcrossPause() = checkUsagePause(delayed = true)

    private fun checkUsagePause(delayed: Boolean) {
        val owner = object : LifecycleOwner {
            override val lifecycle = LifecycleRegistry.createUnsafe(this)
        }
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        answerAction = { request ->
            if (delayed && request.path == "/api/account-usage") {
                entered.countDown()
                release.await(20, TimeUnit.SECONDS)
            }
            json("""{"account":"alice","unit":"microUSD","available":42,"expires":null,"byokTodayUTC":{"settled":0,"pending":0}}""")
        }
        compose.runOnUiThread { owner.lifecycle.currentState = Lifecycle.State.RESUMED }
        mount(mobile = true) {
            CompositionLocalProvider(LocalLifecycleOwner provides owner) {
                AccountUsageButton(scene.session, "thread-fixture")
            }
        }
        compose.onNodeWithText("Balance and usage").performClick()
        try {
            compose.waitUntil(10_000) {
                if (delayed) compose.onAllNodesWithText("Loading balance and usage…").fetchSemanticsNodes().isNotEmpty() && entered.count == 0L
                else compose.onAllNodesWithText("USD 0.000042").fetchSemanticsNodes().isNotEmpty()
            }
            compose.runOnIdle {
                owner.lifecycle.currentState = Lifecycle.State.STARTED
                owner.lifecycle.currentState = Lifecycle.State.RESUMED
            }
        } finally {
            release.countDown()
        }
        compose.onNodeWithText("Refresh balance and usage").assertDoesNotExist()
        compose.onNodeWithText("USD 0.000042").assertDoesNotExist()
        assertEquals(1, requests.count { it.path == "/api/account-usage" })
    }

    @Test
    fun planDraftSurvivesAnExcursionToProviderSettings() {
        val provider = androidx.compose.runtime.mutableStateOf(false)
        lateinit var active: androidx.compose.runtime.MutableState<PlanConversation?>
        mount(mobile = true) {
            val retained = rememberPlanDraft(scene.session, "thread-fixture")
            androidx.compose.runtime.SideEffect { active = retained }
            if (!provider.value) AccountUsageButton(scene.session, "thread-fixture", retained = retained)
        }
        val draft = PlanConversation(com.openmausbot.companion.core.CompanionClient.MobileHistoryScope("alice", 3), "period")
        compose.runOnIdle {
            draft.text.value = "unfinished"
            active.value = draft
            provider.value = true
        }
        compose.onNodeWithText("Balance and usage").assertDoesNotExist()
        compose.runOnIdle { provider.value = false }
        compose.onNodeWithText("Balance and usage").assertExists()
        compose.runOnIdle { assertEquals("unfinished", active.value?.text?.value) }
    }

    @Test
    fun accountUsageClosesWhenClientChangesUnderTheSameId() {
        answerAction = {
            json("""{"account":"alice","unit":"microUSD","available":42,"expires":2000000000000,"byokTodayUTC":{"settled":0,"pending":0}}""")
        }
        mount(mobile = true) { AccountUsageButton(scene.session, "thread-fixture") }
        compose.onNodeWithText("Balance and usage").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("USD 0.000042").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Next credit expires").assertExists()
        compose.runOnIdle { assertTrue(scene.session.updateAddress(requireNotNull(scene.session.connection.value?.baseUrl).toString())) }
        compose.waitUntil(10_000) { compose.onAllNodesWithText("USD 0.000042").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithText("Refresh balance and usage").assertDoesNotExist()
        assertEquals("thread-fixture", scene.session.connection.value?.id)
    }

    private fun quotaResponse(name: String = "Fixture API") = json("""{"account":"alice","unit":"microUSD","checkedAt":${System.currentTimeMillis()},
        "engines":[{"engine":"fixture","name":"$name","driver":"api","blocked":false,"usedPercent":25,
        "available":1500000,"cap":2000000,"reserved":50000,"input":10,"output":5}]}""")

    @Test @Config(qualifiers = "w390dp-h844dp-mdpi")
    fun accountUsagePlacesApiLimitsAfterTheBalanceAndDropsBothOnClientReplacement() {
        answerAction = { request ->
            if (request.getHeader("X-StartupBot-Usage") == "quota-v1") quotaResponse()
            else json("""{"account":"alice","unit":"microUSD","available":42,"expires":null,"byokTodayUTC":{"settled":0,"pending":0}}""")
        }
        mount(mobile = true, startStream = true) { SettingsScreen(onBack = {}) }
        val api = "API key · Usage and limits"
        compose.onNodeWithText("Balance and usage").assertDoesNotExist()
        compose.onNodeWithText(api).assertDoesNotExist()
        assertTrue(requests.none { it.getHeader("X-StartupBot-Usage") == "quota-v1" })
        compose.onNodeWithText("Usage and limits").performScrollTo().performClick()
        compose.onNode(hasText("Balance and usage") and !hasClickAction()).assertExists()
        awaitUsage("USD 0.000042")
        awaitUsage("Fixture API")
        val quota = compose.onNode(hasText(api) and !hasClickAction()).performScrollTo().assertIsDisplayed()
        assertTrue(quota.getUnclippedBoundsInRoot().top > compose.onNodeWithText("USD 0.000042").getUnclippedBoundsInRoot().bottom)
        compose.onNodeWithText("Remaining 75%").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Remaining · USD 1.5 / USD 2").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Pending reservation · USD 0.05").assertExists()
        compose.onNodeWithText("Total tokens · 15").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Input · 10").assertExists()
        compose.onNodeWithText("Output · 5").assertExists()
        assertEquals(1, requests.count { it.getHeader("X-StartupBot-Usage") == "quota-v1" })
        val session = scene.session
        val epoch = session.clientEpoch.value
        compose.runOnIdle { assertTrue(session.updateAddress(requireNotNull(session.connection.value?.baseUrl).toString())) }
        compose.waitUntil(5_000) { compose.waitForIdle(); session.clientEpoch.value != epoch }
        assertEquals("thread-fixture", session.connection.value?.id)
        compose.onNodeWithText(api).assertDoesNotExist()
        compose.onNodeWithText("Fixture API").assertDoesNotExist()
        compose.onNodeWithText("USD 0.000042").assertDoesNotExist()
    }

    @Test @Config(qualifiers = "vi-w390dp-h844dp-mdpi")
    fun accountUsageKeepsApiLimitsOnBalanceFailureButRemovesThemWhenAccessIsRevoked() {
        val revoked = AtomicBoolean(false)
        answerAction = { request ->
            when {
                request.getHeader("X-StartupBot-Usage") == "quota-v1" ->
                    if (revoked.get()) MockResponse().setResponseCode(401) else quotaResponse()
                else -> MockResponse().setResponseCode(503)
            }
        }
        mount(mobile = true, startStream = true) { SettingsScreen(onBack = {}) }
        val title = compose.onNodeWithText("Mức sử dụng và giới hạn")
        val api = "Khóa API · Mức sử dụng và giới hạn"
        compose.onNodeWithText("Số dư và mức sử dụng").assertDoesNotExist()
        title.performScrollTo().performClick()
        compose.onNode(hasText("Số dư và mức sử dụng") and !hasClickAction()).assertExists()
        awaitUsage(compose.activity.getString(R.string.usage_failed))
        awaitUsage("Fixture API")
        compose.onNode(hasText(api) and !hasClickAction()).performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Còn lại 75%").performScrollTo().assertIsDisplayed()
        assertEquals(1, requests.count { it.getHeader("X-StartupBot-Usage") == "quota-v1" })
        revoked.set(true)
        compose.onNodeWithText(compose.activity.getString(R.string.usage_refresh)).performScrollTo().performClick()
        compose.waitUntil(5_000) { compose.waitForIdle(); scene.session.status.value == Session.Status.Unauthorized }
        compose.onNodeWithText(api).assertDoesNotExist()
        compose.onNodeWithText("Fixture API").assertDoesNotExist()
        title.performScrollTo().performClick()
        compose.onNodeWithText(compose.activity.getString(R.string.usage_failed)).assertExists()
        compose.onNodeWithText(api).assertDoesNotExist()
        assertEquals(2, requests.count { it.getHeader("X-StartupBot-Usage") == "quota-v1" })
    }

    @Test @Config(qualifiers = "w320dp-h568dp-mdpi")
    fun accountUsageKeepsBalanceOnQuotaFailureAndRefreshesBothInline() {
        val ready = AtomicBoolean(false)
        answerAction = { request ->
            if (request.getHeader("X-StartupBot-Usage") == "quota-v1") {
                if (ready.get()) quotaResponse() else MockResponse().setResponseCode(503)
            } else json("""{"account":"alice","unit":"microUSD","available":42,"expires":null,"byokTodayUTC":{"settled":0,"pending":0}}""")
        }
        mount(mobile = true, startStream = true) { SettingsScreen(onBack = {}) }
        compose.onNodeWithText("Usage and limits").performScrollTo().performClick()
        awaitUsage("USD 0.000042")
        compose.waitUntil(5_000) {
            compose.waitForIdle()
            requests.any { it.getHeader("X-StartupBot-Usage") == "quota-v1" } && scene.httpIdle
        }
        compose.onNodeWithText("Provider · Data unavailable").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Fixture API").assertDoesNotExist()
        ready.set(true)
        refreshUsage()
        awaitUsage("Fixture API")
        compose.onNodeWithText("Remaining 75%").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Provider · Data unavailable").assertDoesNotExist()
        compose.onNodeWithText("USD 0.000042").assertExists()
        for (header in listOf("models-v1", "quota-v1")) {
            assertEquals(2, requests.count { it.getHeader("X-StartupBot-Usage") == header })
        }
    }

    @Test fun accountUsageRefreshesBothReadsInTheOpenSheetOnSameClientReconnect() {
        val newer = AtomicBoolean(false)
        answerAction = { request ->
            if (request.getHeader("X-StartupBot-Usage") == "quota-v1") {
                quotaResponse(if (newer.get()) "New API" else "Fixture API")
            } else json("""{"account":"alice","unit":"microUSD","available":${if (newer.get()) 76 else 42},
                "expires":null,"byokTodayUTC":{"settled":0,"pending":0}}""")
        }
        mount(mobile = true, startStream = true) { SettingsScreen(onBack = {}) }
        compose.onNodeWithText("Usage and limits").performScrollTo().performClick()
        awaitUsage("USD 0.000042")
        awaitUsage("Fixture API")
        val session = scene.session
        val epoch = session.clientEpoch.value
        val greeting = session.workspaceLiveEpoch.value
        compose.runOnIdle {
            newer.set(true)
            session.disconnect()
            session.connect()
        }
        awaitTodayStream(2)
        assertEquals(epoch, session.clientEpoch.value)
        assertTrue(session.workspaceLiveEpoch.value > greeting)
        awaitUsage("USD 0.000076")
        awaitUsage("New API")
        compose.onNodeWithText("USD 0.000042").assertDoesNotExist()
        compose.onNodeWithText("Fixture API").assertDoesNotExist()
        assertTrue(requests.none { it.method == "POST" })
    }

    @Test fun accountUsagePlanOnlyKeepsModelUsageWithoutWalletOrProviderPlaceholders() {
        val entitled = AtomicBoolean(true)
        answerAction = {
            val report = if (entitled.get()) ""","commercial":${plan("period")},"breakdown":[
                {"source":"plan","cost":345,"input":3,"output":4,"tokens":7,"models":[]}]""" else ""
            json("""{"account":"alice","unit":"microUSD","available":0,"expires":null,
                "byokTodayUTC":{"settled":0,"pending":0},"byokPendingBeforeTodayUTC":0$report}""")
        }
        mount(mobile = true, startStream = true, planOnly = true) { SettingsScreen(onBack = {}) }
        compose.onNodeWithText("Usage and limits").performScrollTo().performClick()
        awaitUsage("Plus · Current period")
        compose.onNodeWithText("USD 0.000345").assertExists()
        compose.onNodeWithText("Pending reservation").assertExists()
        compose.onNodeWithText("OpenRouter", substring = true).assertDoesNotExist()
        entitled.set(false)
        refreshUsage()
        awaitUsage(compose.activity.getString(R.string.usage_detail_models))
        compose.onNodeWithText("Available for AI").assertDoesNotExist()
        compose.onNodeWithText("StartupBot · Pilot").assertDoesNotExist()
        compose.onNodeWithText("OpenRouter", substring = true).assertDoesNotExist()
        compose.onNodeWithText("USD 0").assertDoesNotExist()
        assertTrue(requests.none { it.getHeader("X-StartupBot-Usage") == "quota-v1" })
    }

    @Test fun accountUsageEmptyPlanOnlyWithoutWorkspaceScopeShowsUnavailable() {
        answerAction = { json("""{"account":"alice","unit":"microUSD","available":0,"expires":null,
            "byokTodayUTC":{"settled":0,"pending":0},"byokPendingBeforeTodayUTC":0,"breakdown":[]}""") }
        mount(mobile = true, startStream = true, planOnly = true) { SettingsScreen(onBack = {}) }
        assertNull(scene.session.accountWorkspaceScope)
        compose.onNodeWithText("Usage and limits").performScrollTo().performClick()
        val unavailable = compose.activity.getString(R.string.usage_missing)
        awaitUsage(unavailable)
        compose.onNodeWithText(unavailable).assertExists()
        compose.onNodeWithText(compose.activity.getString(R.string.usage_loading)).assertDoesNotExist()
        compose.onNodeWithText(compose.activity.getString(R.string.billing_inactive)).assertDoesNotExist()
    }

    @Test fun accountUsageEmptyPlanOnlyWaitsForConfirmedInactiveStatus() {
        val origin = "https://mobile.example.invalid"
        val account = requireNotNull(Connection.parse(origin)).copy(
            id = "mobile-" + "a".repeat(64), serverEnvironmentId = "startupbot-mobile:$origin",
        )
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        val status = java.util.concurrent.atomic.AtomicReference<String?>("""{"ready":false}""")
        val http = okhttp3.OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val body = when (request.url.encodedPath) {
                "/.well-known/openmausbot/environment" -> """{"environmentId":"${account.serverEnvironmentId}","label":"Fixture"}"""
                "/api/instances" -> """{"instances":[]}"""
                "/api/mobile-history" -> """{"account":"alice","historyGeneration":4}"""
                "/api/account-usage" -> """{"account":"alice","unit":"microUSD","available":0,"expires":null,
                    "byokTodayUTC":{"settled":0,"pending":0},"byokPendingBeforeTodayUTC":0,"breakdown":[]}"""
                "/api/mobile-plan/status" -> {
                    entered.countDown()
                    check(release.await(15, TimeUnit.SECONDS))
                    status.get()
                }
                else -> error("Unexpected plan operation")
            }
            okhttp3.Response.Builder().request(request).protocol(okhttp3.Protocol.HTTP_1_1)
                .code(if (body == null) 503 else 200).message("Fixture").header("Content-Type", "application/json")
                .body((body ?: "{}").toResponseBody("application/json".toMediaType())).build()
        }.build()
        scene = WiringScene(account, "sb_mobile_fixture", Fleet(emptyList(), emptyList(), planOnly = true), http = http) {
            flow {
                emit(StreamFrame(Frame.Hello(cursor = "fixture:1", resumed = false)))
                awaitCancellation()
            }
        }
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) { AccountUsageButton(scene.session, account.id) }
            }
        }
        compose.runOnIdle { scene.session.connect() }
        compose.waitUntil(10_000) { compose.runOnIdle { scene.session.accountWorkspaceScope != null } }
        val inactive = compose.activity.getString(R.string.billing_inactive)
        val loading = compose.activity.getString(R.string.usage_loading)
        val refreshReady = hasText(compose.activity.getString(R.string.usage_refresh)) and isEnabled()
        try {
            compose.onNodeWithText("Balance and usage").performClick()
            compose.waitUntil(10_000) {
                entered.count == 0L && compose.onAllNodes(refreshReady).fetchSemanticsNodes().size == 1
            }
            compose.onNodeWithText(loading).assertExists()
            compose.onNodeWithText(inactive).assertDoesNotExist()
        } finally { release.countDown() }
        awaitUsage(inactive)
        compose.onNodeWithText(loading).assertDoesNotExist()
        compose.onNodeWithText("USD 0").assertDoesNotExist()
        status.set(null)
        refreshUsage()
        awaitUsage("Startup AI Plan")
        compose.waitUntil(10_000) { compose.onAllNodes(refreshReady).fetchSemanticsNodes().size == 1 }
        compose.onNodeWithText(loading).assertDoesNotExist()
        compose.onNodeWithText(inactive).assertDoesNotExist()
        status.set("""{"ready":true,"plan":"plus","ends":2100000000000,"remaining":98,"models":["example/small"]}""")
        refreshUsage()
        awaitUsage("Startup AI Plus")
        compose.onNodeWithText(loading).assertDoesNotExist()
        compose.onNodeWithText(inactive).assertDoesNotExist()
    }

    @Test fun accountUsageKeepsEarlierOpenRouterReservationsAfterSwitchToLocalModel() {
        answerAction = { json("""{"account":"alice","unit":"microUSD","available":0,"expires":null,
            "byokTodayUTC":{"settled":0,"pending":0},"byokPendingBeforeTodayUTC":45,"commercial":${plan("period")}}""") }
        mount(mobile = true, startStream = true,
            bot = fixture.copy(modelSelection = ModelSelection("desktopOllama", "ollama::local"))) { SettingsScreen(onBack = {}) }
        compose.onNodeWithText("Usage and limits").performScrollTo().performClick()
        awaitUsage("USD 0.000045")
        compose.onNodeWithText(compose.activity.getString(R.string.usage_prior)).assertExists()
        compose.onNodeWithText("OpenRouter · " + compose.activity.getString(R.string.usage_byok)).assertExists()
        assertTrue(requests.none { it.getHeader("X-StartupBot-Usage") == "quota-v1" })
    }

    @Test fun accountUsageHidesApiLimitsForPlanOnlyAccounts() = checkNoApiLimits(planOnly = true, bot = fixture)

    @Test fun accountUsageHidesApiLimitsForLocalModels() =
        checkNoApiLimits(planOnly = false, bot = fixture.copy(modelSelection = ModelSelection("desktopOllama", "ollama::local")))

    private fun checkNoApiLimits(planOnly: Boolean, bot: Bot) {
        mount(bot = bot, mobile = true, startStream = true, planOnly = planOnly) { SettingsScreen(onBack = {}) }
        compose.onNodeWithText("Balance and usage").assertDoesNotExist()
        compose.onNodeWithText("Usage and limits").performScrollTo().performClick()
        awaitUsage(compose.activity.getString(R.string.usage_failed))
        compose.onNodeWithText("API key · Usage and limits").assertDoesNotExist()
        assertTrue(requests.none { it.getHeader("X-StartupBot-Usage") == "quota-v1" })
    }

    @Test fun accountUsageLeavesPairedComputerLimitsInSettings() {
        mount { SettingsScreen(onBack = {}) }
        compose.onNodeWithText("Balance and usage").assertDoesNotExist()
        compose.onNodeWithText("API key · Usage and limits").assertDoesNotExist()
        compose.onNodeWithText("Usage and limits").performScrollTo().assertIsEnabled()
    }

    @Test
    fun planChatRequiresFreshVerificationAfterPollFailureAndPauseWithoutReplaying() {
        val owner = object : LifecycleOwner {
            override val lifecycle = LifecycleRegistry.createUnsafe(this)
        }
        val offline = AtomicBoolean(false)
        answerAction = { request ->
            when {
                offline.get() -> MockResponse().setResponseCode(503)
                request.path == "/api/account-usage" -> planUsage("period")
                else -> {
                    val input = org.json.JSONObject(request.body.clone().readUtf8())
                    json("""{"account":"alice","task":"${input.getString("task")}","steps":1,
                        "reply":"First answer","continuation":"opaque","done":false,"commercial":${plan("period")}}""")
                }
            }
        }
        compose.runOnUiThread { owner.lifecycle.currentState = Lifecycle.State.RESUMED }
        mount(mobile = true) {
            CompositionLocalProvider(LocalLifecycleOwner provides owner) {
                AccountUsageButton(scene.session, "thread-fixture", "Chat", fromChat = true)
            }
        }
        setPlanSharing(true)
        compose.onNodeWithText("Chat").performClick()
        awaitUsage("Model · —")
        compose.onNodeWithText("Usage and limits", substring = true).assertDoesNotExist()
        assertTrue(requests.none { it.getHeader("X-StartupBot-Usage") == "quota-v1" })
        choosePlanModel("mini")
        compose.onNodeWithText("Message").performScrollTo().performTextInput("First question")
        compose.onNodeWithText("Chat · Plus", substring = true).performScrollTo().performClick()
        awaitUsage("New thread")
        compose.onNodeWithText("Message").performScrollTo().performTextInput("Keep my follow-up")
        offline.set(true)
        refreshUsage()
        awaitUsage("Balance and usage are unavailable.", substring = true)
        compose.onNodeWithText("Keep my follow-up").assertDoesNotExist()
        compose.onNodeWithText("First answer", substring = true).assertDoesNotExist()
        offline.set(false)
        refreshUsage()
        awaitUsage("Keep my follow-up")
        compose.onNodeWithText("First answer", substring = true).assertExists()
        compose.runOnIdle {
            owner.lifecycle.currentState = Lifecycle.State.STARTED
            owner.lifecycle.currentState = Lifecycle.State.RESUMED
        }
        compose.onNodeWithText("Keep my follow-up").assertDoesNotExist()
        offline.set(true)
        compose.onNodeWithText("Chat").performClick()
        awaitUsage("Balance and usage are unavailable.", substring = true)
        compose.onNodeWithText("Keep my follow-up").assertDoesNotExist()
        offline.set(false)
        refreshUsage()
        awaitUsage("Keep my follow-up")
        compose.onNodeWithText("New thread").assertExists()
        compose.onNodeWithText("First answer", substring = true).assertExists()
        assertEquals(1, requests.count { it.method == "POST" })
    }

    private fun setPlanSharing(allowed: Boolean) {
        compose.runOnIdle {
            val sharing = scene.session.mobileSharing
            assertTrue(sharing.set(checkNotNull(sharing.choice.value), allowed))
        }
    }

    @Test
    fun planRequiresConsentAndRevocationKeepsDraftWithoutSending() {
        answerAction = { planUsage("period") }
        mount(mobile = true) { AccountUsageButton(scene.session, "thread-fixture", "Chat", fromChat = true) }
        compose.onNodeWithText("Chat").performClick()
        awaitUsage("Model · —")
        choosePlanModel("mini")
        compose.onNodeWithText("Message").performScrollTo().performTextInput("Local draft")
        val chat = compose.onNodeWithText("Chat · Plus", substring = true)
        val draft = compose.onNodeWithText("Draft a reply using plan allowance")
        chat.assertIsNotEnabled()
        draft.assertIsNotEnabled()
        setPlanSharing(true)
        chat.assertIsEnabled()
        draft.assertIsEnabled()
        setPlanSharing(false)
        chat.assertIsNotEnabled()
        draft.assertIsNotEnabled()
        compose.onNodeWithText("Local draft").assertExists()
        assertTrue(requests.none { it.method == "POST" })
    }

    private fun plan(period: String) = """{"period":"$period","name":"Plus","end":2100000000000,"allowance":1000000,
        "used":0,"pending":0,"remaining":1000000,"active":true,"models":["mini"]}"""

    private fun planUsage(period: String) = json("""{"account":"$historyAccount","unit":"microUSD","available":0,"expires":null,
        "byokTodayUTC":{"settled":0,"pending":0},"commercial":${plan(period)}}""")

    private fun awaitUsage(label: String, substring: Boolean = false) = compose.waitUntil(10_000) {
        compose.onAllNodesWithText(label, substring = substring).fetchSemanticsNodes().isNotEmpty()
    }

    private fun choosePlanModel(id: String) {
        compose.onNodeWithText("Model · —").performScrollTo().performClick()
        compose.onNodeWithText(id).performClick()
        awaitUsage("Model · $id")
    }

    @Test
    fun accountUsageIsReadOnlyEvenWithAnActivePlan() {
        answerAction = { planUsage("period") }
        mount(mobile = true) { AccountUsageButton(scene.session, "thread-fixture") }
        setPlanSharing(true)
        compose.onNodeWithText("Balance and usage").performClick()
        awaitUsage("Available for AI")
        compose.onNodeWithText("Model · ", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Message").assertDoesNotExist()
        compose.onNodeWithText("Chat · Plus", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Draft a reply using plan allowance").assertDoesNotExist()
        compose.onNodeWithText("Ken chooses the team and models", substring = true).assertDoesNotExist()
        assertTrue(requests.none { it.method == "POST" })
    }

    @Test
    fun paidChatDefaultsToSmartAutoAndKeepsTheDraftIfManualChoiceDisappears() {
        val removed = AtomicBoolean(false)
        answerAction = {
            val rows = if (removed.get()) """["openrouter/auto"]""" else """["a/model","openrouter/auto","z/model-499"]"""
            val grant = plan("period").replace("""["mini"]""", rows)
            json("""{"account":"alice","unit":"microUSD","available":0,"expires":null,
                "byokTodayUTC":{"settled":0,"pending":0},"commercial":$grant}""")
        }
        mount(mobile = true) { AccountUsageButton(scene.session, "thread-fixture", "Chat", fromChat = true) }
        setPlanSharing(true)
        compose.onNodeWithText("Chat").performClick()
        awaitUsage("Model · Smart Auto")
        compose.onNodeWithText("OpenRouter Auto Router").assertExists()
        compose.onNodeWithText("Message").performScrollTo().performTextInput("Keep my draft")
        val send = compose.onNodeWithText("Chat · Plus", substring = true)
        send.assertIsEnabled()
        compose.onNodeWithText("Model · Smart Auto").performScrollTo().performClick()
        compose.onNodeWithText("OpenRouter Auto Router").assertExists()
        compose.onNodeWithText("Search · 2").performTextInput("Z/ 499")
        compose.onNodeWithText("z").assertExists()
        compose.onNodeWithText("z/model-499").performClick()
        awaitUsage("Model · z/model-499")
        send.assertIsEnabled()
        removed.set(true)
        refreshUsage()
        awaitUsage("Model · —")
        send.assertIsNotEnabled()
        compose.onNodeWithText("Keep my draft").assertExists()
        assertTrue(requests.none { it.method == "POST" })
    }

    @Test
    fun paidChatHonorsManualChoicesAndStartsANewThreadWithOfferedAuto() {
        val grant = plan("period").replace("""["mini"]""", """["a/model","openrouter/auto"]""")
        answerAction = { request ->
            if (request.path == "/api/account-usage") {
                json("""{"account":"alice","unit":"microUSD","available":0,"expires":null,
                    "byokTodayUTC":{"settled":0,"pending":0},"commercial":$grant}""")
            } else {
                val body = org.json.JSONObject(request.body.clone().readUtf8())
                val step = body.getInt("step") + 1
                json("""{"account":"alice","task":"${body.getString("task")}","steps":$step,"done":false,
                    "continuation":"opaque","reply":"Answer $step","commercial":$grant}""")
            }
        }
        mount(mobile = true) { AccountUsageButton(scene.session, "thread-fixture", "Chat", fromChat = true) }
        setPlanSharing(true)
        compose.onNodeWithText("Chat").performClick()
        awaitUsage("Model · Smart Auto")
        fun send(question: String, answer: String) {
            compose.onNodeWithText("Message").performScrollTo().performTextInput(question)
            compose.onNodeWithText("Chat · Plus", substring = true).performScrollTo().performClick()
            awaitUsage(answer, substring = true)
        }
        compose.onNodeWithText("Model · Smart Auto").performScrollTo().performClick()
        compose.onNodeWithText("Search · 1").performTextInput("SMART au")
        compose.onNodeWithText("OpenRouter Auto Router").assertExists()
        compose.onNodeWithText("Smart Auto").performClick()
        awaitUsage("Model · Smart Auto")
        compose.onNodeWithText("Model · Smart Auto").performScrollTo().performClick()
        compose.onNodeWithText("Ken chooses the team and models").performClick()
        awaitUsage("Choose a model for this thread")
        compose.onNodeWithText("Model · —").performScrollTo().performClick()
        compose.onNodeWithText("Smart Auto").performClick()
        awaitUsage("Model · Smart Auto")
        send("First", "Answer 1")
        compose.onNodeWithText("Model · Smart Auto").performScrollTo().performClick()
        compose.onNodeWithText("Search · 1").performTextInput("A/ MODEL")
        compose.onNodeWithText("a/model").performClick()
        awaitUsage("Model · a/model")
        send("Second", "Answer 2")
        compose.onNodeWithText("New thread").performScrollTo().performClick()
        awaitUsage("Model · Smart Auto")
        val turns = requests.filter { it.path == "/api/commercial-work" }
            .map { org.json.JSONObject(it.body.clone().readUtf8()) }
        assertEquals(listOf("openrouter/auto", "a/model"), turns.map { it.getString("model") })
        assertEquals(1, turns.map { it.getString("task") }.distinct().size)
    }

    private fun refreshUsage() = compose.onNodeWithText("Refresh balance and usage").performScrollTo().performClick()

    @Test
    fun planChatCannotReuseDraftAcrossOwnerHistoryPeriodOrSessionChanges() {
        val period = AtomicInteger(1)
        answerAction = { planUsage(period.get().toString()) }
        mount(mobile = true) { AccountUsageButton(scene.session, "thread-fixture", "Chat", fromChat = true) }
        compose.onNodeWithText("Chat").performClick()
        awaitUsage("Model · —")
        fun change(label: String, update: () -> Unit) {
            compose.onNodeWithText("Message").performScrollTo().performTextInput(label)
            compose.onNodeWithText(label).assertExists()
            update()
            refreshUsage()
            compose.waitUntil(10_000) { compose.onAllNodesWithText(label).fetchSemanticsNodes().isEmpty() }
            awaitUsage("Model · —")
        }
        change("Old period") { period.incrementAndGet() }
        change("Erased history") { historyGeneration++ }
        change("Alice only") { historyAccount = "bob" }
        compose.onNodeWithText("Message").performScrollTo().performTextInput("Old session")
        compose.runOnIdle { assertTrue(scene.session.updateAddress(requireNotNull(scene.session.connection.value?.baseUrl).toString())) }
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Old session").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithText("Chat").performClick()
        awaitUsage("Model · —")
        compose.onNodeWithText("Old session").assertDoesNotExist()
        assertTrue(requests.none { it.method == "POST" })
    }

    @Test
    fun planChatDiscardsTheDraftIfHistoryIsErasedDuringTheUsageRequest() {
        val eraseDuringUsage = AtomicBoolean(false)
        answerAction = {
            if (eraseDuringUsage.getAndSet(false)) historyGeneration++
            planUsage("period")
        }
        mount(mobile = true) { AccountUsageButton(scene.session, "thread-fixture", "Chat", fromChat = true) }
        compose.onNodeWithText("Chat").performClick()
        awaitUsage("Model · —")
        compose.onNodeWithText("Message").performScrollTo().performTextInput("Before erase")
        compose.onNodeWithText("Before erase").assertExists()
        eraseDuringUsage.set(true)
        refreshUsage()
        awaitUsage("Balance and usage are unavailable.", substring = true)
        compose.onNodeWithText("Before erase").assertDoesNotExist()
        refreshUsage()
        awaitUsage("Model · —")
        compose.onNodeWithText("Before erase").assertDoesNotExist()
        assertTrue(requests.none { it.method == "POST" })
    }

    @Test
    fun planChatRefusesDispatchIfTheAccountChangesWhileEditing() {
        answerAction = { planUsage("period") }
        mount(mobile = true) { AccountUsageButton(scene.session, "thread-fixture", "Chat", fromChat = true) }
        setPlanSharing(true)
        compose.onNodeWithText("Chat").performClick()
        awaitUsage("Model · —")
        choosePlanModel("mini")
        compose.onNodeWithText("Message").performScrollTo().performTextInput("Private question")
        historyAccount = "bob"
        compose.onNodeWithText("Chat · Plus", substring = true).performScrollTo().performClick()
        awaitUsage("Balance and usage are unavailable.", substring = true)
        compose.onNodeWithText("Private question").assertDoesNotExist()
        assertTrue(requests.count { it.path == "/api/mobile-history" } >= 2)
        assertTrue(requests.none { it.method == "POST" })
    }

    @Test
    fun phoneDraftSurvivesRecreationOnlyWithinTheSameSessionAndAccount() {
        val holder = PhoneDraftModel()
        val session = Any()
        val original = holder.open(session, "a", 1)
        original.text.value = "Private draft"
        original.transcript.value = original.transcript.value.accept("test", "answer", false)
        assertEquals("Private draft", holder.open(session, "a", 1).text.value)
        assertEquals(2, holder.open(session, "a", 1).transcript.value.visible.size)
        assertNull(holder.active(Any(), "a", 1))
        assertNull(holder.active(session, "a", 2))
        assertNull(holder.active(session, null, 1))
        val other = holder.open(session, "b", 1)
        assertTrue(other.text.value.isEmpty() && other.transcript.value.visible.isEmpty())
        holder.close(original)
        assertEquals(other, holder.active(session, "b", 1))
        holder.close(other)
        assertNull(holder.active(session, "b", 1))
    }

    @Test
    fun notificationSwitchOnlyConfirmsTheCurrentPhoneConversation() {
        val holder = PhoneDraftModel()
        val session = Any()
        val draft = holder.open(session, "a", 1)
        assertFalse(draft.needsDiscardConfirmation)
        draft.text.value = "keep this draft"
        assertTrue(holder.active(session, "a", 1)?.needsDiscardConfirmation == true)
        assertNull(holder.active(session, "b", 1))
        assertNull(holder.active(session, "a", 2))
        assertNull(holder.active(Any(), "a", 1))
        draft.text.value = ""
        draft.hasKeyInput = true
        assertTrue(draft.needsDiscardConfirmation)
        draft.hasKeyInput = false
        assertFalse(draft.needsDiscardConfirmation)
        draft.transcript.value = draft.transcript.value.accept("question", "answer", false)
        assertTrue(draft.needsDiscardConfirmation)
        holder.close(draft)
        assertNull(holder.active(session, "a", 1))
    }

    @Test
    fun aReplacementCredentialCommittedDuringRecreationNeverInheritsThePreviousConversation() {
        val holder = PhoneDraftModel()
        val session = Any()
        val original = holder.open(session, "account", 1)
        val provider = com.openmausbot.companion.core.PhoneProvider.OPENAI
        original.bind(provider, "first", "mini")
        original.text.value = "old draft"
        original.transcript.value = original.transcript.value.accept("question", "answer", false)
        val restored = holder.open(session, "account", 1)
        restored.bind(provider, "first", "mini")
        assertEquals(2, restored.transcript.value.visible.size)
        restored.bind(provider, "first", "new-model")
        assertEquals("old draft", restored.text.value)
        assertTrue(restored.transcript.value.visible.isEmpty())
        restored.transcript.value = restored.transcript.value.accept("secret", "response", false)
        holder.open(session, "account", 1).bind(provider, "replacement", "new-model")
        assertTrue(restored.text.value.isEmpty())
        assertTrue(restored.transcript.value.visible.isEmpty())
        assertEquals(listOf("new"), restored.transcript.value.request("new", false))
    }

    @Test
    fun articleActionsNeverCommitUnconfirmedPreferences() {
        val saved = com.openmausbot.companion.core.CompanionClient.UpdateSettings(
            enabled = true, follow = listOf("updates"), mute = emptyList(), learn = false, measure = false,
        )
        assertTrue(confirmsPreferenceSave(saved.copy(enabled = false, alerts = true), saved.copy(alerts = true)))
        assertFalse(confirmsPreferenceSave(saved, saved.copy(alerts = true)))
        assertFalse(confirmsPreferenceSave(null, saved))
        assertFalse(hasPendingPreferences(saved, saved, false))
        assertTrue(hasPendingPreferences(saved, saved, true))
        for (draft in listOf(saved.copy(measure = true), saved.copy(learn = true),
            saved.copy(alerts = true), saved.copy(questions = true))) {
            assertTrue(hasPendingPreferences(saved, draft, false))
        }
    }

    @Test
    fun interruptedTeamKeepsTheSameTaskAndOnlyChecksStatusAfterReopening() {
        val owner = object : LifecycleOwner {
            override val lifecycle = LifecycleRegistry.createUnsafe(this)
        }
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        answerAction = { request ->
            if (request.path == "/api/account-usage") planUsage("period")
            else {
                val input = org.json.JSONObject(request.body.clone().readUtf8())
                if (input.getString("operation") == "step") {
                    entered.countDown()
                    release.await(15, TimeUnit.SECONDS)
                    MockResponse().setResponseCode(503)
                } else json("""{"account":"alice","task":"${input.getString("task")}","steps":1,"cost":10000,
                    "pending":0,"commercial":${plan("period")},"stopped":false}""")
            }
        }
        compose.runOnUiThread { owner.lifecycle.currentState = Lifecycle.State.RESUMED }
        mount(mobile = true) {
            CompositionLocalProvider(LocalLifecycleOwner provides owner) {
                AccountUsageButton(scene.session, "thread-fixture", "Chat", fromChat = true)
            }
        }
        setPlanSharing(true)
        compose.onNodeWithText("Chat").performClick()
        awaitUsage("Model · —")
        choosePlanModel("mini")
        compose.onNodeWithText("Message").performScrollTo().performTextInput("Review a launch")
        try {
            compose.onNodeWithText("Start team review", substring = true).performScrollTo().performClick()
            compose.waitUntil(5_000) { compose.waitForIdle(); entered.count == 0L }
            compose.runOnIdle {
                owner.lifecycle.currentState = Lifecycle.State.STARTED
                owner.lifecycle.currentState = Lifecycle.State.RESUMED
            }
            compose.onNodeWithText("Check status").assertDoesNotExist()
        } finally { release.countDown() }
        compose.onNodeWithText("Chat").performClick()
        awaitUsage("Check status")
        compose.onNodeWithText("Start team review", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Next step").assertDoesNotExist()
        compose.onNodeWithText("Check status").performScrollTo().performClick()
        compose.waitUntil(5_000) {
            compose.waitForIdle()
            requests.count { it.path == "/api/commercial-work" } >= 2 && scene.httpIdle
        }
        val calls = requests.filter { it.path == "/api/commercial-work" }.map { org.json.JSONObject(it.body.clone().readUtf8()) }
        awaitUsage("Steps · 1 / 6")
        assertEquals(listOf("step", "status"), calls.map { it.getString("operation") })
        assertEquals(1, calls.map { it.getString("task") }.distinct().size)
        historyGeneration++
        refreshUsage()
        awaitUsage("Model · —")
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Check status").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithText("Review a launch").assertDoesNotExist()
    }

    @Test
    fun accountUsageTeamReviewChargesOnlyManualStepsAndStopsTheOriginalTask() {
        fun plan(used: Int) = """{"period":"p","name":"Plus","end":2100000000000,"allowance":1000000,
            "used":$used,"pending":0,"remaining":${1000000 - used},"active":true,"models":["mini"]}"""
        answerAction = { request ->
            if (request.path == "/api/account-usage") {
                json("""{"account":"alice","unit":"microUSD","available":0,"expires":null,
                    "byokTodayUTC":{"settled":0,"pending":0},"commercial":${plan(0)}}""")
            } else {
                val input = org.json.JSONObject(request.body.clone().readUtf8())
                val result = when (input.getString("operation")) {
                    "step" -> """"role":"chief","reply":"Test strategy","continuation":"sealed","done":false"""
                    "status" -> """"stopped":false"""
                    else -> """"stopped":true"""
                }
                json("""{"account":"alice","task":"${input.getString("task")}","steps":1,"cost":10000,
                    "pending":0,"commercial":${plan(10000)},$result}""")
            }
        }
        mount(mobile = true) { AccountUsageButton(scene.session, "thread-fixture", "Chat", fromChat = true) }
        fun awaitText(label: String) = compose.waitUntil(10_000) {
            compose.onAllNodesWithText(label).fetchSemanticsNodes().isNotEmpty()
        }
        setPlanSharing(true)
        compose.onNodeWithText("Chat").performClick()
        awaitText("Model · —")
        choosePlanModel("mini")
        compose.onNodeWithText("Message").performScrollTo().performTextInput("Plan a launch")
        compose.onNodeWithText("Start team review", substring = true).performScrollTo().performClick()
        awaitText("Test strategy")
        compose.onNodeWithText("1%").assertExists()
        compose.onNodeWithText("Next step").assertIsEnabled()
        compose.onNodeWithText("Stop future steps").performScrollTo().performClick()
        awaitText("Stopped")
        compose.onNodeWithText("Next step").assertDoesNotExist()
        val calls = requests.filter { it.path == "/api/commercial-work" }.map { org.json.JSONObject(it.body.readUtf8()) }
        assertEquals(listOf("step", "stop"), calls.map { it.getString("operation") })
        assertEquals(1, calls.map { it.getString("task") }.distinct().size)
        assertTrue(calls.all { it.getInt("budget") == 50000 && it.getString("kind") == "team" })
    }

    @Test
    fun accountUsageKenTeamStartsWithExplicitBudgetAndKeepsItsChosenModel() {
        fun plan(used: Int) = """{"period":"p","name":"Plus","end":2100000000000,"allowance":1000000,
            "used":$used,"pending":0,"remaining":${1000000 - used},"active":true,"models":["mini"]}"""
        answerAction = { request ->
            if (request.path == "/api/account-usage") {
                json("""{"account":"alice","unit":"microUSD","available":0,"expires":null,
                    "byokTodayUTC":{"settled":0,"pending":0},"commercial":${plan(0)}}""")
            } else {
                val input = org.json.JSONObject(request.body.clone().readUtf8())
                val result = when (input.getString("operation")) {
                    "step" -> """"role":"chief","total":4,"model":"mini","stopped":false,"reply":"Cutting capacity","continuation":"sealed","done":false"""
                    "status" -> """"stopped":false"""
                    else -> """"stopped":true"""
                }
                json("""{"account":"alice","task":"${input.getString("task")}","steps":1,"cost":10000,
                    "pending":0,"commercial":${plan(10000)},$result}""")
            }
        }
        mount(mobile = true) { AccountUsageButton(scene.session, "thread-fixture", "Chat", fromChat = true) }
        fun awaitText(label: String) = compose.waitUntil(10_000) {
            compose.onAllNodesWithText(label).fetchSemanticsNodes().isNotEmpty()
        }
        setPlanSharing(true)
        compose.onNodeWithText("Chat").performClick()
        awaitText("Model · —")
        compose.onNodeWithText("Message").performScrollTo().performTextInput("Plan a launch")
        val start = compose.onNodeWithText("Ken chooses the team and models", substring = true)
        start.assertIsEnabled()
        compose.onNodeWithText("Ask Ken for suggestions").performScrollTo().performClick()
        start.assertIsNotEnabled()
        compose.onNodeWithText("Competitors").performScrollTo().performTextInput("Vựa Mận")
        val area = compose.onNodeWithText("Service area · country, locality and delivery limits")
        area.performScrollTo().performTextInput("Bến Tre | VN")
        start.assertIsNotEnabled()
        area.performScrollTo().performTextReplacement("Bến Tre, VN")
        start.assertIsEnabled().performScrollTo().performClick()
        awaitText("Cutting capacity")
        compose.onNodeWithText("1%").assertExists()
        compose.onNodeWithText("Next step").assertIsEnabled()
        compose.onNodeWithText("Stop future steps").performScrollTo().performClick()
        awaitText("Stopped")
        compose.onNodeWithText("Next step").assertDoesNotExist()
        val calls = requests.filter { it.path == "/api/commercial-work" }.map { org.json.JSONObject(it.body.readUtf8()) }
        assertEquals(listOf("step", "stop"), calls.map { it.getString("operation") })
        assertEquals(1, calls.map { it.getString("task") }.distinct().size)
        assertTrue(calls.all { it.getInt("budget") == 200000 && it.getString("kind") == "kenTeam" && !it.has("model") })
        val brief = calls.first().getString("text")
        assertTrue(brief.contains("Competitors · Vựa Mận"))
        assertTrue(brief.contains("Plan a launch"))
        assertTrue(brief.contains("| Bến Tre, VN |"))
        assertFalse(brief.contains("◇"))
        assertFalse(calls.last().has("text"))
    }

    @Test
    fun accountUsageRequiresReselectionAfterPaidModelDisappears() {
        val reads = AtomicInteger()
        answerAction = {
            val models = if (reads.getAndIncrement() == 0) """["mini","nano"]""" else """["mini"]"""
            json("""{"account":"alice","unit":"microUSD","available":0,"expires":null,"byokTodayUTC":{"settled":0,"pending":0},"commercial":{"period":"p","name":"Plus","end":1234,"allowance":100,"used":0,"pending":0,"remaining":100,"active":true,"models":$models}}""")
        }
        mount(mobile = true) { AccountUsageButton(scene.session, "thread-fixture", "Chat", fromChat = true) }
        setPlanSharing(true)
        compose.onNodeWithText("Chat").performClick()
        awaitUsage("Model · —")
        choosePlanModel("nano")
        compose.onNodeWithText("Message").performScrollTo().performTextInput("Keep this draft")
        val draft = compose.onNodeWithText("Draft a reply using plan allowance")
        val chat = compose.onNodeWithText("Chat · Plus", substring = true)
        draft.assertIsEnabled()
        chat.assertIsEnabled()
        compose.onNodeWithText("Refresh balance and usage").performScrollTo().performClick()
        awaitUsage("Model · —")
        compose.onNodeWithText("Model · nano").assertDoesNotExist()
        draft.assertIsNotEnabled()
        chat.assertIsNotEnabled()
        compose.onNodeWithText("Keep this draft").assertExists()
        choosePlanModel("mini")
        draft.assertIsEnabled()
        chat.assertIsEnabled()
        assertTrue(requests.none { it.path?.startsWith("/api/commercial-") == true })
    }

    @Test
    fun accountUsageExhaustedWindowShowsRecoveryAndHidesPaidActions() {
        val plan = """{"period":"p","name":"Plus","end":2100000000000,"allowance":10000000,"used":500000,"pending":0,
            "remaining":9500000,"active":true,"models":["small"],"spendable":0,
            "windows":[{"hours":5,"limit":500000,"remaining":0,"nextAt":2000000000000},
            {"hours":168,"limit":2500000,"remaining":2000000,"nextAt":2000600000000}]}"""
        answerAction = {
            json("""{"account":"alice","unit":"microUSD","available":0,"expires":null,"byokTodayUTC":{"settled":0,"pending":0},"commercial":$plan}""")
        }
        mount(mobile = true) { AccountUsageButton(scene.session, "thread-fixture") }
        compose.onNodeWithText("Balance and usage").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("5 h · USD 0 / USD 0.5").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Available for AI").assertExists()
        compose.onNodeWithText("168 h · USD 2 / USD 2.5").assertExists()
        assertEquals(2, compose.onAllNodesWithText("Next partial reset", substring = true).fetchSemanticsNodes().size)
        compose.onNodeWithText("small").assertDoesNotExist()
        compose.onNodeWithText("Model · ", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Draft a reply using plan allowance").assertDoesNotExist()
        assertEquals(0, requests.count { it.path?.startsWith("/api/commercial-") == true })
    }

    @Test
    fun accountUsageRefreshReplacesTheNoticeAtTheSameBalance() {
        val threshold = AtomicInteger(25)
        answerAction = {
            val plan = """{"period":"p","name":"Plus","end":2100000000000,"allowance":10000000,"used":7900000,"pending":100000,
                "remaining":2000000,"active":true,"models":["small"],"noticeAt":${threshold.get()}}"""
            json("""{"account":"alice","unit":"microUSD","available":0,"expires":null,"byokTodayUTC":{"settled":0,"pending":0},"commercial":$plan}""")
        }
        mount(mobile = true) { AccountUsageButton(scene.session, "thread-fixture") }
        compose.onNodeWithText("Balance and usage").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("25%").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Usage alert").assertExists()
        compose.onNodeWithText("80%").assertExists()
        threshold.set(70)
        compose.onNodeWithText("Refresh balance and usage").performScrollTo().performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("70%").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("25%").assertDoesNotExist()
        compose.onNodeWithText("80%").assertExists()
        assertEquals(0, requests.count { it.path?.startsWith("/api/commercial-") == true })
    }

    @Test
    fun accountUsageSeparatesHoldsFromSettledCharges() {
        val plan = """{"period":"p","name":"Plus","end":2100000000000,"allowance":10000000,"used":7900000,"pending":1600000,
            "remaining":500000,"active":true,"models":["small"],"spendable":500000}"""
        answerAction = {
            json("""{"account":"alice","unit":"microUSD","available":0,"expires":null,"byokTodayUTC":{"settled":0,"pending":0},"commercial":$plan}""")
        }
        mount(mobile = true) { AccountUsageButton(scene.session, "thread-fixture") }
        compose.onNodeWithText("Balance and usage").performClick()
        val message = "Your allowance is nearly exhausted."
        compose.waitUntil(10_000) { compose.onAllNodesWithText(message).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("95%").assertExists()
        compose.onNodeWithText("USD 1.6").assertExists()
        compose.onNodeWithText("Your entire allowance is used or reserved.").assertDoesNotExist()
        assertEquals(0, requests.count { it.path?.startsWith("/api/commercial-") == true })
    }

    @Test
    fun accountUsageRefreshHidesOldAmountsWhenOwnerChanges() {
        val reads = AtomicInteger()
        answerAction = {
            val account = if (reads.getAndIncrement() == 0) "alice" else "bob"
            json("""{"account":"$account","unit":"microUSD","available":-1,"expires":null,"byokTodayUTC":{"settled":0,"pending":1234567}}""")
        }
        mount(mobile = true) { AccountUsageButton(scene.session, "thread-fixture") }
        compose.onNodeWithText("Balance and usage").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("USD -0.000001").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Pending reservation").assertExists()
        compose.onNodeWithText("USD 1.234567").assertExists()
        compose.onNodeWithText("Refresh balance and usage").performScrollTo().performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Balance and usage are unavailable.", substring = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("USD -0.000001").assertDoesNotExist()
        compose.onNodeWithText("USD 0").assertDoesNotExist()
        assertEquals("USD -0,000001", usageAmount(-1, java.util.Locale.forLanguageTag("vi-VN")))
    }

    @Test
    fun `managed schedule displays the exact quote and sends consent only on confirmation`() {
        val empty = """{"schedules":[],"runs":[]}"""
        val quoteCount = AtomicInteger()
        answerAction = { request ->
            when(request.path) {
                "/api/ai-routines/quote" -> {
                    val revision = quoteCount.incrementAndGet()
                    val cost = 12500 * revision
                    json("""{"model":"fixture-model","quoteId":"quote-$revision","perRunMicros":$cost,"totalMicros":$cost,"nextAt":20000,"expires":90000}""")
                }
                "/api/ai-routines/receipt" -> json("""{"schedule":null}""")
                else -> json(empty)
            }
        }
        mount(mobile=true) { ManagedAiScheduleButton(scene.session,"thread-fixture") }
        openAccountPanel("Scheduled AI", "/api/ai-routines/list")
        compose.waitUntil(10000) { compose.onAllNodesWithText("Instruction for the AI").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Instruction for the AI").performTextInput("fixture prompt")
        compose.onNodeWithText("Review schedule and cost").performScrollTo().performClick()
        compose.waitUntil(10000) { compose.onAllNodesWithText("Authorize schedule").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("external AI provider",substring=true).assertExists()
        compose.onNodeWithText("charges continue after you sign out", substring = true).assertExists()
        compose.onNodeWithText("Maximum total: USD 0.0125").assertExists()
        compose.onNodeWithText("Authorization expires:",substring=true).assertExists()
        compose.onNodeWithText("Cancel").performClick()
        assertTrue(requests.none {it.path=="/api/ai-routines/enable"})
        compose.onNodeWithText("Review schedule and cost").performScrollTo().performClick()
        compose.waitUntil(10000) { compose.onAllNodesWithText("Authorize schedule").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Maximum total: USD 0.025").assertExists()
        compose.onNodeWithText("Authorize schedule").performClick()
        compose.waitUntil(10000) { requests.any {it.path=="/api/ai-routines/enable"} }
        val saved=org.json.JSONObject(requests.single {it.path=="/api/ai-routines/enable"}.body.readUtf8())
        assertEquals("alice",saved.getString("account"))
        val quotes = requests.filter { it.path == "/api/ai-routines/quote" }
        assertEquals(2, quotes.size)
        quotes.forEach {
            val input = org.json.JSONObject(it.body.clone().readUtf8())
            assertEquals("alice", input.getString("account"))
            assertEquals(true, input.get("afterLogout"))
            assertFalse(input.has("consent"))
        }
        assertEquals("schedule-managed-ai-account",saved.getString("consent"))
        assertEquals(25000, saved.getInt("perRunMicros"))
        assertEquals(25000, saved.getInt("totalMicros"))
        assertEquals("quote-2",saved.getString("quoteId"))
        assertEquals(90000,saved.getInt("expires"))
    }

    @Test
    fun `server active grant remains revocable despite device time past expiry`() {
        answerAction = { json("""{"schedules":[{"id":"r","prompt":"daily","time":"09:00","timeZone":"UTC","model":"fixture","remaining":1,"active":1,"version":2,"expires":1,"cap":100}],"runs":[]}""") }
        mount(mobile=true) { ManagedAiScheduleButton(scene.session,"thread-fixture") }
        openAccountPanel("Scheduled AI", "/api/ai-routines/list")
        compose.waitUntil(10000) { compose.onAllNodesWithText("Stop future runs").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Stop future runs").performClick()
        compose.waitUntil(10000) { requests.any {it.path=="/api/ai-routines/revoke"} }
    }

    @Test
    fun `replacing the client under the same id closes the old instruction editor`() {
        answerAction = { json("""{"schedules":[],"runs":[]}""") }
        val replacing=CompletableDeferred<Unit>()
        val resume=CompletableDeferred<Unit>()
        mount(mobile=true,beforeConnectionSave={replacing.complete(Unit);resume.await()}) {
            ManagedAiScheduleButton(scene.session,"thread-fixture")
        }
        openAccountPanel("Scheduled AI", "/api/ai-routines/list")
        compose.waitUntil(10000) { compose.onAllNodesWithText("Instruction for the AI").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Instruction for the AI").performTextInput("alice private instruction")
        compose.runOnIdle {assertTrue(scene.session.updateAddress(requireNotNull(scene.session.connection.value?.baseUrl).toString()))}
        compose.waitUntil(10000) {replacing.isCompleted}
        compose.runOnIdle {resume.complete(Unit)}
        compose.waitUntil(10000) { compose.onAllNodesWithText("alice private instruction").fetchSemanticsNodes().isEmpty() }
        assertTrue(requests.none {it.path=="/api/ai-routines/enable"})
    }

    @Test
    fun `failed poll hides a draft until the same account is verified again`() {
        val offline=java.util.concurrent.atomic.AtomicBoolean(false)
        answerAction = { if (offline.get()) MockResponse().setResponseCode(503) else json("""{"schedules":[],"runs":[]}""") }
        mount(mobile=true) { ManagedAiScheduleButton(scene.session,"thread-fixture") }
        openAccountPanel("Scheduled AI", "/api/ai-routines/list")
        compose.waitUntil(10000) {compose.onAllNodesWithText("Instruction for the AI").fetchSemanticsNodes().isNotEmpty()}
        compose.onNodeWithText("Instruction for the AI").performTextInput("unsubmitted instruction")
        offline.set(true);compose.onNodeWithText("Refresh").performClick()
        compose.waitUntil(10000) {compose.onAllNodesWithText("Instruction for the AI").fetchSemanticsNodes().isEmpty()}
        assertTrue(compose.onAllNodesWithText("unsubmitted instruction").fetchSemanticsNodes().isEmpty())
        offline.set(false);compose.onNodeWithText("Refresh").performClick()
        compose.waitUntil(10000) {compose.onAllNodesWithText("unsubmitted instruction").fetchSemanticsNodes().isNotEmpty()}
        assertTrue(requests.none {it.path=="/api/ai-routines/enable"})
    }

    @Test
    @Config(qualifiers = "w390dp-h844dp")
    fun `native Today shows completed chats and defers deletion for Undo and uses the displayed revision`() {
        answerAction = { request ->
            if (request.path == "/api/reminders/remove") {
                reminderListing = """{"account":"alice","revision":8,"reminders":[]}"""
            }
            json(reminderListing)
        }
        mount(mobile = true, startStream = true) { NativeTodayButton(scene.session, "thread-fixture") }
        openAccountPanel("Today and reminders", "/api/reminders")
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Finished chat", substring = true).fetchSemanticsNodes().isNotEmpty() }
        val warning = compose.onNodeWithText("Removing this daily reminder also deletes its recorded occurrences from your account.")
        compose.mainClock.advanceTimeBy(1_000)
        compose.onNode(hasScrollAction()).performTouchInput { swipeUp() }
        warning.performScrollTo()
        compose.mainClock.advanceTimeBy(1_000)
        warning.assertIsDisplayed()
        compose.onNodeWithText("Remove Morning").performScrollTo().assertIsDisplayed().performClick()
        compose.onNodeWithText("Undo removal within 10 seconds").assertExists()
        compose.mainClock.advanceTimeBy(5_000)
        assertTrue(requests.none { it.path == "/api/reminders/remove" })
        compose.onNodeWithText("Undo removal within 10 seconds").performScrollTo().assertIsDisplayed().performClick()
        compose.mainClock.advanceTimeBy(10_100)
        assertTrue(requests.none { it.path == "/api/reminders/remove" })
        compose.onNodeWithText("Remove Morning").performClick()
        assertTrue(requests.none { it.path == "/api/reminders/remove" })
        compose.onNodeWithText("Undo removal within 10 seconds").assertExists()
        compose.mainClock.advanceTimeBy(10_100)
        compose.onNodeWithText("Undo removal within 10 seconds").assertDoesNotExist()
        compose.waitUntil(5_000) {
            compose.onAllNodesWithText("No daily reminders.").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithText("Remove Morning").assertDoesNotExist()
        val body = requests.single { it.path == "/api/reminders/remove" }.body.readUtf8()
        assertTrue(body.contains("\"revision\":7") && body.contains("\"account\":\"alice\"") && body.contains("fixture-id"))
    }

    @Test
    fun webChatsRouteOpensOnlyFromQuickSwitchAndPreservesDetailLink() {
        val id = "48c6698d-83eb-4ae4-9cd6-74bd014a16c0"
        answerAction = { request ->
            when (request.path) {
                "/api/account-history" -> json("""{"threads":[{"id":"$id","title":"Stored web chat","updated":1000}]}""")
                "/api/account-history?thread=$id" -> json("""{"messages":[{"id":"reply","at":1000,"role":"bot","text":"Local fixture reply"}]}""")
                else -> MockResponse().setResponseCode(404)
            }
        }
        mount(mobile = true, startStream = true) { RosterShortcuts {} }
        compose.onNodeWithText("Web chats").assertDoesNotExist()
        compose.onNodeWithTag("roster-shortcuts").performClick()
        compose.onNodeWithText("Web chats").assertIsDisplayed()
        assertTrue(requests.none { it.path?.startsWith("/api/account-history") == true })
        compose.onNodeWithText("Web chats").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Stored web chat").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Stored web chat").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Local fixture reply").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText(compose.activity.getString(R.string.ui_continue) + " ↗").assertIsDisplayed()
        assertTrue(requests.none { it.method != "GET" })
    }

    @Test
    fun webChatsAreHiddenForPairedComputers() {
        mount { RosterShortcuts {} }
        compose.onNodeWithTag("roster-shortcuts").performClick()
        compose.onNodeWithText("Web chats").assertDoesNotExist()
    }

    @Test
    fun webChatsAreHiddenForPlanOnlyAccounts() {
        mount(mobile = true, startStream = true, planOnly = true) { RosterShortcuts {} }
        compose.onNodeWithTag("roster-shortcuts").performClick()
        compose.onNodeWithText("Web chats").assertDoesNotExist()
    }

    @Test
    fun offlineMessagesAndSchedulesHaveIndependentCloseButtons() {
        mount(mobile = true) {
            androidx.compose.foundation.layout.Column {
                AccountTranscriptButton(scene.session, "thread-fixture")
                ManagedAiScheduleButton(scene.session, "thread-fixture")
            }
        }
        for (label in listOf("Web chats", "Scheduled AI")) {
            compose.onNodeWithText(label).performClick()
            val close = compose.onNodeWithContentDescription("Close")
            close.assertIsDisplayed().performClick()
            close.assertDoesNotExist()
            compose.onNodeWithText(label).assertIsDisplayed()
        }
    }

    @Test
    fun dismissingUpdatesNeverOpensAConversation() {
        val visible = androidx.compose.runtime.mutableStateOf(true)
        mount(mobile = true) {
            if (visible.value) UpdatesSheet(onOpen = { error("Opened a conversation") }, onDismiss = { visible.value = false })
        }
        compose.onNodeWithText("Updates").assertExists()
        compose.onNodeWithContentDescription("Close").performClick()
        compose.onNodeWithText("Updates").assertDoesNotExist()
    }

    @Test
    fun closingAgentAndGroupFormsCanBeCanceledWithoutLosingTheirName() {
        val conn = requireNotNull(Connection.parse("https://qa.invalid")).copy(
            id = "mobile-" + "a".repeat(64), serverEnvironmentId = "startupbot-mobile:https://qa.invalid",
        )
        val scope = AccountWorkspaceScope(conn.id, requireNotNull(PhoneTwinOwner.from(conn)), 1, 1)
        val workspace = AccountAgentWorkspace(scope, "alice", 1, AccountAgentCapabilities(1, emptyList(), true), emptyList())
        val step = androidx.compose.runtime.mutableIntStateOf(0)
        mount(mobile = true) {
            when (step.intValue) {
                0 -> AccountAgentCreateSheet(workspace, onCreated = { error("Unexpected creation") }) { step.intValue = 1 }
                1 -> AccountGroupCreateSheet(workspace, onCreated = { error("Unexpected creation") }) { step.intValue = 2 }
            }
        }
        for (title in listOf("New AI Agent", "New group")) {
            val heading = compose.onNode(hasText(title) and androidx.compose.ui.test.SemanticsMatcher.keyIsDefined(
                androidx.compose.ui.semantics.SemanticsProperties.Heading,
            ))
            heading.assertExists()
            compose.onNode(hasSetTextAction()).performTextReplacement("Draft")
            compose.onNodeWithContentDescription("Close").performClick()
            compose.onNodeWithText("Cancel").performClick()
            compose.onNode(hasSetTextAction()).assertTextContains("Draft")
            compose.onNodeWithContentDescription("Close").performClick()
            compose.onNodeWithText("Discard changes").performClick()
            heading.assertDoesNotExist()
            compose.onNode(hasSetTextAction() and hasText("Draft")).assertDoesNotExist()
        }
    }

    @Test
    fun editableSheetsGuardBusyWritesAndAskBeforeDiscardingAnEdit() {
        val visible = androidx.compose.runtime.mutableStateOf(true)
        val busy = androidx.compose.runtime.mutableStateOf(true)
        mount(mobile = true) {
            if (visible.value) {
                EditableSheet(busy.value, edited = true, onClose = { visible.value = false }) { close ->
                    DismissibleSheetTitle("Test draft", close, enabled = !busy.value)
                }
            }
        }
        val close = compose.onNodeWithContentDescription("Close")
        close.assertIsNotEnabled().performClick()
        compose.onNodeWithText("Discard unsaved changes?").assertDoesNotExist()
        compose.runOnIdle { busy.value = false }
        close.assertIsEnabled().performClick()
        compose.onNodeWithText("Discard unsaved changes?").assertExists()
        compose.onNodeWithText("Cancel").performClick()
        compose.onNodeWithText("Test draft").assertExists()
        close.performClick()
        compose.onNodeWithText("Discard changes").performClick()
        compose.onNodeWithText("Test draft").assertDoesNotExist()
    }

    @Test
    fun closingTodayUsingTheHeaderPreservesAnUncommittedRemoval() {
        mount(mobile = true, startStream = true) { NativeTodayButton(scene.session, "thread-fixture") }
        openAccountPanel("Today and reminders", "/api/reminders")
        awaitUsage("Remove Morning")
        compose.onNodeWithText("Remove Morning").performScrollTo().performClick()
        compose.onNodeWithText("Undo removal within 10 seconds").assertExists()
        val close = compose.onNodeWithContentDescription("Close")
        close.performScrollTo().assertIsEnabled().performClick()
        compose.onNodeWithText("Undo removal within 10 seconds").assertDoesNotExist()
        compose.mainClock.advanceTimeBy(10_100)
        assertTrue(requests.none { it.path == "/api/reminders/remove" })
        openAccountPanel("Today and reminders", "/api/reminders")
        awaitUsage("Remove Morning")
    }

    @Test
    fun `native Today cancels pending removal when the screen closes`() {
        val visible = androidx.compose.runtime.mutableStateOf(true)
        mount(mobile = true, startStream = true) { if (visible.value) NativeTodayButton(scene.session, "thread-fixture") }
        openAccountPanel("Today and reminders", "/api/reminders")
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Remove Morning").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Remove Morning").performClick()
        compose.onNodeWithText("Undo removal within 10 seconds").assertExists()
        compose.runOnIdle { visible.value = false }
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(10_100)
        assertTrue(requests.none { it.path == "/api/reminders/remove" })
    }

    @Test
    fun `native Today refreshes a conflicting revision and requires a fresh create confirmation`() {
        val revisionConflict = AtomicInteger()
        answerAction = {
            if (revisionConflict.getAndIncrement() == 0) {
                reminderListing = """{"account":"alice","revision":8,"reminders":[]}"""
                MockResponse().setResponseCode(409)
            } else json("""{"account":"alice","revision":9,"reminders":[]}""")
        }
        mount(mobile = true, startStream = true) { NativeTodayButton(scene.session, "thread-fixture") }
        compose.waitUntil(5_000) { scene.session.mobileDraftGuard("thread-fixture") != null }
        compose.waitForIdle()
        openAccountPanel("Today and reminders", "/api/reminders")
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Add daily reminder").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Add daily reminder").performClick()
        compose.onNodeWithText("Reminder title").performTextInput("Sales review")
        // A fast conflict can arrive before Compose draws the saving state.
        val beforeSave = compose.mainClock.currentTime
        compose.mainClock.autoAdvance = false
        try {
            compose.onAllNodesWithText("Add daily reminder").onLast().performClick()
            compose.waitUntil(5_000) {
                compose.mainClock.advanceTimeBy(1, ignoreFrameDuration = true)
                compose.waitForIdle()
                revisionConflict.get() == 1
            }
            compose.waitForIdle()
        } finally {
            compose.mainClock.autoAdvance = true
        }
        compose.waitUntil(5_000) {
            compose.onAllNodesWithText("Could not confirm", substring = true).fetchSemanticsNodes().isNotEmpty() &&
                compose.onAllNodesWithText("Add daily reminder").fetchSemanticsNodes().size == 1
        }
        assertTrue(compose.mainClock.currentTime - beforeSave < 15_000, "Refresh must not wait for the periodic poll")
        val afterCreate = requests.dropWhile { it.path != "/api/reminders/create" }
        assertTrue(afterCreate.any { it.path == "/api/reminders" })
        assertEquals(1, revisionConflict.get())
        compose.onNodeWithText("Add daily reminder").performClick()
        compose.onAllNodesWithText("Add daily reminder").onLast().performClick()
        compose.waitUntil(5_000) {
            compose.waitForIdle()
            revisionConflict.get() == 2
        }
        val bodies = requests.filter { it.path == "/api/reminders/create" }.map { org.json.JSONObject(it.body.readUtf8()) }
        assertEquals(listOf(7,8), bodies.map { it.getInt("revision") })
        assertEquals(1, bodies.map { it.getString("id") }.distinct().size)
        assertTrue(bodies.all { it.getString("account") == "alice" && it.getString("time") == "09:00" })
    }

    @Test
    fun `native Today retains edits across a conflict and requires fresh confirmation`() {
        reminderListing = reminderListing.replace("\"revision\":7", "\"canEdit\":true,\"revision\":7")
        val attempts = AtomicInteger()
        answerAction = {
            if (attempts.incrementAndGet() == 1) {
                reminderListing = reminderListing.replace("Morning", "Peer").replace("\"revision\":7", "\"revision\":8")
                MockResponse().setResponseCode(409)
            } else json(reminderListing)
        }
        mount(mobile = true, startStream = true) { NativeTodayButton(scene.session, "thread-fixture") }
        openAccountPanel("Today and reminders", "/api/reminders")
        compose.waitUntil(10000) { compose.onAllNodesWithText("Edit Morning").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Edit Morning").performClick()
        compose.onNodeWithText("Reminder title").performTextReplacement("My draft")
        compose.onNodeWithText("Daily time (HH:mm)").performTextReplacement("18:45")
        compose.onNodeWithText("Time zone (e.g. Asia/Tokyo)").performTextReplacement("Asia/Tokyo")
        compose.onNodeWithText("Save changes").performClick()
        compose.waitUntil(10000) { compose.onAllNodesWithText("Edit Peer").fetchSemanticsNodes().isNotEmpty() }
        assertEquals(1, attempts.get())
        compose.onNodeWithText("Edit Peer").performClick()
        compose.onNodeWithText("My draft").assertExists()
        compose.onNodeWithText("Save changes").performClick()
        compose.waitUntil(10000) {
            compose.waitForIdle()
            attempts.get() == 2
        }
        val bodies = requests.filter { it.path == "/api/reminders/update" }.map { org.json.JSONObject(it.body.readUtf8()) }
        assertEquals(listOf(7, 8), bodies.map { it.getInt("revision") })
        assertTrue(bodies.all { it.getString("account") == "alice" && it.getString("id") == "fixture-id" &&
            it.getString("title") == "My draft" && it.getString("time") == "18:45" && it.getString("timeZone") == "Asia/Tokyo" })
    }

    @Test fun todayRetainsEditsAfterLateSuccessAcrossReconnect() = todayLateEdit(200)
    @Test fun todayRetainsEditsAfterLateUnauthorizedAcrossReconnect() = todayLateEdit(401)

    private fun todayLateEdit(oldStatus: Int) {
        reminderListing = reminderListing.replace("\"revision\":7", "\"canEdit\":true,\"revision\":7")
        val held = CountDownLatch(1)
        val release = CountDownLatch(1)
        val expired = AtomicBoolean(false)
        answerAction = { request ->
            if (request.path != "/api/reminders/update") {
                MockResponse().setResponseCode(404)
            } else {
                held.countDown()
                if (!release.await(15, TimeUnit.SECONDS)) {
                    expired.set(true)
                    MockResponse().setResponseCode(504)
                } else if (oldStatus == 401) {
                    MockResponse().setResponseCode(401)
                } else {
                    json(reminderListing.replace("\"revision\":7", "\"revision\":8").replace("Morning", "My draft"))
                }
            }
        }
        mount(mobile = true, startStream = true) { NativeTodayButton(scene.session, "thread-fixture") }
        val epoch = scene.session.clientEpoch.value
        openAccountPanel("Today and reminders", "/api/reminders")
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Edit Morning").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Edit Morning").performClick()
        compose.onNodeWithText("Reminder title").performTextReplacement("My draft")
        compose.onNodeWithText("Daily time (HH:mm)").performTextReplacement("18:45")
        compose.onNodeWithText("Time zone (e.g. Asia/Tokyo)").performTextReplacement("Asia/Tokyo")
        try {
            compose.onNodeWithText("Save changes").performClick()
            compose.waitUntil(5_000) {
                compose.waitForIdle()
                held.count == 0L
            }
            compose.runOnIdle {
                scene.session.disconnect()
                scene.session.connect()
            }
            awaitTodayStream(2)
            assertEquals(epoch, scene.session.clientEpoch.value)
            assertFalse(expired.get())
        } finally {
            release.countDown()
        }
        compose.waitUntil(5_000) {
            compose.onAllNodesWithText("Could not confirm", substring = true).fetchSemanticsNodes().isNotEmpty() &&
                compose.onAllNodesWithText("Edit Morning").fetchSemanticsNodes().isNotEmpty() && scene.httpIdle
        }
        compose.onNodeWithText("Edit Morning").performClick()
        compose.onNodeWithText("My draft").assertExists()
        compose.onNodeWithText("18:45").assertExists()
        compose.onNodeWithText("Asia/Tokyo").assertExists()
        assertFalse(expired.get())
        assertEquals(Session.Status.Live, scene.session.status.value)
        assertEquals(listOf("/api/reminders/update"), requests.filter { it.method == "POST" }.map { it.path })
    }

    @Test
    fun `native Today normalizes GMT device zone for schedules`() {
        assertEquals("UTC", mobileScheduleTimeZone("GMT"))
        assertEquals("Asia/Ho_Chi_Minh", mobileScheduleTimeZone("Asia/Ho_Chi_Minh"))
    }

    @Test
    fun `native Today releases a cancelled save after the client changes under the same connection ID`() {
        fun removeMorning() {
            compose.mainClock.advanceTimeBy(1_000)
            compose.onNode(hasScrollAction()).performTouchInput { swipeUp() }
            val remove = compose.onNodeWithText("Remove Morning")
            remove.performScrollTo()
            compose.mainClock.advanceTimeBy(1_000)
            remove.assertIsDisplayed().performClick()
        }
        val replacing = CompletableDeferred<Unit>()
        val resume = CompletableDeferred<Unit>()
        mount(mobile = true, startStream = true, beforeConnectionSave = { replacing.complete(Unit); resume.await() }) {
            NativeTodayButton(scene.session, "thread-fixture")
        }
        openAccountPanel("Today and reminders", "/api/reminders")
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Remove Morning").fetchSemanticsNodes().isNotEmpty() }
        removeMorning()
        assertFalse(replacing.isCompleted)
        compose.runOnIdle { assertTrue(scene.session.updateAddress(requireNotNull(scene.session.connection.value?.baseUrl).toString())) }
        compose.waitUntil(5_000) { replacing.isCompleted }
        compose.mainClock.advanceTimeBy(10_100)
        compose.runOnIdle { resume.complete(Unit) }
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Remove Morning").fetchSemanticsNodes().isEmpty() }
        assertTrue(requests.none { it.path == "/api/reminders/remove" })
        assertEquals("thread-fixture", scene.session.connection.value?.id)
        awaitTodayStream(2)
        openAccountPanel("Today and reminders", "/api/reminders")
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Remove Morning").fetchSemanticsNodes().isNotEmpty() }
        removeMorning()
        compose.onNodeWithText("Undo removal within 10 seconds").performScrollTo().assertIsDisplayed().performClick()
        compose.mainClock.advanceTimeBy(10_100)
        compose.onNodeWithText("Remove Morning").assertExists()
        assertTrue(requests.none { it.path == "/api/reminders/remove" })
    }

    @Test
    fun `the header switches exact threads and restores each typed draft until Back`() {
        val initial = Destination.Chat(Chat.BotChat(fixture).target)
        val navigator = CompanionNavigator(listOf(Destination.Roster, initial))
        mount {
            when (val destination = navigator.current) {
                is Destination.Conversation -> ChatScreen(
                    destination = destination,
                    onResolved = { navigator.selectTask(destination, it) },
                    onBack = navigator::pop,
                    onOpenComputer = {},
                    onOpenOverview = {},
                    retainsDraft = navigator::retainsChatDraft,
                )
                else -> Text("Fixture Home")
            }
        }

        compose.onNode(hasSetTextAction()).performTextInput("Draft for the first thread")
        compose.onNodeWithText("First thread").performClick()
        compose.onNodeWithText("Second thread").performClick()
        compose.waitUntil(5_000) { (navigator.current as? Destination.Chat)?.target?.threadId == "second" }
        compose.onNode(hasSetTextAction()).assertTextEquals("")
        compose.onNode(hasSetTextAction()).performTextInput("Draft for the second thread")
        compose.onNodeWithText("Second thread").performClick()
        compose.onNodeWithText("First thread").performClick()
        compose.waitUntil(5_000) { (navigator.current as? Destination.Chat)?.target?.threadId == "first" }
        compose.onNode(hasSetTextAction()).assertTextEquals("Draft for the first thread")
        assertEquals("Draft for the second thread", scene.environment.chatDrafts.get("second")?.text)
        assertEquals("first", scene.session.state.value.bot(fixture.id)?.threadId)
        assertTrue(requests.none { it.method == "POST" && it.path?.contains("/tasks/") == true })

        compose.onNodeWithContentDescription("Back").performClick()
        compose.onNodeWithText("Fixture Home").assertIsDisplayed()
        assertNull(scene.environment.chatDrafts.get("first"))
        assertNull(scene.environment.chatDrafts.get("second"))
    }

    @Test
    fun quickSwitchKeepsFavoritesSeparateFromRecentsAndServerPins() {
        val navigator = CompanionNavigator()
        mount {
            when (val destination = navigator.current) {
                is Destination.Conversation -> ChatScreen(
                    destination, onResolved = { navigator.selectTask(destination, it) },
                    onBack = navigator::pop, onOpenComputer = {}, onOpenOverview = {},
                )
                else -> RosterScreen(navigator)
            }
        }
        fun showSwitch() {
            compose.onNodeWithContentDescription("Quick switch").performClick()
            compose.waitUntil(5_000) { compose.onAllNodesWithText("Second thread").fetchSemanticsNodes().isNotEmpty() }
        }
        showSwitch()
        compose.onNodeWithContentDescription("Add to favorites, First thread").performClick()
        compose.onNodeWithText("Favorites on this device").assertIsDisplayed()
        compose.onNodeWithText("Second thread").performClick()
        compose.waitUntil(5_000) { (navigator.current as? Destination.Chat)?.target?.threadId == "second" }
        compose.onNodeWithContentDescription("Back").performClick()
        showSwitch()
        compose.onNodeWithText("Recently opened").assertIsDisplayed()
        compose.onNodeWithText("Clear recents").assertDoesNotExist()
        compose.onNodeWithTag("switch.recent.menu").performClick()
        compose.onNodeWithText("Clear recents").performClick()
        compose.onNodeWithText("Recently opened").assertDoesNotExist()
        compose.onNodeWithContentDescription("Remove from favorites, First thread").performClick()
        compose.onNodeWithText("Favorites on this device").assertDoesNotExist()
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_done)).performClick()
        compose.onNodeWithContentDescription("Settings").performClick()
        compose.runOnIdle { assertEquals(Destination.Settings, navigator.current) }
        assertTrue(requests.none { it.method == "PATCH" || it.path?.endsWith("/scoped-messages") == true })
    }

    @Test
    fun quickSwitchRespectsDesktopClosuresAndSnoozes() {
        val prefs = compose.activity.getSharedPreferences("shortcut-filter", 0)
        val connection = Connection(id = "filter-test", name = "Lab", host = "127.0.0.1", port = 443)
        val store = com.openmausbot.companion.storage.ThreadShortcuts(prefs, connection)
        val tasks = CompanionJson.decodeFromString<List<BotTask>>(
            """[
            {"threadId":"bot","title":"bot","createdAt":1,"closedBy":{"botId":"pm","name":"Parker","at":2}},
            {"threadId":"room","title":"room","createdAt":1,"closedAt":5,"closedBy":{"kind":"person","id":"p","name":"Pat"}},
            {"threadId":"closed-at","title":"Timestamp only","createdAt":1,"closedAt":5},
            {"threadId":"until-active","title":"until-active","createdAt":1,"snoozedUntil":0},
            {"threadId":"future","title":"future","createdAt":1,"snoozedUntil":4102444800000},
            {"threadId":"expired","title":"expired","createdAt":1,"snoozedUntil":1},
            {"threadId":"pinned","title":"pinned","createdAt":1,"pinned":true,"snoozedUntil":0},
            {"threadId":"archived","title":"archived","createdAt":1,"pinned":true,"archivedAt":0},
            {"threadId":"routine","title":"routine","createdAt":1,"pinned":true,"routineRunId":"id"}
            ]""",
        )
        val state = com.openmausbot.companion.core.CompanionState(bots = listOf(fixture.copy(tasks = tasks)))
        val timed = store.timedTasks(state)
        fun deadline(now: Long) = com.openmausbot.companion.core.nextSnoozeExpiry(timed, now)
        assertEquals(listOf("pinned"), store.entries(state, 0).map { it.title })
        assertEquals(1L, deadline(0))
        assertEquals(listOf("expired", "pinned"), store.entries(state, 1).map { it.title })
        assertEquals(4_102_444_800_000L, deadline(1))
        assertEquals(listOf("future", "expired", "pinned"), store.entries(state, 4_102_444_800_000L).map { it.title })
        assertEquals(null, deadline(4_102_444_800_000L))
    }

    @Test
    fun replacementPairingDoesNotInheritSharedThreadSelections() {
        val prefs = compose.activity.getSharedPreferences("shortcut-pairing", 0)
        prefs.edit().clear().commit()
        val legacy = Connection(id = "same", name = "Lab", host = "127.0.0.1", port = 443, serverEnvironmentId = "env")
        val chat = Chat.BotChat(fixture)
        fun restore(value: Connection) = CompanionJson.decodeFromString<Connection>(
            CompanionJson.encodeToString(Connection.serializer(), value),
        )
        for (prior in listOf(legacy, legacy.forNewPairing())) {
            val original = ThreadShortcuts(prefs, prior)
            original.visited(chat)
            val key = original.recent.single()
            original.toggle(key)
            val restored = ThreadShortcuts(prefs, restore(prior))
            assertEquals(listOf(key), restored.saved)
            assertEquals(listOf(key), restored.recent)
            val replacement = prior.forNewPairing()
            assertEquals(prior.id, replacement.id)
            assertTrue(replacement.localPairingId != prior.localPairingId)
            val next = ThreadShortcuts(prefs, replacement)
            assertTrue(next.recent.isEmpty() && next.saved.isEmpty())
            next.visited(chat)
            assertTrue(next.recent.single() != key)
            val reopened = ThreadShortcuts(prefs, restore(replacement))
            assertEquals(next.recent, reopened.recent)
            assertTrue(reopened.saved.isEmpty())
        }
    }

    @Test
    fun quickSwitchStoresOnlyScopedKeysAndRejectsRemovedWork() {
        val prefs = compose.activity.getSharedPreferences("shortcut-fixture", 0)
        prefs.edit().clear().commit()
        val a = Connection(id = "private-id", name = "Lab", host = "127.0.0.1", port = 443)
        val store = com.openmausbot.companion.storage.ThreadShortcuts(prefs, a)
        val first = Chat.BotChat(fixture)
        store.visited(first)
        store.visited(first)
        assertEquals(1, store.recent.size)
        val shortcut = store.recent.single()
        store.toggle(shortcut)
        assertEquals(listOf(shortcut), com.openmausbot.companion.storage.ThreadShortcuts(prefs, a).saved)
        val other = com.openmausbot.companion.storage.ThreadShortcuts(prefs, a.copy(serverEnvironmentId = "other"))
        assertTrue(other.saved.isEmpty() && other.recent.isEmpty())
        val state = com.openmausbot.companion.core.CompanionState(bots = listOf(fixture))
        assertTrue(store.entries(state).any { it.id == shortcut })
        assertTrue(store.entries(state.copy(bots = listOf(fixture.copy(hidden = true)))).isEmpty())
        assertTrue(store.entries(state.copy(bots = listOf(fixture.copy(tasks = emptyList())))).isEmpty())
        assertEquals(shortcut, store.entries(state.copy(bots = listOf(fixture.copy(tasks = null)))).single().id)
        val task = fixture.tasks!!.first()
        val hidden = listOf(task.copy(archivedAt = 0.0), task.copy(threadId = "work", routineRunId = "run"))
        assertTrue(store.entries(state.copy(bots = listOf(fixture.copy(tasks = hidden)))).isEmpty())
        assertTrue(store.entries(state.copy(bots = emptyList())).isEmpty())
        repeat(12) { store.visited(Chat.BotChat(fixture.copy(threadId = "private-thread-$it"))) }
        assertEquals(8, store.recent.size)
        assertTrue("private-" !in prefs.all.toString() && "First thread" !in prefs.all.toString())
        store.clearRecent()
        assertTrue(store.recent.isEmpty())
        assertEquals(listOf(shortcut), store.saved)
        store.visited(first)
        other.visited(first)
        store.forget()
        assertTrue(store.saved.isEmpty() && store.recent.isEmpty())
        assertEquals(1, other.recent.size)
    }

    @Test
    fun cancelingNotesDismissalRetainsTheDraftAndDiscardDoesNotSubmitIt() {
        mount { ReviewShelf(scene.session, scene.session.state.value) { error("Unexpected navigation") } }
        compose.onNodeWithText("Pinned · Notes").performClick()
        awaitUsage("Review fixture")
        val editor = compose.onNode(hasSetTextAction())
        val pinned = compose.onNodeWithText("Review fixture")
        pinned.assertIsEnabled()
        editor.performScrollTo().performTextReplacement("Keep this note")
        pinned.performScrollTo().assertIsNotEnabled()
        val close = compose.onNodeWithContentDescription("Close")
        close.performClick()
        val keepEditing = compose.onNodeWithTag("discard-edits-cancel")
        keepEditing.assertTextEquals(compose.activity.getString(R.string.ui_cancel)).assertIsDisplayed().performClick()
        keepEditing.assertDoesNotExist()
        editor.assertTextContains("Keep this note")
        close.performClick()
        compose.onNodeWithText("Discard changes").performClick()
        editor.assertDoesNotExist()
        assertEquals(listOf("GET"), requests.filter { it.path == "/api/workspace-review" }.map { it.method })
    }

    @Test
    fun deniedReviewClearsTheShelfWithoutSigningOutOrDiscardingRecoverableEdits() {
        val saves = AtomicInteger()
        answerAction = { request ->
            if (request.path != "/api/workspace-review") MockResponse().setResponseCode(404)
            else MockResponse().setResponseCode(if (saves.incrementAndGet() == 1) 409 else 403)
        }
        mount { ReviewShelf(scene.session, scene.session.state.value) { error("Unexpected navigation") } }
        val shelf = compose.onNodeWithText("Pinned · Notes")
        shelf.performClick()
        awaitUsage("Review fixture")
        val editor = compose.onNode(hasSetTextAction())
        editor.performScrollTo().performTextReplacement("Private draft")
        val save = compose.onNodeWithText("Save")
        save.performScrollTo().performClick()
        awaitUsage("Failed")
        editor.assertTextContains("Private draft")
        compose.onNodeWithText("Cancel").assertIsEnabled()
        compose.onNodeWithText("Refresh").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Failed").fetchSemanticsNodes().isEmpty() }
        save.performScrollTo().performClick()
        compose.waitUntil(5_000) { compose.onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithText("Review fixture").assertDoesNotExist()
        assertEquals(2, saves.get())
        assertEquals(Session.Status.Live, scene.session.status.value)
        shelf.performClick()
        awaitUsage("Review fixture")
        compose.onNodeWithText("Private draft").assertDoesNotExist()
        save.performScrollTo().assertIsNotEnabled()
    }

    @Test
    fun `quick switch loads workspace pins only on demand and opens the current bot`() {
        val navigator = CompanionNavigator()
        mount { RosterScreen(navigator) }
        compose.onNodeWithText(fixture.name).assertIsDisplayed()
        compose.onNodeWithContentDescription("Quick switch").performClick()
        compose.onNodeWithText("Pinned · Notes").assertIsDisplayed()
        assertTrue(requests.none { it.path == "/api/workspace-review" })
        compose.onNodeWithText("Pinned · Notes").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Review fixture").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Review fixture").performClick()
        compose.waitUntil(5_000) { navigator.current == Destination.Chat(ChatTarget.Bot(fixture.id, "first")) }
        assertEquals(listOf("GET"), requests.filter { it.path == "/api/workspace-review" }.map { it.method })
    }

    @Test
    fun `reopening a bot from the roster keeps the thread chosen on this phone`() {
        val navigator = CompanionNavigator()
        mount {
            when (val destination = navigator.current) {
                is Destination.Conversation -> ChatScreen(
                    destination, onResolved = { navigator.selectTask(destination, it) },
                    onBack = navigator::pop, onOpenComputer = {}, onOpenOverview = {},
                )
                else -> RosterScreen(navigator)
            }
        }
        compose.onNodeWithText(fixture.name).performClick()
        compose.onNodeWithText("First thread").performClick()
        compose.onNodeWithText("Second thread").performClick()
        compose.waitUntil(5_000) { (navigator.current as? Destination.Chat)?.target?.threadId == "second" }
        compose.onNodeWithContentDescription("Back").performClick()
        compose.onNodeWithText(fixture.name).performClick()
        compose.onNodeWithText("Second thread").assertIsDisplayed()
        assertEquals("first", scene.session.state.value.bot(fixture.id)?.threadId)
        assertTrue(requests.none { it.method == "POST" })
    }

    @Test
    fun messageAlertPreferencesAreIndependentAndOffMeansSilentRegistration() {
        val prefs = com.openmausbot.companion.storage.ChatPreferences(compose.activity)
        var sync = 0
        compose.setContent { androidx.compose.foundation.layout.Column { MessageAlertSettings(prefs) { sync++ } } }
        val sound = compose.onNodeWithText("New message sound")
        val dot = compose.onNodeWithText("Unread message dot")
        fun registration() = com.openmausbot.companion.InboxDelivery.soundHeader(compose.activity)
        assertEquals("0", registration())
        dot.assertIsOn().performClick()
        sound.assertIsOff().performClick()
        val restored = com.openmausbot.companion.storage.ChatPreferences(compose.activity)
        assertFalse(restored.messageDot.value)
        assertTrue(restored.messageSound.value)
        assertEquals("1", registration())
        sound.assertIsOn().performClick()
        assertEquals("0", registration())
        assertEquals(2, sync)
        dot.assertIsOff()
    }

    @Test
    fun messageAlertQuickSwitchShowsCountWithoutDuplicatingTheHomeDot() {
        val recent = fixture.copy(unread = true, tasks = fixture.tasks!!.map {
            if (it.threadId == "first") it.copy(unread = true, unreadCount = 5) else it
        })
        mount(bot = recent) {
            val state by scene.session.state.collectAsState()
            CompositionLocalProvider(LocalThreadRows provides state.threadDigests()) { RosterShortcuts {} }
        }
        compose.runOnIdle {
            val current = checkNotNull(scene.session.connection.value)
            scene.environment.chatPreferences.shortcuts(current).visited(Chat.BotChat(recent))
        }
        compose.onNodeWithTag("roster-shortcuts").performClick()
        compose.onNodeWithTag("home.recent.unread", useUnmergedTree = true).assertDoesNotExist()
        compose.onNodeWithText("5").assertIsDisplayed()
    }

    @Test @Config(qualifiers = "w390dp-h844dp-mdpi")
    fun businessProfilesOpenOnlyFromSettingsAndRestoreHomeDraftWithoutToday() {
        val origin = "https://mobile.example.invalid"
        val env = "startupbot-mobile:$origin"
        val calls = ConcurrentLinkedQueue<String>()
        val http = okhttp3.OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            calls.add(path)
            val response = when (path) {
                "/.well-known/openmausbot/environment" -> """{"environmentId":"$env","label":"Fixture"}"""
                "/api/mobile-history" -> """{"account":"alice","historyGeneration":4}"""
                "/api/opc" -> {
                    check(request.header("X-StartupBot-History-Generation") == "4")
                    """{"version":4,"companies":[{"id":"11111111-1111-4111-8111-111111111111","name":"Orchard HQ","revision":1}]}"""
                }
                else -> null
            }
            okhttp3.Response.Builder().request(request).protocol(okhttp3.Protocol.HTTP_1_1)
                .code(if (response == null) 503 else 200).message("Fixture")
                .header("Content-Type", "application/json")
                .body((response ?: """{"error":"unavailable"}""").toResponseBody("application/json".toMediaType())).build()
        }.build()
        val chief = fixture.copy(name = "Ken", chiefOfStaff = true, section = null)
        val account = requireNotNull(Connection.parse(origin)).copy(id = "thread-fixture", serverEnvironmentId = env)
        val drafts = HomeDraftModel()
        scene = WiringScene(connection = account, token = "sb_mobile_owned1_" + "A".repeat(43),
            fleet = Fleet(listOf(chief), emptyList()), http = http) {
            flow {
                emit(StreamFrame(Frame.Hello(cursor = "fixture:1", resumed = false), seq = 1))
                awaitCancellation()
            }
        }
        compose.runOnIdle { scene.session.connect() }
        awaitTodayStream(1)
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) { PairedScreen(null, 1, drafts) { _, _ -> } }
            }
        }
        val row = compose.onNodeWithTag("my-company")
        row.assertDoesNotExist()
        compose.waitUntil(5_000) { compose.onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isNotEmpty() }
        val input = compose.onNode(hasSetTextAction())
        input.performTextInput("Unsent message")
        val settings = compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_settings))
        settings.performClick()
        row.performScrollTo().assertIsDisplayed()
        assertFalse("/api/opc" in calls)
        row.performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Orchard HQ").fetchSemanticsNodes().isNotEmpty() }
        assertEquals(1, calls.count { it == "/api/opc" })
        compose.onNodeWithTag("company-create").assertIsDisplayed()
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_close)).performClick()
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_back)).performClick()
        row.assertDoesNotExist()
        input.assertTextContains("Unsent message")
        compose.onNodeWithText(AI_AGENTS_TITLE).performClick()
        row.assertDoesNotExist()
        settings.performClick()
        row.performScrollTo().assertIsDisplayed()
        assertEquals(1, calls.count { it == "/api/opc" })
    }

    @Test @Config(qualifiers = "w390dp-h844dp-mdpi")
    fun companyInSettingsSupportsPreviewDiscardAndFirstDraft() {
        val actions = mutableListOf<CompanyOperation>()
        val record = CompanyRecord("id", "Orchard", 1, false, false, false, listOf("brief"), emptyList())
        mount(mobile = true, startStream = true) {
            SettingsScreen(onBack = {}, companyEntry = {
                CompanySummaryPanel(current = { true }) {
                    CompanyAccess.Granted("owner", perform = { action ->
                        actions.add(action)
                        if (action is CompanyOperation.Create) record else record.copy(revision = 2, available = emptyList(),
                            tasks = listOf(CompanyRecord.Draft("task", "brief", "Synthetic brief", "review")))
                    }) { CompanyIndex(0, emptyList(), false) }
                }
            })
        }
        compose.onNodeWithTag("my-company").performScrollTo().performClick()
        compose.onNodeWithTag("company-create").performClick()
        compose.onNodeWithTag("company-name").performTextInput("Orchard")
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_close)).performClick()
        compose.onNodeWithTag("discard-edits-cancel").performClick()
        compose.onNodeWithTag("company-name").assertTextContains("Orchard")
        compose.onNodeWithTag("company-stage-new").performScrollTo().performClick()
        for ((key, value) in listOf("goal" to "Grow", "product" to "Books", "audience" to "Readers", "source" to "Owner")) {
            compose.onNodeWithTag("company-" + key).performScrollTo().performTextInput(value)
        }
        compose.onNodeWithTag("company-preview").performScrollTo().performClick()
        compose.onNodeWithTag("company-save").performScrollTo().assertIsDisplayed()
        assertTrue(actions.isEmpty())
        compose.onNodeWithTag("company-save").performClick()
        compose.onNodeWithTag("company-detail").assertIsDisplayed()
        val create = actions.single() as CompanyOperation.Create
        assertEquals("Orchard", create.profile.name)
        assertTrue(create.profile.complete)
        compose.onNodeWithTag("company-draft-brief").performScrollTo().performClick()
        compose.onNodeWithText("Synthetic brief").assertIsDisplayed()
        assertEquals(CompanyOperation.Draft("brief"), actions.last())
        assertEquals(2, actions.size)
    }

    @Test @Config(qualifiers = "w390dp-h844dp-mdpi")
    fun companyInSettingsReviewOnlyAllowsReadingButNoChanges() {
        val actions = mutableListOf<CompanyOperation>()
        mount(mobile = true, startStream = true) {
            SettingsScreen(onBack = {}, companyEntry = {
                CompanySummaryPanel(current = { true }) {
                    CompanyAccess.Granted("owner", perform = { action ->
                        actions.add(action)
                        CompanyRecord("id", "Orchard", 2, false, false, false, listOf("week"),
                            listOf(CompanyRecord.Draft("task", "week", "Prepared text", "review")))
                    }) { CompanyIndex(3, listOf(CompanyIndex.Entry("id", "Orchard")), true) }
                }
            })
        }
        compose.onNodeWithTag("my-company").performScrollTo().performClick()
        compose.onNodeWithTag("company-create").assertDoesNotExist()
        compose.onNodeWithText("Orchard").performClick()
        compose.onNodeWithText("Prepared text").assertIsDisplayed()
        compose.onNodeWithTag("company-pause").assertDoesNotExist()
        compose.onNodeWithTag("company-draft-week").assertDoesNotExist()
        compose.onNodeWithText(compose.activity.getString(R.string.company_accept)).assertDoesNotExist()
        assertEquals(CompanyOperation.Read("id"), actions.single())
    }

    @Test @Config(qualifiers = "w390dp-h844dp-mdpi")
    fun companyInSettingsRegistrationRequiresOptInAndConfirmedDeletion() {
        val changes = mutableListOf<CompanyRegistration?>()
        mount(mobile = true, startStream = true) {
            SettingsScreen(onBack = {}, companyEntry = {
                CompanySummaryPanel(current = { true }) {
                    CompanyAccess.Granted("owner", perform = {
                        CompanyRecord("id", "Orchard", 15, false, false, true, emptyList(), emptyList(),
                            registrationAvailable = true)
                    }, registration = { id, change, beforeSave ->
                        if (change != null) beforeSave()
                        changes.add(change)
                        CompanyRegistration(id, (changes.size - 1).toLong(), change?.registration)
                    }) { CompanyIndex(3, listOf(CompanyIndex.Entry("id", "Orchard")), false) }
                }
            })
        }
        compose.onNodeWithTag("my-company").performScrollTo().performClick()
        compose.onNodeWithText("Orchard").performClick()
        assertTrue(changes.isEmpty())
        compose.onNodeWithTag("company-registration").performClick()
        compose.onNodeWithTag("registration-name").performTextInput("Orchard Legal")
        compose.onNodeWithTag("registration-date").performScrollTo().performTextInput("2025-02-29")
        val save = compose.onNodeWithTag("registration-save")
        save.performScrollTo().assertIsNotEnabled()
        compose.onNodeWithTag("registration-date").performTextReplacement("2024-02-29")
        save.performScrollTo().performClick()
        compose.onNodeWithTag("registration-delete").performScrollTo().performClick()
        assertEquals(2, changes.size)
        assertNull(changes.first())
        assertEquals(0L, changes[1]?.revision)
        assertEquals("Orchard Legal", changes[1]?.registration?.legalName)
        compose.onNodeWithTag("registration-delete-confirm").performClick()
        compose.onNodeWithTag("registration-delete").assertDoesNotExist()
        assertEquals(CompanyRegistration("id", 1, null), changes.last())
    }

    @Test @Config(qualifiers = "w390dp-h844dp-mdpi")
    fun companyProfilesOnlyCanRenameTheSelectedIdWithoutTouchingPaidWorkOrRegistration() {
        val actions = mutableListOf<CompanyOperation>()
        val selected = CompanyRecord("b", "Studio", 8, false, false, true, listOf("week"),
            listOf(CompanyRecord.Draft("task", "week", "Hidden draft", "review")),
            registrationAvailable = true, pauseAvailable = false, renameAvailable = true)
        mount(mobile = true, startStream = true) {
            CompanySummaryPanel(current = { true }) {
                CompanyAccess.Granted("owner", perform = { action ->
                    actions.add(action)
                    when (action) {
                        is CompanyOperation.Read -> selected
                        is CompanyOperation.Rename -> selected.copy(name = action.name, revision = 9, pauseAvailable = true)
                        else -> error("Unexpected action")
                    }
                }, registration = { _, _, _ -> error("No implicit registration read") }) {
                    CompanyIndex(2, listOf(CompanyIndex.Entry("a", "Studio"), CompanyIndex.Entry("b", "Studio")),
                        reviewOnly = false, profilesOnly = true)
                }
            }
        }
        compose.onNodeWithTag("my-company").performClick()
        compose.onNodeWithText("#2 · Studio").performClick()
        compose.onNodeWithText("Hidden draft").assertDoesNotExist()
        compose.onNodeWithTag("company-pause").assertDoesNotExist()
        compose.onNodeWithTag("company-draft-week").assertDoesNotExist()
        compose.onNodeWithTag("company-registration").assertIsDisplayed()
        compose.onNodeWithTag("company-rename").performClick()
        val name = compose.onNodeWithTag("company-rename-name")
        val save = compose.onNodeWithTag("company-rename-save")
        name.assertTextContains("Studio")
        save.assertIsNotEnabled()
        name.performTextReplacement(" ")
        save.assertIsNotEnabled()
        name.performTextReplacement("Studio South")
        save.performClick()
        compose.onNodeWithText("Studio South").assertIsDisplayed()
        compose.onNodeWithTag("company-pause").assertExists()
        compose.onNodeWithTag("company-draft-week").assertDoesNotExist()
        assertEquals(listOf<CompanyOperation>(CompanyOperation.Read("b"), CompanyOperation.Rename("b", 8, "Studio South")), actions)
    }

    @Test @Config(qualifiers = "w320dp-h568dp-mdpi")
    fun companyHistoryResetClearsAllPrivateDraftsAndRequiresFreshDiscoveryOnTap() {
        val drafts = CompanyDraftBuffer()
        val row = CompanyIndex.Entry("id", "Orchard")
        var discoveries = 0
        var reads = 0
        var writes = 0
        mount(mobile = true, startStream = true) {
            CompanySummaryPanel(current = { true }, draft = drafts) {
                val number = ++discoveries
                CompanyAccess.Granted("owner-generation-$number", perform = {
                    CompanyRecord(row.id, row.name, 8, false, false, false, emptyList(), emptyList(),
                        registrationAvailable = true)
                }, registration = { id, change, beforeSave ->
                    if (change != null) {
                        beforeSave()
                        writes++
                        throw APIError.Status(409, "history_changed")
                    }
                    reads++
                    CompanyRegistration(id, 3, BusinessRegistration("Orchard Legal"))
                }) { CompanyIndex(1, if (number == 1) listOf(row) else emptyList(), false) }
            }
        }
        val entry = compose.onNodeWithTag("my-company")
        entry.performClick()
        compose.onNodeWithText(row.name).performClick()
        compose.onNodeWithTag("company-registration").performScrollTo().performClick()
        compose.onNodeWithTag("registration-name").performScrollTo().performTextReplacement("My draft")
        compose.runOnIdle {
            assertTrue(drafts.registrations.containsKey(row.id))
            drafts.registrations["other"] = CompanyRegistration("other", 3, BusinessRegistration("Second draft"))
        }
        compose.onNodeWithTag("registration-save").performScrollTo().performClick()
        compose.onNodeWithTag("companySummary").assertDoesNotExist()
        compose.onNodeWithText("My draft", substring = true).assertDoesNotExist()
        compose.runOnIdle {
            assertFalse(drafts.edited)
            assertNull(drafts.scopeKey)
            assertEquals(1, discoveries)
        }
        entry.performClick()
        compose.onNodeWithText(compose.activity.getString(R.string.company_index_empty)).assertExists()
        compose.onNodeWithText(row.name).assertDoesNotExist()
        assertEquals(2, discoveries)
        assertEquals(1, reads)
        assertEquals(1, writes)
    }

    @Test @Config(qualifiers = "w320dp-h568dp-mdpi")
    fun companyRegistrationConflictKeepsBothCopiesWithoutReplayingTheSave() {
        val changes = mutableListOf<CompanyRegistration?>()
        val initial = CompanyRegistration("id", 3, BusinessRegistration("Orchard Legal", "AB-1"))
        val newer = CompanyRegistration("id", 4, BusinessRegistration("Orchard Updated", "AB-2"))
        mount(mobile = true, startStream = true) {
            CompanySummaryPanel(current = { true }) {
                CompanyAccess.Granted("owner", perform = {
                    CompanyRecord("id", "Orchard", 8, false, false, false, emptyList(), emptyList(),
                        registrationAvailable = true)
                }, registration = { _, change, beforeSave ->
                    if (change != null) beforeSave()
                    changes.add(change)
                    when (changes.size) {
                        1 -> initial
                        2 -> throw APIError.Status(409, "opc_changed")
                        3 -> newer
                        else -> error("Unexpected request")
                    }
                }) { CompanyIndex(1, listOf(CompanyIndex.Entry("id", "Orchard")), false) }
            }
        }
        compose.onNodeWithTag("my-company").performClick()
        compose.onNodeWithText("Orchard").performClick()
        compose.onNodeWithTag("company-registration").performScrollTo().performClick()
        val name = compose.onNodeWithTag("registration-name")
        val save = compose.onNodeWithTag("registration-save")
        name.performScrollTo().performTextReplacement(" Orchard Legal ")
        save.performScrollTo().assertIsNotEnabled()
        name.performScrollTo().performTextReplacement("My draft")
        save.performScrollTo().performClick()
        compose.onNodeWithText(compose.activity.getString(R.string.company_registration_changed)).assertExists()
        assertEquals(2, changes.size)
        compose.onNodeWithTag("registration-refresh").performScrollTo().performClick()
        name.assertTextContains("Orchard Updated")
        compose.onNodeWithText("My draft", substring = true).performScrollTo().assertIsDisplayed()
        save.assertDoesNotExist()
        compose.onNodeWithTag("registration-delete").assertDoesNotExist()
        compose.onNodeWithTag("registration-discard").performScrollTo().performClick()
        compose.onNodeWithTag("discard-edits-cancel").performClick()
        compose.onNodeWithText("My draft", substring = true).assertExists()
        compose.onNodeWithTag("registration-discard").performScrollTo().performClick()
        compose.onNodeWithTag("discard-edits-confirm").performClick()
        name.assertTextContains("Orchard Updated")
        save.assertIsNotEnabled()
        assertEquals(listOf(null, initial.copy(registration = BusinessRegistration("My draft", "AB-1")), null), changes)
    }

    @Test @Config(qualifiers = "w390dp-h844dp-mdpi")
    fun companyDuplicateLabelsAndPrivateDraftsFollowTheOwnerAndIdAcrossPauseAndRecomposition() {
        val owner = object : LifecycleOwner { override val lifecycle = LifecycleRegistry.createUnsafe(this) }
        compose.runOnUiThread { owner.lifecycle.currentState = Lifecycle.State.RESUMED }
        val recreated = androidx.compose.runtime.mutableIntStateOf(0)
        var account = "owner"
        val rows = listOf(CompanyIndex.Entry("b", "Studio"), CompanyIndex.Entry("a", "Studio"))
        val requests = mutableListOf<String>()
        mount(mobile = true, startStream = true) {
            CompositionLocalProvider(LocalLifecycleOwner provides owner) {
                androidx.compose.runtime.key(recreated.intValue) {
                    val model: CompanyDraftModel = androidx.lifecycle.viewmodel.compose.viewModel()
                    val draft = model.forConnection(scene.session, "thread-fixture", 1)
                    CompanySummaryPanel(current = { true }, draft = draft) {
                        CompanyAccess.Granted(account, perform = {
                            val id = (it as CompanyOperation.Read).id
                            CompanyRecord(id, "Studio", 3, false, false, false, emptyList(), emptyList(),
                                registrationAvailable = true)
                        }, registration = { id, change, _ ->
                            check(change == null)
                            requests.add(id)
                            CompanyRegistration(id, 0, null)
                        }) { CompanyIndex(3, rows, false) }
                    }
                }
            }
        }
        fun reopen(label: String) {
            compose.onNodeWithTag("my-company").performClick()
            compose.onNodeWithText(label).performClick()
            compose.onNodeWithText(label).assertExists()
            compose.onNodeWithTag("company-registration").performScrollTo().performClick()
        }
        fun recreate() {
            compose.runOnIdle {
                owner.lifecycle.currentState = Lifecycle.State.STARTED
                owner.lifecycle.currentState = Lifecycle.State.RESUMED
                recreated.intValue++
            }
            compose.onNodeWithTag("companySummary").assertDoesNotExist()
            compose.onNodeWithTag("registration-name").assertDoesNotExist()
        }
        val name = compose.onNodeWithTag("registration-name")
        reopen("#2 · Studio")
        name.performTextInput("Private B")
        recreate()
        reopen("#1 · Studio")
        compose.onNodeWithText("Private B").assertDoesNotExist()
        name.performTextInput("Private A")
        recreate()
        reopen("#2 · Studio")
        name.assertTextContains("Private B")
        recreate()
        reopen("#1 · Studio")
        name.assertTextContains("Private A")
        recreate()
        account = "different"
        reopen("#1 · Studio")
        compose.onNodeWithText("Private A").assertDoesNotExist()
        compose.onNodeWithTag("registration-save").assertIsNotEnabled()
        assertEquals(listOf("b", "a", "b", "a", "a"), requests)
    }

    @Test @Config(qualifiers = "w390dp-h844dp-mdpi")
    fun companyCreationWithLostReceiptRequiresReconciliationBeforeRetry() {
        val draft = CompanyDraftBuffer()
        val existing = CompanyIndex(1, listOf(CompanyIndex.Entry("a", "Orchard")), false)
        val after = CompanyIndex(2, existing.companies + CompanyIndex.Entry("b", "Orchard"), false)
        draft.authorize("owner", existing)
        draft.input = CompanyProfileInput("Orchard", "Grow", "Books", "Readers", "Owner", stage = "new")
        var writes = 0
        mount(mobile = true, startStream = true) {
            CompanySummaryPanel(current = { true }, draft = draft) {
                CompanyAccess.Granted("owner", perform = {
                    check(it is CompanyOperation.Create)
                    writes++
                    throw java.io.IOException("Receipt unavailable")
                }) { if (writes == 0) existing else after }
            }
        }
        compose.onNodeWithTag("my-company").performClick()
        val create = compose.onNodeWithTag("company-create")
        val preview = compose.onNodeWithTag("company-preview")
        create.performClick()
        preview.performScrollTo().performClick()
        compose.onNodeWithTag("company-save").performScrollTo().performClick()
        compose.onNodeWithText(compose.activity.getString(R.string.company_index_refresh)).performClick()
        compose.onNodeWithText("#2 · Orchard").assertExists()
        create.performClick()
        compose.onNodeWithTag("company-name").assertTextContains("Orchard")
        preview.performScrollTo().assertIsNotEnabled()
        compose.onNodeWithTag("company-name").performScrollTo().performTextReplacement("Different business")
        preview.performScrollTo().assertIsEnabled()
        assertEquals(1, writes)
    }

    @Test @Config(qualifiers = "w390dp-h844dp-mdpi")
    fun companyInSettingsOffersRetryOnlyForTransientErrors() {
        val chief = fixture.copy(name = "Ken", chiefOfStaff = true, threadId = fixture.id,
            tasks = listOf(BotTask(fixture.id, "StartupBot", 1.0)), messages = emptyList())
        var attempts = 0
        mount(bot = chief, mobile = true, startStream = true) {
            SettingsScreen(onBack = {}, companyEntry = {
                CompanySummaryPanel(current = { true }) {
                    if (++attempts == 1) CompanyAccess.Failed else CompanyAccess.NotEnabled
                }
            })
        }
        val row = compose.onNodeWithTag("my-company").performScrollTo().assertIsDisplayed()
        assertEquals(0, attempts)
        row.performClick()
        compose.onNodeWithText(compose.activity.getString(R.string.company_index_unavailable)).assertIsDisplayed()
        val refresh = compose.onNodeWithText(compose.activity.getString(R.string.company_index_refresh))
        refresh.performClick()
        compose.onNodeWithText(compose.activity.getString(R.string.company_index_not_enabled)).assertIsDisplayed()
        refresh.assertDoesNotExist()
        compose.onNodeWithText(compose.activity.getString(R.string.company_index_unavailable)).assertDoesNotExist()
        assertEquals(2, attempts)
    }

    @Test @Config(qualifiers = "w390dp-h844dp-mdpi")
    fun companyInSettingsClosesBeforeReadingADifferentAccount() {
        val chief = fixture.copy(name = "Ken", chiefOfStaff = true, tasks = fixture.tasks!!.take(1))
        var scope = "first"
        var reads = 0
        mount(bot = chief, mobile = true, startStream = true) {
            SettingsScreen(onBack = {}, companyEntry = {
                CompanySummaryPanel(current = { true }) {
                    CompanyAccess.Granted(scope) {
                        reads++
                        CompanyIndex(1L, listOf(CompanyIndex.Entry("a", "Orchard")), false)
                    }
                }
            })
        }
        val row = compose.onNodeWithTag("my-company").performScrollTo().assertIsDisplayed()
        row.performClick()
        compose.onNodeWithText("Orchard").assertIsDisplayed()
        compose.onNode(hasSetTextAction()).assertDoesNotExist()
        compose.runOnIdle { scope = "other" }
        compose.onNodeWithText(compose.activity.getString(R.string.company_index_refresh)).performClick()
        compose.onNodeWithTag("companySummary").assertDoesNotExist()
        compose.onNodeWithText("Orchard").assertDoesNotExist()
        assertEquals(1, reads)
    }

    @Test @Config(qualifiers = "w390dp-h844dp-mdpi")
    fun companyInSettingsRejectsLateAuthorization() {
        val navigator = CompanionNavigator().apply { push(Destination.Settings) }
        val presented = androidx.compose.runtime.mutableStateOf(true)
        val pending = CompletableDeferred<CompanyAccess>()
        var attempts = 0
        var reads = 0
        mount(bot = fixture.copy(chiefOfStaff = false, section = null), mobile = true, startStream = true) {
            SettingsScreen(onBack = navigator::pop, companyEntry = {
                CompanySummaryPanel(current = { presented.value }) {
                    attempts++
                    pending.await()
                }
            })
        }
        val row = compose.onNodeWithTag("my-company").performScrollTo().assertIsDisplayed()
        row.assertTextContains(compose.activity.getString(R.string.company_index_title))
        assertEquals(0, attempts)
        row.performClick()
        compose.runOnIdle {
            assertEquals(1, attempts)
            presented.value = false
            pending.complete(CompanyAccess.Granted("old") { reads++; CompanyIndex(1L, emptyList(), false) })
        }
        compose.onNodeWithTag("companySummary").assertDoesNotExist()
        compose.runOnIdle { presented.value = true }
        compose.onNodeWithTag("companySummary").assertDoesNotExist()
        assertEquals(0, reads)
        assertEquals(1, attempts)
        assertEquals(Destination.Settings, navigator.current)
    }

    @Test @Config(qualifiers = "w390dp-h844dp-mdpi")
    @org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
    fun companyInSettingsOpensOnlyOnTapStopsDictationAndKeepsSearchUntilCleared() {
        val chief = fixture.copy(name = "Ken", chiefOfStaff = true)
        val listeners = mutableListOf<SpeechEngine.Listener>()
        val microphone = fixtureMicrophone(listeners)
        val companies = listOf(CompanyIndex.Entry("a", "Orchard"), CompanyIndex.Entry("b", "Ocean")) +
            (1..200).map { CompanyIndex.Entry(it.toString(), "Studio #$it") }
        var visits = 0
        var loads = 0
        mount(bot = chief, mobile = true, startStream = true, dictation = microphone) {
            SettingsScreen(onBack = { visits++ }, companyEntry = {
                CompanySummaryPanel(current = { true }) {
                    check(!microphone.isListening.value && !microphone.isStarting.value)
                    loads++
                    CompanyAccess.Granted("owner") {
                        CompanyIndex(loads.toLong(), if (loads == 1) companies else companies.take(1), false)
                    }
                }
            })
        }
        val row = compose.onNodeWithTag("my-company").performScrollTo().assertIsDisplayed()
        val bounds = row.getUnclippedBoundsInRoot()
        assertTrue(bounds.bottom - bounds.top >= 48.dp)
        compose.runOnIdle {
            assertEquals(0, loads)
            microphone.bind(compose.activity)
            microphone.toggle(capturing = "Draft")
            assertTrue(microphone.isListening.value || microphone.isStarting.value)
        }
        row.performClick()
        compose.onNodeWithText("Orchard").assertIsDisplayed()
        compose.runOnIdle {
            assertEquals(1, loads)
            listeners.single().onPartial("late transcript")
            assertFalse(microphone.transcript.value.contains("late transcript"))
            microphone.unbind(compose.activity)
        }
        val list = compose.onNodeWithTag("company-list")
        list.performScrollToIndex(companies.size + 1)
        compose.onNodeWithText("Studio #200").assertIsDisplayed()
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_close)).assertIsDisplayed()
        list.performScrollToIndex(0)
        val search = compose.onNode(hasSetTextAction())
        search.performClick()
        search.performTextReplacement("Oce")
        search.performImeAction()
        search.assertIsNotFocused()
        compose.onNodeWithText("Orchard").assertDoesNotExist()
        compose.onNodeWithText("Ocean").assertIsDisplayed()
        compose.onNodeWithText(compose.activity.getString(R.string.company_index_refresh)).performScrollTo().performClick()
        search.assertTextContains("Oce")
        search.performTextReplacement("")
        compose.onNode(hasSetTextAction()).assertDoesNotExist()
        compose.onNodeWithText("Orchard").assertIsDisplayed()
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_close)).performClick()
        compose.onNodeWithTag("companySummary").assertDoesNotExist()
        compose.onNodeWithText("Orchard").assertDoesNotExist()
        assertEquals(2, loads)
        assertEquals(0, visits)
    }

    @Test
    @Config(qualifiers = "w390dp-h844dp")
    fun messageAlertHomeRecentShowsOnlyIncomingCountAndOpensTheExactThread() {
        val first = BotTask("first", "First thread", 1.0, unread = false, busy = true)
        val next = BotTask("second", "Newest thread", 10.0, unread = true, unreadCount = 5)
        val tasks = listOf(first, next, next.copy(threadId = "shop", title = "Private shop", shopReadOnly = true),
            next.copy(threadId = "old", title = "Archived", archivedAt = 1.0),
            next.copy(threadId = "frozen", title = "Snoozed", snoozedUntil = 0.0))
        val chief = fixture.copy(chiefOfStaff = true, unread = true, tasks = tasks)
        var opened: Chat? = null
        mount(bot = chief, mobile = true, startStream = true) {
            HomeRecentChats(chief, onOpen = { opened = it }) {}
        }
        compose.onNodeWithText("Recent chats").assertIsDisplayed()
        compose.onNodeWithText("Private shop").assertDoesNotExist()
        compose.onNodeWithText("Archived").assertDoesNotExist()
        compose.onNodeWithText("Snoozed").assertDoesNotExist()
        compose.onNodeWithTag("home.recent.unread", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("5").assertIsDisplayed()
        val newest = compose.onNodeWithTag("home-thread.second")
        val older = compose.onNodeWithTag("home-thread.first")
        assertTrue(newest.getUnclippedBoundsInRoot().top < older.getUnclippedBoundsInRoot().top)
        compose.runOnIdle { scene.environment.chatPreferences.setMessageDot(false) }
        compose.onNodeWithTag("home.recent.unread", useUnmergedTree = true).assertDoesNotExist()
        compose.onNodeWithText("5").assertIsDisplayed()
        newest.performClick()
        assertEquals(ChatTarget.Bot(fixture.id, "second"), opened?.target)
        assertTrue(requests.none { it.path?.startsWith("/api/threads/") == true || it.method != "GET" })
    }

    @Test @Config(qualifiers = "vi-w390dp-h844dp-mdpi")
    @org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
    fun messageAlertReturningHomeKeepsTheLinkedDesktopWithRecentChatsAndSavedModel() {
        val chief = fixture.copy(name = "Ken", chiefOfStaff = true, tasks = listOf(
            BotTask("first", "Kế hoạch tuần", 1.0, unread = false),
            BotTask("second", "Báo cáo", 2.0, unread = true, unreadCount = 5)))
        var opened = 0
        val ready = androidx.compose.runtime.mutableStateOf(false)
        mount(bot = chief, mobile = true, startStream = true) {
            androidx.compose.material3.Surface {
                val model = PhoneModelSummary(com.openmausbot.companion.core.PhoneProvider.OPENAI, "gpt-fixture")
                HomeWelcome(chief, model, choices = null, onProvider = {}, onSearch = {}, onOpen = {},
                    onOpenChat = {}, onSettings = {}, desktop = HomeDesktopAction("Studio", ready.value, false) { opened++ })
            }
        }
        compose.onNodeWithText("gpt-fixture").assertIsDisplayed()
        compose.onNodeWithTag("home-thread.second").assertIsDisplayed()
        compose.onNodeWithText(compose.activity.getString(R.string.phone_home_hint)).assertDoesNotExist()
        compose.onNodeWithText(compose.activity.getString(R.string.provider_subscription_hint)).assertDoesNotExist()
        val computer = compose.onNodeWithText(compose.activity.getString(R.string.ui_computer) + " · Studio")
        computer.assertIsDisplayed().assertIsNotEnabled()
        compose.runOnIdle { ready.value = true }
        compose.mainClock.advanceTimeBy(61_000)
        computer.assertIsDisplayed()
        compose.runOnIdle { compose.activity.renderFixture("returning-home-vi") }
        assertEquals(0, opened)
        computer.performClick()
        assertEquals(1, opened)
    }

    @Test
    fun messageAlertSystemChannelsAreSeparateAndSilentModeCannotPlay() {
        val context = compose.activity
        com.openmausbot.companion.notifications.LocalNotificationPoster(context)
        val manager = requireNotNull(context.getSystemService(android.app.NotificationManager::class.java))
        val quiet = manager.getNotificationChannel("inbox_messages_silent")
        assertNull(quiet.sound)
        assertFalse(quiet.shouldVibrate())
        assertEquals(android.app.NotificationManager.IMPORTANCE_DEFAULT,
            manager.getNotificationChannel("inbox_messages_sound").importance)
        val normal = android.media.AudioManager.RINGER_MODE_NORMAL
        val all = android.app.NotificationManager.INTERRUPTION_FILTER_ALL
        assertTrue(soundPermitted(normal, 1, all))
        assertFalse(soundPermitted(android.media.AudioManager.RINGER_MODE_SILENT, 1, all))
        assertFalse(soundPermitted(android.media.AudioManager.RINGER_MODE_VIBRATE, 1, all))
        assertFalse(soundPermitted(normal, 0, all))
        assertFalse(soundPermitted(normal, 5, android.app.NotificationManager.INTERRUPTION_FILTER_NONE))
    }

    @Test @Config(qualifiers = "w390dp-h844dp")
    fun inlineSharingStagesTheSelectedCommandBeforeFirstApprovalAndAfterRevocation() {
        answerAction = { json("""{"ok":true,"threadId":"first"}""") }
        mount {
            ChatScreen(Destination.Chat(ChatTarget.Bot(fixture.id, "first")),
                onResolved = {}, onBack = {}, onOpenComputer = {}, onOpenOverview = {})
        }
        val sharing = scene.session.mobileSharing
        val commands = listOf("/diff" to R.string.ui_diff_prompt, "/steer" to R.string.ui_steer_prompt,
            "/retry" to R.string.ui_retry_prompt)
        commands.forEachIndexed { index, (name, resource) ->
            if (index == 2) {
                setPlanSharing(false)
                compose.onNode(hasSetTextAction()).performTextInput("Other text")
                compose.onNodeWithText("Not now").performClick()
            }
            val prompt = compose.activity.getString(resource)
            compose.onNode(hasSetTextAction()).performTextReplacement("/")
            compose.onNodeWithText("Allow and send").assertDoesNotExist()
            val item = compose.onNodeWithText(name).performScrollTo()
            if (index == 1) {
                val select = item.fetchSemanticsNode().config[SemanticsActions.OnClick].action!!
                compose.runOnIdle {
                    assertTrue(sharing.set(checkNotNull(sharing.choice.value), false))
                    select()
                }
            } else {
                item.performClick()
            }
            compose.onNode(hasSetTextAction()).assertTextEquals(prompt)
            assertFalse(checkNotNull(sharing.choice.value).allowed)
            assertEquals(index, requests.count { it.method == "POST" })
            compose.onNodeWithText("Allow and send").assertIsEnabled().performClick()
            compose.waitUntil(5_000) {
                compose.waitForIdle()
                requests.count { it.method == "POST" } == index + 1 && scene.httpIdle &&
                    scene.environment.chatDrafts.get("first")?.text.isNullOrEmpty()
            }
            val body = org.json.JSONObject(requests.last { it.method == "POST" }.body.readUtf8())
            assertEquals(prompt, body.getString("text"))
            assertEquals("first", body.getString("threadId"))
        }
        compose.onNodeWithContentDescription("Slash commands").performClick()
        compose.onNodeWithText("/retry").performScrollTo().performClick()
        compose.waitUntil(5_000) { requests.count { it.method == "POST" } == 4 && scene.httpIdle }
        val retry = org.json.JSONObject(requests.last { it.method == "POST" }.body.readUtf8())
        assertEquals(compose.activity.getString(R.string.ui_retry_prompt), retry.getString("text"))
    }

    @Test @Config(qualifiers = "w390dp-h844dp")
    fun inlineSharingSlashMenuPreservesOrdinaryDraftsAndAttachmentsWithOrWithoutPermission() {
        var opened = 0
        mount {
            ChatScreen(Destination.Chat(ChatTarget.Bot(fixture.id, "first")),
                onResolved = {}, onBack = {}, onOpenComputer = { opened++ }, onOpenOverview = {})
        }
        val file = PendingMessageAttachment(data = byteArrayOf(1), name = "private.txt",
            mime = "text/plain", kind = PendingMessageAttachment.Kind.FILE)
        val files = scene.environment.chatDrafts.attachments("first").items
        fun checkShortcuts() {
            for (command in listOf("/diff", "/retry", "/steer")) compose.onNodeWithText(command).assertDoesNotExist()
            compose.onNodeWithText("/threads").assertIsEnabled()
            compose.onNodeWithText("/computer").performScrollTo().performClick()
        }
        for (allowed in listOf(false, true)) {
            setPlanSharing(allowed)
            val editor = compose.onNode(hasSetTextAction())
            val menu = compose.onNodeWithContentDescription("Slash commands")
            editor.performTextReplacement("Keep this draft")
            menu.performClick()
            checkShortcuts()
            editor.assertTextEquals("Keep this draft")
            editor.performTextReplacement("")
            menu.performClick()
            val stale = compose.onNodeWithText("/diff").fetchSemanticsNode().config[SemanticsActions.OnClick].action!!
            compose.runOnIdle {
                files.add(file)
                stale()
            }
            checkShortcuts()
            editor.assertTextEquals("")
            editor.performTextReplacement("Keep both")
            menu.performClick()
            checkShortcuts()
            editor.assertTextEquals("Keep both")
            compose.runOnIdle {
                assertEquals(file, files.single())
                files.clear()
            }
            assertEquals(allowed, checkNotNull(scene.session.mobileSharing.choice.value).allowed)
            assertTrue(requests.none { it.method == "POST" })
        }
        assertEquals(6, opened)
    }

    private fun fixtureMicrophone(listeners: MutableList<SpeechEngine.Listener>): SpeechDictation {
        val engine = object : SpeechEngine {
            override val isOnDevice = true
            override fun start(request: RecognitionRequest, listener: SpeechEngine.Listener) { listeners += listener }
            override fun finish() = Unit
            override fun cancel() = Unit
            override fun destroy() = Unit
        }
        val microphone = SpeechDictation(
            engineFactory = { listOf(EngineOpener(true) { engine }) },
            hasRecordAudio = { true },
            requestRecordAudio = { it(true) },
            focus = object : DictationAudioFocus {
                override fun request(onInterrupted: () -> Unit) = true
                override fun abandon() = Unit
            },
            preferredLanguages = { listOf("en-US") },
            currentLocale = { java.util.Locale.US },
            postMain = { it() },
            postDelayed = { _, _ -> },
        )
        return microphone
    }

    private fun mountCallChat(
        listeners: MutableList<SpeechEngine.Listener>,
        other: Connection? = null,
    ): SpeechDictation {
        val microphone = fixtureMicrophone(listeners)
        mount(dictation = microphone, additionalConnections = other?.let { mapOf(it to "second-fixture") }.orEmpty()) {
            ChatScreen(Destination.Chat(ChatTarget.Bot(fixture.id, "first")),
                onResolved = {}, onBack = {}, onOpenComputer = {}, onOpenOverview = {})
        }
        return microphone
    }

    @Test @Config(qualifiers = "w390dp-h844dp")
    fun inlineSharingKeepsQuestionSelectionUntilTheAnswerIsAccepted() {
        val request = QuestionRequestCardData(questions = listOf(
            AskQuestion("Which version?", options = listOf(AskQuestionOption("Draft A"), AskQuestionOption("Draft B")), custom = false),
            AskQuestion("When?", options = listOf(AskQuestionOption("This week"), AskQuestionOption("Next week")), custom = false),
        ))
        val expected = mapOf(0 to setOf("Draft B"), 1 to setOf("Next week"))
        val card = OptionCard("Version", "", emptyList(), requestId = "question-choice", questionRequest = request)
        val message = Message("version", Message.Role.BOT, Message.Kind.OPTIONS, 1.0, card = card)
        mount { QuestionCardView(Chat.BotChat(fixture), message, rememberHaptics()) }
        val key = QuestionSelections.Key(scene.session.clientEpoch.value, "first", message.id, message.at)
        fun saved() = scene.session.questionSelections.restore(key, card.requestId, request)
        val send = compose.onNodeWithText(compose.activity.getString(R.string.ui_submit_answers))
        compose.onNodeWithText("Draft B").performClick()
        compose.onNodeWithText("Next week").performClick()
        send.assertIsEnabled().performClick()
        val sharing = compose.onNodeWithText(compose.activity.getString(R.string.startupbot_sharing))
        sharing.assertIsDisplayed()
        assertEquals(expected, saved())
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_done)).assertIsDisplayed().performClick()
        assertTrue(requests.none { it.method == "POST" })
        send.performClick()
        sharing.performClick()
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_done)).assertIsDisplayed().performClick()
        assertTrue(requests.none { it.method == "POST" })
        send.performClick()
        compose.waitUntil(5_000) { requests.any { it.method == "POST" } && scene.httpIdle }
        compose.waitForIdle()
        assertEquals(expected, saved())
        answerAction = { json("{}") }
        send.assertIsEnabled().performClick()
        compose.waitUntil(5_000) { requests.count { it.method == "POST" } == 2 && saved().isEmpty() }
        assertTrue(requests.filter { it.method == "POST" }.all {
            val body = it.body.clone().readUtf8()
            "Draft B" in body && "Next week" in body
        })
    }

    @Test @Config(qualifiers = "w390dp-h844dp")
    fun inlineSharingCallOpensPrivacyBeforeListeningAndStopsOnRevocation() {
        val listeners = mutableListOf<SpeechEngine.Listener>()
        val microphone = mountCallChat(listeners)
        val call = compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_call, fixture.name))
        val end = compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_end_call))
        val toggle = compose.onNodeWithText(compose.activity.getString(R.string.startupbot_sharing))
        val sharing = scene.session.mobileSharing
        compose.onNode(hasSetTextAction()).performTextInput("Keep my draft")
        call.performClick()
        compose.onNodeWithText(compose.activity.getString(R.string.startupbot_paired_examples)).assertIsDisplayed()
        compose.onNodeWithText("Allow and send").assertDoesNotExist()
        toggle.assertIsOff()
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_done)).assertIsDisplayed().performClick()
        assertFalse(checkNotNull(sharing.choice.value).allowed)
        call.performClick()
        toggle.performClick().assertIsOn()
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_done)).assertIsDisplayed().performClick()
        end.assertDoesNotExist()
        assertTrue(listeners.isEmpty())
        call.performClick()
        end.assertIsDisplayed()
        compose.runOnIdle {
            assertTrue(microphone.isListening.value)
            listeners.single().onPartial("Private call")
            assertTrue(sharing.set(checkNotNull(sharing.choice.value), false))
        }
        end.assertDoesNotExist()
        compose.runOnIdle {
            assertFalse(microphone.locksComposer())
            listeners.single().onFinal("Late words")
        }
        compose.onNode(hasSetTextAction()).assertTextEquals("Keep my draft")
        call.performClick()
        toggle.assertIsOff()
        assertEquals(1, listeners.size)
        assertTrue(requests.none { it.method == "POST" })
    }

    @Test @Config(qualifiers = "w390dp-h844dp")
    fun inlineSharingCallRejectsReplacedApprovalAndComputer() {
        val listeners = mutableListOf<SpeechEngine.Listener>()
        val other = Connection(id = "second-computer", name = "Other", host = "127.0.0.1", port = server.port)
        val microphone = mountCallChat(listeners, other)
        val call = compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_call, fixture.name))
        val end = compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_end_call))
        setPlanSharing(true)
        call.performClick()
        end.assertIsDisplayed()
        compose.runOnIdle {
            val sharing = scene.session.mobileSharing
            assertTrue(sharing.set(checkNotNull(sharing.choice.value), false))
            assertTrue(sharing.set(checkNotNull(sharing.choice.value), true))
            listeners.single().onFinal("Old approval")
        }
        end.assertDoesNotExist()
        call.performClick()
        end.assertIsDisplayed()
        compose.runOnIdle { scene.session.switchComputer(other.id) }
        compose.waitUntil(5_000) { scene.session.connection.value?.id == other.id && !microphone.locksComposer() }
        end.assertDoesNotExist()
        compose.runOnIdle { listeners[1].onFinal("Previous computer") }
        compose.waitForIdle()
        assertEquals(2, listeners.size)
        assertTrue(requests.none { it.method == "POST" })
    }

    @Test @Config(qualifiers = "w390dp-h844dp")
    fun inlineSharingCallTranscriptNeverReplacesTheComposerDraft() {
        val listeners = mutableListOf<SpeechEngine.Listener>()
        val microphone = mountCallChat(listeners)
        setPlanSharing(true)
        val typed = "Keep this private draft"
        compose.onNode(hasSetTextAction()).performTextInput(typed)
        val composer = scene.environment.chatDrafts.composer("first")
        val revision = composer.editRevision
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_call, fixture.name)).performClick()
        compose.runOnIdle { listeners.single().onPartial("Only for the call") }
        compose.runOnIdle {
            assertEquals("Only for the call", microphone.transcript.value)
            assertEquals(typed, composer.text)
            assertEquals(revision, composer.editRevision)
        }
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_end_call)).performClick()
        compose.runOnIdle { listeners.single().onFinal("Late call result") }
        compose.onNode(hasSetTextAction()).assertTextEquals(typed)
        assertEquals(revision, composer.editRevision)
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_start_dictation)).performClick()
        compose.runOnIdle { listeners[1].onFinal("in the composer") }
        compose.onNode(hasSetTextAction()).assertTextEquals("$typed in the composer")
        assertTrue(requests.none { it.method == "POST" })
    }

    @Test @Config(qualifiers = "w390dp-h844dp")
    fun inlineSharingPairedComputerAsksOnceAndPreservesDraftThroughDeferralAndRevocation() {
        answerAction = { json("""{"ok":true,"threadId":"first"}""") }
        mount(mobile = false, startStream = true) {
            val state by scene.session.state.collectAsState()
            if (state.bot(fixture.id) != null) ChatScreen(Destination.Chat(ChatTarget.Bot(fixture.id, "first")),
                onResolved = {}, onBack = {}, onOpenComputer = {}, onOpenOverview = {})
        }
        val sharing = scene.session.mobileSharing
        compose.onNode(hasSetTextAction()).performTextInput("Before approval")
        compose.onNodeWithText(compose.activity.getString(R.string.startupbot_paired_examples)).assertIsDisplayed()
        compose.onNodeWithText("Not now").performClick()
        compose.onNode(hasSetTextAction()).assertTextContains("Before approval")
        assertTrue(requests.none { it.method == "POST" })
        compose.onNodeWithContentDescription("Privacy").performClick()
        compose.onNodeWithText("Allow and send").assertIsEnabled().performClick()
        compose.waitUntil(5_000) { requests.any { it.method == "POST" } && scene.httpIdle }
        assertTrue(checkNotNull(sharing.choice.value).allowed)
        compose.onNode(hasSetTextAction()).performTextInput("After approval")
        compose.onNodeWithText("Allow and send").assertDoesNotExist()
        compose.runOnIdle { assertTrue(sharing.set(checkNotNull(sharing.choice.value), false)) }
        compose.onNodeWithText("Allow and send").assertIsDisplayed()
        compose.onNode(hasSetTextAction()).assertTextContains("After approval")
        assertEquals(1, requests.count { it.method == "POST" })
    }

    @Test @Config(qualifiers = "w390dp-h844dp")
    fun inlineSharingPairedUsesGenericCopyForRoutedOrUnknownModels() {
        fun chosen(model: String) = fixture.copy(tasks = fixture.tasks!!.map {
            if (it.threadId == "first") it.copy(modelSelection = ModelSelection("current", model)) else it
        })
        instanceCatalog = """{"instances":[{"instanceId":"current","driverKind":"grokAgent",
            "snapshot":{"state":"available","authenticated":true},"models":{"default":"grok-4.7","options":[
            {"id":"grok-4.7","label":"Official"},{"id":"ollama::other","label":"Local"},
            {"id":"configured","label":"Private","custom":true}]}}]}"""
        val frames = MutableSharedFlow<StreamFrame>(extraBufferCapacity = 8)
        mount(bot = chosen("grok-4.7"), events = {
            flow {
                emit(StreamFrame(Frame.Hello(cursor = "fixture:1", resumed = false), seq = 1))
                emitAll(frames)
            }
        }) {
            val state by scene.session.state.collectAsState()
            if (state.bot(fixture.id) != null) ChatScreen(Destination.Chat(ChatTarget.Bot(fixture.id, "first")),
                onResolved = {}, onBack = {}, onOpenComputer = {}, onOpenOverview = {})
        }
        val known = "Grok\n" + compose.activity.getString(R.string.startupbot_paired_disclosure)
        val unknown = compose.activity.getString(R.string.startupbot_paired_examples)
        compose.onNode(hasSetTextAction()).performTextInput("Local draft")
        compose.waitUntil(5_000) { compose.onAllNodesWithText(known).fetchSemanticsNodes().isNotEmpty() }
        val prior = compose.onNodeWithText("Allow and send").fetchSemanticsNode().config[SemanticsActions.OnClick].action!!
        for ((i, model) in listOf("ollama::other", "configured", "missing").withIndex()) {
            compose.runOnIdle { frames.tryEmit(StreamFrame(Frame.Bot(chosen(model)), seq = i + 2)) }
            compose.waitUntil(5_000) {
                scene.session.state.value.bot(fixture.id)?.tasks?.firstOrNull()?.modelSelection?.model == model
            }
            compose.onNodeWithText(unknown).assertIsDisplayed()
            compose.onNodeWithText(known).assertDoesNotExist()
        }
        compose.runOnIdle { prior() }
        compose.onNode(hasSetTextAction()).assertTextContains("Local draft")
        assertFalse(checkNotNull(scene.session.mobileSharing.choice.value).allowed)
        assertTrue(requests.none { it.method == "POST" })
    }

    @Test @Config(qualifiers = "w390dp-h844dp")
    fun inlineSharingPinsTheNamedModelInTheFirstSend() {
        val model = ModelSelection("startupbot-text", "anthropic/claude-sonnet")
        val bot = fixture.copy(tasks = fixture.tasks!!.map {
            if (it.threadId == "first") it.copy(modelSelection = model) else it
        })
        answerAction = { json("""{"ok":true,"threadId":"first"}""") }
        mount(bot = bot, mobile = true, startStream = true, events = {
            flow {
                emit(StreamFrame(Frame.Hello(cursor = "fixture:1", resumed = false), seq = 1))
                kotlinx.coroutines.awaitCancellation()
            }
        }) {
            val state by scene.session.state.collectAsState()
            if (state.bot(bot.id) != null) ChatScreen(Destination.Chat(ChatTarget.Bot(bot.id, "first")),
                onResolved = {}, onBack = {}, onOpenComputer = {}, onOpenOverview = {})
        }
        compose.onNode(hasSetTextAction()).performTextInput("Approved model")
        compose.onNodeWithText(compose.activity.getString(R.string.startupbot_chat_recipient, "Claude · OpenRouter")).assertIsDisplayed()
        compose.onNodeWithText("Allow and send").performClick()
        compose.waitUntil(5_000) { requests.any { it.method == "POST" } && scene.httpIdle }
        val body = org.json.JSONObject(requests.single { it.method == "POST" }.body.readUtf8())
        assertEquals("first", body.getString("threadId"))
        assertEquals(model.model, body.getString("model"))
    }

    @Test @Config(qualifiers = "w390dp-h844dp")
    fun inlineSharingRecipientUsesOnlyConfirmedSelectedTaskAndDiscardsStaleModelTap() {
        fun chosen(instance: String, model: String) = fixture.copy(tasks = fixture.tasks!!.map {
            if (it.threadId == "first") it.copy(modelSelection = ModelSelection(instance, model)) else it
        })
        assertNull(confirmedRecipient(Chat.BotChat(fixture).consentModel()))
        assertNull(confirmedRecipient(ModelSelection("unverified", "deepseek/fake")))
        assertEquals("OpenAI", confirmedRecipient(ModelSelection("openai-direct", "gpt")))
        assertEquals("OpenAI", confirmedRecipient(ModelSelection("openai-personal", "gpt")))
        assertEquals("OpenAI · OpenRouter", confirmedRecipient(ModelSelection("startupbot-text", "openai/gpt")))
        assertEquals("Claude · OpenRouter", confirmedRecipient(ModelSelection("startupbot-text", "anthropic/claude-sonnet")))
        assertEquals("Gemini · OpenRouter", confirmedRecipient(ModelSelection("startupbot-text", "google/gemini-test")))
        assertEquals("Grok · OpenRouter", confirmedRecipient(ModelSelection("startupbot-text", "x-ai/grok-test")))
        assertNull(confirmedRecipient(ModelSelection("current", "test")))
        assertEquals("OpenRouter", confirmedRecipient(ModelSelection("startupbot-text", "untrusted/raw")))
        val frames = MutableSharedFlow<StreamFrame>(extraBufferCapacity = 8)
        mount(bot = chosen("startupbot-text", "deepseek/deepseek-v3"), mobile = true, startStream = true, events = {
            flow {
                emit(StreamFrame(Frame.Hello(cursor = "fixture:1", resumed = false), seq = 1))
                emitAll(frames)
            }
        }) {
            val state by scene.session.state.collectAsState()
            if (state.bot(fixture.id) != null) ChatScreen(Destination.Chat(ChatTarget.Bot(fixture.id, "first")),
                onResolved = {}, onBack = {}, onOpenComputer = {}, onOpenOverview = {})
        }
        compose.onNode(hasSetTextAction()).performTextInput("Review this")
        compose.onNodeWithText(compose.activity.getString(R.string.startupbot_chat_recipient, "DeepSeek · OpenRouter")).assertIsDisplayed()
        val old = compose.onNodeWithText("Allow and send").fetchSemanticsNode().config[SemanticsActions.OnClick].action!!
        compose.runOnIdle { frames.tryEmit(StreamFrame(Frame.Bot(chosen("openai-direct", "gpt")), seq = 2)) }
        compose.waitUntil(5_000) {
            compose.onAllNodesWithText(compose.activity.getString(R.string.startupbot_chat_recipient, "OpenAI")).fetchSemanticsNodes().isNotEmpty()
        }
        compose.runOnIdle { old() }
        assertFalse(checkNotNull(scene.session.mobileSharing.choice.value).allowed)
        assertTrue(requests.none { it.method == "POST" })
        val sharing = scene.session.mobileSharing
        compose.runOnIdle {
            assertTrue(sharing.set(checkNotNull(sharing.choice.value), true))
            frames.tryEmit(StreamFrame(Frame.Bot(chosen("startupbot-text", "anthropic/claude-sonnet")), seq = 3))
        }
        compose.waitUntil(5_000) {
            scene.session.state.value.bot(fixture.id)?.tasks?.singleOrNull { it.threadId == "first" }
                ?.modelSelection?.model == "anthropic/claude-sonnet"
        }
        compose.onNodeWithText("Allow and send").assertDoesNotExist()
        compose.onNode(hasSetTextAction()).performTextInput(" too")
        compose.onNodeWithText("Allow and send").assertDoesNotExist()
        compose.runOnIdle { assertTrue(sharing.set(checkNotNull(sharing.choice.value), false)) }
        compose.onNodeWithText(compose.activity.getString(R.string.startupbot_chat_recipient, "Claude · OpenRouter")).assertIsDisplayed()
        compose.onNodeWithText("Allow and send").assertIsDisplayed()
        assertTrue(requests.none { it.method == "POST" })
    }

    @Test
    @Config(qualifiers = "w390dp-h844dp")
    fun inlineSharingRequiresExplicitConsentAndSendsOnlyTheVisibleDraft() {
        answerAction = { json("""{"ok":true,"threadId":"first"}""") }
        mountSharingChat()
        val disclosure = compose.activity.getString(R.string.startupbot_chat_disclosure)
        compose.onNodeWithText(disclosure).assertDoesNotExist()
        val text = "Unsent until I send"
        compose.onNode(hasSetTextAction()).performTextInput(text)
        compose.onNodeWithText(disclosure).assertIsDisplayed()
        compose.onNodeWithText("Allow sharing with AI providers and tools").assertDoesNotExist()
        compose.onNodeWithContentDescription("Send").assertDoesNotExist()
        val stale = compose.onNodeWithText("Allow and send").fetchSemanticsNode().config[SemanticsActions.OnClick].action!!
        compose.onNodeWithText("Not now").performClick()
        compose.onNodeWithText("Allow and send").assertDoesNotExist()
        compose.runOnIdle { stale() }
        compose.onNode(hasSetTextAction()).assertTextContains(text)
        compose.onNodeWithContentDescription("Privacy").performClick()
        compose.onNodeWithText(disclosure).assertIsDisplayed()
        assertFalse(checkNotNull(scene.session.mobileSharing.choice.value).allowed)
        assertTrue(requests.none { it.method == "POST" })
        compose.onNodeWithText("Allow and send").assertIsEnabled().performClick()
        compose.waitUntil(5_000) {
            compose.waitForIdle()
            requests.any { it.method == "POST" } && scene.httpIdle
        }
        val request = requests.single { it.method == "POST" }
        assertEquals("/api/bots/${fixture.id}/messages", request.path)
        val body = org.json.JSONObject(request.body.readUtf8())
        assertEquals(text, body.getString("text"))
        assertEquals("first", body.getString("threadId"))
        assertTrue(checkNotNull(scene.session.mobileSharing.choice.value).allowed)
        compose.onNodeWithText("Allow and send").assertDoesNotExist()
        compose.onNode(hasSetTextAction()).performTextInput("A second message")
        compose.onNodeWithText("Allow and send").assertDoesNotExist()
        assertEquals(1, requests.count { it.method == "POST" })
    }

    @Test
    fun inlineSharingRejectsStaleEditsThreadsAndPermissionSnapshots() {
        val thread = androidx.compose.runtime.mutableStateOf("first")
        mountSharingChat { thread.value }
        val text = "Keep this draft"
        fun action() = compose.onNodeWithText("Allow and send").fetchSemanticsNode().config[SemanticsActions.OnClick].action!!
        compose.onNode(hasSetTextAction()).performTextInput(text)
        val oldRevision = action()
        compose.runOnIdle {
            val draft = scene.environment.chatDrafts.composer("first")
            draft.onTypedChange("Temporarily changed")
            draft.onTypedChange(text)
            oldRevision()
        }
        val oldThread = action()
        compose.runOnIdle { thread.value = "second" }
        compose.onNode(hasSetTextAction()).performTextInput(text)
        compose.runOnIdle { oldThread() }
        val oldPermission = action()
        compose.runOnIdle {
            val sharing = scene.session.mobileSharing
            assertFalse(checkNotNull(sharing.choice.value).allowed)
            assertTrue(sharing.set(checkNotNull(sharing.choice.value), false))
            oldPermission()
        }
        assertFalse(checkNotNull(scene.session.mobileSharing.choice.value).allowed)
        compose.onNode(hasSetTextAction()).assertTextContains(text)
        setPlanSharing(true)
        compose.onNodeWithContentDescription("Send").assertIsEnabled()
        setPlanSharing(false)
        compose.onNodeWithText("Allow and send").assertIsEnabled()
        assertTrue(requests.none { it.method == "POST" })
    }

    private fun mountSharingChat(thread: () -> String = { "first" }) {
        mount(mobile = true, startStream = true) {
            val state by scene.session.state.collectAsState()
            if (state.bot(fixture.id) != null) {
                val destination = Destination.Chat(ChatTarget.Bot(fixture.id, thread()))
                ChatScreen(destination, onResolved = {}, onBack = {}, onOpenComputer = {}, onOpenOverview = {})
            }
        }
    }

    @Test @Config(qualifiers = "fr-w320dp-h640dp-mdpi")
    @org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
    fun pairedNewGroupUsesTheMenuOnceAndFitsLocalizedTextAtLargeScale() {
        val navigator = CompanionNavigator()
        mount {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, 1.5f)) {
                RosterScreen(navigator)
            }
        }
        val label = compose.activity.getString(R.string.ui_new_group)
        compose.onNodeWithText(compose.activity.getString(R.string.ui_groups).uppercase()).assertDoesNotExist()
        compose.onNodeWithText(label).assertDoesNotExist()
        val create = compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_create))
        val target = create.assertIsDisplayed().getUnclippedBoundsInRoot()
        assertTrue(target.right - target.left >= 48.dp && target.bottom - target.top >= 48.dp)
        create.performClick()
        val tile = compose.onNodeWithText(label).assertIsDisplayed().getUnclippedBoundsInRoot()
        assertTrue(tile.bottom - tile.top >= 48.dp)
        val layout = mutableListOf<TextLayoutResult>()
        compose.onNodeWithText(label, useUnmergedTree = true).performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(layout) }
        val result = layout.single()
        assertFalse(result.hasVisualOverflow, "tile=$tile size=${result.size} lines=${result.lineCount} width=${result.didOverflowWidth} height=${result.didOverflowHeight}")
        assertTrue(tile.right <= 320.dp)
    }

    @Test @Config(qualifiers = "vi-w390dp-h844dp-mdpi")
    @org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
    fun pairedNewGroupKeepsRealGroupsAndReadableAgentPreviewsAtBothScales() {
        val navigator = CompanionNavigator()
        val scale = androidx.compose.runtime.mutableFloatStateOf(1f)
        val dark = androidx.compose.runtime.mutableStateOf(false)
        val preview = "Đã cập nhật kế hoạch tuần và tổng hợp các việc cần làm trước cuộc họp ngày mai."
        fun agent(id: String, name: String, title: String, body: String, text: String, count: Int? = null): Bot {
            val reply = Message("reply-$id", Message.Role.BOT, Message.Kind.TEXT, 1_740_991_800_000.0, text)
            return bot(id, name, title).copy(mascotBody = body, unread = count != null, messages = listOf(reply),
                tasks = listOf(BotTask("thread-$id", "Kế hoạch", 0.0, unread = count != null, unreadCount = count)))
        }
        val ken = agent("bot-1", "Ken", "CEO", "animal-owl", preview, 5).copy(chiefOfStaff = true)
        val others = listOf(
            agent("bot-2", "An", "Thiết kế", "animal-fox", "Bản thiết kế đã sẵn sàng để bạn xem."),
            agent("bot-3", "An", "Tiếp thị", "animal-dog", "Đã chuẩn bị nội dung cho tuần tới.", 2),
            agent("bot-4", "Lan", "Tài chính", "animal-panda", "Báo cáo tháng này đã hoàn tất."),
        )
        mount(bot = ken, others = others, rooms = listOf(room().copy(name = "Dự án"))) {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, scale.floatValue)) {
                CompanionTheme(darkTheme = dark.value) {
                    androidx.compose.material3.Surface { RosterScreen(navigator, agentsTab = true) }
                }
            }
        }
        for ((value, night) in listOf(1f to false, 1f to true, 1.5f to true, 1.5f to false)) {
            compose.runOnIdle {
                scale.floatValue = value
                dark.value = night
            }
            compose.onNodeWithText("Tạo nhóm").assertDoesNotExist()
            compose.onNodeWithText("NHÓM").assertIsDisplayed()
            compose.onNodeWithText("AI Agents").assertIsDisplayed()
            compose.onNodeWithText("CÁC BOT").assertDoesNotExist()
            compose.onNodeWithText("Dự án").assertIsDisplayed()
            val size = if (value == 1f) "normal" else "large"
            val theme = if (night) "-dark" else ""
            compose.runOnIdle { compose.activity.renderFixture("ai-agents-vi-$size$theme") }
            compose.onNode(hasText("Ken") and hasText("5") and hasText(preview)).assertIsDisplayed()
            val layout = mutableListOf<TextLayoutResult>()
            compose.onNodeWithText(preview, useUnmergedTree = true).assertIsDisplayed()
                .performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(layout) }
            assertEquals(2, layout.single().lineCount)
            assertEquals(androidx.compose.ui.text.font.FontWeight.Normal, layout.single().layoutInput.style.fontWeight)
            assertTrue(layout.single().size.width >= 150)
            val toggle = compose.onNodeWithTag("threads-toggle.bot-1").getUnclippedBoundsInRoot()
            assertTrue(toggle.bottom - toggle.top >= 48.dp)
            compose.onNodeWithText("CEO", useUnmergedTree = true).assertDoesNotExist()
            val nameLayout = mutableListOf<TextLayoutResult>()
            val nameNode = compose.onNodeWithText("Ken", useUnmergedTree = true).assertIsDisplayed()
            nameNode.performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(nameLayout) }
            with(nameLayout.single()) {
                assertFalse(hasVisualOverflow || isLineEllipsized(0),
                    "scale=$value dark=$night size=$size width=$didOverflowWidth height=$didOverflowHeight end=${getLineRight(0)}")
            }
            val title = nameNode.getUnclippedBoundsInRoot()
            assertTrue(toggle.top <= title.top && toggle.bottom >= title.bottom)
            if (value == 1f) {
                compose.onNodeWithText("1", useUnmergedTree = true).assertDoesNotExist()
                compose.onNodeWithContentDescription("Các luồng của Ken").assertIsDisplayed()
                val role = compose.onNodeWithText("#1 · Thiết kế", useUnmergedTree = true).assertIsDisplayed().getUnclippedBoundsInRoot()
                val names = compose.onAllNodesWithText("An", useUnmergedTree = true)
                names.assertCountEquals(2)
                assertTrue((0..1).any { index ->
                    val name = names[index].getUnclippedBoundsInRoot()
                    role.left > name.right && role.top < name.bottom && role.bottom > name.top
                })
                compose.onNodeWithText("#2 · Tiếp thị", useUnmergedTree = true).assertIsDisplayed()
                compose.onNodeWithTag("threads-toggle.bot-1").performClick()
                compose.onNodeWithTag("thread.thread-bot-1").assertIsDisplayed()
                compose.onNodeWithText(preview, useUnmergedTree = true).assertIsDisplayed()
                compose.onNodeWithTag("threads-toggle.bot-1").performClick()
            }
        }
        compose.onNodeWithTag("threads-toggle.bot-1").performClick()
        compose.onNodeWithTag("thread.thread-bot-1").assertIsDisplayed()
        compose.onNodeWithText(preview, useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("5", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("Bản cập nhật").assertIsDisplayed()
        compose.onNodeWithContentDescription("Sắp xếp các bot thành một phần").assertDoesNotExist()
        compose.onNodeWithText("Luồng trò chuyện", useUnmergedTree = true).assertDoesNotExist()
        val expanded = compose.onNodeWithTag("threads-toggle.bot-1").getUnclippedBoundsInRoot()
        val heading = compose.onNodeWithText("Ken", useUnmergedTree = true).getUnclippedBoundsInRoot()
        assertTrue(expanded.top <= heading.top && expanded.bottom >= heading.bottom)
        assertTrue(expanded.right - expanded.left >= 48.dp && expanded.bottom - expanded.top >= 48.dp)
        compose.runOnIdle { compose.activity.renderFixture("ai-agents-vi-expanded") }
        compose.onNodeWithContentDescription("Tạo").performClick()
        compose.onNodeWithText("Sắp xếp bot").assertIsDisplayed()
        compose.onNodeWithText("Tạo nhóm").assertIsDisplayed()
        compose.onNodeWithText("Tạo AI Agent").assertIsDisplayed()
        assertTrue(requests.none { it.method != "GET" || it.path?.startsWith("/api/threads/") == true })
    }

    @Test @Config(qualifiers = "vi-w320dp-h640dp-mdpi")
    @org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
    fun pairedNewGroupSingleConversationOpensDirectlyFromTheBot() {
        val navigator = CompanionNavigator()
        val source = fixture.copy(name = "Ken", title = "Thiết kế",
            tasks = listOf(fixture.tasks!!.first().copy(title = "Kế hoạch")))
        mount(bot = source) {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, 1.5f)) {
                androidx.compose.material3.Surface { RosterScreen(navigator, agentsTab = true) }
            }
        }
        val toggle = compose.onNodeWithTag("threads-toggle.${source.id}")
        compose.onNodeWithText("Luồng trò chuyện", useUnmergedTree = true).assertDoesNotExist()
        toggle.assertIsDisplayed().performClick()
        compose.onNodeWithTag("thread.first").assertIsDisplayed()
        val buttons = listOf(toggle) + listOf(R.string.ui_new_thread_with, R.string.ui_manage_s_threads).map {
            compose.onNodeWithContentDescription(compose.activity.getString(it, "Ken"))
        }
        for (button in buttons) {
            val bounds = button.assertIsDisplayed().getUnclippedBoundsInRoot()
            assertTrue(bounds.right - bounds.left >= 48.dp && bounds.bottom - bounds.top >= 48.dp)
        }
        compose.runOnIdle { compose.activity.renderFixture("ai-agents-vi-narrow") }
        compose.onNodeWithText(source.title, useUnmergedTree = true).assertDoesNotExist()
        val layout = mutableListOf<TextLayoutResult>()
        val node = compose.onNodeWithText(source.name, useUnmergedTree = true).assertIsDisplayed()
        node.performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(layout) }
        val result = layout.single()
        assertEquals(1, result.lineCount)
        assertFalse(result.hasVisualOverflow || result.isLineEllipsized(0))
        val title = node.getUnclippedBoundsInRoot()
        val button = toggle.getUnclippedBoundsInRoot()
        assertTrue(button.top <= title.top && title.bottom <= button.bottom)
        assertTrue(title.bottom <= compose.onNodeWithTag("thread.first").getUnclippedBoundsInRoot().top)
        compose.onNodeWithText("Kế hoạch").assertIsDisplayed()
        assertEquals(Destination.Roster, navigator.current)
        toggle.performClick()
        compose.onNodeWithTag("thread.first").assertDoesNotExist()
        compose.onNodeWithText("Ken").performClick()
        compose.waitUntil(5_000) { navigator.current == Destination.Chat(ChatTarget.Bot(source.id, "first")) }
        assertTrue(requests.none { it.method != "GET" })
    }

    @Test
    fun pairedSecondaryConversationRequiresSuccessfulHistoryAndVisibleTailBeforeRead() {
        val owner = object : LifecycleOwner { override val lifecycle = LifecycleRegistry.createUnsafe(this) }
        val window = object : androidx.compose.ui.platform.WindowInfo {
            override val isWindowFocused: Boolean get() = true
        }
        val bot = fixture.copy(tasks = fixture.tasks!!.map { it.copy(unread = it.threadId == "second") })
        val destination = Destination.Chat(ChatTarget.Bot(bot.id, "second"))
        val arrived = CountDownLatch(1)
        val release = CountDownLatch(1)
        val retry = kotlinx.coroutines.CompletableDeferred<Unit>()
        val failures = AtomicInteger()
        fun reads() = requests.filter { it.path == "/api/bots/${bot.id}/read" }
        answerAction = { json("""{"ok":true}""") }
        answerHistory = {
            if (arrived.count > 0) {
                arrived.countDown()
                check(release.await(10, TimeUnit.SECONDS))
                MockResponse().setResponseCode(503)
            } else json("""{"messages":[{"id":"reply","role":"bot","kind":"text","at":1,"text":"Visible reply"}],"hasMore":false}""")
        }
        compose.runOnUiThread { owner.lifecycle.currentState = Lifecycle.State.RESUMED }
        mount(bot = bot) {
            val state by scene.session.state.collectAsState()
            val epoch by scene.session.clientEpoch.collectAsState()
            val status by scene.session.status.collectAsState()
            val chat = (ThreadResolution.resolve(state, destination) as ThreadResolution.Result.Open).chat
            androidx.compose.runtime.LaunchedEffect(status) {
                if (status != Session.Status.Live) return@LaunchedEffect
                scene.session.loadThreadIfNeeded(chat.threadId)
                if (!scene.session.state.value.hasLoadedPage(chat.threadId)) {
                    failures.incrementAndGet()
                    retry.await()
                    scene.session.loadThreadIfNeeded(chat.threadId)
                }
            }
            CompositionLocalProvider(LocalLifecycleOwner provides owner, androidx.compose.ui.platform.LocalWindowInfo provides window) {
                val list = androidx.compose.foundation.lazy.rememberLazyListState()
                val rows = state.visibleTranscript(chat.threadId)
                ChatReadReceipt(chat, state, list, epoch, desktopControls = true, covered = false,
                    roomTail = rows.lastOrNull()?.id)
                androidx.compose.foundation.lazy.LazyColumn(Modifier.height(160.dp).testTag("paired-page"), state = list) {
                    item { androidx.compose.foundation.layout.Spacer(Modifier.height(350.dp)) }
                    for (row in rows) item(key = row.id) { Text(row.text.orEmpty(), Modifier.height(64.dp)) }
                }
            }
        }
        try {
            compose.waitUntil(5_000) { arrived.count == 0L }
            compose.runOnIdle { assertTrue(reads().isEmpty()) }
        } finally { release.countDown() }
        compose.waitUntil(5_000) { compose.waitForIdle(); failures.get() == 1 && scene.httpIdle }
        compose.runOnIdle {
            assertTrue(reads().isEmpty())
            retry.complete(Unit)
        }
        compose.waitUntil(5_000) { compose.waitForIdle(); scene.session.state.value.hasLoadedPage("second") }
        assertEquals(2, requests.count { it.path?.startsWith("/api/threads/second/messages") == true })
        compose.runOnIdle { assertTrue(reads().isEmpty()) }
        compose.onNodeWithTag("paired-page").performScrollToIndex(1)
        compose.onNodeWithText("Visible reply").assertIsDisplayed()
        compose.waitUntil(5_000) { compose.waitForIdle(); reads().isNotEmpty() }
        assertEquals("""{"threadId":"second","throughId":"reply","reason":"seen"}""", reads().single().body.readUtf8())
    }

    @Test
    fun groupHistoryAcknowledgesOnlyTheVisibleLoadedPageOfTheChosenThread() {
        val owner = object : LifecycleOwner { override val lifecycle = LifecycleRegistry.createUnsafe(this) }
        val window = object : androidx.compose.ui.platform.WindowInfo {
            override val isWindowFocused: Boolean get() = true
        }
        val line = Message("reply-b", Message.Role.BOT, Message.Kind.TEXT, 100.0, text = "Reply in B")
        val steps = listOf("one", "two").mapIndexed { i, id ->
            Message(id, Message.Role.BOT, Message.Kind.ACTIVITY, 101.0 + i, text = "Activity in B")
        }
        val group = room().copy(threadId = "a", tasks = listOf(
            BotTask("a", "Active", 1.0), BotTask("b", "History", 2.0, unread = true)))
        val page = kotlinx.coroutines.CompletableDeferred<Unit>()
        val nav = CompanionNavigator()
        nav.openRecent(Chat.RoomChat(group.copy(threadId = "b")))
        fun reads() = requests.filter { it.path == "/api/groups/${group.id}/read" }
        answerAction = { json("""{"ok":true}""") }
        answerHistory = { json(CompanionJson.encodeToString(ThreadPage.serializer(), ThreadPage(listOf(line) + steps, false))) }
        compose.runOnUiThread { owner.lifecycle.currentState = Lifecycle.State.RESUMED }
        mount(rooms = listOf(group)) {
            val state by scene.session.state.collectAsState()
            val epoch by scene.session.clientEpoch.collectAsState()
            androidx.compose.runtime.LaunchedEffect(Unit) {
                page.await()
                scene.session.loadThreadIfNeeded("b")
            }
            val result = ThreadResolution.resolve(state, nav.current as Destination.Chat)
            val chat = (result as ThreadResolution.Result.Open).chat
            CompositionLocalProvider(LocalLifecycleOwner provides owner, androidx.compose.ui.platform.LocalWindowInfo provides window) {
                val list = androidx.compose.foundation.lazy.rememberLazyListState()
                val rows = state.visibleTranscript(chat.threadId)
                val rendered = transcriptRows(rows, ActivityDetail.REDUCED)
                ChatReadReceipt(chat, state, list, epoch, desktopControls = true, covered = false,
                    roomTail = rows.lastOrNull()?.id, roomRowKey = rendered.lastOrNull()?.id)
                androidx.compose.foundation.lazy.LazyColumn(Modifier.height(160.dp).testTag("group-page"), state = list) {
                    item { androidx.compose.foundation.layout.Spacer(Modifier.height(350.dp)) }
                    for (row in rendered) item(key = row.id) { Text(row.head.text.orEmpty(), Modifier.height(64.dp)) }
                }
            }
        }
        compose.runOnIdle {
            assertTrue(reads().isEmpty())
            page.complete(Unit)
        }
        compose.waitUntil(5_000) { compose.waitForIdle(); scene.session.state.value.hasLoadedPage("b") }
        assertEquals(1, requests.count { it.path?.startsWith("/api/threads/b/messages") == true })
        compose.runOnIdle { assertTrue(reads().isEmpty()) }
        compose.onNodeWithTag("group-page").performScrollToIndex(1)
        compose.onNodeWithText("Reply in B").assertIsDisplayed()
        compose.waitUntil(5_000) { compose.waitForIdle(); reads().isNotEmpty() }
        assertEquals("""{"threadId":"b","throughId":"two"}""", reads().single().body.readUtf8())
    }

    @Test
    fun readReceiptRequiresForegroundFocusUncoveredVisibleRowAndTracksChangedBoundary() {
        val owner = object : LifecycleOwner { override val lifecycle = LifecycleRegistry.createUnsafe(this) }
        val covered = androidx.compose.runtime.mutableStateOf(false)
        val focus = androidx.compose.runtime.mutableStateOf(true)
        val window = object : androidx.compose.ui.platform.WindowInfo {
            override val isWindowFocused: Boolean get() = focus.value
        }
        val frames = MutableSharedFlow<StreamFrame>(extraBufferCapacity = 8)
        val line = Message("initial-answer", Message.Role.BOT, Message.Kind.TEXT, 100.0, text = "First")
        val later = line.copy(id = "later-answer", at = 200.0, text = "Second")
        fun snapshot(message: Message) = fixture.copy(unread = true,
            tasks = listOf(fixture.tasks!!.first().copy(unread = true, unreadThroughId = message.id)),
            messages = listOf(line, later))
        fun reads() = requests.filter { it.path == "/api/bots/${fixture.id}/read" }
        val release = CountDownLatch(1)
        panelLoad = "/api/bots/${fixture.id}/read" to release
        answerAction = { json("""{"ok":true}""") }
        compose.runOnUiThread { owner.lifecycle.currentState = Lifecycle.State.RESUMED }
        mount(bot = snapshot(line), mobile = true, startStream = true, events = {
            flow {
                emit(StreamFrame(Frame.Hello(cursor = "fixture:1", resumed = false), seq = 1))
                emitAll(frames)
            }
        }) {
            val state by scene.session.state.collectAsState()
            val epoch by scene.session.clientEpoch.collectAsState()
            val bot = state.bot(fixture.id) ?: return@mount
            CompositionLocalProvider(LocalLifecycleOwner provides owner, androidx.compose.ui.platform.LocalWindowInfo provides window) {
                val list = androidx.compose.foundation.lazy.rememberLazyListState()
                ChatReadReceipt(Chat.BotChat(bot), state, list, epoch, desktopControls = false, covered = covered.value)
                androidx.compose.foundation.lazy.LazyColumn(Modifier.height(180.dp).testTag("receipt-list"), state = list) {
                    item { androidx.compose.foundation.layout.Spacer(Modifier.height(360.dp)) }
                    item(key = line.id) { Text("First", Modifier.height(64.dp)) }
                    item(key = later.id) { Text("Second", Modifier.height(64.dp)) }
                }
            }
        }
        compose.waitUntil(5_000) { frames.subscriptionCount.value > 0 }
        compose.runOnIdle {
            val snapshot = scene.session.state.value
            assertTrue(snapshot.hasReadBoundary(Chat.BotChat(checkNotNull(snapshot.bot(fixture.id)))))
            assertTrue(reads().isEmpty())
            covered.value = true
        }
        compose.onNodeWithTag("receipt-list").performScrollToIndex(1)
        compose.onNodeWithText("First").assertIsDisplayed()
        compose.runOnIdle {
            assertTrue(reads().isEmpty())
            owner.lifecycle.currentState = Lifecycle.State.STARTED
            covered.value = false
        }
        compose.runOnIdle {
            assertTrue(reads().isEmpty())
            focus.value = false
            owner.lifecycle.currentState = Lifecycle.State.RESUMED
        }
        compose.runOnIdle {
            assertTrue(reads().isEmpty())
            focus.value = true
        }
        try {
            compose.waitUntil(5_000) { compose.waitForIdle(); reads().size == 1 }
            assertEquals("""{"threadId":"first","throughId":"initial-answer"}""", reads().single().body.readUtf8())
            compose.runOnIdle { covered.value = true }
            compose.waitForIdle()
        } finally {
            panelLoad = null
            release.countDown()
        }
        compose.runOnIdle {
            assertEquals(1, reads().size)
            covered.value = false
        }
        compose.waitUntil(5_000) { compose.waitForIdle(); reads().size == 2 }
        assertEquals("""{"threadId":"first","throughId":"initial-answer"}""", reads().last().body.readUtf8())
        compose.runOnIdle { frames.tryEmit(StreamFrame(Frame.Bot(snapshot(later)), seq = 2)) }
        compose.waitUntil(5_000) { compose.waitForIdle(); reads().size == 3 }
        assertEquals("""{"threadId":"first","throughId":"later-answer"}""", reads().last().body.readUtf8())
    }

    @Test @Config(qualifiers = "w390dp-h820dp-mdpi")
    @org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
    fun oneKenOpensGroupAndAddsAnAgentOnlyOnConfirmationWithoutLosingTheDraft() {
        val navigator = CompanionNavigator()
        val extra = bot("bot-2", "Ken").copy(section = "Sales")
        answerAction = { request ->
            if (request.path == "/api/bots" && request.method == "POST") {
                json("""{"bot":${CompanionJson.encodeToString(Bot.serializer(), extra)}}""")
            } else MockResponse().setResponseCode(404)
        }
        mount(bot = fixture.copy(name = "Ken", chiefOfStaff = true)) { RosterScreen(navigator, agentsTab = true) }
        compose.waitUntil(5_000) { scene.session.status.value == Session.Status.Live }
        compose.onNodeWithContentDescription("Create").performClick()
        compose.onNodeWithText(compose.activity.getString(R.string.ui_room_council)).assertDoesNotExist()
        compose.onNodeWithText("AI Twin").assertIsEnabled()
        compose.onNodeWithText("New group").performClick()
        compose.onNode(hasSetTextAction()).performTextReplacement("Weekly review")
        compose.onNodeWithText("Select at least 2 AI Agents.").assertDoesNotExist()
        compose.onNodeWithText("Create").assertIsNotEnabled()
        compose.onNodeWithTag("agent-picker.bot-1").performScrollTo().assertIsNotSelected().performClick()
        compose.onNodeWithText("Create").assertIsEnabled()
        compose.onNodeWithText("New AI Agent").performScrollTo().performClick()
        compose.onNodeWithTag("new-group-confirm-agent").assertIsEnabled()
        assertTrue(requests.none { it.method == "POST" && it.path in setOf("/api/bots", "/api/groups") })
        compose.onNodeWithTag("new-group-confirm-agent").performClick()
        compose.waitUntil(5_000) { compose.waitForIdle(); scene.session.state.value.bot(extra.id) != null }
        compose.onNode(hasSetTextAction()).assertTextContains("Weekly review")
        compose.onNodeWithTag("agent-picker.bot-1").assertIsOn().assertIsSelected().assertTextContains("#1 · Ken")
        compose.onNodeWithText("Create").assertIsEnabled()
        compose.onNodeWithTag("agent-picker.bot-2").performScrollTo().assertIsOff().assertTextContains("#2 · Ken · Sales").performClick()
        compose.onNodeWithText("Create").assertIsEnabled()
        assertEquals(1, requests.count { it.path == "/api/bots" && it.method == "POST" })
        assertTrue(requests.none { it.path == "/api/groups" && it.method == "POST" })
        assertEquals(Destination.Roster, navigator.current)
    }

    @Test @Config(qualifiers = "w390dp-h820dp-mdpi")
    @org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
    fun pairedGroupWaitsForTheNewGreetingAndPreservesOnlyCurrentSelections() {
        val navigator = CompanionNavigator()
        val other = bot("bot-2", "Second")
        val resume = kotlinx.coroutines.CompletableDeferred<Unit>()
        mount(others = listOf(other), events = { count ->
            flow {
                if (count > 1) resume.await()
                emit(StreamFrame(Frame.Hello(cursor = "fixture:1", resumed = false), seq = 1))
                if (count > 1) emit(StreamFrame(Frame.Bot(other.copy(hidden = true)), seq = 2))
                awaitCancellation()
            }
        }) { RosterScreen(navigator, agentsTab = true) }
        compose.waitUntil(5_000) { scene.session.hasActivePairedReadSession }
        compose.onNodeWithContentDescription("Create").performClick()
        compose.onNodeWithText("New group").performClick()
        compose.onNode(hasSetTextAction()).performTextReplacement("Draft")
        compose.onNodeWithTag("agent-picker.bot-1").performScrollTo().performClick()
        compose.onNodeWithTag("agent-picker.bot-2").performScrollTo().performClick()
        compose.onNodeWithText("Create").assertIsEnabled()
        compose.runOnIdle { scene.session.disconnect() }
        compose.onNodeWithText("Create").assertIsNotEnabled()
        compose.onNodeWithTag("agent-picker.bot-1").assertDoesNotExist()
        compose.runOnIdle { scene.session.connect() }
        compose.waitUntil(5_000) { scene.streamStarts.get() == 2 }
        compose.onNodeWithText("Create").assertIsNotEnabled()
        compose.onNodeWithTag("agent-picker.bot-2").assertDoesNotExist()
        resume.complete(Unit)
        compose.waitUntil(5_000) {
            scene.session.hasActivePairedReadSession &&
                scene.session.state.value.bots.none { it.id == other.id && it.hidden != true }
        }
        compose.onNode(hasSetTextAction()).assertTextContains("Draft")
        compose.onNodeWithTag("agent-picker.bot-1").assertIsSelected()
        compose.onNodeWithTag("agent-picker.bot-2").assertDoesNotExist()
        compose.onNodeWithText("Create").assertIsEnabled()
        assertTrue(requests.none { it.method == "POST" && it.path in setOf("/api/bots", "/api/groups") })
    }

    @Test @Config(qualifiers = "w390dp-h820dp-mdpi")
    @org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
    fun pairedGroupCanSubmitJustKenWithoutCreatingAnAgent() {
        val navigator = CompanionNavigator()
        val created = room("solo").copy(name = "Review", memberIds = listOf(fixture.id))
        answerAction = { request ->
            if (request.path == "/api/groups" && request.method == "POST") {
                json("""{"group":${CompanionJson.encodeToString(com.openmausbot.companion.core.Room.serializer(), created)}}""")
            } else MockResponse().setResponseCode(404)
        }
        mount(bot = fixture.copy(name = "Ken", chiefOfStaff = true)) { RosterScreen(navigator, agentsTab = true) }
        compose.waitUntil(5_000) { scene.session.status.value == Session.Status.Live }
        compose.onNodeWithContentDescription("Create").performClick()
        compose.onNodeWithText("New group").performClick()
        compose.onNode(hasSetTextAction()).performTextReplacement("Review")
        compose.onNodeWithTag("agent-picker.bot-1").performScrollTo().performClick()
        compose.onNodeWithText("Create").assertIsEnabled().performClick()
        val expected = Destination.Chat(Chat.RoomChat(created).target)
        compose.waitUntil(5_000) { compose.waitForIdle(); navigator.current == expected }
        val request = requests.single { it.method == "POST" && it.path == "/api/groups" }
        val payload = org.json.JSONObject(request.body.clone().readUtf8())
        assertEquals("Review", payload.getString("name"))
        val ids = payload.getJSONArray("memberIds")
        assertEquals(1, ids.length())
        assertEquals(fixture.id, ids.getString(0))
        assertTrue(requests.none { it.method == "POST" && it.path == "/api/bots" })
    }

    @Test @Config(qualifiers = "w390dp-h820dp-mdpi")
    @org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
    fun accountGroupRestoresTheSameDraftAfterRediscoveryWithoutOldRosterOrPermissions() {
        val connection = requireNotNull(Connection.parse("https://qa.invalid")).copy(
            id = "mobile-" + "a".repeat(64), serverEnvironmentId = "startupbot-mobile:https://qa.invalid",
        )
        val scope = AccountWorkspaceScope(connection.id, requireNotNull(PhoneTwinOwner.from(connection)), 1, 1)
        val ken = bot("00000000-0000-4000-8000-000000000001", "Ken")
        val analyst = bot("00000000-0000-4000-8000-000000000002", "Analyst")
        val workspace = AccountAgentWorkspace(scope, "alice", 1, AccountAgentCapabilities(1, listOf(ken, analyst), true), emptyList())
        val visible = androidx.compose.runtime.mutableStateOf<AccountAgentWorkspace?>(workspace)
        val draft = AccountCreationDraft(workspace)
        mount(mobile = true) {
            visible.value?.let { current ->
                androidx.compose.runtime.key(current.scope, current.historyGeneration) {
                    AccountGroupCreateSheet(current, onCreated = { error("Unexpected creation") }, draft = draft) {}
                }
            }
        }
        compose.onNode(hasSetTextAction()).performTextReplacement("Draft")
        compose.onNodeWithTag("agent-picker.${analyst.id}").performScrollTo().performClick()
        compose.onNodeWithTag("agent-picker.${ken.id}").performScrollTo().performClick()
        compose.runOnIdle { visible.value = null }
        compose.onNodeWithText("Draft").assertDoesNotExist()
        val next = workspace.copy(scope = scope.copy(liveEpoch = 2), agents = workspace.agents.copy(bots = listOf(ken)))
        compose.runOnIdle { visible.value = next }
        compose.onNode(hasSetTextAction()).assertTextContains("Draft")
        compose.onNodeWithTag("agent-picker.${ken.id}").assertIsSelected()
        compose.onNodeWithTag("agent-picker.${analyst.id}").assertDoesNotExist()
        compose.onNodeWithTag("group-responder.${ken.id}").assertIsSelected()
        compose.onNodeWithText("Create").assertIsNotEnabled()
        compose.runOnIdle { visible.value = next.copy(historyGeneration = 2) }
        compose.onNodeWithText("Draft").assertDoesNotExist()
        compose.onNodeWithTag("agent-picker.${ken.id}").assertIsNotSelected()
        assertTrue(requests.none { it.method == "POST" })
    }

    @Test @Config(qualifiers = "w390dp-h820dp-mdpi")
    @org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
    fun accountGroupMembersAndDefaultResponderKeepTheSameDuplicateNameQualifiers() {
        val conn = requireNotNull(Connection.parse("https://qa.invalid")).copy(
            id = "mobile-" + "a".repeat(64), serverEnvironmentId = "startupbot-mobile:https://qa.invalid",
        )
        val scope = AccountWorkspaceScope(conn.id, requireNotNull(PhoneTwinOwner.from(conn)), 1, 1)
        val first = bot("00000000-0000-4000-8000-000000000002", "Ken").copy(section = "Sales")
        val second = bot("00000000-0000-4000-8000-000000000001", "Ken")
        val workspace = AccountAgentWorkspace(scope, "alice", 1, AccountAgentCapabilities(1, listOf(first, second), true), emptyList())
        mount(mobile = true) {
            AccountGroupCreateSheet(workspace, onCreated = { error("Unexpected creation") }) {}
        }
        compose.onNodeWithText("Select at least 2 AI Agents.").assertExists()
        compose.onNodeWithTag("agent-picker.${first.id}").performScrollTo().assertTextContains("#2 · Ken · Sales").performClick()
        compose.onNodeWithTag("agent-picker.${second.id}").performScrollTo().assertTextContains("#1 · Ken").performClick()
        val firstChip = compose.onNodeWithTag("group-responder.${first.id}")
        val secondChip = compose.onNodeWithTag("group-responder.${second.id}")
        firstChip.performScrollTo().assertIsSelected().assertTextContains("#2 · Ken · Sales")
        secondChip.performScrollTo().assertIsNotSelected().assertTextContains("#1 · Ken").performClick()
        secondChip.assertIsSelected()
        firstChip.assertIsNotSelected()
        compose.onNodeWithText("Create").assertIsNotEnabled()
        assertTrue(requests.none { it.method == "POST" })
    }

    @Test @Config(qualifiers = "w390dp-h820dp-mdpi")
    @org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
    fun agentCouncilShortcutChoosesAnEligibleRoomWithoutSending() {
        val navigator = CompanionNavigator()
        val allowed = room("council").copy(name = "Review", councilAvailable = true, section = "Work")
        val sameName = room("another").copy(name = "Review", councilAvailable = true, section = "Design")
        val unavailable = room("standard").copy(name = "Standup")
        val direct = room("direct").copy(name = "Direct", dm = true, councilAvailable = true)
        mount(others = listOf(bot("bot-2", "Analyst")), rooms = listOf(allowed, unavailable, sameName, direct)) {
            RosterScreen(navigator, agentsTab = true)
        }
        compose.waitUntil(5_000) { scene.session.status.value == Session.Status.Live }
        compose.onNodeWithContentDescription("Create").performClick()
        compose.onNodeWithText(compose.activity.getString(R.string.ui_room_council)).performClick()
        compose.onNodeWithTag("council-room.standard").assertDoesNotExist()
        compose.onNodeWithTag("council-room.direct").assertDoesNotExist()
        compose.onNodeWithTag("council-room.another").assertTextContains("#1 · Review").assertTextContains("Design")
        compose.onNodeWithTag("council-room.council").assertIsDisplayed().assertTextContains("#2 · Review").assertTextContains("Work").performClick()
        compose.runOnIdle { assertEquals(Destination.Chat(Chat.RoomChat(allowed).target), navigator.current) }
        assertTrue(requests.none { it.method == "POST" && it.path?.startsWith("/api/groups") == true })
    }

    @Test @Config(qualifiers = "w390dp-h820dp-mdpi")
    @org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
    fun homeAndAgentsShareTheSameCreationSearchAndSettingsActions() {
        val navigator = CompanionNavigator()
        val chief = fixture.copy(name = "Ken", chiefOfStaff = true)
        val home = androidx.compose.runtime.mutableStateOf(true)
        val listeners = mutableListOf<SpeechEngine.Listener>()
        val microphone = fixtureMicrophone(listeners)
        mount(bot = chief, others = listOf(bot("bot-2", "Analyst")), dictation = microphone) {
            androidx.compose.material3.Surface {
                if (home.value) RosterScreen(navigator, home = { create ->
                    HomeWelcome(chief, null, choices = null, onProvider = null, onSearch = {},
                        onOpen = {}, onOpenChat = {}, onSettings = {}, create = create)
                }) else RosterScreen(navigator, agentsTab = true)
            }
        }
        compose.waitUntil(5_000) { scene.session.status.value == Session.Status.Live }
        fun checkToolbar(): List<Float> {
            compose.onNodeWithText("New group").assertDoesNotExist()
            val controls = listOf("Create", "Search", "Settings").map { compose.onNodeWithContentDescription(it) }
            val positions = controls.map { it.assertIsDisplayed().fetchSemanticsNode().boundsInRoot.center.x }
            assertTrue(positions.zipWithNext().all { (left, right) -> left < right })
            controls.first().performClick()
            listOf("New group", "New AI Agent", "AI Twin").forEach {
                compose.onNodeWithText(it).assertIsDisplayed().assertIsEnabled()
            }
            return positions
        }
        compose.runOnIdle {
            compose.activity.renderFixture("home-create-toolbar")
            microphone.bind(compose.activity)
            microphone.toggle(capturing = "Draft")
            assertTrue(microphone.isListening.value || microphone.isStarting.value)
        }
        val original = checkToolbar()
        compose.runOnIdle {
            assertFalse(microphone.isListening.value || microphone.isStarting.value)
            listeners.single().onPartial("late transcript")
            assertFalse(microphone.transcript.value.contains("late transcript"))
            microphone.unbind(compose.activity)
        }
        compose.runOnIdle { home.value = false }
        compose.waitForIdle()
        assertEquals(original, checkToolbar())
        assertTrue(requests.none { it.method == "POST" && it.path?.startsWith("/api/groups") == true })
    }

    @Test
    fun agentCreateMenuOnlyOffersPermittedGroupsAndBots() {
        val mode = androidx.compose.runtime.mutableIntStateOf(0)
        var groups = 0
        var bots = 0
        compose.setContent {
            CompanionTheme(darkTheme = false) {
                AgentCreateMenu(standalone = mode.intValue != 0, canCreateGroup = mode.intValue == 0,
                    canCreateBot = mode.intValue < 2, onGroup = { groups++ }, onBot = { bots++ })
            }
        }
        val open = compose.onNodeWithContentDescription("Create")
        open.performClick()
        compose.onNodeWithText("New thread").assertDoesNotExist()
        compose.onNodeWithText("New AI Agent").assertIsEnabled()
        compose.onNodeWithText("New group").performClick()
        compose.runOnIdle { mode.intValue = 1 }
        open.performClick()
        compose.onNodeWithText("New group").assertDoesNotExist()
        compose.onNodeWithText("New thread").assertDoesNotExist()
        compose.onNodeWithText("New AI Agent").performClick()
        compose.runOnIdle { mode.intValue = 2 }
        open.assertDoesNotExist()
        assertEquals(1, groups)
        assertEquals(1, bots)
    }

    @Test @Config(qualifiers = "w320dp-h640dp-mdpi")
    @org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
    fun messagePreviewSingleUpdateKeepsTheAggregateAndOpensTheRealDetails() {
        val latest = "Fixture reply"
        val task = fixture.tasks!!.first().copy(unread = true, unreadCount = 5)
        val message = Message("message", Message.Role.BOT, Message.Kind.TEXT, 1_740_991_800_000.0, latest)
        val source = fixture.copy(name = "Ken", unread = true, messages = listOf(message), tasks = listOf(task))
        val navigator = CompanionNavigator()
        mount(bot = source) { RosterScreen(navigator, agentsTab = true) }
        compose.onNodeWithText(latest, useUnmergedTree = true).assertIsDisplayed()
        compose.onNode(hasText("Updates") and hasText("Ken") and hasText("5")).assertIsDisplayed().performClick()
        compose.onNodeWithText("First thread").assertIsDisplayed()
        compose.onNode(hasText("First thread") and hasText(latest)).assertIsDisplayed()
        assertEquals(Destination.Roster, navigator.current)
    }

    @Test @Config(qualifiers = "w320dp-h640dp-mdpi")
    @org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
    fun messagePreviewUsesDeviceTimeTwoLinesAndRealUnreadNumber() {
        val unread = androidx.compose.runtime.mutableStateOf(true)
        val at = 1_740_991_800_000L
        val text = "Latest reply ".repeat(30)
        compose.setContent {
            CompanionTheme(darkTheme = false) {
                ThreadPreview(com.openmausbot.companion.core.ThreadDigest(text, at, unread.value, if (unread.value) 5 else null))
            }
        }
        fun checkStyle(expected: androidx.compose.ui.text.font.FontWeight, label: String = text) {
            val layout = mutableListOf<TextLayoutResult>()
            compose.onNodeWithText(label).performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(layout) }
            assertEquals(expected, layout.single().layoutInput.style.fontWeight)
            if (label == text) assertEquals(2, layout.single().lineCount)
        }
        compose.onNodeWithText("5").assertIsDisplayed()
        val time = android.text.format.DateFormat.getTimeFormat(compose.activity).format(java.util.Date(at))
        val date = android.text.format.DateUtils.formatDateTime(compose.activity, at,
            android.text.format.DateUtils.FORMAT_SHOW_DATE or android.text.format.DateUtils.FORMAT_NUMERIC_DATE)
        compose.onNodeWithText("$date · $time").assertIsDisplayed()
        checkStyle(androidx.compose.ui.text.font.FontWeight.Normal)
        checkStyle(androidx.compose.ui.text.font.FontWeight.SemiBold, "5")
        checkStyle(androidx.compose.ui.text.font.FontWeight.Normal, "$date · $time")
        compose.runOnIdle { unread.value = false }
        compose.onNodeWithText("5").assertDoesNotExist()
        checkStyle(androidx.compose.ui.text.font.FontWeight.Normal)
    }

    @Test
    fun `an open nonactive thread reloads its history after a full reconnect`() {
        val reads = AtomicInteger()
        answerHistory = {
            val text = if (reads.incrementAndGet() == 1) "Before reconnect" else "Recovered after reconnect"
            json("""{"messages":[{"id":"reply","role":"bot","kind":"text","at":1,"text":"$text"}],"hasMore":false}""")
        }
        val destination = Destination.Chat(ChatTarget.Bot(fixture.id, "second"))
        mount {
            ChatScreen(destination, onResolved = {}, onBack = {}, onOpenComputer = {}, onOpenOverview = {})
        }
        compose.waitUntil(5_000) {
            compose.onAllNodesWithText("Before reconnect").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithText("Before reconnect").assertIsDisplayed()
        compose.runOnIdle {
            scene.session.disconnect()
            scene.session.connect()
        }
        compose.waitUntil(5_000) { scene.streamStarts.get() == 2 }
        compose.waitUntil(5_000) {
            compose.onAllNodesWithText("Recovered after reconnect").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithText("Recovered after reconnect").assertIsDisplayed()
        assertEquals(2, reads.get())
        assertTrue(requests.filter { it.path?.startsWith("/api/threads/") == true }
            .all { it.path?.startsWith("/api/threads/second/messages") == true })
        assertEquals("first", scene.session.state.value.bot(fixture.id)?.threadId)
    }

    @Test
    fun queuedMessagesOfferOneCountedSteerAndKeepIndividualEditAndDeleteActions() {
        val busy = fixture.copy(busy = true, tasks = fixture.tasks!!.map {
            if (it.threadId == "first") it.copy(busy = true, activity = "working") else it
        })
        instanceCatalog = """{"instances":[{"instanceId":"instance-1","driverKind":"openrouter",
            "snapshot":{"state":"available"},"models":{"default":"model-1","options":[]},"capabilities":{"queueing":true}}]}"""
        answerAction = { json("""{"steered":true,"queueIds":["q1","q2"]}""") }
        val queued = listOf(QueuedSend("q1", "First queued"), QueuedSend("q2", "Second queued"))
        mount(bot = busy, queues = mapOf("first" to queued)) {
            ChatScreen(Destination.Chat(ChatTarget.Bot(fixture.id, "first")), onResolved = {}, onBack = {},
                onOpenComputer = {}, onOpenOverview = {})
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Steer (2)").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Steer").assertDoesNotExist()
        assertEquals(2, compose.onAllNodesWithContentDescription("Edit this queued message").fetchSemanticsNodes().size)
        assertEquals(2, compose.onAllNodesWithContentDescription("Delete this queued message").fetchSemanticsNodes().size)
        compose.onNodeWithText("Steer (2)").performClick()
        compose.waitUntil(10_000) { requests.any { it.method == "POST" } }
        val sent = requests.single { it.method == "POST" }
        assertEquals("/api/bots/${fixture.id}/queue/q1/steer", sent.path)
        assertEquals("first", org.json.JSONObject(sent.body.readUtf8()).getString("threadId"))
    }

    @Test
    fun `a busy bot can select another thread locally from the picker`() {
        val busy = fixture.copy(busy = true, tasks = fixture.tasks!!.map {
            if (it.threadId == "first") it.copy(busy = true, activity = "working") else it
        })
        var selected: ChatTarget? = null
        var dismissed = 0
        mount(busy) {
            TaskSheet(Chat.BotChat(busy), onDismiss = { dismissed++ }, onSelectTask = { selected = it })
        }
        compose.onNodeWithText("Second thread").performClick()
        compose.waitUntil(5_000) { selected != null }
        assertEquals(ChatTarget.Bot(fixture.id, "second"), selected)
        assertEquals(1, dismissed)
        assertEquals("first", scene.session.state.value.bot(fixture.id)?.threadId)
        assertTrue(requests.none { it.method == "POST" })
    }

    @Test
    fun `failed thread creation leaves the picker open with a retryable error`() {
        var dismissed = 0
        var selected: ChatTarget? = null
        mount {
            TaskSheet(Chat.BotChat(fixture), onDismiss = { dismissed++ }, onSelectTask = { selected = it })
        }
        compose.onNodeWithContentDescription("New thread").performClick()
        waitForError()
        compose.onNodeWithText("${fixture.name}'s threads").assertIsDisplayed()
        compose.onNodeWithText(unavailable).assertIsDisplayed()
        assertEquals(0, dismissed)
        assertNull(selected)
        assertEquals(1, requests.count { it.method == "POST" && it.path == "/api/bots/${fixture.id}/tasks" })
    }

    @Test @Config(sdk = [34], qualifiers = "fa-w320dp-h540dp")
    fun localizedThreadActionsStayReachableOnNarrowScreens() {
        mount {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, 1.5f)) {
                TaskSheet(Chat.BotChat(fixture), onDismiss = {}, onSelectTask = {})
            }
        }
        val context = compose.activity
        val title = "First thread"
        for (id in listOf(R.string.ui_pin_thread, R.string.ui_archive_thread, R.string.ui_rename, R.string.ui_delete_14)) {
            val action = compose.onNodeWithContentDescription(context.getString(id, title))
            action.performScrollTo().assertIsDisplayed()
            val bounds = action.getUnclippedBoundsInRoot()
            assertTrue(bounds.right - bounds.left >= 48.dp && bounds.bottom - bounds.top >= 48.dp, "$id $bounds")
            assertTrue(bounds.left >= 0.dp && bounds.right <= 320.dp, "$id $bounds")
        }
        compose.onNodeWithContentDescription(context.getString(R.string.ui_rename, title)).performScrollTo().performClick()
        compose.onNodeWithText(context.getString(R.string.ui_rename_thread)).assertIsDisplayed()
        val label = context.getString(R.string.ui_thread_title)
        assertFalse(label == context.getString(R.string.ui_agent_job_title))
        compose.onNodeWithText(label, useUnmergedTree = true).assertIsDisplayed()
        assertTrue(requests.none { it.method != "GET" })
    }

    @Test
    fun `a failed rename preserves the edited title in the dialog`() {
        mount { TaskSheet(Chat.BotChat(fixture), onDismiss = {}, onSelectTask = {}) }
        compose.onNodeWithContentDescription("Rename Second thread").performClick()
        compose.onNode(hasSetTextAction()).performTextReplacement("Keep these release notes")
        compose.onNodeWithText("Save").performClick()
        waitForError()
        compose.onNodeWithText("Rename thread").assertIsDisplayed()
        compose.onNode(hasSetTextAction()).assertTextContains("Keep these release notes")
        val request = requests.single { it.method == "PATCH" }
        assertEquals("/api/bots/${fixture.id}/tasks/second", request.path)
        assertEquals("""{"title":"Keep these release notes"}""", request.body.readUtf8())
        assertEquals("Second thread", scene.session.state.value.bot(fixture.id)?.tasks?.get(1)?.title)
    }

    @Test
    fun `archiving a thread patches a timestamp and the sheet reports failure`() {
        mount { TaskSheet(Chat.BotChat(fixture), onDismiss = {}, onSelectTask = {}) }
        compose.onNodeWithContentDescription("Archive First thread").performClick()
        compose.waitUntil(5_000) {
            requests.any { it.method == "PATCH" && it.path == "/api/bots/${fixture.id}/tasks/first" }
        }
        val body = requests.single {
            it.method == "PATCH" && it.path == "/api/bots/${fixture.id}/tasks/first"
        }.body.readUtf8()
        assertTrue(Regex("""\{"archivedAt":\d+(\.\d+)?}""").matches(body), body)
        waitForError()
        compose.onNodeWithText("${fixture.name}'s threads").assertIsDisplayed()
    }

    @Test
    fun `delete requires confirmation and a failed current deletion can be retried`() {
        val attempts = AtomicInteger()
        answerAction = { request ->
            if (request.method == "DELETE" && attempts.incrementAndGet() > 1) {
                val surviving = fixture.copy(threadId = "second", tasks = fixture.tasks!!.drop(1))
                json("""{"bot":${CompanionJson.encodeToString(Bot.serializer(), surviving)}}""")
            } else MockResponse().setResponseCode(503)
        }
        var dismissed = 0
        var deletedCurrent = 0
        var selected: ChatTarget? = null
        mount {
            TaskSheet(
                Chat.BotChat(fixture), onDismiss = { dismissed++ },
                onSelectTask = { selected = it }, onDeletedCurrent = { deletedCurrent++ },
            )
        }

        compose.onNodeWithContentDescription("Delete First thread").performClick()
        compose.onNodeWithText("Delete First thread?").assertIsDisplayed()
        assertTrue(requests.none { it.method == "DELETE" })
        compose.onNodeWithText("Cancel").performClick()
        assertTrue(requests.none { it.method == "DELETE" })
        compose.onNodeWithContentDescription("Delete First thread").performClick()
        compose.onNodeWithText("Delete", substring = false).performClick()
        waitForError()
        assertEquals(0, deletedCurrent)
        assertEquals(0, dismissed)
        compose.onNodeWithText("Delete First thread?").assertIsDisplayed()
        compose.onNodeWithText("Delete", substring = false).performClick()
        compose.waitUntil(5_000) { deletedCurrent == 1 }
        assertEquals(1, dismissed)
        assertNull(selected, "deleting the open bot conversation should leave it, not select a sibling")
        assertEquals(listOf("second"), scene.session.state.value.bot(fixture.id)?.tasks?.map { it.threadId })
        assertEquals(2, requests.count { it.method == "DELETE" && it.path == "/api/bots/${fixture.id}/tasks/first" })
    }

    @Test
    fun `snooze deadline uses the click time when its menu stays open across six pm`() {
        fun at(day: Int, hour: Int, minute: Int = 0) = Calendar.getInstance().apply {
            clear()
            set(2026, Calendar.SEPTEMBER, day, hour, minute, 0)
        }.timeInMillis
        var clock = at(14, 17, 59)
        mount {
            TaskSheet(Chat.BotChat(fixture), onDismiss = {}, onSelectTask = {}, nowMillis = { clock })
        }
        compose.onNodeWithContentDescription("Snooze First thread").performClick()
        compose.onNodeWithText(SnoozeRules.UNTIL_SIX_PM).assertIsDisplayed()
        compose.runOnIdle { clock = at(14, 18, 1) }
        compose.onNodeWithText(SnoozeRules.UNTIL_SIX_PM).performClick()
        waitForError()
        val request = requests.single { it.method == "PATCH" }
        assertEquals("/api/bots/${fixture.id}/tasks/first", request.path)
        assertEquals("""{"snoozedUntil":${at(15, 18)}}""", request.body.readUtf8())
    }

    @Test
    fun `a task that starts working under an open snooze dialog loses its presets`() {


        val frames = MutableSharedFlow<StreamFrame>(extraBufferCapacity = 8)
        mount(events = {
            flow {
                emit(StreamFrame(Frame.Hello(cursor = "fixture:1", resumed = false), seq = 1))
                emitAll(frames)
            }
        }) {
            TaskSheet(Chat.BotChat(fixture), onDismiss = {}, onSelectTask = {})
        }

        compose.onNodeWithContentDescription("Snooze First thread").performClick()
        compose.onNodeWithText("Until new activity").assertIsDisplayed()

        val working = fixture.copy(tasks = fixture.tasks!!.map {
            if (it.threadId == "first") it.copy(busy = true, activity = "working") else it
        })
        compose.waitUntil(5_000) { frames.subscriptionCount.value > 0 }
        compose.runOnIdle { frames.tryEmit(StreamFrame(Frame.Bot(working), seq = 2)) }
        compose.waitUntil(5_000) {
            compose.onAllNodesWithText("Stop this thread before snoozing it.").fetchSemanticsNodes().isNotEmpty()
        }
        assertTrue(compose.onAllNodesWithText("Until new activity").fetchSemanticsNodes().isEmpty())
        assertTrue(compose.onAllNodesWithText("Until 6 PM").fetchSemanticsNodes().isEmpty())
        assertTrue(requests.none { it.method == "PATCH" })
    }

    @Test
    fun `the snooze target resolves the live task, never a routine run or a deleted thread`() {
        val routine = BotTask(threadId = "run", title = "Run", createdAt = 0.0, routineRunId = "internal")
        val bot = fixture.copy(tasks = fixture.tasks!! + routine)
        assertEquals("first", snoozeTarget(bot, "first")?.threadId)
        assertNull(snoozeTarget(bot, "run"), "routine executions were never rows")
        assertNull(snoozeTarget(fixture.copy(tasks = listOf(fixture.tasks!![1])), "first"))
    }

    private fun openAccountPanel(title: String, listing: String) {
        val first = requests.size
        val opened = CountDownLatch(1)
        panelLoad = listing to opened
        try {
            compose.onNodeWithText(title).performClick()
            compose.waitUntil(5_000) {
                compose.waitForIdle()
                requests.drop(first).any { it.path == listing }
            }
            compose.onNode(hasText(title) and !hasClickAction()).assertExists()
        } finally {
            panelLoad = null
            opened.countDown()
        }
        compose.waitUntil(5_000) {
            compose.waitForIdle()
            scene.httpIdle
        }
    }

    private fun awaitTodayStream(expectedStarts: Int) {
        compose.waitUntil(5_000) {
            compose.waitForIdle()
            scene.streamStarts.get() == expectedStarts &&
                scene.session.status.value == Session.Status.Live &&
                scene.session.connection.value?.id == "thread-fixture" &&
                scene.session.state.value.bot(fixture.id) != null
        }
    }

    private fun mount(
        bot: Bot = fixture,
        others: List<Bot> = emptyList(),
        rooms: List<com.openmausbot.companion.core.Room> = emptyList(),
        mobile: Boolean = false,
        startStream: Boolean = !mobile,
        planOnly: Boolean = false,
        queues: Map<String, List<QueuedSend>>? = null,
        beforeConnectionSave: suspend () -> Unit = {},
        dictation: SpeechDictation? = null,
        additionalConnections: Map<Connection, String> = emptyMap(),
        events: (Int) -> Flow<StreamFrame> = {
            flow {
                emit(StreamFrame(Frame.Hello(cursor = "fixture:1", resumed = false), seq = 1))
                awaitCancellation()
            }
        },
        content: @Composable () -> Unit,
    ) {
        scene = WiringScene(
            connection = Connection(id = "thread-fixture", name = "Studio", host = "127.0.0.1", port = server.port,
                activeEndpoint = if (mobile && startStream) requireNotNull(CompanionEndpoint.direct("127.0.0.1", server.port, priority = 0)) else null,
                serverEnvironmentId = if (mobile) "startupbot-mobile:fixture" else null),
            beforeConnectionSave = beforeConnectionSave,
            dictation = dictation,
            additionalConnections = additionalConnections,
            fleet = Fleet(listOf(bot) + others, rooms, botQueuedMessages = queues, planOnly = planOnly),
            events = events,
        )
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) {
                    val state by scene.session.state.collectAsState()
                    if (mobile || state.bot(bot.id) != null) content()
                }
            }
        }
        if (startStream) {
            compose.runOnIdle { scene.session.connect() }
            if (mobile) awaitTodayStream(1)
            else compose.waitUntil(5_000) { scene.session.state.value.bot(bot.id) != null }
        }
        compose.waitForIdle()
    }

    private fun waitForError() {
        compose.waitUntil(5_000) { compose.onAllNodesWithText(unavailable).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun json(body: String): MockResponse = MockResponse()
        .setHeader("Content-Type", "application/json")
        .setBody(body)
}
