package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.Fleet
import com.openmausbot.companion.core.Frame
import com.openmausbot.companion.core.ModelSelection
import com.openmausbot.companion.core.StreamFrame
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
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
@Config(sdk=[34], qualifiers="en-w390dp-h800dp")
class WorkspaceInventoryWiringTest {
    @get:Rule val compose=createAndroidComposeRule<ComponentActivity>()
    private val server=MockWebServer(); private val requests=ConcurrentLinkedQueue<RecordedRequest>()
    private val delayed=AtomicBoolean(false); private val release=CountDownLatch(1); private var scene:WiringScene?=null
    private val holdExpired = AtomicBoolean(false)

    // Robolectric's main queue must be serviced while the work moves between Compose and HTTP.
    private fun waitForUiAndNetwork(condition: () -> Boolean) {
        compose.waitUntil(5_000) {
            compose.waitForIdle()
            condition()
        }
    }

    @After fun cleanup() { release.countDown(); compose.runOnIdle { scene?.session?.disconnect() }; server.shutdown() }
    @Test fun pairedSettingsShowsOnlyNamesAndDiscardsLateResult()=exercise(false)
    @Test fun replacingSamePairingNeverReloadsPreviousSelection()=exercise(true)
    private fun exercise(repair:Boolean) {
        server.dispatcher=object:Dispatcher(){override fun dispatch(request:RecordedRequest):MockResponse {
            if(request.path=="/api/health") return MockResponse().setBody("""{"app":"openmausbot"}""")
            if(request.path=="/api/pair") return MockResponse().setBody("""{"token":"replacement-token","device":{"id":"replacement-device","name":"Pixel","createdAt":1,"lastSeenAt":1},"serverName":"Fixture"}""")
            if(request.path!="/api/bots/fixture-bot/library/inventory") return MockResponse().setResponseCode(404)
            requests+=request; if (delayed.get() && !release.await(15, TimeUnit.SECONDS)) holdExpired.set(true)
            return MockResponse().setBody("""{"files":[{"name":"Fixture report.pdf","sharedAt":1,"path":"/private/report.pdf"},{"name":"https://private.invalid/secret","sharedAt":2}],"limited":true}""")
        }};server.start()
        val bot=Bot(id="fixture-bot",threadId="fixture-thread",name="Fixture writer",title="Writer",description="Synthetic",notifications=false,color="#abcdef",unread=false,modelSelection=ModelSelection("local","test"),createdAt=1.0)
        val saved=Connection(id="inventory-fixture",name="Fixture",host="127.0.0.1",port=server.port,companionDeviceId="fixture-device").forNewPairing()
        val fixture=WiringScene(connection=saved,fleet=Fleet(listOf(bot,bot.copy(id="hidden-bot",name="Hidden bot",hidden=true)),emptyList())) { flow { emit(StreamFrame(Frame.Hello(cursor="fixture:1",resumed=false),seq=1));awaitCancellation() } }
        scene=fixture; val owner=ResumableOwner()
        compose.setContent { CompositionLocalProvider(LocalCompanion provides fixture.environment,LocalLifecycleOwner provides owner) { CompanionTheme(darkTheme=false){ SettingsScreen(onBack={},onOpenRoutines={}) } } }
        waitForUiAndNetwork {fixture.session.connection.value!=null}; assertEquals(0,fixture.streamStarts.get(),"Settings does not dial")
        compose.runOnIdle{fixture.session.connect()};waitForUiAndNetwork { fixture.session.hasActivePairedReadSession }
        compose.onNodeWithText("Workspace files").performScrollTo().performClick()
        assertEquals(0,compose.onAllNodesWithText("Hidden bot").fetchSemanticsNodes().size);assertEquals(0,compose.onAllNodesWithText("Team files").fetchSemanticsNodes().size)
        compose.onNodeWithText("Fixture writer").performClick();waitForUiAndNetwork {compose.onAllNodesWithText("Fixture report.pdf").fetchSemanticsNodes().isNotEmpty()}
        compose.onNodeWithText("Shared file").assertExists();compose.onNodeWithText("Some entries are not shown.").assertExists()
        assertEquals(0,compose.onAllNodesWithText("https://private.invalid/secret").fetchSemanticsNodes().size);assertEquals(0,compose.onAllNodesWithText("/private/report.pdf").fetchSemanticsNodes().size);assertEquals(1,requests.size)
        if(repair){val old=fixture.session.clientEpoch.value;compose.runOnIdle{CoroutineScope(Dispatchers.Main.immediate).launch{fixture.session.pair(saved,"123456")}}
            waitForUiAndNetwork {fixture.session.clientEpoch.value!=old&&fixture.session.hasActivePairedReadSession&&fixture.session.connection.value?.companionDeviceId=="replacement-device"}
            assertEquals(saved.id,fixture.session.connection.value?.id);waitForUiAndNetwork {compose.onAllNodesWithText("Fixture writer").fetchSemanticsNodes().isNotEmpty()};compose.onNodeWithText("Shared files from bots").assertExists()
            assertEquals(0,compose.onAllNodesWithText("Fixture report.pdf").fetchSemanticsNodes().size);assertEquals(1,requests.size);compose.onNodeWithText("Fixture writer").performClick();waitForUiAndNetwork {requests.size==2};assertEquals("Bearer replacement-token",requests.last().getHeader("Authorization"));return}
        delayed.set(true)
        compose.onNodeWithText("Refresh").assertIsDisplayed().assertIsEnabled().performClick()
        waitForUiAndNetwork { requests.size >= 2 }
        assertEquals(2, requests.size)
        assertEquals(1L, release.count)
        compose.runOnIdle { fixture.session.disconnect() }
        waitForUiAndNetwork { !fixture.session.hasActivePairedReadSession }
        assertEquals(false, holdExpired.get())
        release.countDown()
        waitForUiAndNetwork { fixture.httpIdle }
        compose.waitForIdle()
        compose.onNodeWithText("Files could not be loaded").assertExists()
        assertEquals(0, compose.onAllNodesWithText("Fixture report.pdf").fetchSemanticsNodes().size)
        requests.forEach { assertEquals("GET", it.method) }
        assertEquals(2, requests.size)
        assertEquals(false, holdExpired.get())
    }
    private class ResumableOwner:LifecycleOwner{private val registry=LifecycleRegistry(this).apply{currentState=Lifecycle.State.RESUMED};override val lifecycle:Lifecycle get()=registry}
}
