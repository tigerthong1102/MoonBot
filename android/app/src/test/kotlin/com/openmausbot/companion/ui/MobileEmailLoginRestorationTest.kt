package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusManager
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.ViewModelStoreOwner
import androidx.lifecycle.viewmodel.compose.LocalViewModelStoreOwner
import com.openmausbot.companion.R
import com.openmausbot.companion.core.CompanionClient
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.MobileAuthError
import com.openmausbot.companion.core.MobileAuthFailure
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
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

    private fun requestPrivateCode() {
        compose.onNodeWithText("Password").assertIsEnabled()
        compose.onNodeWithText("Email code").assertDoesNotExist()
        compose.onNodeWithText("Send email code").assertIsEnabled().performClick()
    }

    private val grant = CompanionClient.MobileDevice("https://accounts.example.test", "012345ABCD", "a".repeat(64), true)

    @Test fun onlyAnAbsentIssuerRouteSelectsLegacyEmailCodes() {
        val request = MobileCodeRequestModel()
        var approvals = 0
        for (status in listOf(401, 404, 429, 503, 200)) {
            val attempt = status.toString()
            compose.runOnIdle {
                request.startEmail(attempt, "test@example.invalid", {
                    if (status == 200) error("Invalid issuer metadata")
                    throw MobileAuthError(status, MobileAuthFailure.UNAVAILABLE)
                }) { approvals++; grant }
            }
            compose.runOnIdle {
                val result = request.state(attempt)
                assertEquals(status == 401 || status == 404, result == MobileCodeRequestState.Legacy)
                assertEquals(false, result == MobileCodeRequestState.Pending)
            }
        }
        assertEquals(0, approvals)
    }

    @Test fun browserRequirementReplacesCodeEntryWithoutRepeatingEitherRequest() {
        val restoration = StateRestorationTester(compose)
        val approval = CompletableDeferred<CompanionClient.MobileDevice>()
        var requests = 0
        var approvals = 0
        val connection = requireNotNull(Connection.parse("https://example.com"))
        restoration.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) {
                    MobileChatEntry(connection, requestCode = {
                        requests++
                        throw MobileAuthError(403, MobileAuthFailure.BROWSER_REQUIRED)
                    }, requestDevice = { approvals++; approval.await() }, dialog = inlineDialog)
                }
            }
        }
        compose.onNodeWithText("Sign up or sign in").performClick()
        compose.onNodeWithText("Email").performTextInput("test@example.com")
        requestPrivateCode()
        compose.onNodeWithText("Sending…").assertIsNotEnabled()
        compose.onNodeWithText("Email code").assertIsEnabled()
        compose.onNodeWithText("Sign in").assertDoesNotExist()
        compose.onNodeWithText(grant.code).assertDoesNotExist()
        restoration.emulateSavedInstanceStateRestore()
        compose.onNodeWithText("Open in browser").assertDoesNotExist()
        compose.onNodeWithText("Sending…").assertIsNotEnabled()
        compose.onNodeWithText("Send email code").assertDoesNotExist()
        approval.complete(grant)
        compose.onNodeWithText("Send email code").assertIsEnabled()
        compose.onNodeWithText("Email code").assertDoesNotExist()
        compose.onNodeWithText("Change email").performClick()
        compose.onNodeWithText("I already have a code").assertDoesNotExist()
        assertEquals(1, requests)
        assertEquals(1, approvals)
    }

    @Test fun publicSignupUsesOnlyTheProtectedFlowAndNeverRestoresPasswords() {
        val restoration = StateRestorationTester(compose)
        val request = MobileCodeRequestModel()
        val connection = requireNotNull(Connection.parse("https://example.com"))
        var starts = 0
        restoration.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) {
                    MobileEmailLogin(connection, { error("Private email path unexpectedly used") },
                        { starts++; grant }, request, "public", inlineDialog, issuer = MobileLoginIssuer(check = {})) {}
                }
            }
        }
        compose.onNodeWithText("Email").performTextInput("signup@example.com")
        compose.onNodeWithText("Sign in").assertIsNotEnabled()
        compose.onNodeWithText("Password").performTextInput("temporary fixture password")
        assertEquals(0, starts)
        compose.onNodeWithText("Sign in").assertIsEnabled().performClick()
        compose.onNodeWithText("Sign in").assertIsNotEnabled()
        restoration.emulateSavedInstanceStateRestore()
        compose.onNodeWithText("Password").assertTextEquals("Password", "")
        compose.onNodeWithText("Sign in").assertIsNotEnabled()
        compose.onNodeWithText("Sign in without AI").assertDoesNotExist()
        compose.runOnIdle { assertEquals(grant, (request.state("public") as MobileCodeRequestState.Approval).device) }
        compose.onNodeWithText("Change email").performClick()
        compose.runOnIdle { assertEquals(MobileCodeRequestState.Idle, request.state("public")) }
        assertEquals(1, starts)
    }

    @Test fun rotationRetainsOnlyTheInMemoryApprovalAndResetDropsIt() {
        val restoration = StateRestorationTester(compose)
        val approval = CompletableDeferred<CompanionClient.MobileDevice>()
        var starts = 0
        val connection = requireNotNull(Connection.parse("https://example.com"))
        restoration.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) {
                    Box(Modifier.fillMaxSize()) {
                        MobileChatEntry(connection, requestDevice = { starts++; approval.await() }, dialog = inlineDialog)
                    }
                }
            }
        }
        compose.onNodeWithText("Sign up or sign in").performClick()
        compose.onNodeWithText("Email").performTextInput("test@example.com")
        compose.onNodeWithText("Password").performTextInput("temporary fixture password")
        compose.onNodeWithText("Sign in").assertIsEnabled().performClick()
        compose.onNodeWithText("Password").assertIsNotEnabled()
        compose.onNodeWithText(grant.code).assertDoesNotExist()
        compose.onNodeWithText("Chats are automatically saved to your account. This is required.").assertDoesNotExist()
        restoration.emulateSavedInstanceStateRestore()
        approval.complete(grant)
        compose.onNodeWithText("Password").assertIsEnabled().assertTextEquals("Password", "")
        compose.onNodeWithText("Sign in").assertIsNotEnabled()
        compose.onNodeWithText(grant.code).assertDoesNotExist()
        compose.onNodeWithText("Chats are automatically saved to your account. This is required.").assertDoesNotExist()
        compose.onNodeWithText("Change email").performClick()
        restoration.emulateSavedInstanceStateRestore()
        compose.onNodeWithText("Password").assertIsEnabled().assertTextEquals("Password", "")
        compose.onNodeWithText("Change email").assertDoesNotExist()
        compose.onNodeWithText(grant.code).assertDoesNotExist()
        compose.onNodeWithText("Send email code").assertIsEnabled()
        assertEquals(1, starts)
    }

    @Test fun deviceFailureResetsOnlyTerminalAttempts() {
        val model = MobileCodeRequestModel()
        compose.runOnIdle {
            model.startDevice("one", "a@example.test") { grant }
            model.startDevice("two", "a@example.test") { grant }
        }
        compose.runOnIdle {
            assertEquals(R.string.mobile_auth_unavailable, model.deviceFailure("one", IOException()))
            assertEquals(R.string.mobile_auth_rate_limited, model.deviceFailure("one", MobileAuthError(429, MobileAuthFailure.RATE_LIMITED)))
            assertEquals(grant, (model.state("one") as MobileCodeRequestState.Approval).device)
            assertEquals(R.string.mobile_device_expired, model.deviceFailure("one", MobileAuthError(401, MobileAuthFailure.UNVERIFIED_CODE)))
            assertEquals(MobileCodeRequestState.Idle, model.state("one"))
            assertEquals(grant, (model.state("two") as MobileCodeRequestState.Approval).device)
            model.reset("two")
            assertEquals(MobileCodeRequestState.Idle, model.state("two"))
        }
    }

    @Test fun restoresEmailAndSentStepWithoutRestoringCodeOrShowingPreferences() {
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
        compose.onNodeWithText("Sign up or sign in").performClick()
        compose.onNodeWithText(compose.activity.getString(R.string.startupbot_account_terms)).assertHasClickAction()
        compose.onNodeWithText("Email").performTextInput("test@example.com")
        requestPrivateCode()
        compose.onNodeWithText(compose.activity.getString(R.string.startupbot_chat_disclosure)).assertDoesNotExist()
        compose.onNodeWithText(compose.activity.getString(R.string.startupbot_account_terms)).assertHasClickAction()
        compose.onNodeWithText("Allow AI and sign in").assertDoesNotExist()
        compose.onNodeWithText("Email code").performTextInput("1234567")
        compose.onNodeWithText("Sign in").assertIsNotEnabled()
        compose.onNodeWithText("Email code").performTextInput("8")
        compose.onNodeWithText("Sign in").assertIsEnabled()
        compose.onNodeWithText("Email code").performTextClearance()
        compose.onNodeWithText("Sign in").assertIsNotEnabled()
        compose.onNodeWithText("Email code").performTextInput("1234567a")
        compose.onNodeWithText("Sign in").assertIsNotEnabled()
        compose.onNodeWithText("Email code").performTextClearance()
        compose.onNodeWithText("Email code").performTextInput("٠١٢٣٤٥٦٧")
        compose.onNodeWithText("Sign in").assertIsEnabled()
        compose.onNodeWithText("Sign in without AI").assertDoesNotExist()
        compose.onNodeWithText("Chats are automatically saved to your account. This is required.").assertDoesNotExist()
        compose.onNodeWithText("Send desktop tasks as drafts to my receiving computer").assertDoesNotExist()
        compose.onNodeWithText("Sign in").assertIsEnabled()
        compose.onNodeWithText("Sign in without AI").assertDoesNotExist()

        restoration.emulateSavedInstanceStateRestore()

        compose.onNodeWithText("test@example.com").assertExists()
        compose.onNodeWithText("Email code").assertExists()
        compose.onNodeWithText("01234567").assertDoesNotExist()
        compose.onNodeWithText("Chats are automatically saved to your account. This is required.").assertDoesNotExist()
        compose.onNodeWithText("Send desktop tasks as drafts to my receiving computer").assertDoesNotExist()
        compose.onNodeWithText("Sign in").assertIsNotEnabled()
        compose.onNodeWithText("Sign in without AI").assertDoesNotExist()
        assertEquals(1, requests)

    }

    @Test fun interruptedCodeRequestDoesNotAutomaticallySendAnother() {
        val restoration = StateRestorationTester(compose)
        lateinit var focus: FocusManager
        var requests = 0
        val response = CompletableDeferred<Boolean>()
        val connection = requireNotNull(Connection.parse("https://example.com"))
        restoration.setContent {
            focus = LocalFocusManager.current
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) {
                    Box(Modifier.fillMaxSize()) { MobileChatEntry(connection, requestCode = { requests++; response.await() }, dialog = inlineDialog) }
                }
            }
        }
        compose.onNodeWithText("Sign up or sign in").performClick()
        compose.onNodeWithText("Email").performTextInput("test@example.com")
        requestPrivateCode()
        compose.waitUntil(5_000) { requests == 1 }
        compose.onNodeWithText("Email code").assertIsEnabled().assertIsFocused()
        compose.runOnIdle { focus.clearFocus(force = true) }
        compose.onNodeWithText("Email code").assertIsNotFocused()

        restoration.emulateSavedInstanceStateRestore()

        compose.onNodeWithText("test@example.com").assertExists()
        compose.onNodeWithText("Email code").assertExists().assertIsEnabled().assertIsNotFocused()
        compose.onNodeWithText("Send desktop tasks as drafts to my receiving computer").assertDoesNotExist()
        compose.onNodeWithText("Chats are automatically saved to your account. This is required.").assertDoesNotExist()
        compose.onNodeWithText("Email code").performTextInput("01234567")
        compose.runOnIdle { focus.clearFocus(force = true) }
        compose.onNodeWithText("Sending…").assertIsNotEnabled()
        compose.onNodeWithText("Sign in").assertDoesNotExist()
        compose.onNodeWithText("Change email").assertIsNotEnabled()
        assertEquals(1, requests)

        response.complete(true)
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Sign in").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Sign in").assertIsEnabled()
        compose.onNodeWithText("Email code").assertIsEnabled().assertIsNotFocused()
        compose.onNodeWithText("Send desktop tasks as drafts to my receiving computer").assertDoesNotExist()
        assertEquals(1, requests)
    }

    @Test fun invalidEmailCanBeEditedWithoutContactingGateway() {
        var requests = 0
        var devices = 0
        val connection = requireNotNull(Connection.parse("https://example.com"))
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) {
                    Box(Modifier.fillMaxSize()) { MobileChatEntry(connection, requestCode = {
                        requests++
                        false
                    }, requestDevice = { devices++; grant }, dialog = inlineDialog) }
                }
            }
        }
        compose.onNodeWithText("Sign up or sign in").performClick()
        compose.onNodeWithText("Email").performTextInput("bad")
        compose.onNodeWithText("Password").performTextInput("fixture password")
        compose.onNodeWithText("Sign in").assertIsEnabled().performClick()
        compose.onNodeWithText("Enter a valid email address.").assertExists()
        compose.onNodeWithText("Send email code").assertIsEnabled().performClick()
        compose.onNodeWithText("Email code").assertDoesNotExist()
        compose.onNodeWithText("Enter a valid email address.").assertExists()
        assertEquals(0, requests)
        assertEquals(0, devices)
        compose.onNodeWithText("Email").assertIsEnabled().performTextReplacement("second@example.com")
        requestPrivateCode()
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
        compose.onNodeWithText("Đăng ký hoặc đăng nhập").performClick()
        compose.onNodeWithText("Email").performTextInput("user@example.invalid")
        compose.onNodeWithText("Mật khẩu").assertIsEnabled()
        compose.onNodeWithText("Đăng nhập").assertIsNotEnabled()
        compose.onNodeWithText("Gửi mã qua email").assertIsEnabled().performClick()
        compose.onNodeWithText("Bạn đã thử đăng nhập quá nhiều lần. Vui lòng đợi rồi thử lại.").assertExists()
        compose.onNodeWithText("Mã xác minh qua email").assertDoesNotExist()
        compose.onNodeWithText("Email").assertIsEnabled().performTextReplacement("second@example.invalid")
        assertEquals(listOf("user@example.invalid"), requestedEmails)
        compose.onNodeWithText("Gửi mã qua email").assertIsEnabled().performClick()
        compose.onNodeWithText("Mã xác minh qua email").assertExists()
        assertEquals(listOf("user@example.invalid", "second@example.invalid"), requestedEmails)
    }

    @Test fun recoveryAddressesSurviveParcelAndNormalizeEmailCase() {
        val stored = MobileCodeRecovery.remember(arrayListOf(), "User@Example.com", true)
        val bundle = android.os.Bundle().apply { putStringArrayList("recovery", stored) }
        val parcel = android.os.Parcel.obtain()
        try {
            bundle.writeToParcel(parcel, 0)
            parcel.setDataPosition(0)
            val restored = android.os.Bundle.CREATOR.createFromParcel(parcel).getStringArrayList("recovery")!!
            assertEquals(true, MobileCodeRecovery.handoff(restored, " user@example.COM "))
            assertEquals(null, MobileCodeRecovery.handoff(restored, "other@example.com"))
        } finally { parcel.recycle() }
    }

    @Test fun rateLimitedResendCanReturnToThePreviousCodeWithoutSendingAgain() {
        var requests = 0
        val connection = requireNotNull(Connection.parse("https://example.com"))
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) {
                    Box(Modifier.fillMaxSize()) {
                        MobileChatEntry(connection, requestCode = {
                            requests++
                            if (requests == 2) throw MobileAuthError(429, MobileAuthFailure.RATE_LIMITED)
                            true
                        }, dialog = inlineDialog)
                    }
                }
            }
        }
        compose.onNodeWithText("Sign up or sign in").performClick()
        compose.onNodeWithText("Email").performTextInput("user@example.invalid")
        requestPrivateCode()
        compose.onNodeWithText("Chats are automatically saved to your account. This is required.").assertDoesNotExist()
        compose.onNodeWithText("Send desktop tasks as drafts to my receiving computer").assertDoesNotExist()
        compose.onNodeWithText("Change email").performClick()
        requestPrivateCode()
        compose.onNodeWithText("Email").assertIsEnabled()
        compose.onNodeWithText("I already have a code").performClick()
        compose.onNodeWithText("Email code").assertExists()
        compose.onNodeWithText("Chats are automatically saved to your account. This is required.").assertDoesNotExist()
        compose.onNodeWithText("Send desktop tasks as drafts to my receiving computer").assertDoesNotExist()
        assertEquals(2, requests)
    }

    @Test fun interruptedRequestCanReturnToAnEarlierCodeAfterResendIsLimited() {
        val restoration = StateRestorationTester(compose)
        val response = CompletableDeferred<Boolean>()
        var requests = 0
        val connection = requireNotNull(Connection.parse("https://example.com"))
        restoration.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) {
                    Box(Modifier.fillMaxSize()) {
                        MobileChatEntry(connection, requestCode = {
                            requests++
                            if (requests == 1) response.await() else throw MobileAuthError(429, MobileAuthFailure.RATE_LIMITED)
                        }, dialog = inlineDialog)
                    }
                }
            }
        }
        compose.onNodeWithText("Sign up or sign in").performClick()
        compose.onNodeWithText("Email").performTextInput("user@example.invalid")
        requestPrivateCode()
        restoration.emulateSavedInstanceStateRestore()
        compose.onNodeWithText("Change email").assertIsNotEnabled()
        assertEquals(1, requests)
        compose.runOnIdle { response.cancel() }
        compose.onNodeWithText("Change email").performClick()
        requestPrivateCode()
        compose.onNodeWithText("I already have a code").performClick()
        compose.onNodeWithText("Email code").assertExists()
        assertEquals(2, requests)
    }

    @Test fun recoveryRemainsAvailableForAnEarlierEmailAfterAnotherAddressFails() {
        var requests = 0
        val connection = requireNotNull(Connection.parse("https://example.com"))
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) {
                    Box(Modifier.fillMaxSize()) {
                        MobileChatEntry(connection, requestCode = {
                            requests++
                            when (requests) {
                                1 -> true
                                2 -> throw IllegalStateException("fixture offline")
                                else -> throw MobileAuthError(429, MobileAuthFailure.RATE_LIMITED)
                            }
                        }, dialog = inlineDialog)
                    }
                }
            }
        }
        compose.onNodeWithText("Sign up or sign in").performClick()
        compose.onNodeWithText("Email").performTextInput("first@example.invalid")
        requestPrivateCode()
        compose.onNodeWithText("Change email").performClick()
        compose.onNodeWithText("Email").performTextReplacement("second@example.invalid")
        requestPrivateCode()
        compose.onNodeWithText("Change email").performClick()
        compose.onNodeWithText("Email").performTextReplacement("first@example.invalid")
        requestPrivateCode()
        compose.onNodeWithText("I already have a code").performClick()
        compose.onNodeWithText("Email code").assertExists()
        compose.onNodeWithText("Send desktop tasks as drafts to my receiving computer").assertDoesNotExist()
        assertEquals(3, requests)
    }

    @Test fun closingAnInFlightRequestDoesNotRestoreItsCapability() {
        val first = CompletableDeferred<Boolean>()
        val second = CompletableDeferred<Boolean>()
        var requests = 0
        val connection = requireNotNull(Connection.parse("https://example.com"))
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) {
                    Box(Modifier.fillMaxSize()) { MobileChatEntry(connection, requestCode = {
                        requests++
                        if (requests == 1) first.await() else second.await()
                    }, dialog = inlineDialog) }
                }
            }
        }
        compose.onNodeWithText("Sign up or sign in").performClick()
        compose.onNodeWithText("Email").performTextInput("first@example.com")
        requestPrivateCode()
        compose.waitUntil(5_000) { requests == 1 }
        compose.onNodeWithText("Cancel").performClick()
        first.complete(true)
        compose.onNodeWithText("Sign up or sign in").performClick()
        compose.onNodeWithText("Email").performTextInput("second@example.com")
        requestPrivateCode()
        compose.waitUntil(5_000) { requests == 2 }
        compose.onNodeWithText("Send desktop tasks as drafts to my receiving computer").assertDoesNotExist()
        second.complete(false)
        compose.onNodeWithText("Email code").assertIsEnabled()
        compose.onNodeWithText("Send desktop tasks as drafts to my receiving computer").assertDoesNotExist()
        assertEquals(2, requests)
    }

    @Test fun aNewEntryDoesNotInheritAnAbandonedRequest() {
        val pending = CompletableDeferred<Boolean>()
        val visible = mutableStateOf(true)
        val connection = requireNotNull(Connection.parse("https://example.com"))
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) {
                    if (visible.value) Box(Modifier.fillMaxSize()) {
                        MobileChatEntry(connection, requestCode = { pending.await() }, dialog = inlineDialog)
                    }
                }
            }
        }
        compose.onNodeWithText("Sign up or sign in").performClick()
        compose.onNodeWithText("Email").performTextInput("first@example.com")
        requestPrivateCode()
        compose.onNodeWithText("Email code").assertExists().assertIsEnabled()
        compose.runOnIdle { visible.value = false }
        compose.runOnIdle { visible.value = true }
        compose.onNodeWithText("Sign up or sign in").performClick()
        compose.onNodeWithText("Email").assertIsEnabled()
        compose.onNodeWithText("Send desktop tasks as drafts to my receiving computer").assertDoesNotExist()
    }

    @Test fun processLossKeepsTheCodeFieldUsableWithoutResending() {
        val restoration = StateRestorationTester(compose)
        val pending = CompletableDeferred<Boolean>()
        var requests = 0
        fun owner() = object : ViewModelStoreOwner { override val viewModelStore = ViewModelStore() }
        val previous = owner()
        val current = mutableStateOf<ViewModelStoreOwner>(previous)
        val connection = requireNotNull(Connection.parse("https://example.com"))
        restoration.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment, LocalViewModelStoreOwner provides current.value) {
                CompanionTheme(darkTheme = false) {
                    Box(Modifier.fillMaxSize()) { MobileChatEntry(connection, requestCode = { requests++; pending.await() }, dialog = inlineDialog) }
                }
            }
        }
        compose.onNodeWithText("Sign up or sign in").performClick()
        compose.onNodeWithText("Email").performTextInput("test@example.com")
        requestPrivateCode()
        compose.waitUntil(5_000) { requests == 1 }
        compose.runOnIdle {
            previous.viewModelStore.clear()
            current.value = owner()
        }
        restoration.emulateSavedInstanceStateRestore()
        compose.onNodeWithText("Email code").assertExists().assertIsEnabled()
        compose.onNodeWithText("Send desktop tasks as drafts to my receiving computer").assertDoesNotExist()
        assertEquals(1, requests)
        current.value.viewModelStore.clear()
    }

    @Test fun retainedRequestsRemainBoundedAndIndependent() {
        val model = MobileCodeRequestModel()
        compose.runOnIdle {
            repeat(9) { index -> model.start("attempt-$index", "test@example.com") { awaitCancellation() } }
            val states = (0..8).map { model.state("attempt-$it") }
            assertEquals(8, states.count { it == MobileCodeRequestState.Pending })
            assertEquals(1, states.count { it == MobileCodeRequestState.Idle })
            repeat(9) { model.reset("attempt-$it") }
        }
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
        compose.onNodeWithText("Sign up or sign in").performClick()
        compose.onNodeWithText("Email").performTextInput("test@example.com")
        requestPrivateCode()
        compose.onNodeWithText("We couldn’t confirm that the code was sent. Check your email before requesting another code.").assertExists()
        compose.onNodeWithText("Email code").assertExists()
        assertEquals(1, requests)
        compose.onNodeWithText("Change email").performClick()
        assertEquals(1, requests)
        requestPrivateCode()
        compose.onNodeWithText("Email code").assertExists()
        assertEquals(2, requests)
    }

    @Test fun independentlyCancelledRequestDoesNotLeaveTheDialogBlocked() {
        val response = CompletableDeferred<Boolean>()
        var requests = 0
        val connection = requireNotNull(Connection.parse("https://example.com"))
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) {
                    Box(Modifier.fillMaxSize()) { MobileChatEntry(connection, requestCode = { requests++; response.await() }, dialog = inlineDialog) }
                }
            }
        }
        compose.onNodeWithText("Sign up or sign in").performClick()
        compose.onNodeWithText("Email").performTextInput("test@example.com")
        requestPrivateCode()
        compose.waitUntil(5_000) { requests == 1 }
        response.cancel()
        compose.waitUntil(5_000) {
            compose.onAllNodesWithText("We couldn’t confirm that the code was sent. Check your email before requesting another code.")
                .fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithText("Email code").assertIsEnabled()
        compose.onNodeWithText("Change email").assertIsEnabled()
        assertEquals(1, requests)
    }
}
