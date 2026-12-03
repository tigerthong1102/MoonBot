package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.MobileAuthError
import com.openmausbot.companion.core.MobileAuthFailure
import kotlinx.coroutines.CompletableDeferred
import java.io.IOException
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import kotlin.test.assertEquals

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class MobileEmailLoginRestorationTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val scene = WiringScene(connection = null, token = null)
    private val inlineDialog: LoginDialogHost = { _, body, confirm, dismiss ->
        Column { body(); confirm(); dismiss() }
    }

    @After fun stop() = scene.session.disconnect()

    @Test fun restoresEmailAndSentStepWithoutRestoringCodeOrConsent() {
        val restoration = StateRestorationTester(compose)
        var requests = 0
        val connection = requireNotNull(Connection.parse("https://example.com"))
        restoration.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) {
                    Box(Modifier.fillMaxSize()) { MobileChatEntry(connection, requestCode = { requests++; true }, dialog = inlineDialog) }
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

    @Test fun interruptedCodeRequestDoesNotAutomaticallySendAnother() {
        val restoration = StateRestorationTester(compose)
        var requests = 0
        val response = CompletableDeferred<Boolean>()
        val connection = requireNotNull(Connection.parse("https://example.com"))
        restoration.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) {
                    Box(Modifier.fillMaxSize()) { MobileChatEntry(connection, requestCode = { requests++; response.await() }, dialog = inlineDialog) }
                }
            }
        }
        compose.onNodeWithText("Chat without a computer").performClick()
        compose.onNodeWithText("Email").performTextInput("test@example.com")
        compose.onNodeWithText("Send email code").performClick()
        compose.waitUntil(5_000) { requests == 1 }

        restoration.emulateSavedInstanceStateRestore()

        compose.onNodeWithText("test@example.com").assertExists()
        compose.onNodeWithText("Email code").assertExists().assertIsEnabled()
        compose.onNodeWithText("Send desktop tasks to my receiving computer").assertDoesNotExist()
        compose.onNodeWithText("Save chats to my account").assertIsOff()
        compose.onNodeWithText("Sign in").assertIsNotEnabled()
        assertEquals(1, requests)
    }

    @Test fun invalidEmailCanBeEditedWithoutContactingGateway() {
        var requests = 0
        val connection = requireNotNull(Connection.parse("https://example.com"))
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) {
                    Box(Modifier.fillMaxSize()) { MobileChatEntry(connection, requestCode = {
                        requests++
                        false
                    }, dialog = inlineDialog) }
                }
            }
        }
        compose.onNodeWithText("Chat without a computer").performClick()
        compose.onNodeWithText("Email").performTextInput("bad")
        compose.onNodeWithText("Send email code").performClick()
        compose.onNodeWithText("Enter a valid email address.").assertExists()
        assertEquals(0, requests)
        compose.onNodeWithText("Email").assertIsEnabled().performTextReplacement("second@example.com")
        compose.onNodeWithText("Send email code").performClick()
        compose.onNodeWithText("Email code").assertExists()
        assertEquals(1, requests)
    }

    @Test
    @Config(qualifiers = "vi-rVN-w411dp-h891dp-mdpi")
    fun rateLimitedCodeRequestAllowsEditingAndExplicitRetryInVietnamese() {
        val requestedEmails = mutableListOf<String>()
        val connection = requireNotNull(Connection.parse("https://example.com"))
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) {
                    Box(Modifier.fillMaxSize()) {
                        MobileChatEntry(connection, requestCode = {
                            requestedEmails.add(it)
                            if (requestedEmails.size == 1) throw MobileAuthError(429, MobileAuthFailure.RATE_LIMITED)
                            false
                        }, dialog = inlineDialog)
                    }
                }
            }
        }
        compose.onNodeWithText("Chat không cần máy tính").performClick()
        compose.onNodeWithText("Email").performTextInput("user@example.invalid")
        compose.onNodeWithText("Gửi mã qua email").performClick()
        compose.onNodeWithText("Bạn đã thử đăng nhập quá nhiều lần. Vui lòng đợi rồi thử lại.").assertExists()
        compose.onNodeWithText("Mã xác minh qua email").assertDoesNotExist()
        compose.onNodeWithText("Email").assertIsEnabled().performTextReplacement("second@example.invalid")
        assertEquals(listOf("user@example.invalid"), requestedEmails)
        compose.onNodeWithText("Gửi mã qua email").performClick()
        compose.onNodeWithText("Mã xác minh qua email").assertExists()
        assertEquals(listOf("user@example.invalid", "second@example.invalid"), requestedEmails)
    }

    @Test fun uncertainRequestRequiresAnExplicitRetry() {
        var requests = 0
        val connection = requireNotNull(Connection.parse("https://example.com"))
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) {
                    Box(Modifier.fillMaxSize()) {
                        MobileChatEntry(connection, requestCode = {
                            requests++
                            if (requests == 1) throw IOException("connection lost")
                            false
                        }, dialog = inlineDialog)
                    }
                }
            }
        }
        compose.onNodeWithText("Chat without a computer").performClick()
        compose.onNodeWithText("Email").performTextInput("test@example.com")
        compose.onNodeWithText("Send email code").performClick()
        compose.onNodeWithText("We could not confirm that the code was sent. Check your email, or request another code.").assertExists()
        compose.onNodeWithText("Email code").assertExists()
        assertEquals(1, requests)
        compose.onNodeWithText("Change email or resend").performClick()
        assertEquals(1, requests)
        compose.onNodeWithText("Send email code").performClick()
        compose.onNodeWithText("Email code").assertExists()
        assertEquals(2, requests)
    }
}
