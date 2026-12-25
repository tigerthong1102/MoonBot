package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.openmausbot.companion.core.CompanionJson
import com.openmausbot.companion.core.PublishedPagePreview
import kotlin.test.assertEquals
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
        val opener = object : UriHandler {
            override fun openUri(uri: String) { opened.add(uri) }
        }
        compose.setContent {
            CompositionLocalProvider(LocalUriHandler provides opener) {
                PublishedPageReceiptView(scene.value.first, allowsLinks = scene.value.second)
            }
        }
        compose.onNodeWithText("Bản thử").assertIsDisplayed()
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
}
