package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.performClick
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
@Config(sdk=[34],qualifiers="en-w390dp-h800dp")
class BotMemoryUsageWiringTest {
    @get:Rule val compose=createAndroidComposeRule<ComponentActivity>()
    private val server=MockWebServer();private val reads=ConcurrentLinkedQueue<RecordedRequest>();private val release=CountDownLatch(1);private val delayed=AtomicBoolean(false);private var scene:WiringScene?=null
    private val holdExpired = AtomicBoolean(false)

    // Robolectric's main queue must be serviced while the work moves between Compose and HTTP.
    private fun waitForUiAndNetwork(condition: () -> Boolean) {
        compose.waitUntil(5_000) {
            compose.waitForIdle()
            condition()
        }
    }

    @After fun cleanup(){release.countDown();compose.runOnIdle{scene?.session?.disconnect()};server.shutdown()}
    @Test fun realOverviewRequiresTapAndDiscardsLateCounters(){
        val bot=Bot(id="fixture-bot",threadId="fixture-thread",name="Memory fixture",title="Writer",description="Synthetic",notifications=false,color="#abcdef",unread=false,modelSelection=ModelSelection("local","test"),createdAt=1.0)
        server.dispatcher=object:Dispatcher(){override fun dispatch(request:RecordedRequest):MockResponse{val body=when(request.path){"/api/bots/fixture-bot/overview"->"""{"who":{"name":"Memory fixture","title":"Writer","blurb":"","soulLead":""},"does":[],"reaches":[],"wont":[],"recent":[]}""";"/api/bots/fixture-bot/memory/capacity-summary"->{reads+=request;if (delayed.get() && !release.await(15, TimeUnit.SECONDS)) holdExpired.set(true);"""{"index":{"lines":201,"bytes":30000,"maxLines":200,"maxBytes":24000,"loadedLines":190,"loadedBytes":22000,"truncated":true,"hash":"hidden-hash"},"text":"Private synthetic memory","workspacePath":"/private/location"}"""};else->return MockResponse().setResponseCode(404)};return MockResponse().setHeader("Content-Type","application/json").setBody(body)}};server.start()
        val fixture=WiringScene(connection=Connection(name="Fixture",host="127.0.0.1",port=server.port,companionDeviceId="fixture-device").forNewPairing(),fleet=Fleet(listOf(bot),emptyList())){flow{emit(StreamFrame(Frame.Hello(cursor="fixture:1",resumed=false),seq=1));awaitCancellation()}};scene=fixture;val owner=ResumableOwner()
        compose.setContent{CompositionLocalProvider(LocalCompanion provides fixture.environment,LocalLifecycleOwner provides owner){CompanionTheme(darkTheme=false){BotOverviewScreen(bot.id,onBack={})}}}
        waitForUiAndNetwork {fixture.session.connection.value!=null};compose.runOnIdle{fixture.session.connect()};waitForUiAndNetwork {fixture.session.hasActivePairedReadSession};assertEquals(0,reads.size)
        compose.onNodeWithText("Show memory usage").performClick();waitForUiAndNetwork {compose.onAllNodesWithText("Some memory is not loaded each turn.").fetchSemanticsNodes().isNotEmpty()};compose.onNodeWithText("Stored lines").assertExists();compose.onNodeWithText("201").assertExists();assertEquals(0,compose.onAllNodesWithText("Private synthetic memory").fetchSemanticsNodes().size);assertEquals(0,compose.onAllNodesWithText("/private/location").fetchSemanticsNodes().size)
        assertEquals(1, reads.size)
        delayed.set(true)
        compose.onNodeWithText("Refresh").assertIsDisplayed().assertIsEnabled().performClick()
        waitForUiAndNetwork { reads.size == 2 }
        assertEquals(1L, release.count)
        compose.runOnIdle { fixture.session.disconnect() }
        waitForUiAndNetwork { !fixture.session.hasActivePairedReadSession }
        assertEquals(false, holdExpired.get())
        release.countDown()
        waitForUiAndNetwork { fixture.httpIdle }
        compose.waitForIdle()
        assertEquals(0, compose.onAllNodesWithText("201").fetchSemanticsNodes().size)
        reads.forEach { assertEquals("GET", it.method) }
        assertEquals(2, reads.size)
        assertEquals(false, holdExpired.get())
    }
    private class ResumableOwner:LifecycleOwner{private val registry=LifecycleRegistry(this).apply{currentState=Lifecycle.State.RESUMED};override val lifecycle:Lifecycle get()=registry}
}
