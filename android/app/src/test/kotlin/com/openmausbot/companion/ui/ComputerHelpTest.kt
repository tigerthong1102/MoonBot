package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.openmausbot.companion.core.Message
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "en-w320dp-h540dp")
class ComputerHelpTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun onlyAccountNoticesOfferTheFixedLink() {
        val notice = "This task needs a computer."
        val msg = Message("abc-answer", Message.Role.BOT, Message.Kind.TEXT, 0.0, notice, parentId = "abc")
        assertTrue(msg.needsComputerHelp(notice))
        assertTrue(msg.copy(text = "Other locale", computerNeeded = true).needsComputerHelp(notice))
        assertFalse(msg.copy(computerNeeded = false).needsComputerHelp(notice))
        assertFalse(msg.copy(role = Message.Role.USER, computerNeeded = true).needsComputerHelp(notice))
        assertFalse(msg.copy(text = "How to use a computer").needsComputerHelp(notice))
        var opened: String? = null
        val handler = object : UriHandler {
            override fun openUri(uri: String) { opened = uri }
        }
        compose.setContent {
            CompositionLocalProvider(LocalUriHandler provides handler) {
                Column { ComputerHelp(msg.id) }
            }
        }
        compose.onNodeWithText("Copy link").assertIsDisplayed().performClick()
        compose.onNodeWithText("Copied").assertIsDisplayed()
        assertEquals(null, opened)
        compose.onNodeWithText("startupbot.ai/en/download/").assertIsDisplayed().performClick()
        assertEquals("https://startupbot.ai/en/download/", opened)
    }
}
