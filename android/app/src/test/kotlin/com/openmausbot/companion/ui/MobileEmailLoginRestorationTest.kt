package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.openmausbot.companion.core.Connection
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import kotlin.test.assertEquals

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-mdpi")
class MobileEmailLoginRestorationTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val scene = WiringScene(connection = null, token = null)

    @After fun stop() = scene.session.disconnect()

    @Test fun restoresEmailAndSentStepWithoutRestoringCodeOrConsent() {
        val restoration = StateRestorationTester(compose)
        var requests = 0
        val connection = requireNotNull(Connection.parse("https://example.com"))
        restoration.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) {
                    MobileChatEntry(connection, requestCode = { requests++; true })
                }
            }
        }
        compose.onNodeWithText("Chat without a computer").performClick()
        compose.onNodeWithText("Email").performTextInput("test@example.com")
        compose.onNodeWithText("Send email code").performClick()
        compose.onNodeWithText("Email code").performTextInput("123456")
        compose.onNodeWithText("Save chats to my account").performClick()
        compose.onNodeWithText("Send desktop tasks to my receiving computer").performClick()
        compose.onNodeWithText("Sign in").assertIsEnabled()

        restoration.emulateSavedInstanceStateRestore()

        compose.onNodeWithText("test@example.com").assertExists()
        compose.onNodeWithText("Email code").assertExists()
        compose.onNodeWithText("123456").assertDoesNotExist()
        compose.onNodeWithText("Save chats to my account").assertIsOff()
        compose.onNodeWithText("Send desktop tasks to my receiving computer").assertIsOff()
        compose.onNodeWithText("Sign in").assertIsNotEnabled()
        assertEquals(1, requests)
    }
}
