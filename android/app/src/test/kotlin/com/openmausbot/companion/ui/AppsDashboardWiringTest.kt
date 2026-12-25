package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.Frame
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.StreamFrame
import java.util.concurrent.ConcurrentLinkedQueue
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.flow
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import kotlin.test.assertEquals

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "en-w390dp-h800dp")
class AppsDashboardWiringTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val server = MockWebServer()
    private val requests = ConcurrentLinkedQueue<RecordedRequest>()
    private var scene: WiringScene? = null

    @After fun cleanup() {
        compose.runOnIdle { scene?.session?.disconnect() }
        server.shutdown()
    }

    @Test fun settingsOpensTheRealReadOnlyDashboard() {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val body = when (request.path) {
                    "/api/local-apps" -> """{"apps":[{"id":"la_saved","name":"Fixture saved app","bot":null,"manifest":{"description":"A report"}}]}"""
                    "/api/published-apps" -> """{"apps":[{"id":"page-abcdefghijklmnopqrst","title":"Fixture public site","bot":{"name":"Writer"},"url":"https://abcdefghijklmnopqrst.mausbot.page/","source":"page","access":"link"},{"id":"fixture-private","title":"Fixture owner site","bot":{"name":"Writer"},"url":"https://private.invalid/secret","source":"page","access":"owner"}]}"""
                    else -> return MockResponse().setResponseCode(404)
                }
                requests += request
                return MockResponse().setHeader("Content-Type", "application/json").setBody(body)
            }
        }
        server.start()
        val fixture = WiringScene(connection = Connection(id = "apps-fixture", name = "Fixture", host = "127.0.0.1", port = server.port)) {
            flow { emit(StreamFrame(Frame.Hello(cursor = "fixture:1", resumed = false), seq = 1)); awaitCancellation() }
        }
        scene = fixture
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides fixture.environment) {
                CompanionTheme(darkTheme = false) {
                    SettingsScreen(onBack = {}, onOpenRoutines = {})
                }
            }
        }
        compose.waitUntil(5_000) { fixture.session.status.value == Session.Status.Live }
        compose.onNodeWithText("Apps and sites").performScrollTo().performClick()
        compose.waitUntil(5_000) {
            compose.onAllNodesWithText("Fixture public site").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithText("Fixture saved app").assertExists()
        compose.onNodeWithText("Fixture owner site").assertExists()
        assertEquals(1, compose.onAllNodesWithText("Open website").fetchSemanticsNodes().size)
        compose.onNodeWithText("Open on your computer").assertExists()
        assertEquals(0, compose.onAllNodesWithText("https://private.invalid/secret").fetchSemanticsNodes().size)
        assertEquals(setOf("/api/local-apps", "/api/published-apps"), requests.map { it.path }.toSet())
        assertEquals(2, requests.size)
        requests.forEach { assertEquals("GET", it.method) }
    }
}
