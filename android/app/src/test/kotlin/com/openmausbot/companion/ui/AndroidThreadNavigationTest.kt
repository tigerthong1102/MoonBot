// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.compose.LocalLifecycleOwner
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.BotTask
import com.openmausbot.companion.core.Chat
import com.openmausbot.companion.core.ChatTarget
import com.openmausbot.companion.core.CompanionJson
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.Fleet
import com.openmausbot.companion.core.Frame
import com.openmausbot.companion.core.StreamFrame
import com.openmausbot.companion.core.target
import java.util.Calendar
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.assertEquals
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

    private lateinit var server: MockWebServer
    private lateinit var scene: WiringScene
    private val requests = ConcurrentLinkedQueue<RecordedRequest>()
    private var instanceCatalog = """{"instances":[]}"""
    private var reminderListing = """{"account":"alice","revision":7,"reminders":[{"id":"fixture-id","title":"Morning","time":"09:30","timeZone":"UTC","nextAt":1000}]}"""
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
                return when {
                    request.method != "GET" -> answerAction(request)
                    request.path == "/.well-known/openmausbot/environment" -> json("""{"environmentId":"startupbot-mobile:fixture","label":"Fixture"}""")
                    request.path?.startsWith("/api/today?since=") == true -> json("""{"lines":[{"id":"r","title":"Finished chat","at":1000}],"moreLines":0,"reminders":[]}""")
                    request.path == "/api/mobile-history" -> json("""{"account":"alice","historyGeneration":1,"savedExcerpts":true}""")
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
        compose.waitUntil(5_000) { compose.onAllNodesWithText("First model").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("First model").performClick()
        compose.onNodeWithText("Second model").performClick()
        compose.onNodeWithText("Apply model").performClick()
        compose.waitUntil(5_000) { requests.any { it.method == "PATCH" } }
        val patch = requests.single { it.method == "PATCH" }
        assertEquals("/api/bots/${opened.id}/tasks/first", patch.path)
        assertTrue(patch.body.readUtf8().contains("fixture/second"))
        assertTrue(requests.none { it.path == "/api/config" || it.path == "/api/voices" })
    }

    @Test
    fun `excerpt selection sends only exact offsets and requires new consent after a conflict`() {
        val saves = mutableListOf<org.json.JSONObject>()
        val revision = AtomicInteger(1)
        answerAction = { request ->
            when (request.path) {
                "/api/excerpts/list" -> json("""{"revision":${revision.get()},"items":[]}""")
                "/api/excerpts/prepare" -> json("""{"content":"💡Nguồn","instance":"one","fingerprint":"proof","revision":${revision.get()}}""")
                "/api/excerpts/save" -> {
                    saves.add(org.json.JSONObject(request.body.clone().readUtf8()))
                    revision.incrementAndGet()
                    MockResponse().setResponseCode(409)
                }
                else -> MockResponse().setResponseCode(404)
            }
        }
        val reply = com.openmausbot.companion.core.Message("reply", com.openmausbot.companion.core.Message.Role.BOT,
            com.openmausbot.companion.core.Message.Kind.TEXT, 0.0, text = "💡Nguồn", parentId = "turn", historyGeneration = 1)
        mount(mobile = true) {
            val show = androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf(false) }
            val connection by scene.session.connection.collectAsState()
            if (!show.value) SettingsButton("Open excerpts") { show.value = true }
            if (show.value) connection?.id?.let { ExcerptSheet(scene.session, it, "first", listOf(reply, reply.copy(id = "old", text = "Old generation", historyGeneration = 0))) {} }
        }
        compose.onNodeWithText("Open excerpts").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Choose a message from this conversation").fetchSemanticsNodes().isNotEmpty() }
        assertTrue(compose.onAllNodesWithText("Old generation").fetchSemanticsNodes().isEmpty())
        compose.onNodeWithText("💡Nguồn").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Save selected excerpt").fetchSemanticsNodes().isNotEmpty() }
        val prepare = org.json.JSONObject(requests.single { it.path == "/api/excerpts/prepare" }.body.clone().readUtf8())
        assertEquals("turn", prepare.getString("turn"))
        assertEquals("answer", prepare.getString("part"))
        assertTrue(saves.isEmpty())
        compose.onNodeWithText("💡Nguồn").performSemanticsAction(SemanticsActions.SetSelection) { it(2, 7, false) }
        compose.onNodeWithText("Save selected excerpt").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Choose a message from this conversation").fetchSemanticsNodes().isNotEmpty() }
        val body = saves.single()
        assertEquals("alice", body.getString("account"))
        assertEquals(2, body.getInt("start"))
        assertEquals(7, body.getInt("end"))
        assertEquals(1, body.getInt("revision"))
        assertEquals(1, body.getInt("historyGeneration"))
        assertEquals("save-selected-excerpt", body.getString("consent"))
        assertTrue(!body.has("quote") && !body.has("content"))
        assertTrue(compose.onAllNodesWithText("Save selected excerpt").fetchSemanticsNodes().isEmpty())
        assertTrue(requests.none { it.path == "/api/excerpts/forget" })
    }

    @Test
    fun `excerpt source and deletion use the displayed account and revision`() {
        val forgets = AtomicInteger()
        answerAction = { request ->
            when (request.path) {
                "/api/excerpts/list" -> json("""{"revision":8,"items":[{"id":"saved","title":"Ledger","quote":"chosen"}]}""")
                "/api/excerpts/citation" -> json("""{"content":"Full chosen source","quote":"chosen","start":5,"end":11}""")
                "/api/excerpts/forget" -> {
                    forgets.incrementAndGet()
                    json("""{"revision":9}""")
                }
                else -> MockResponse().setResponseCode(404)
            }
        }
        mount(mobile = true) {
            val show = androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf(false) }
            val connection by scene.session.connection.collectAsState()
            if (!show.value) SettingsButton("Open excerpts") { show.value = true }
            if (show.value) connection?.id?.let { ExcerptSheet(scene.session, it, "first", emptyList()) {} }
        }
        compose.onNodeWithText("Open excerpts").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("View source").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("View source").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Full chosen source").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Back to excerpts").performClick()
        compose.onNodeWithText("Delete excerpt").performClick()
        compose.onNodeWithText("Cancel").performClick()
        assertEquals(0, forgets.get())
        compose.onNodeWithText("Delete excerpt").performClick()
        compose.onNodeWithText("Confirm deletion of this saved excerpt").performClick()
        compose.waitUntil(10_000) { forgets.get() == 1 }
        val body = org.json.JSONObject(requests.single { it.path == "/api/excerpts/forget" }.body.clone().readUtf8())
        assertEquals("saved", body.getString("id"))
        assertEquals("alice", body.getString("account"))
        assertEquals(8, body.getInt("revision"))
        assertEquals(1, body.getInt("historyGeneration"))
    }

    @Test
    fun `peer deleting thread clears unsaved preview even though empty list revision stays unchanged`() {
        val deleted = java.util.concurrent.atomic.AtomicBoolean()
        answerAction = { request ->
            when (request.path) {
                "/api/excerpts/list" -> json("""{"revision":1,"items":[]}""")
                "/api/excerpts/prepare" -> if (deleted.get()) MockResponse().setResponseCode(404)
                    else json("""{"content":"Private original","instance":"one","fingerprint":"proof","revision":1}""")
                else -> MockResponse().setResponseCode(404)
            }
        }
        val message = com.openmausbot.companion.core.Message("turn", com.openmausbot.companion.core.Message.Role.USER,
            com.openmausbot.companion.core.Message.Kind.TEXT, 0.0, text = "Private original", historyGeneration = 1)
        mount(mobile = true) {
            val show = androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf(false) }
            if (!show.value) SettingsButton("Open excerpts") { show.value = true }
            if (show.value) ExcerptSheet(scene.session, "thread-fixture", "first", listOf(message), refreshMillis = 1500) {}
        }
        compose.onNodeWithText("Open excerpts").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Private original").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Private original").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Save selected excerpt").fetchSemanticsNodes().isNotEmpty() }
        deleted.set(true)
        compose.mainClock.advanceTimeBy(1600)
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Private original").fetchSemanticsNodes().isEmpty() &&
            compose.onAllNodesWithText("Save selected excerpt").fetchSemanticsNodes().isEmpty() }
        assertTrue(requests.none { it.path == "/api/excerpts/save" })
    }

    @Test
    fun `open source with a web combining-mark quote disappears after peer forget`() {
        val forgotten = java.util.concurrent.atomic.AtomicBoolean()
        answerAction = { request ->
            when (request.path) {
                "/api/excerpts/list" -> if (forgotten.get()) json("""{"revision":2,"items":[]}""")
                    else json("""{"revision":1,"items":[{"id":"web","title":"Ledger","quote":"\u0301"}]}""")
                "/api/excerpts/citation" -> json("""{"content":"xa\u0301b","quote":"\u0301","start":2,"end":3}""")
                else -> MockResponse().setResponseCode(404)
            }
        }
        mount(mobile = true) {
            val show = androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf(false) }
            if (!show.value) SettingsButton("Open excerpts") { show.value = true }
            if (show.value) ExcerptSheet(scene.session, "thread-fixture", "first", emptyList(), refreshMillis = 1500) {}
        }
        compose.onNodeWithText("Open excerpts").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("View source").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("View source").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("xa\u0301b").fetchSemanticsNodes().isNotEmpty() }
        forgotten.set(true)
        compose.mainClock.advanceTimeBy(1600)
        compose.waitUntil(10_000) { compose.onAllNodesWithText("xa\u0301b").fetchSemanticsNodes().isEmpty() &&
            compose.onAllNodesWithText("Choose a message from this conversation").fetchSemanticsNodes().isNotEmpty() }
        assertTrue(compose.onAllNodesWithText("Ledger").fetchSemanticsNodes().isEmpty())
        assertTrue(requests.none { it.path == "/api/excerpts/forget" })
    }

    @Test
    fun `excerpt confirmation disappears when switching to another account`() {
        val other = Connection(id = "other-owner", name = "Other", host = "127.0.0.1", port = server.port,
            serverEnvironmentId = "startupbot-mobile:fixture")
        answerAction = { json("""{"revision":0,"items":[{"id":"saved","title":"Private ledger","quote":"alice only"}]}""") }
        mount(mobile = true, additionalConnections = mapOf(other to "other-token")) {
            val show = androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf(false) }
            if (!show.value) SettingsButton("Open excerpts") { show.value = true }
            if (show.value) ExcerptSheet(scene.session, "thread-fixture", "first", emptyList()) {}
        }
        compose.onNodeWithText("Open excerpts").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Delete excerpt").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Delete excerpt").performClick()
        compose.runOnIdle { scene.session.switchComputer(other.id) }
        compose.waitUntil(10_000) { scene.session.connection.value?.id == other.id &&
            compose.onAllNodesWithText("alice only").fetchSemanticsNodes().isEmpty() }
        assertTrue(compose.onAllNodesWithText("Confirm deletion of this saved excerpt").fetchSemanticsNodes().isEmpty())
        assertTrue(requests.none { it.path == "/api/excerpts/forget" })
    }

    @Test
    fun `managed schedule displays the exact quote and sends consent only on confirmation`() {
        val empty = """{"schedules":[],"runs":[]}"""
        answerAction = { request ->
            when(request.path) {
                "/api/ai-routines/quote" -> json("""{"model":"fixture-model","quoteId":"grant-quote","perRunMicros":12500,"totalMicros":12500,"nextAt":20000,"expires":90000}""")
                "/api/ai-routines/receipt" -> json("""{"schedule":null}""")
                else -> json(empty)
            }
        }
        mount(mobile=true) { ManagedAiScheduleButton(scene.session,"thread-fixture") }
        compose.onNodeWithText("Scheduled AI").performClick()
        compose.waitUntil(10000) { compose.onAllNodesWithText("Instruction for the AI").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Instruction for the AI").performTextInput("fixture prompt")
        compose.onNodeWithText("Review schedule and cost").performScrollTo().performClick()
        compose.waitUntil(10000) { compose.onAllNodesWithText("Authorize schedule").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("external AI provider",substring=true).assertExists()
        compose.onNodeWithText("Maximum total: USD 0.0125").assertExists()
        compose.onNodeWithText("Authorization expires:",substring=true).assertExists()
        compose.onNodeWithText("Cancel").performClick()
        assertTrue(requests.none {it.path=="/api/ai-routines/enable"})
        compose.onNodeWithText("Review schedule and cost").performScrollTo().performClick()
        compose.waitUntil(10000) { compose.onAllNodesWithText("Authorize schedule").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Authorize schedule").performClick()
        compose.waitUntil(10000) { requests.any {it.path=="/api/ai-routines/enable"} }
        val saved=org.json.JSONObject(requests.single {it.path=="/api/ai-routines/enable"}.body.readUtf8())
        assertEquals("alice",saved.getString("account"))
        assertEquals("schedule-managed-ai",saved.getString("consent"))
        assertEquals("grant-quote",saved.getString("quoteId"))
        assertEquals(90000,saved.getInt("expires"))
    }

    @Test
    fun `server active grant remains revocable despite device time past expiry`() {
        answerAction = { json("""{"schedules":[{"id":"r","prompt":"daily","time":"09:00","timeZone":"UTC","model":"fixture","remaining":1,"active":1,"version":2,"expires":1,"cap":100}],"runs":[]}""") }
        mount(mobile=true) { ManagedAiScheduleButton(scene.session,"thread-fixture") }
        compose.onNodeWithText("Scheduled AI").performClick()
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
        compose.onNodeWithText("Scheduled AI").performClick()
        compose.waitUntil(10000) { compose.onAllNodesWithText("Instruction for the AI").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Instruction for the AI").performTextInput("alice private instruction")
        compose.runOnIdle {assertTrue(scene.session.updateAddress(server.url("/").toString()))}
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
        compose.onNodeWithText("Scheduled AI").performClick()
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
                if (delayed) compose.onAllNodesWithText("Loading balance and usage").fetchSemanticsNodes().isNotEmpty() && entered.count == 0L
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
    fun accountUsageClosesWhenClientChangesUnderTheSameId() {
        answerAction = {
            json("""{"account":"alice","unit":"microUSD","available":42,"expires":2000000000000,"byokPendingBeforeTodayUTC":7,"byokTodayUTC":{"settled":0,"pending":0}}""")
        }
        mount(mobile = true) { AccountUsageButton(scene.session, "thread-fixture") }
        compose.onNodeWithText("Balance and usage").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("USD 0.000042").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Next credit expires").assertExists()
        compose.onNodeWithText("USD 0.000007").assertExists()
        compose.runOnIdle { assertTrue(scene.session.updateAddress(server.url("/").toString())) }
        compose.waitUntil(10_000) { compose.onAllNodesWithText("USD 0.000042").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithText("Refresh balance and usage").assertDoesNotExist()
        assertEquals("thread-fixture", scene.session.connection.value?.id)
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
        compose.onNodeWithText("Data unavailable").assertExists()
        compose.onNodeWithText("USD 1.234567").assertExists()
        compose.onNodeWithText("Refresh balance and usage").performScrollTo().performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Balance and usage are unavailable.", substring = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("USD -0.000001").assertDoesNotExist()
        compose.onNodeWithText("USD 0").assertDoesNotExist()
        assertEquals("USD -0,000001", usageAmount(-1, java.util.Locale.forLanguageTag("vi-VN")))
    }

    @Test
    fun `native Today shows completed chats and requires confirmation using the displayed revision`() {
        answerAction = { json("""{"account":"alice","revision":8,"reminders":[]}""") }
        mount(mobile = true) { NativeTodayButton(scene.session, "thread-fixture") }
        compose.onNodeWithText("Today and reminders").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Finished chat", substring = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Remove Morning").performClick()
        compose.onNodeWithText("Removing this daily reminder also deletes its recorded occurrences from your account.").assertIsDisplayed()
        compose.onNodeWithText("Cancel").performClick()
        compose.onNodeWithText("Remove Morning").performClick()
        assertTrue(requests.none { it.path == "/api/reminders/remove" })
        compose.onAllNodesWithText("Remove daily reminder").onLast().performClick()
        compose.waitUntil(5_000) { requests.any { it.path == "/api/reminders/remove" } }
        val body = requests.single { it.path == "/api/reminders/remove" }.body.readUtf8()
        assertTrue(body.contains("\"revision\":7") && body.contains("\"account\":\"alice\"") && body.contains("fixture-id"))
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
        mount(mobile = true) { NativeTodayButton(scene.session, "thread-fixture") }
        compose.onNodeWithText("Today and reminders").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Add daily reminder").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Add daily reminder").performClick()
        compose.onNodeWithText("Reminder title").performTextInput("Sales review")
        compose.onAllNodesWithText("Add daily reminder").onLast().performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Could not confirm",substring = true).fetchSemanticsNodes().isNotEmpty() &&
            compose.onAllNodesWithText("Add daily reminder").fetchSemanticsNodes().size == 1 }
        assertEquals(1, revisionConflict.get())
        compose.onNodeWithText("Add daily reminder").performClick()
        compose.onAllNodesWithText("Add daily reminder").onLast().performClick()
        compose.waitUntil(5_000) { revisionConflict.get() == 2 }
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
        mount(mobile = true) { NativeTodayButton(scene.session, "thread-fixture") }
        compose.onNodeWithText("Today and reminders").performClick()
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
        compose.waitUntil(10000) { attempts.get() == 2 }
        val bodies = requests.filter { it.path == "/api/reminders/update" }.map { org.json.JSONObject(it.body.readUtf8()) }
        assertEquals(listOf(7, 8), bodies.map { it.getInt("revision") })
        assertTrue(bodies.all { it.getString("account") == "alice" && it.getString("id") == "fixture-id" &&
            it.getString("title") == "My draft" && it.getString("time") == "18:45" && it.getString("timeZone") == "Asia/Tokyo" })
    }

    @Test
    fun `native Today releases a cancelled save after the client changes under the same connection ID`() {
        val replacing = CompletableDeferred<Unit>()
        val resume = CompletableDeferred<Unit>()
        mount(mobile = true, beforeConnectionSave = { replacing.complete(Unit); resume.await() }) {
            NativeTodayButton(scene.session, "thread-fixture")
        }
        compose.onNodeWithText("Today and reminders").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Remove Morning").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Remove Morning").performClick()
        compose.runOnIdle { assertTrue(scene.session.updateAddress(server.url("/").toString())) }
        compose.waitUntil(5_000) { replacing.isCompleted }
        compose.onAllNodesWithText("Remove daily reminder").onLast().performClick()
        compose.runOnIdle { resume.complete(Unit) }
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Could not confirm", substring = true).fetchSemanticsNodes().isNotEmpty() &&
            compose.onAllNodesWithText("Remove Morning").fetchSemanticsNodes().isNotEmpty() }
        assertTrue(requests.none { it.path == "/api/reminders/remove" })
        assertEquals("thread-fixture", scene.session.connection.value?.id)
        compose.onNodeWithText("Remove Morning").performClick()
        compose.onNodeWithText("Cancel").performClick()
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

    private fun mount(
        bot: Bot = fixture,
        mobile: Boolean = false,
        beforeConnectionSave: suspend () -> Unit = {},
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
            connection = Connection(id = "thread-fixture", name = "Offline fixture", host = "127.0.0.1", port = server.port,
                serverEnvironmentId = if (mobile) "startupbot-mobile:fixture" else null),
            beforeConnectionSave = beforeConnectionSave,
            additionalConnections = additionalConnections,
            fleet = Fleet(listOf(bot), emptyList()),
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
        if (mobile) {
            compose.waitUntil(5_000) {
                scene.session.restoreState.value == com.openmausbot.companion.core.Session.RestoreState.Ready &&
                    scene.session.connection.value?.id == "thread-fixture"
            }
        } else {
            compose.runOnIdle { scene.session.connect() }
            compose.waitUntil(5_000) { scene.session.state.value.bot(bot.id) != null }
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
