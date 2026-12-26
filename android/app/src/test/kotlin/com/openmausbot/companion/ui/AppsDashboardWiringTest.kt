package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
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
import kotlin.test.assertTrue
import kotlin.test.assertFalse

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "en-w390dp-h800dp")
class AppsDashboardWiringTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val server = MockWebServer()
    private val requests = ConcurrentLinkedQueue<RecordedRequest>()
    private var scene: WiringScene? = null
    private val delayed = AtomicBoolean(false)
    private val revoked = AtomicBoolean(false)
    private val refreshed = AtomicBoolean(false)
    private val holdTimedOut = AtomicBoolean(false)
    private val release = CountDownLatch(1)

    @After fun cleanup() {
        release.countDown()
        compose.runOnIdle { scene?.session?.disconnect() }
        server.shutdown()
    }

    @Test fun settingsOpensTheRealReadOnlyDashboardAndHidesLateListAfterDisconnect() = exercise("disconnect")
    @Test fun aSwitchCannotRetainThePreviousDashboard() = exercise("switch")
    @Test fun aRevokedSessionCannotKeepTheDashboard() = exercise("revoke")
    @Test fun refreshUsesTheRealDashboardControlAndDisplaysNewMetadata() = exercise("refresh")

    private fun exercise(action: String) {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val version = if (refreshed.get()) "Refreshed" else "Fixture"
                val body = when (request.path) {
                    "/api/local-apps" -> """{"apps":[{"id":"la_saved","name":"$version saved app","bot":null,"manifest":{"description":"A report"}}]}"""
                    "/api/published-apps" -> """{"apps":[{"id":"page-abcdefghijklmnopqrst","title":"$version public site","bot":{"name":"Writer"},"url":"https://abcdefghijklmnopqrst.mausbot.page/","source":"page","access":"link"},{"id":"fixture-private","title":"$version owner site","bot":{"name":"Writer"},"url":"https://private.invalid/secret","source":"page","access":"owner"}]}"""
                    else -> return MockResponse().setResponseCode(404)
                }
                requests += request
                if (revoked.get()) return MockResponse().setResponseCode(401)
                if (delayed.get() && !release.await(15, TimeUnit.SECONDS)) {
                    holdTimedOut.set(true)
                    return MockResponse().setResponseCode(504)
                }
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
        // Initial navigation also launches a read from a composition effect.
        waitForUiAndNetwork {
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

        assertTrue(fixture.session.hasActivePairedReadSession)
        when (action) {
            "revoke" -> revoked.set(true)
            "refresh" -> refreshed.set(true)
            else -> delayed.set(true)
        }
        // Compose 1.9.4's raw waitUntil advances its test clock but does not drain
        // Robolectric's Android main message queue. Synchronize the actual UI action and
        // its recomposition/LaunchedEffect rather than waiting solely on network-thread state.
        compose.onNodeWithText("Refresh").assertIsDisplayed().assertIsEnabled().performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Fixture public site").assertDoesNotExist()
        compose.onNodeWithText("Fixture saved app").assertDoesNotExist()
        if (action == "refresh") {
            waitForUiAndNetwork { compose.onAllNodesWithText("Refreshed public site").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithText("Refreshed saved app").assertExists()
            compose.onNodeWithText("Refreshed owner site").assertExists()
            assertEquals(1, compose.onAllNodesWithText("Open website").fetchSemanticsNodes().size)
            assertEquals(0, compose.onAllNodesWithText("https://private.invalid/secret").fetchSemanticsNodes().size)
            assertRefreshGets()
            assertTrue(fixture.session.hasActivePairedReadSession)
            return
        }
        if (action == "revoke") {
            waitForUiAndNetwork { fixture.session.status.value == Session.Status.Unauthorized }
            assertTrue(requests.size >= 3, "a refresh GET must actually receive the fixture's 401")
            assertFalse(fixture.session.hasActivePairedReadSession)
        } else {
            waitForUiAndNetwork { requests.size >= 4 }
            assertRefreshGets()
            compose.onNodeWithText("Open website").assertDoesNotExist()
            assertEquals(1L, release.count, "both refreshed reads are still held by the fixture")
            if (action == "switch") {
                compose.runOnIdle { fixture.session.switchComputer(secondary.id) }
                waitForUiAndNetwork { fixture.session.connection.value?.id == secondary.id }
            } else {
                compose.runOnIdle { fixture.session.disconnect() }
                waitForUiAndNetwork { !fixture.session.hasActivePairedReadSession }
            }
            release.countDown()
        }
        waitForUiAndNetwork { fixture.httpIdle }
        compose.waitForIdle()
        if (action != "switch") compose.onNodeWithText("Apps could not be loaded").assertExists()
        assertEquals(0, compose.onAllNodesWithText("Fixture public site").fetchSemanticsNodes().size)
        assertEquals(0, compose.onAllNodesWithText("Open website").fetchSemanticsNodes().size)
        assertFalse(holdTimedOut.get(), "the fixture must not auto-expire a delayed response")
        assertTrue(requests.all { it.method == "GET" })
    }

    private fun waitForUiAndNetwork(condition: () -> Boolean) {
        compose.waitUntil(5_000) {
            compose.waitForIdle()
            condition()
        }
    }

    private fun assertRefreshGets() {
        assertEquals(4, requests.size)
        assertEquals(listOf("/api/local-apps", "/api/published-apps"), requests.drop(2).map { checkNotNull(it.path) }.sorted())
        assertTrue(requests.all { it.method == "GET" })
    }
    private class ResumableOwner : LifecycleOwner {
        private val registry = LifecycleRegistry(this).apply { currentState = Lifecycle.State.RESUMED }
        override val lifecycle: Lifecycle get() = registry
    }
}
