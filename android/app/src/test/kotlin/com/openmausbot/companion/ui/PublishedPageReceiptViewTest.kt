package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.openmausbot.companion.core.APIError
import com.openmausbot.companion.core.Chat
import com.openmausbot.companion.core.CompanionJson
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.Fleet
import com.openmausbot.companion.core.Frame
import com.openmausbot.companion.core.Message
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.StreamFrame
import com.openmausbot.companion.core.livePublishedPageUrl
import com.openmausbot.companion.core.PublishedPagePreview
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.flow.flow
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "en-w411dp-h891dp-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class PublishedPageReceiptViewTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun actualCardUsesExplicitPublicActionsAndNeverOffersPrivateOrStandaloneLinks() {
        val id = "abcdefghijklmnopqrstuvwx12"
        val url = "https://$id.mausbot.page/"
        fun receipt(visibility: String = "public", state: String = "live", uncertain: Boolean = false) =
            CompanionJson.decodeFromString<PublishedPagePreview>(
                """{"state":"$state","title":"Bản thử","visibility":"$visibility","uncertain":$uncertain,"pageId":"$id","url":"$url"}""",
            )
        val scene = mutableStateOf(receipt() to true)
        val opened = mutableListOf<String>()
        var actionAllowed = false
        val opener = object : UriHandler {
            override fun openUri(uri: String) { opened.add(uri) }
        }
        compose.setContent {
            CompositionLocalProvider(LocalUriHandler provides opener) {
                val visible = scene.value.first.publicUrl.takeIf { scene.value.second }
                PublishedPageReceiptView(scene.value.first, visible) { visible.takeIf { actionAllowed } }
            }
        }
        compose.onNodeWithText("Bản thử").assertIsDisplayed()
        // Rendered while allowed; take permission away before dispatch and do not recompose the view.
        compose.onNodeWithTag("publishedPage.open").performClick()
        compose.onNodeWithTag("publishedPage.copy").performClick()
        compose.onNodeWithText("Copied").assertDoesNotExist()
        assertEquals(emptyList(), opened)
        compose.runOnIdle { actionAllowed = true }
        compose.onNodeWithTag("publishedPage.copy").assertIsDisplayed().performClick()
        compose.onNodeWithText("Copied").assertIsDisplayed()
        assertEquals(emptyList(), opened)
        compose.onNodeWithTag("publishedPage.open").assertIsDisplayed().performClick()
        assertEquals(listOf(url), opened)
        for (next in listOf(receipt("owner") to true, receipt(uncertain = true) to true, receipt(state = "unpublished") to true, receipt() to false)) {
            compose.runOnIdle { scene.value = next }
            compose.onNodeWithTag("publishedPage.copy").assertDoesNotExist()
            compose.onNodeWithTag("publishedPage.open").assertDoesNotExist()
            compose.onNodeWithText(url).assertDoesNotExist()
        }
        assertEquals(listOf(url), opened)
    }

    @Test fun realRowLosesActionsAfterPairedStreamIsRevokedEvenWithARecordedConnection() {
        val origin = Connection(id = "receipt-session", name = "Receipt fixture", host = "127.0.0.1", port = 1)
        val url = "https://abcdefghijklmnopqrstuvwx12.mausbot.page/"
        val item = CompanionJson.decodeFromString<Message>(
            """{"id":"receipt","at":1,"role":"bot","kind":"text","text":"raw-fallback","publishedPage":{"state":"live","title":"Visible title","pageId":"abcdefghijklmnopqrstuvwx12","url":"$url"}}""",
        )
        val bot = bot().copy(messages = listOf(item))
        val revoked = CompletableDeferred<Unit>()
        val scene = WiringScene(connection = origin, fleet = Fleet(listOf(bot), emptyList())) {
            flow {
                emit(StreamFrame(Frame.Hello(cursor = "fixture:1", resumed = false), seq = 1))
                revoked.await()
                throw APIError.Status(401)
            }
        }
        try {
            compose.setContent {
                CompositionLocalProvider(LocalCompanion provides scene.environment) {
                    CompanionTheme(darkTheme = false) {
                        val state by scene.session.state.collectAsState()
                        state.messages[bot.threadId]?.firstOrNull()?.let { current ->
                            MessageRow(chat = Chat.BotChat(bot), message = current)
                        }
                    }
                }
            }
            compose.runOnIdle { scene.session.connect() }
            compose.waitUntil(5_000) { scene.session.pairedReadStreamLive.value && scene.session.status.value == Session.Status.Live && scene.session.state.value.messages[bot.threadId]?.isNotEmpty() == true }
            compose.onNodeWithTag("publishedPage.open").assertIsDisplayed()
            val epoch = scene.session.clientEpoch.value
            val receipt = checkNotNull(item.publishedPage)
            val streamEpoch = scene.session.pairedReadStreamEpoch.value
            assertNull(scene.session.livePublishedPageUrl(receipt, bot.threadId, item.id, origin.id, epoch, streamEpoch - 1))
            assertEquals(url, scene.session.livePublishedPageUrl(receipt, bot.threadId, item.id, origin.id, epoch, streamEpoch))
            compose.runOnIdle { revoked.complete(Unit) }
            compose.waitUntil(5_000) { scene.session.status.value == Session.Status.Unauthorized }
            assertNull(scene.session.livePublishedPageUrl(receipt, bot.threadId, item.id, origin.id, epoch, streamEpoch))
            compose.onNodeWithTag("publishedPage.open").assertDoesNotExist()
            compose.onNodeWithTag("publishedPage.copy").assertDoesNotExist()
        } finally {
            scene.session.disconnect()
        }
    }
}
