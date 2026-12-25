package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.Frame
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.StreamFrame
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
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
    private val delayed = AtomicBoolean(false)
    private val revoked = AtomicBoolean(false)
    private val release = CountDownLatch(1)

    @After fun cleanup() {
        release.countDown()
        compose.runOnIdle { scene?.session?.disconnect() }
        server.shutdown()
    }

    @Test fun settingsOpensTheRealReadOnlyDashboardAndHidesLateListAfterDisconnect() = exercise("disconnect")
    @Test fun aSwitchCannotRetainThePreviousDashboard() = exercise("switch")
    @Test fun aRevokedSessionCannotKeepTheDashboard() = exercise("revoke")

    private fun exercise(action: String) {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val body = when (request.path) {
                    "/api/local-apps" -> """{"apps":[{"id":"la_saved","name":"Fixture saved app","bot":null,"manifest":{"description":"A report"}}]}"""
                    "/api/published-apps" -> """{"apps":[{"id":"page-abcdefghijklmnopqrst","title":"Fixture public site","bot":{"name":"Writer"},"url":"https://abcdefghijklmnopqrst.mausbot.page/","source":"page","access":"link"},{"id":"fixture-private","title":"Fixture owner site","bot":{"name":"Writer"},"url":"https://private.invalid/secret","source":"page","access":"owner"}]}"""
                    else -> return MockResponse().setResponseCode(404)
                }
                requests += request
                if (revoked.get()) return MockResponse().setResponseCode(401)
                if (delayed.get()) release.await(5, TimeUnit.SECONDS)
                return MockResponse().setHeader("Content-Type", "application/json").setBody(body)
            }
        }
        server.start()
        val secondary = Connection(id = "apps-other", name = "Another fixture", host = "127.0.0.1", port = server.port, companionDeviceId = "other-device").forNewPairing()
        val fixture = WiringScene(connection = Connection(id = "apps-fixture", name = "Fixture", host = "127.0.0.1", port = server.port, companionDeviceId = "fixture-device").forNewPairing(), additionalConnections = mapOf(secondary to "other-token")) {
            flow { emit(StreamFrame(Frame.Hello(cursor = "fixture:1", resumed = false), seq = 1)); awaitCancellation() }
        }
        scene = fixture
        val owner = ResumableOwner()
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides fixture.environment, LocalLifecycleOwner provides owner) {
                CompanionTheme(darkTheme = false) {
                    SettingsScreen(onBack = {}, onOpenRoutines = {})
                }
            }
        }
        compose.waitUntil(5_000) { fixture.session.connection.value != null }
        assertEquals(0, fixture.streamStarts.get(), "mounting Settings must not dial")
        // The real app starts its paired stream outside Settings. This fixture mounts Settings directly.
        compose.runOnIdle { fixture.session.connect() }
        compose.waitUntil(5_000) { fixture.session.hasActivePairedReadSession }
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

        if (action == "revoke") {
            revoked.set(true)
            compose.onNodeWithText("Refresh").performClick()
            compose.waitUntil(5_000) { fixture.session.status.value == Session.Status.Unauthorized }
        } else {
            delayed.set(true)
            compose.onNodeWithText("Refresh").performClick()
            compose.waitUntil(5_000) { requests.size >= 4 }
            if (action == "switch") {
                compose.runOnIdle { fixture.session.switchComputer(secondary.id) }
                compose.waitUntil(5_000) { fixture.session.connection.value?.id == secondary.id }
            } else {
                compose.runOnIdle { fixture.session.disconnect() }
                compose.waitUntil(5_000) { !fixture.session.hasActivePairedReadSession }
            }
            release.countDown()
        }
        compose.waitForIdle()
        if (action != "switch") compose.onNodeWithText("Apps could not be loaded").assertExists()
        assertEquals(0, compose.onAllNodesWithText("Fixture public site").fetchSemanticsNodes().size)
        assertEquals(0, compose.onAllNodesWithText("Open website").fetchSemanticsNodes().size)
    }
    private class ResumableOwner : LifecycleOwner {
        private val registry = LifecycleRegistry(this).apply { currentState = Lifecycle.State.RESUMED }
        override val lifecycle: Lifecycle get() = registry
    }
}
