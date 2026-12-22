package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.isOff
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import com.openmausbot.companion.R
import com.openmausbot.companion.core.Connection
import kotlin.test.assertEquals
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class MobileRoutinesUnavailableTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun standaloneShowsAnExplanationWithoutMakingARequest() {
        assertStandalone(
            title = "Workspace routines need a connected workspace",
            host = "StartupBot Cloud",
        )
    }

    @Test
    @Config(qualifiers = "vi-w411dp-h891dp-mdpi")
    fun standaloneExplanationUsesVietnamese() {
        assertStandalone(
            title = "Cần kết nối với không gian làm việc để dùng các tác vụ định kỳ ở đó",
            host = "mà bạn có quyền truy cập",
        )
    }

    @Test
    fun standaloneSettingsKeepsRoutineEntryAndExplainsBackgroundLimits() {
        MockWebServer().use { server ->
            server.start()
            mount(server.port, "startupbot-mobile:fixture") {
                SettingsScreen(onBack = {}, onOpenRoutines = {}, onOpenConnectedApps = {}, onOpenVoice = {})
            }
            compose.onNodeWithText(compose.activity.getString(R.string.ui_threads_routines)).assertExists()
            compose.onNodeWithText(compose.activity.getString(R.string.mobile_routines_background_limits)).assertExists()
            compose.onNodeWithText(compose.activity.getString(R.string.mobile_routines_notifications_unavailable)).assertExists()
            listOf(R.string.ai_twin_title, R.string.ui_connected_apps, R.string.ui_voice).forEach {
                compose.onNodeWithText(compose.activity.getString(it)).assertDoesNotExist()
            }
            assertEquals(0, server.requestCount)
        }
    }

    @Test
    fun onlyOpeningPrivacyLoadsDraftPromptsAndChangesRequireAUserAction() {
        MockWebServer().use { server ->
            fun preference(enabled: Boolean) = MockResponse().setHeader("Content-Type", "application/json")
                .setBody("""{"account":"owner","historyGeneration":3,"draftPrompts":$enabled}""")
            val identity = "/.well-known/openmausbot/environment"
            fun environment() = MockResponse().setHeader("Content-Type", "application/json")
                .setBody("""{"environmentId":"startupbot-mobile:fixture","label":"Fixture"}""")
            server.enqueue(environment())
            server.enqueue(preference(true))
            server.enqueue(environment())
            server.enqueue(preference(false))
            server.start()
            mount(server.port, "startupbot-mobile:fixture") { SettingsScreen(onBack = {}) }
            val label = compose.activity.getString(R.string.mobile_allow_drafts)
            compose.onNodeWithText(label).assertDoesNotExist()
            assertEquals(0, server.requestCount)
            compose.onNodeWithText(compose.activity.getString(R.string.startupbot_privacy_title))
                .performScrollTo().performClick()
            compose.waitUntil(5_000) { compose.onAllNodesWithText(label).fetchSemanticsNodes().size == 1 }
            assertEquals(2, server.requestCount)
            assertEquals(identity, server.takeRequest().path)
            val load = server.takeRequest()
            assertEquals("GET", load.method)
            assertEquals("/api/mobile-history", load.path)
            compose.onNodeWithText(label).assertIsOn().performScrollTo().performClick()
            compose.waitUntil(5_000) {
                compose.onAllNodes(hasText(label) and isOff()).fetchSemanticsNodes().size == 1
            }
            assertEquals(4, server.requestCount)
            assertEquals(identity, server.takeRequest().path)
            val edit = server.takeRequest()
            assertEquals("POST", edit.method)
            assertEquals("/api/mobile-history/draft-prompts", edit.path)
            assertEquals(false, org.json.JSONObject(edit.body.readUtf8()).getBoolean("draftPrompts"))
        }
    }

    @Test
    fun desktopStillLoadsRoutinesAndShowsCreate() {
        assertHost(environmentId = null)
    }

    @Test
    fun cloudStillLoadsRoutinesAndShowsCreate() {
        assertHost(environmentId = "workspace-cloud:fixture")
    }

    private fun assertStandalone(title: String, host: String) {
        MockWebServer().use { server ->
            server.start()
            mount(server.port, "startupbot-mobile:fixture")
            compose.onNodeWithText(title).assertIsDisplayed()
            compose.onNodeWithText(host, substring = true).assertIsDisplayed()
            compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_new_routine)).assertDoesNotExist()
            assertEquals(0, server.requestCount)
        }
    }

    private fun assertHost(environmentId: String?) {
        MockWebServer().use { server ->
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse = MockResponse()
                    .setHeader("Content-Type", "application/json")
                    .setBody(if (request.path == "/api/routines") {
                        """{"routines":[],"runs":[]}"""
                    } else {
                        """{"environmentId":"$environmentId","label":"Fixture"}"""
                    })
            }
            server.start()
            mount(server.port, environmentId)
            compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_new_routine)).assertIsDisplayed()
            compose.waitUntil(5_000) {
                compose.waitForIdle()
                server.requestCount >= if (environmentId == null) 1 else 2
            }
            compose.onNodeWithText("Workspace routines need a connected workspace").assertDoesNotExist()
        }
    }

    private fun mount(
        port: Int,
        environmentId: String?,
        content: @Composable () -> Unit = { TasksRoutinesScreen(onBack = {}, onOpenChat = {}) },
    ) {
        val scene = WiringScene(
            connection = Connection(
                id = "routine-fixture", name = "Fixture", host = "127.0.0.1", port = port,
                serverEnvironmentId = environmentId,
            ),
        )
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) { content() }
            }
        }
        compose.waitUntil(5_000) {
            compose.waitForIdle()
            scene.session.connection.value != null
        }
    }
}
