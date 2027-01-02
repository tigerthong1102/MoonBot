package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.WindowInfo
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.lifecycle.viewmodel.compose.viewModel
import com.openmausbot.companion.core.*
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.flow
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-mdpi")
class CompanyWorkspaceSwitchTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val mobile = requireNotNull(Connection.parse("https://mobile.example.invalid")).copy(
        id = "mobile-" + "a".repeat(64), serverEnvironmentId = "startupbot-mobile:https://mobile.example.invalid",
    )
    private val desktop = requireNotNull(Connection.parse("https://desk.example.invalid"))
        .establishingRoutePolicyFromInvite().forNewPairing().copy(name = "Studio", serverEnvironmentId = "studio",
            serverScopes = listOf("admin"))
    private val focus = mutableStateOf(true)
    private val plan = mutableStateOf<PlanConversation?>(null)
    private val window = object : WindowInfo { override val isWindowFocused get() = focus.value }
    private lateinit var scene: WiringScene
    private lateinit var drafts: CompanyDraftBuffer
    private var beforeSwitch: (() -> Unit)? = null

    @After fun stop() {
        if (::scene.isInitialized) scene.session.disconnect()
    }

    private fun mount() {
        val link = AccountDesktopLink(requireNotNull(PhoneTwinOwner.from(mobile)).directoryKey, desktop.id,
            requireNotNull(desktop.localPairingId), requireNotNull(desktop.activeEndpoint).url, "server:studio")
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val identity = if (request.url.host == "desk.example.invalid") "studio" else mobile.serverEnvironmentId
            val now = System.currentTimeMillis()
            val body = if (request.url.encodedPath == "/api/provider-diagnostics")
                """{"version":1,"cachedAt":$now,"truncated":false,"providers":[{"provider":"Codex","ordinal":1,
                   "healthState":"available","healthAt":$now,"usageState":"unknown","windows":[]}]}"""
            else """{"environmentId":"$identity","label":"Fixture"}"""
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("Fixture")
                .header("Content-Type", "application/json").body(body.toResponseBody()).build()
        }.build()
        scene = WiringScene(mobile, "sb_mobile_fixture", additionalConnections = mapOf(desktop to "omb_sess_fixture"),
            http = http, accountDesktops = listOf(link), beforeConnectionSave = { beforeSwitch?.invoke() }) {
            flow {
                emit(StreamFrame(Frame.Hello("fixture:1", false), 1))
                awaitCancellation()
            }
        }
        val session = scene.session
        compose.runOnIdle { session.connect() }
        // OkHttp resumes the session on Robolectric's main looper. Reading StateFlow alone never drains it.
        compose.waitUntil(5_000) {
            compose.waitForIdle()
            session.status.value == Session.Status.Live
        }
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment, LocalWindowInfo provides window) {
                CompanionTheme(darkTheme = false) {
                    val id = session.connection.collectAsState().value?.id
                    val epoch = session.clientEpoch.collectAsState().value
                    val status = session.status.collectAsState().value
                    val profile = viewModel<CompanyDraftModel>().forConnection(session, id, epoch)
                    if (id == mobile.id) {
                        drafts = profile
                        LinkedComputerButton(rememberHomeDesktop(session, epoch, status, { true }, plan) { true })
                    }
                }
            }
        }
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Computer · Studio").fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun linkedComputerWaitsForDiscardAndKeepsTheDraftUntilTheSwitchSucceeds() {
        mount()
        compose.runOnIdle { drafts.input = CompanyProfileInput(name = "Local changes") }
        val open = compose.onNodeWithText("Computer · Studio")
        open.performClick()
        compose.onNodeWithTag("discard-edits-cancel").performClick()
        assertEquals(mobile.id, scene.session.connection.value?.id)
        assertEquals("Local changes", drafts.input?.name)
        open.performClick()
        compose.runOnIdle { focus.value = false }
        compose.onNodeWithTag("discard-edits-confirm").performClick()
        compose.runOnIdle {
            assertEquals(mobile.id, scene.session.connection.value?.id)
            assertTrue(drafts.edited)
            beforeSwitch = {
                beforeSwitch = null
                assertEquals("Local changes", drafts.input?.name)
            }
            focus.value = true
        }
        compose.waitUntil(5_000) {
            compose.waitForIdle()
            scene.session.connection.value?.id == desktop.id
        }
        compose.runOnIdle { assertFalse(drafts.edited) }
    }

    @Test fun editingWhileTheComputerIsBeingVerifiedInvalidatesTheEarlierConfirmation() {
        mount()
        compose.runOnIdle {
            drafts.input = CompanyProfileInput(name = "Approved to discard")
            beforeSwitch = {
                beforeSwitch = null
                drafts.input = CompanyProfileInput(name = "Newer edit")
            }
        }
        compose.onNodeWithText("Computer · Studio").performClick()
        compose.onNodeWithTag("discard-edits-confirm").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Retry").fetchSemanticsNodes().isNotEmpty() }
        assertEquals(mobile.id, scene.session.connection.value?.id)
        assertEquals("Newer edit", drafts.input?.name)
        compose.onNodeWithText("Retry").performClick()
        compose.onNodeWithTag("discard-edits-cancel").performClick()
        assertEquals("Newer edit", drafts.input?.name)
    }

    @Test fun linkedComputerChecksPendingPlanSubmissionsAndRejectsNewEditsAfterConfirmation() {
        mount()
        val chat = PlanConversation(CompanionClient.MobileHistoryScope("alice", 1), "period")
        val pending = PlanSubmission("mini", "Waiting for reply", true)
        compose.runOnIdle {
            chat.pending = pending
            plan.value = chat
            beforeSwitch = {
                beforeSwitch = null
                chat.text.value = "Later edit"
            }
        }
        val open = compose.onNodeWithText("Computer · Studio")
        open.performClick()
        compose.onNodeWithTag("discard-edits-cancel").performClick()
        assertEquals(pending, chat.pending)
        open.performClick()
        compose.onNodeWithTag("discard-edits-confirm").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Retry").fetchSemanticsNodes().isNotEmpty() }
        assertEquals(mobile.id, scene.session.connection.value?.id)
        assertEquals("Later edit", chat.text.value)
        assertEquals(pending, chat.pending)
    }
}
