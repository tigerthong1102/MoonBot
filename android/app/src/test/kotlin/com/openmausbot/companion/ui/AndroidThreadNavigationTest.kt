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
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.hasSetTextAction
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
import com.openmausbot.companion.core.CompanionEndpoint
import com.openmausbot.companion.core.CompanionJson
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.storage.ThreadShortcuts
import com.openmausbot.companion.core.Fleet
import com.openmausbot.companion.core.Frame
import com.openmausbot.companion.core.QueuedSend
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.StreamFrame
import com.openmausbot.companion.core.target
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
                    request.path == "/api/reminders" -> json(reminderListing)
                    request.path == "/api/instances" -> json(instanceCatalog)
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
                AccountUsageButton(scene.session, "thread-fixture", "Chat")
            }
        }
        setPlanSharing(true)
        compose.onNodeWithText("Chat").performClick()
        awaitUsage("mini")
        compose.onNodeWithText("mini").performScrollTo().performClick()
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
        mount(mobile = true) { AccountUsageButton(scene.session, "thread-fixture", "Chat") }
        compose.onNodeWithText("Chat").performClick()
        awaitUsage("mini")
        compose.onNodeWithText("mini").performScrollTo().performClick()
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

    private fun refreshUsage() = compose.onNodeWithText("Refresh balance and usage").performScrollTo().performClick()

    @Test
    fun planChatCannotReuseDraftAcrossOwnerHistoryPeriodOrSessionChanges() {
        val period = AtomicInteger(1)
        answerAction = { planUsage(period.get().toString()) }
        mount(mobile = true) { AccountUsageButton(scene.session, "thread-fixture", "Chat") }
        compose.onNodeWithText("Chat").performClick()
        awaitUsage("mini")
        fun change(label: String, update: () -> Unit) {
            compose.onNodeWithText("Message").performScrollTo().performTextInput(label)
            compose.onNodeWithText(label).assertExists()
            update()
            refreshUsage()
            compose.waitUntil(10_000) { compose.onAllNodesWithText(label).fetchSemanticsNodes().isEmpty() }
            awaitUsage("mini")
        }
        change("Old period") { period.incrementAndGet() }
        change("Erased history") { historyGeneration++ }
        change("Alice only") { historyAccount = "bob" }
        compose.onNodeWithText("Message").performScrollTo().performTextInput("Old session")
        compose.runOnIdle { assertTrue(scene.session.updateAddress(requireNotNull(scene.session.connection.value?.baseUrl).toString())) }
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Old session").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithText("Chat").performClick()
        awaitUsage("mini")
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
        mount(mobile = true) { AccountUsageButton(scene.session, "thread-fixture", "Chat") }
        compose.onNodeWithText("Chat").performClick()
        awaitUsage("mini")
        compose.onNodeWithText("Message").performScrollTo().performTextInput("Before erase")
        compose.onNodeWithText("Before erase").assertExists()
        eraseDuringUsage.set(true)
        refreshUsage()
        awaitUsage("Balance and usage are unavailable.", substring = true)
        compose.onNodeWithText("Before erase").assertDoesNotExist()
        refreshUsage()
        awaitUsage("mini")
        compose.onNodeWithText("Before erase").assertDoesNotExist()
        assertTrue(requests.none { it.method == "POST" })
    }

    @Test
    fun planChatRefusesDispatchIfTheAccountChangesWhileEditing() {
        answerAction = { planUsage("period") }
        mount(mobile = true) { AccountUsageButton(scene.session, "thread-fixture", "Chat") }
        setPlanSharing(true)
        compose.onNodeWithText("Chat").performClick()
        awaitUsage("mini")
        compose.onNodeWithText("mini").performScrollTo().performClick()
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
                AccountUsageButton(scene.session, "thread-fixture", "Chat")
            }
        }
        setPlanSharing(true)
        compose.onNodeWithText("Chat").performClick()
        awaitUsage("mini")
        compose.onNodeWithText("mini").performScrollTo().performClick()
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
        awaitUsage("mini")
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
        mount(mobile = true) { AccountUsageButton(scene.session, "thread-fixture") }
        fun awaitText(label: String) = compose.waitUntil(10_000) {
            compose.onAllNodesWithText(label).fetchSemanticsNodes().isNotEmpty()
        }
        setPlanSharing(true)
        compose.onNodeWithText("Balance and usage").performClick()
        awaitText("mini")
        compose.onNodeWithText("mini").performScrollTo().performClick()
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
        mount(mobile = true) { AccountUsageButton(scene.session, "thread-fixture") }
        fun awaitText(label: String) = compose.waitUntil(10_000) {
            compose.onAllNodesWithText(label).fetchSemanticsNodes().isNotEmpty()
        }
        setPlanSharing(true)
        compose.onNodeWithText("Balance and usage").performClick()
        awaitText("mini")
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
        mount(mobile = true) { AccountUsageButton(scene.session, "thread-fixture") }
        setPlanSharing(true)
        compose.onNodeWithText("Balance and usage").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("nano").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("nano").performScrollTo().performClick()
        compose.onNodeWithText("Message").performScrollTo().performTextInput("Keep this draft")
        val draft = compose.onNodeWithText("Draft a reply using plan allowance")
        val chat = compose.onNodeWithText("Chat · Plus", substring = true)
        draft.assertIsEnabled()
        chat.assertIsEnabled()
        compose.onNodeWithText("Refresh balance and usage").performScrollTo().performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("nano").fetchSemanticsNodes().isEmpty() }
        draft.assertIsNotEnabled()
        chat.assertIsNotEnabled()
        compose.onNodeWithText("Keep this draft").assertExists()
        compose.onNodeWithText("mini").performScrollTo().performClick()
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
    fun offlineMessagesAndSchedulesHaveIndependentCloseButtons() {
        mount(mobile = true) {
            androidx.compose.foundation.layout.Column {
                AccountTranscriptButton(scene.session, "thread-fixture")
                ManagedAiScheduleButton(scene.session, "thread-fixture")
            }
        }
        for (label in listOf("Messages · app.startupbot.ai", "Scheduled AI")) {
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
            compose.onNodeWithText(title).assertExists()
            compose.onNode(hasSetTextAction()).performTextReplacement("Draft")
            compose.onNodeWithContentDescription("Close").performClick()
            compose.onNodeWithText("Cancel").performClick()
            compose.onNode(hasSetTextAction()).assertTextContains("Draft")
            compose.onNodeWithContentDescription("Close").performClick()
            compose.onNodeWithText("Discard changes").performClick()
            compose.onNodeWithText(title).assertDoesNotExist()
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
        compose.onNodeWithText("Done").performClick()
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
        compose.onNodeWithText("Cancel").performClick()
        editor.assertTextContains("Keep this note")
        close.performClick()
        compose.onNodeWithText("Discard changes").performClick()
        editor.assertDoesNotExist()
        assertEquals(listOf("GET"), requests.filter { it.path == "/api/workspace-review" }.map { it.method })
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
    @Config(qualifiers = "w390dp-h844dp")
    fun `account privacy is user opened and enabling sharing never sends the draft`() {
        val destination = Destination.Chat(ChatTarget.Bot(fixture.id, "first"))
        mount(mobile = true) {
            val state by scene.session.state.collectAsState()
            if (state.bot(fixture.id) != null) {
                ChatScreen(destination, onResolved = {}, onBack = {}, onOpenComputer = {}, onOpenOverview = {})
            }
        }
        compose.runOnIdle { scene.session.connect() }
        compose.waitUntil(5_000) {
            compose.onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isNotEmpty()
        }
        val text = "Unsent until I send"
        compose.onNode(hasSetTextAction()).performTextInput(text)
        compose.onNodeWithText("Allow and send").assertDoesNotExist()
        compose.onNodeWithContentDescription("Send").assertDoesNotExist()
        val settings = compose.onNodeWithContentDescription("Privacy")
        settings.performClick()
        compose.onNodeWithText("Allow and send").assertIsEnabled()
        val allow = compose.onNodeWithText("Allow sharing with AI providers and tools")
        allow.assertExists()
        compose.onNodeWithText("Done").performClick()
        compose.onNode(hasSetTextAction()).assertTextContains(text)
        settings.performClick()
        allow.performClick()
        compose.onNodeWithText("Done").performClick()
        compose.onNodeWithContentDescription("Send").assertIsEnabled()
        compose.onNode(hasSetTextAction()).assertTextContains(text)
        assertTrue(requests.none { it.method == "POST" })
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
        mobile: Boolean = false,
        startStream: Boolean = !mobile,
        queues: Map<String, List<QueuedSend>>? = null,
        beforeConnectionSave: suspend () -> Unit = {},
        events: (Int) -> Flow<StreamFrame> = {
            flow {
                emit(StreamFrame(Frame.Hello(cursor = "fixture:1", resumed = false), seq = 1))
                awaitCancellation()
            }
        },
        content: @Composable () -> Unit,
    ) {
        scene = WiringScene(
            connection = Connection(id = "thread-fixture", name = "Offline fixture", host = "127.0.0.1", port = server.port,
                activeEndpoint = if (mobile && startStream) requireNotNull(CompanionEndpoint.direct("127.0.0.1", server.port, priority = 0)) else null,
                serverEnvironmentId = if (mobile) "startupbot-mobile:fixture" else null),
            beforeConnectionSave = beforeConnectionSave,
            fleet = Fleet(listOf(bot), emptyList(), botQueuedMessages = queues),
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
