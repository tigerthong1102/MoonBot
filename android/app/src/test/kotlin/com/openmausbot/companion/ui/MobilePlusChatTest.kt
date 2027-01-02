package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import com.openmausbot.companion.R
import androidx.lifecycle.lifecycleScope
import com.openmausbot.companion.core.AttachmentPolicy
import com.openmausbot.companion.core.PendingMessageAttachment
import kotlinx.coroutines.launch
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.Frame
import com.openmausbot.companion.core.MobilePlus
import com.openmausbot.companion.core.MobilePlusCheck
import com.openmausbot.companion.core.PhoneProvider
import com.openmausbot.companion.core.StreamFrame
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlin.test.fail
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.flow
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.json.JSONObject
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@OptIn(ExperimentalTestApi::class)
class MobilePlusChatTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>(
        effectContext = object : MotionDurationScale { override val scaleFactor = 0f },
    )
    private val home = HomeDraftModel()
    private var homePlan: MobilePlus? = null
    @Volatile private var homeStatus: MobilePlusCheck? = null
    private val statusReadCount = AtomicInteger(0)
    private val statusReads: Int get() = statusReadCount.get()
    private val base = "https://mobile.example.invalid"
    private val connection = requireNotNull(Connection.parse(base)).copy(
        id = "mobile-" + "b".repeat(64), serverEnvironmentId = "startupbot-mobile:$base",
    )
    private val drafts = ConcurrentLinkedQueue<JSONObject>()
    @Volatile private var end = System.currentTimeMillis() + 600000
    @Volatile private var waitForStatus: CountDownLatch? = null
    @Volatile private var models = """["openai/gpt-6.3-astra","example/small","openai/gpt-6-luna","deepseek/deepseek-v4.1-flash-1214","openai/gpt-6.3-astra","openrouter/auto"]"""
    @Volatile private var responseOverride: String? = null
    @Volatile private var acceptsFiles = false
    @Volatile private var imageRules = """"images":false"""
    @Volatile private var allowance = """"remaining":98"""
    @Volatile private var noOutput = false
    @Volatile private var offline = false
    @Volatile private var historyGeneration = 3
    @Volatile private var tier = "plus"
    private lateinit var scene: WiringScene
    private val http = OkHttpClient.Builder().addInterceptor { chain ->
        val request = chain.request()
        var type = "application/json"
        val body = when (request.url.encodedPath) {
            "/.well-known/openmausbot/environment" -> """{"environmentId":"startupbot-mobile:$base","label":"Fixture"}"""
            "/api/mobile-history" -> """{"account":"fixture","historyGeneration":$historyGeneration}"""
            "/api/account-usage" -> """{"account":"fixture","unit":"microUSD","available":42,"expires":null,"byokTodayUTC":{"settled":0,"pending":0}}"""
            "/api/instances" -> """{"instances":[]}"""
            "/api/mobile-plan/status" -> {
                val release = waitForStatus
                statusReadCount.incrementAndGet()
                release?.await(15, TimeUnit.SECONDS)
                if (offline) throw java.net.SocketTimeoutException("Fixture status timed out")
                if (tier.isEmpty()) """{"ready":false}""" else """{"ready":true,"plan":"$tier","ends":$end,$allowance,"attachments":$acceptsFiles,$imageRules,"models":$models}"""
            }
            "/api/mobile-plan/draft" -> {
                val bytes = Buffer()
                requireNotNull(request.body).writeTo(bytes)
                drafts.add(JSONObject(bytes.readUtf8()))
                type = "application/x-ndjson"
                responseOverride ?: if (noOutput) """{"done":true,"truncated":true,"historyTruncated":true}"""
                else "{\"text\":\"Fixture reply\"}\n{\"done\":true,\"model\":\"openai/gpt-6.2-sol\"}\n"
            }
            else -> throw java.io.IOException("Unexpected test request")
        }
        Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("Fixture")
            .header("Content-Type", type)
            .body(body.toResponseBody(type.toMediaType())).build()
    }.build()

    @After fun close() {
        if (::scene.isInitialized) scene.session.disconnect()
    }

    private fun await(text: String) = compose.waitUntil(10_000) {
        compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty()
    }

    private fun awaitCommittedFixtureReply() {
        await("New thread")
        await("Fixture reply")
    }

    private fun wire() {
        scene = WiringScene(connection, "sb_mobile_fixture", http = http, events = {
            flow {
                emit(StreamFrame(Frame.Hello(cursor = "fixture:1", resumed = false)))
                awaitCancellation()
            }
        })
    }

    private fun mount(label: String = "Plus", sources: PlusSources? = null, preferPaid: Boolean? = null) {
        wire()
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) {
                    val access = rememberPlusHome(scene.session, connection.id)
                    SideEffect { homePlan = access.plan; homeStatus = access.status }
                    PlusChatEntry(scene.session, connection.id, home, 1, sources, access,
                        preferPaid = preferPaid?.let { { it } })
                }
            }
        }
        compose.runOnIdle { scene.session.connect() }
        if (tier.isEmpty()) {
            compose.waitUntil(10_000) { compose.runOnIdle { homeStatus == MobilePlusCheck.Inactive } }
            return
        }
        if (offline) {
            await("Balance and usage are unavailable")
            compose.onNodeWithText("Send").assertDoesNotExist()
            compose.onNodeWithText("API key", substring = true).assertDoesNotExist()
            compose.onNodeWithText("Connect computer", substring = true).assertDoesNotExist()
            compose.onNodeWithText("Chat · Startup AI Plan").assertDoesNotExist()
            offline = false
            compose.onNodeWithText("Refresh balance and usage").performClick()
        }
        val title = "Chat · Startup AI $label"
        await(title)
        if (preferPaid != true || sources?.saved != null) {
            compose.onNodeWithText("Model · Smart Auto").assertDoesNotExist()
            compose.onNodeWithText(title).performClick()
        }
        await("Model · Smart Auto")
        compose.onNodeWithText("OpenRouter Auto Router").assertExists()
        compose.onNodeWithText("Available for AI", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Expires", substring = true).assertDoesNotExist()
    }

    @Test fun tinyPositiveBalanceRemainsDistinctFromZero() {
        val locale = java.util.Locale.US
        assertEquals("0%", plusPercentage(0.0, locale))
        assertTrue(plusPercentage(0.00455, locale).contains("<0.01%"))
        assertEquals("0.01%", plusPercentage(0.01, locale))
    }

    @Test fun delayedGrantAppearsWithoutAnotherTapOrChatRequest() {
        tier = ""
        mount()
        assertEquals(1, statusReads)
        tier = "super"
        compose.mainClock.advanceTimeBy(5_100)
        await("Chat · Startup AI Super")
        assertEquals(2, statusReads)
        assertTrue(drafts.isEmpty())
    }

    @Test fun usageSeparatesUnavailableAndRecoveredPlanFromPilotBalance() {
        offline = true
        wire()
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) { AccountUsageButton(scene.session, connection.id) }
            }
        }
        compose.runOnIdle { scene.session.connect() }
        compose.waitUntil(10_000) { compose.runOnIdle { scene.session.accountWorkspaceScope != null } }
        compose.onNodeWithText("Balance and usage").performClick()
        await("Startup AI Plan")
        await("USD 0.000042")
        compose.onAllNodesWithText("Data unavailable").onFirst().assertIsDisplayed()
        compose.onNodeWithText("StartupBot · Pilot").assertExists()
        compose.onNodeWithText("StartupBot").assertDoesNotExist()
        offline = false
        compose.onNodeWithText("Refresh balance and usage").performScrollTo().performClick()
        await("Available for AI · 98%")
        compose.onNodeWithText("Startup AI Plus").assertExists()
        compose.onNodeWithText("Startup AI Plan").assertDoesNotExist()
        compose.onNodeWithText("StartupBot · Pilot").assertExists()
        compose.onNodeWithText("USD 0.000042").assertExists()
    }

    @Test fun expiryHidesTheOldPlanWhileRecheckingBeforeTheNextMinute() {
        end = System.currentTimeMillis() + 30_000
        mount()
        val release = CountDownLatch(1)
        waitForStatus = release
        tier = ""
        try {
            compose.mainClock.advanceTimeBy(31_000)
            compose.waitUntil(10_000) { compose.runOnIdle { statusReads == 2 && homeStatus == MobilePlusCheck.Unavailable } }
            compose.onNodeWithText("Model · Smart Auto").assertDoesNotExist()
            compose.onNodeWithText("Send").assertDoesNotExist()
        } finally {
            release.countDown()
        }
        compose.waitUntil(10_000) { compose.runOnIdle { homeStatus == MobilePlusCheck.Inactive } }
        assertTrue(drafts.isEmpty())
    }

    private fun retryTrace(step: String, expected: Int): String =
        "$step expected=$expected actual=$statusReads clock=${compose.mainClock.currentTime} " +
            "lifecycle=${compose.activityRule.scenario.state} httpIdle=${scene.httpIdle}"

    private fun awaitStatusRead(step: String, expected: Int, idle: Boolean) {
        try {
            compose.waitUntil(10_000) { statusReads == expected && scene.httpIdle == idle }
        } catch (timeout: ComposeTimeoutException) {
            throw AssertionError(retryTrace(step, expected), timeout)
        }
    }

    private fun awaitCompletedStatusRead(step: String, expected: Int): MobilePlusCheck? {
        // Compose UI Test 1.9.4 drains current scheduler work on a zero-time advance.
        awaitStatusRead(step, expected, idle = true)
        compose.mainClock.advanceTimeBy(0L, ignoreFrameDuration = true)
        compose.waitForIdle()
        val (actual, settled, idle) = compose.runOnIdle { Triple(statusReads, homeStatus, scene.httpIdle) }
        assertEquals(expected, actual, if (actual != expected) retryTrace(step, expected) else null)
        assertTrue(idle, if (!idle) retryTrace(step, expected) else null)
        return settled
    }

    private fun awaitInactiveCheck(step: String, expected: Int) {
        val settled = awaitCompletedStatusRead(step, expected)
        assertEquals(MobilePlusCheck.Inactive, settled, if (settled != MobilePlusCheck.Inactive) retryTrace(step, expected) else null)
    }

    @Test fun inactiveChecksStopAfterFourRetriesAndRestartOnResume() {
        tier = ""
        mount()
        awaitInactiveCheck("initial", 1)
        for ((index, wait) in listOf(5_100L, 15_100L, 40_100L, 60_100L).withIndex()) {
            val expected = index + 2
            val step = "retry ${index + 1}"
            val release = if (index == 0) CountDownLatch(1) else null
            if (release != null) waitForStatus = release
            try {
                compose.mainClock.advanceTimeBy(wait)
                if (release != null) {
                    awaitStatusRead(step, expected, idle = false)
                    val idle = scene.httpIdle
                    assertFalse(idle, if (idle) retryTrace(step, expected) else null)
                }
            } finally {
                if (release != null) {
                    release.countDown()
                    waitForStatus = null
                }
            }
            awaitInactiveCheck(step, expected)
        }
        compose.mainClock.advanceTimeBy(180_000)
        awaitInactiveCheck("exhausted", 5)
        compose.activityRule.scenario.moveToState(androidx.lifecycle.Lifecycle.State.STARTED)
        compose.mainClock.advanceTimeBy(60_000)
        awaitCompletedStatusRead("paused", 5)
        tier = "max"
        compose.activityRule.scenario.moveToState(androidx.lifecycle.Lifecycle.State.RESUMED)
        await("Chat · Startup AI Max")
        awaitCompletedStatusRead("resumed", 6)
        assertTrue(drafts.isEmpty())
    }

    private fun approve() = compose.runOnIdle {
        val sharing = scene.session.mobileSharing
        assertTrue(sharing.set(requireNotNull(sharing.choice.value), true))
    }

    private fun selectAuto() {
        compose.onNodeWithText("Model · Smart Auto").performScrollTo().performClick()
        compose.onNodeWithText("Startup AI Plan").assertExists()
        compose.onNodeWithText("DeepSeek V4.1 Flash 1214").assertExists()
        compose.onNodeWithText("GPT-6.3 Astra").assertExists()
        compose.onNodeWithText("openai/gpt-6.3-astra").assertExists()
        compose.onNodeWithText("Search · 4").performTextInput("ChatGPT Luna")
        compose.onNodeWithText("GPT-6 Luna").assertExists()
        compose.onNodeWithText("Startup AI Plan").assertDoesNotExist()
        compose.onNodeWithText("ChatGPT Luna").performTextReplacement("SMART au")
        compose.onNodeWithText("OpenRouter Auto Router").assertExists()
        compose.onNodeWithText("Smart Auto").performClick()
        await("Model · Smart Auto")
    }

    @Test
    @org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
    fun nativeCodecReencodesAndBoundsSelectedImages() {
        val source = android.graphics.Bitmap.createBitmap(2400, 600, android.graphics.Bitmap.Config.ARGB_8888)
        val stream = java.io.ByteArrayOutputStream()
        assertTrue(source.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, stream))
        source.recycle()
        val file = normalizedPlusPhoto(stream.toByteArray(), 0, 1)
        assertEquals("image/jpeg", file.mime)
        assertTrue(file.data.size in 1..637482)
        val result = android.graphics.BitmapFactory.decodeByteArray(file.data, 0, file.data.size)
        assertTrue(result.width <= 1600 && result.width == 4 * result.height)
        result.recycle()
        kotlin.test.assertFails { normalizedPlusPhoto("not a photo".toByteArray(), 0, 1) }
        val failure = kotlin.test.assertFailsWith<MobileTextImport.Rejected> {
            normalizedPlusPhoto(ByteArray(AttachmentPolicy.MAXIMUM_IMAGE_BYTES + 1), 0, 1)
        }
        assertEquals(MobileTextImport.Problem.TOO_LARGE, failure.problem)
    }

    @Test fun verifiedPaidHomeOpensOnceWithoutPromptingForKeysOrSendingBeforeConsent() {
        tier = "starter"
        mount("Starter", PlusSources(null, { fail("API") }, { fail("directory") }), preferPaid = true)
        compose.onNodeWithText("API key", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Connect computer", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Message").performScrollTo().performTextInput("Keep private")
        compose.onNodeWithText("Send").assertIsNotEnabled()
        compose.onNodeWithContentDescription("Close").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Model · Smart Auto").assertDoesNotExist()
        compose.onNodeWithText("Chat · Startup AI Starter").performClick()
        await("Keep private")
        assertTrue(drafts.isEmpty())
    }

    @Test fun verifiedPaidHomeKeepsAnExplicitSource() {
        mount(sources = PlusSources(api, { fail("API") }, { fail("directory") }), preferPaid = true)
        assertTrue(drafts.isEmpty())
    }

    @Test fun verifiedPaidHomePreservesDraftAndInterruptedSendUntilANewLogin() {
        mount()
        val verified = compose.runOnIdle { requireNotNull(homePlan) }
        val store = HomeDraftModel()
        val owner = HomeOwner(connection.id, verified.scope.clientEpoch, "bot", "thread", null)
        val ordinary = store.forOwner(1, owner, emptyMap()).composer(owner.thread)
        ordinary.onTypedChange("Only in trial")
        val paid = store.forPlus(1, scene.session, verified)
        assertFalse(store.openPaidHome(paid, idle = true))
        assertEquals("Only in trial", ordinary.text)
        assertTrue(paid.text.isEmpty())
        ordinary.onTypedChange("")
        assertFalse(store.openPaidHome(paid, idle = true))
        val interrupted = store.forPlus(2, scene.session, verified)
        interrupted.unconfirmed = true
        assertFalse(store.openPaidHome(interrupted, idle = true))
        assertTrue(interrupted.unconfirmed)
        val next = store.forPlus(3, scene.session, verified)
        assertFalse(store.openPaidHome(interrupted, idle = true))
        assertTrue(store.openPaidHome(next, idle = true))
        assertFalse(store.openPaidHome(next, idle = true))
        assertTrue(drafts.isEmpty())
    }

    @Test fun noImplicitProviderSelectionOrDispatchWhileDrafting() {
        val switches = mutableListOf<String>()
        mount(sources = PlusSources(null, { switches += "api" }, { switches += "directory" }))
        approve()
        compose.onNodeWithText("Message").performScrollTo().performTextInput("Keep on this plan")
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_settings)).performScrollTo().performClick()
        compose.onNodeWithText("API key").assertIsNotEnabled()
        compose.onNodeWithText("Connect AI").assertIsNotEnabled()
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_done)).performClick()
        compose.onNodeWithText("Keep on this plan").performTextClearance()
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_settings)).performScrollTo().performClick()
        compose.onNodeWithText("API key").performScrollTo().performClick()
        assertEquals(listOf("api"), switches)
        assertTrue(drafts.isEmpty())
    }

    private val api = PhoneModelSummary(PhoneProvider.OPENAI, "gpt-test", connection.id, "revision-1")
    private val fallbackName = "API fallback · OpenAI · gpt-test"
    private fun enableFallback() {
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_settings)).performScrollTo().performClick()
        compose.onNodeWithContentDescription(fallbackName).performScrollTo().assertIsOff().performClick()
        compose.onNodeWithContentDescription(fallbackName).assertIsOn()
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_done)).performClick()
    }

    @Test fun onlyExplicitExhaustionWithOptInAndAVerifiedAccountCanOpenAnEmptyProvider() {
        val events = ConcurrentLinkedQueue<String>()
        allowance = """"remaining":0"""
        mount(sources = PlusSources(api, { fail("manual path") }, { fail("directory") },
            verify = { choice, current -> events.add("verify"); choice == api && current() },
            openVerified = { chosen -> events.add(chosen.revision) }))
        approve()
        enableFallback()
        compose.waitForIdle()
        assertTrue(events.isEmpty())
        compose.onNodeWithText("Message").performScrollTo().performTextInput("Draft belongs here")
        allowance = """"remaining":0,"exhausted":true"""
        models = """["example/small","openrouter/auto"]"""
        refresh()
        compose.waitForIdle()
        compose.onNodeWithText("Draft belongs here").assertExists()
        assertTrue(events.isEmpty())
        compose.onNodeWithText("Draft belongs here").performTextClearance()
        compose.waitUntil(10_000) { events.size == 2 }
        assertEquals(listOf("verify", "revision-1"), events.toList())
        assertTrue(drafts.isEmpty())
    }

    @Test fun fallbackCannotUseAnotherAccountsKeyOrUnversionedCredentials() {
        assertTrue(!api.copy(account = null).scopedTo(connection.id))
        assertTrue(!api.copy(revision = null).scopedTo(connection.id))
        mount(sources = PlusSources(api.copy(account = "other"), {}, {},
            verify = { _, _ -> fail("Cross-account verification") }, openVerified = { fail("Cross-account API") }))
        approve()
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_settings)).performScrollTo().performClick()
        compose.onNodeWithContentDescription(fallbackName).assertDoesNotExist()
        assertTrue(drafts.isEmpty())
    }

    @Test fun rejectedCredentialStaysOnThePlanAndMakesNoChargeableRequest() {
        allowance = """"remaining":0,"exhausted":true"""
        mount(sources = PlusSources(api, {}, {}, verify = { _, _ -> false }, openVerified = { fail("Rejected key") }))
        approve()
        enableFallback()
        await("Check your API key")
        compose.onNodeWithText("Message").assertExists()
        assertTrue(drafts.isEmpty())
    }

    @Test fun afterDispatchANewBalanceNeverReplaysOrChangesProviders() {
        val events = ConcurrentLinkedQueue<String>()
        mount(sources = PlusSources(api, {}, {}, verify = { _, _ -> events.add("verify"); true },
            openVerified = { events.add("switched") }))
        approve()
        enableFallback()
        compose.onNodeWithText("Message").performScrollTo().performTextInput("On this plan")
        allowance = """"remaining":0,"exhausted":true"""
        compose.onNodeWithText("Send").performScrollTo().performClick()
        await("Fixture reply")
        await("Your entire allowance is used or reserved.")
        compose.waitForIdle()
        assertTrue(events.isEmpty())
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_settings)).performScrollTo().performClick()
        compose.onNodeWithContentDescription(fallbackName).assertDoesNotExist()
        compose.onNodeWithText("New thread › Settings › API fallback").performScrollTo().assertExists()
        compose.onNodeWithText("Connect AI").assertIsEnabled()
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_done)).performClick()
        compose.onNodeWithText("New thread").performScrollTo().performClick()
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_settings)).performScrollTo().performClick()
        compose.onNodeWithContentDescription(fallbackName).performScrollTo().assertIsOff().assertIsEnabled()
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_done)).performClick()
        refresh()
        compose.waitForIdle()
        assertEquals(1, drafts.size)
        assertTrue(events.isEmpty())
    }

    @Test fun incompatibleImageModelRetainsFilesAndOverBudgetPhotosRemainEditable() {
        imageRules = """"images":true,"imageModels":["example/small"]"""
        mount()
        approve()
        compose.runOnIdle {
            compose.activity.lifecycleScope.launch {
                val plan = requireNotNull(scene.session.mobilePlus(requireNotNull(scene.session.accountWorkspaceScope)))
                home.forPlus(1, scene.session, plan).files = List(4) { index ->
                    val data = byteArrayOf(-1, -40, -1, -64, 0, 11, 8, 4, 0, 4, 0, 1, 1, 17, 0,
                        -1, -38, 0, 8, 1, 1, 0, 0, 63, 0, 1, -1, -39)
                    PendingMessageAttachment(data = data, name = "img$index.jpg",
                        mime = "image/jpeg", kind = PendingMessageAttachment.Kind.IMAGE)
                }
            }
        }
        await("Choose a model that supports images.")
        compose.onNodeWithText("Send").assertIsNotEnabled()
        compose.onNodeWithText("Model · Smart Auto").performScrollTo().performClick()
        compose.onNodeWithText("Search · 4").performTextInput("small")
        compose.onNodeWithText("example/small").performClick()
        await("Attachments exceed the limit.")
        compose.onNodeWithText("img0.jpg").assertExists()
        compose.onNodeWithText("Send").assertIsNotEnabled()
        compose.onNodeWithText("Message").performScrollTo().performTextInput("Keep this question")
        compose.onNodeWithContentDescription("Remove img0.jpg").performScrollTo().performClick()
        compose.onNodeWithText("img0.jpg").assertDoesNotExist()
        compose.onNodeWithText("img1.jpg").assertExists()
        compose.onNodeWithText("Keep this question").assertExists()
        compose.onNodeWithText("Send").assertIsEnabled()
        assertTrue(drafts.isEmpty())
    }

    @Test fun revokedDocumentPermissionPreservesTheFileAndNoTextIsSentWithoutIt() {
        acceptsFiles = true
        mount()
        approve()
        compose.runOnIdle {
            compose.activity.lifecycleScope.launch {
                val plan = requireNotNull(scene.session.mobilePlus(requireNotNull(scene.session.accountWorkspaceScope)))
                home.forPlus(1, scene.session, plan).files = listOf(
                    PendingMessageAttachment(data = "fixture".toByteArray(), name = "brief.txt",
                        mime = "text/plain", kind = PendingMessageAttachment.Kind.FILE))
            }
        }
        await("brief.txt")
        compose.onNodeWithText("Send").assertIsEnabled()
        acceptsFiles = false
        refresh()
        compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription("More").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithText("brief.txt").assertExists()
        compose.onNodeWithText("Send").assertIsNotEnabled()
        assertTrue(drafts.isEmpty())
        acceptsFiles = true
        refresh()
        compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription("More").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Send").performScrollTo().performClick()
        awaitCommittedFixtureReply()
        compose.onNodeWithText("brief.txt").assertExists()
        assertEquals("Review file", drafts.single().getString("text"))
        assertEquals("brief.txt\nfixture", drafts.single().getJSONObject("attachments").getJSONArray("documents").getString(0))
        assertTrue(!home.hasUnsentContent())
    }

    @Test fun fileMenuRequiresGatewayCapabilitiesAndOnlyOffersPermittedTypes() {
        mount()
        compose.onNodeWithContentDescription("More").assertDoesNotExist()
        acceptsFiles = true
        refresh()
        compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription("More").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithContentDescription("More").performScrollTo().performClick()
        compose.onNodeWithText("Add a document from Files").assertExists()
        compose.onNodeWithText("Preview PDF").assertExists()
        compose.onNodeWithText("Add a photo to this message").assertDoesNotExist()
        assertTrue(drafts.isEmpty())
    }

    @Test fun smartAutoRequiresConsentAndManualChangesKeepPlusHistory() {
        mount()
        compose.onNodeWithText("Message").performScrollTo().performTextInput("Hello")
        compose.onNodeWithText("Send").assertIsNotEnabled()
        assertTrue(home.hasUnsentContent())
        selectAuto()
        compose.onNodeWithText("Send").assertIsNotEnabled()
        approve()
        compose.onNodeWithText("Send").performScrollTo().assertIsEnabled().performClick()
        compose.waitUntil(10_000) { !home.hasUnsentContent() }
        awaitCommittedFixtureReply()
        compose.onNodeWithText("GPT-6.2 Sol", substring = true).assertDoesNotExist()
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_settings)).performScrollTo().performClick()
        compose.onNodeWithText("Model · GPT-6.2 Sol").assertExists()
        compose.onNodeWithText("openai/gpt-6.2-sol").assertExists()
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_done)).performClick()
        compose.onNodeWithText("GPT-6.2 Sol", substring = true).assertDoesNotExist()
        assertEquals("openrouter/auto", drafts.single().getString("model"))
        assertEquals("Hello", drafts.single().getString("text"))
        compose.onNodeWithText("Model · Smart Auto").performScrollTo().performClick()
        compose.onNodeWithText("Search · 4").performTextInput("small")
        compose.onNodeWithText("example/small").performClick()
        compose.onNodeWithText("Message").performScrollTo().performTextInput("Follow up")
        compose.onNodeWithText("Send").performScrollTo().performClick()
        compose.waitUntil(10_000) { drafts.size == 2 && !home.hasUnsentContent() }
        val followup = drafts.last()
        assertEquals("example/small", followup.getString("model"))
        assertEquals("Hello", followup.getJSONArray("history").getJSONObject(0).getString("question"))
        assertEquals(2, followup.getJSONArray("history").getJSONObject(0).length())
        compose.onNodeWithText("GPT-6.2 Sol", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Model · example/small").assertExists()
        compose.onNodeWithText("New thread").performScrollTo().performClick()
        await("Model · Smart Auto")
        compose.onNodeWithText("Fixture reply").assertDoesNotExist()
    }

    private fun refresh() = compose.onNodeWithText("Refresh balance and usage").performScrollTo().performClick()

    @Test fun firstPlanTimeoutOffersRetryBeforeAutomaticChatWithoutCredentials() {
        assertTrue(PlusHomeAccess(MobilePlusCheck.Inactive) {}.allowsAlternatives)
        assertFalse(PlusHomeAccess(MobilePlusCheck.Unavailable) {}.allowsAlternatives)
        offline = true
        mount(sources = PlusSources(null, { fail("API") }, { fail("directory") }), preferPaid = true)
        compose.onNodeWithText("Model · Smart Auto").assertExists()
        compose.onNodeWithText("Send").assertIsNotEnabled()
        assertTrue(drafts.isEmpty())
    }

    @Test fun receiptReviewShowsTheReasonAndPreservesTheUnsentDraftUntilCleared() {
        mount()
        approve()
        compose.onNodeWithText("Message").performScrollTo().performTextInput("Keep draft")
        allowance = """"remaining":98,"settling":true,"reconciling":true,"receiptReview":true"""
        refresh()
        await("Usage under review.")
        compose.onNodeWithText("Keep draft").assertExists()
        compose.onNodeWithText("Send").assertIsNotEnabled()
        allowance = """"remaining":98,"review":true"""
        refresh()
        await("Pending reservation")
        compose.onNodeWithText("Usage under review.").assertDoesNotExist()
        compose.onNodeWithText("Send").assertIsNotEnabled()
        allowance = """"remaining":98"""
        refresh()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Pending reservation").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithText("Keep draft").assertExists()
        compose.onNodeWithText("Send").assertIsEnabled()
        assertTrue(drafts.isEmpty())
    }

    @Test fun unavailableChatCanReverifyAndOnlyRestoresDraftForTheSameOwnerGeneration() {
        offline = true
        mount()
        approve()
        compose.onNodeWithText("Message").performScrollTo().performTextInput("Unsaved")
        compose.onNodeWithText("Send").assertIsEnabled()
        offline = true
        refresh()
        await("Balance and usage are unavailable")
        compose.onNodeWithText("Send").assertDoesNotExist()
        compose.onNodeWithText("Unsaved").assertDoesNotExist()
        assertTrue(home.hasUnsentContent())
        offline = false
        refresh()
        await("Unsaved")
        compose.onNodeWithText("Send").assertIsEnabled()
        offline = true
        refresh()
        await("Balance and usage are unavailable")
        historyGeneration++
        offline = false
        refresh()
        await("Model · Smart Auto")
        compose.onNodeWithText("Unsaved").assertDoesNotExist()
        compose.onNodeWithText("Send").assertIsNotEnabled()
        assertTrue(drafts.isEmpty())
    }

    @Test fun chargedEmptyCompletionClearsPendingAndAllowsANewPromptWithoutReplaying() {
        mount()
        approve()
        noOutput = true
        compose.onNodeWithText("Message").performScrollTo().performTextInput("Output limit")
        compose.onNodeWithText("Send").performScrollTo().performClick()
        await("Reply incomplete")
        compose.onNodeWithText("Settled usage", substring = true).assertDoesNotExist()
        await("Earlier messages · Incomplete")
        compose.onNodeWithText("Delivery unconfirmed", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Send").assertIsNotEnabled()
        assertEquals(1, drafts.size)
        noOutput = false
        compose.onNodeWithText("Message").performScrollTo().performTextInput("Different prompt")
        compose.onNodeWithText("Send").performScrollTo().assertIsEnabled().performClick()
        await("Fixture reply")
        assertEquals(listOf("Output limit", "Different prompt"), drafts.map { it.getString("text") })
        assertTrue(!drafts.last().has("history"))
    }

    @Test fun removingTheModelPreservesTheDraftAndIncompleteReplyNeverRetries() {
        tier = "ultra"
        mount("Ultra", sources = PlusSources(api, {}, {}, verify = { _, _ -> false }, openVerified = { fail("Unexpected switch") }))
        approve()
        selectAuto()
        compose.onNodeWithText("Message").performScrollTo().performTextInput("Keep draft")
        models = """["example/small"]"""
        compose.onNodeWithText("Refresh balance and usage").performScrollTo().performClick()
        await("Model · —")
        compose.onNodeWithText("Keep draft").assertExists()
        compose.onNodeWithText("Send").assertIsNotEnabled()
        compose.onNodeWithText("Model · —").performScrollTo().performClick()
        compose.onNodeWithText("Search · 1").assertExists()
        compose.onNodeWithText("example/small").performClick()
        responseOverride = "{\"error\":\"too_large\"}\n"
        compose.onNodeWithText("Send").performScrollTo().performClick()
        await("Attachments exceed the limit")
        compose.onNodeWithText("Delivery unconfirmed", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Keep draft").performScrollTo().performTextClearance()
        compose.onNodeWithText("Message").performScrollTo().performTextInput("Edited draft")
        compose.onNodeWithText("Send").assertIsEnabled()
        responseOverride = "{\"text\":\"Partial\"}\n{\"error\":\"too_large\"}\n"
        compose.onNodeWithText("Send").performScrollTo().performClick()
        await("Delivery unconfirmed")
        compose.onNodeWithText("Send").assertIsNotEnabled()
        compose.onNodeWithText("Edited draft").assertExists()
        compose.onNodeWithText("Refresh balance and usage").performScrollTo().performClick()
        compose.waitForIdle()
        assertEquals(listOf("Keep draft", "Edited draft"), drafts.map { it.getString("text") })
        assertTrue(drafts.all { it.getString("model") == "example/small" })
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_settings)).performScrollTo().performClick()
        compose.onNodeWithText("New thread › Settings › API fallback").assertDoesNotExist()
        compose.onNodeWithContentDescription(fallbackName).assertDoesNotExist()
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_done)).performClick()
        compose.onNodeWithText("New thread").performScrollTo().performClick()
        compose.onNodeWithText("Edited draft").assertExists()
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_settings)).performScrollTo().performClick()
        compose.onNodeWithContentDescription(fallbackName).assertDoesNotExist()
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_done)).performClick()
        compose.onNodeWithText("Edited draft").performScrollTo().performTextClearance()
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_settings)).performScrollTo().performClick()
        compose.onNodeWithContentDescription(fallbackName).performScrollTo().assertIsOff().assertIsEnabled()
    }
}
