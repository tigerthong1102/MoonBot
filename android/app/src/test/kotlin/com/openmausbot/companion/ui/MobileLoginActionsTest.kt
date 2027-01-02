package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.openmausbot.companion.core.CompanionClient
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.NativeAccountLogin
import kotlinx.coroutines.CompletableDeferred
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
class MobileLoginActionsTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val scene = WiringScene(connection = null, token = null)
    private val grant = CompanionClient.MobileDevice("https://accounts.example.test", "012345ABCD", "a".repeat(64), true)
    private val address = "customer@example.invalid"
    private val requests = MobileCodeRequestModel()
    private var starts = 0

    @After fun stop() = scene.session.disconnect()

    private fun mount(issuer: MobileLoginIssuer, approval: CompletableDeferred<CompanionClient.MobileDevice>) {
        val connection = requireNotNull(Connection.parse("https://example.invalid"))
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) {
                    MobileEmailLogin(connection, null, {
                        assertEquals(address, it)
                        starts++
                        approval.await()
                    }, requests, "public", { _, body, confirm, dismiss ->
                        Column { body(); confirm(); dismiss() }
                    }, issuer = issuer) { error("MFA has not finished") }
                }
            }
        }
        val rows = listOf("Email", "Send email code", "Password", "Sign in")
            .map { compose.onNodeWithText(it).assertIsDisplayed().getUnclippedBoundsInRoot() }
        kotlin.test.assertTrue(rows.zipWithNext().all { (above, below) -> above.bottom <= below.top }, "$rows")
        compose.onNodeWithText("Authenticator code").assertDoesNotExist()
        compose.onNodeWithText("Email code").assertDoesNotExist()
        compose.onNodeWithText("Email").performTextInput(address)
        compose.onNodeWithText("Password").assertIsEnabled()
        compose.onNodeWithText("Sign in").assertIsNotEnabled()
        compose.onNodeWithText("Send email code").assertIsEnabled()
        assertEquals(0, starts)
    }

    @Test fun onePasswordTapChecksTheDeviceAndWaitsForAnExplicitSecondFactor() {
        val approval = CompletableDeferred<CompanionClient.MobileDevice>()
        val verificationReply = CompletableDeferred<NativeAccountLogin.Challenge>()
        var checks = 0
        var submissions = 0
        val issuer = MobileLoginIssuer(
            discover = { error("No private code lookup on password sign-in") },
            check = { challenge -> LaunchedEffect(challenge) { challenge.complete("proof-${++checks}") } },
            send = { _, _, _, _ -> error("Password sign-in sent an email") },
            confirm = { email, device, code, password, factor, proof, ref ->
                submissions++
                assertEquals(address, email)
                assertEquals(grant, device)
                assertEquals("", code)
                assertEquals("fixture password", password)
                assertEquals("", ref)
                assertEquals(if (submissions == 1) "" else "123456", factor)
                assertEquals("proof-$submissions", proof)
                verificationReply.await()
            },
        )
        mount(issuer, approval)
        compose.onNodeWithText("Password").performTextInput("discarded password")
        compose.onNodeWithText("Email").performTextReplacement("other@example.test")
        compose.onNodeWithText("Password").assertTextEquals("Password", "")
        compose.onNodeWithText("Email").performTextReplacement(address)
        compose.onNodeWithText("Invitation code (optional)").performClick()
        compose.onNodeWithText("Invitation code (optional)").performTextInput("K7N3Q8TX52")
        compose.onNodeWithText("Password").performTextInput("fixture password")
        compose.onNodeWithText("Sign in").assertIsEnabled()
        assertEquals(0, starts)
        assertEquals(0, checks)
        compose.onNodeWithText("Sign in").performClick()
        compose.onNodeWithText("Sign in").assertIsNotEnabled()
        compose.onNodeWithText("Change email").assertIsNotEnabled()
        assertEquals(1, starts)
        assertEquals(0, submissions)
        approval.complete(grant)
        compose.onNodeWithText("Authenticator code").assertDoesNotExist()
        compose.onNodeWithText("Sign in").assertIsNotEnabled()
        assertEquals(1, submissions)
        verificationReply.complete(NativeAccountLogin.Challenge.AUTHENTICATOR)
        compose.onNodeWithText("Authenticator code").assertIsEnabled().assertIsFocused()
        compose.onNodeWithText("Password").assertDoesNotExist()
        compose.onNodeWithText("Send email code").assertDoesNotExist()
        compose.onNodeWithText("Sign in").assertIsNotEnabled()
        compose.onNodeWithText("Authenticator code").performTextInput("123456")
        compose.onNodeWithText("Sign in").assertIsEnabled()
        assertEquals(1, submissions)
        compose.onNodeWithText("Sign in").performClick()
        compose.waitForIdle()
        assertEquals(1, starts)
        assertEquals(2, submissions)
        assertEquals(2, checks)
        compose.onNodeWithText("Change email").performClick()
        compose.onNodeWithText("Password").assertTextEquals("Password", "")
        compose.onNodeWithText("Authenticator code").assertDoesNotExist()
    }

    @Test fun passwordFailureRestoresKeyboardFocusAndAllowsAnImmediateSwitchToEmail() {
        val discovery = CompletableDeferred<String>()
        var submissions = 0
        val issuer = MobileLoginIssuer(
            discover = { discovery.await() },
            check = { challenge -> LaunchedEffect(challenge) { challenge.complete("test-proof") } },
            send = { _, _, _, _ -> error("Cannot send before discovery") },
            confirm = { _, _, _, _, _, _, _ ->
                submissions++
                throw NativeAccountLogin.Failure(NativeAccountLogin.Reason.CREDENTIALS)
            },
        )
        mount(issuer, CompletableDeferred(grant))
        compose.onNodeWithText("Password").performTextInput("wrong fixture password")
        compose.onNodeWithText("Sign in").performClick()
        compose.onNodeWithText("Check your email and password.").assertExists()
        compose.onNodeWithText("Authenticator code").assertDoesNotExist()
        compose.onNodeWithText("Password").assertIsEnabled().assertIsFocused()
        compose.onNodeWithText("Send email code").assertIsEnabled().performClick()
        compose.onNodeWithText("Email code").assertIsEnabled().assertIsFocused()
        compose.onNodeWithText("Password").assertDoesNotExist()
        compose.onNodeWithText("Sending…").assertIsNotEnabled()
        assertEquals(1, starts)
        assertEquals(1, submissions)
        compose.runOnIdle { requests.reset("public") }
    }

    @Test fun invitationIsBoundToTheEmailAndFollowsItsCodeThroughTheSecondFactor() {
        val referrals = mutableListOf<String>()
        val issuer = MobileLoginIssuer(
            discover = { "https://accounts.example.test" },
            check = { proof -> LaunchedEffect(proof) { proof.complete("test-proof") } },
            send = { _, _, _, ref ->
                referrals.add(ref)
                NativeAccountLogin.Delivery.SENT
            },
            confirm = { _, _, _, _, _, _, ref ->
                referrals.add(ref)
                NativeAccountLogin.Challenge.AUTHENTICATOR
            },
        )
        mount(issuer, CompletableDeferred(grant))
        val invitation = compose.onNodeWithText("Invitation code (optional)")
        invitation.performClick()
        invitation.assertIsFocused().performTextInput("wrong")
        compose.onNodeWithText("Send email code").assertIsNotEnabled()
        compose.onNodeWithText("Email").performTextReplacement("other@example.invalid")
        compose.onNodeWithText("Email").performTextReplacement(address)
        compose.onNodeWithText("Send email code").assertIsEnabled()
        invitation.performClick()
        invitation.performTextInput("https://app.startupbot.ai/k7n3q8tx52")
        compose.onNodeWithText("masked email address", substring = true).assertExists()
        assertEquals(0, starts)
        compose.onNodeWithText("Send email code").performClick()
        invitation.assertDoesNotExist()
        compose.onNodeWithText("Email code").performTextInput("01234567")
        compose.onNodeWithText("Sign in").performClick()
        compose.onNodeWithText("Authenticator code").performTextInput("012345")
        compose.onNodeWithText("Sign in").performClick()
        compose.waitForIdle()
        assertEquals(1, starts)
        assertEquals(List(3) { "K7N3Q8TX52" }, referrals)
    }

    @Test fun emailCodeIsEditableBeforeDiscoveryAndNeverVerifiesUntilDeliveryFinishes() {
        val discovery = CompletableDeferred<String>()
        val approval = CompletableDeferred<CompanionClient.MobileDevice>()
        val proof = CompletableDeferred<String>()
        val delivery = CompletableDeferred<NativeAccountLogin.Delivery>()
        val verificationReply = CompletableDeferred<NativeAccountLogin.Challenge>()
        var sends = 0
        var submissions = 0
        var discoveries = 0
        val issuer = MobileLoginIssuer(
            discover = { discoveries++; discovery.await() },
            check = { challenge -> LaunchedEffect(challenge) { challenge.complete(proof.await()) } },
            send = { email, device, check, ref ->
                sends++
                assertEquals("", ref)
                assertEquals(address, email)
                assertEquals(grant, device)
                assertEquals("test-proof", check)
                delivery.await()
            },
            confirm = { email, device, code, password, factor, check, ref ->
                submissions++
                assertEquals("", ref)
                assertEquals(address, email)
                assertEquals(grant, device)
                assertEquals("01234567", code)
                assertEquals("", password)
                assertEquals(if (submissions == 1) "" else "654321", factor)
                assertEquals(null, check)
                verificationReply.await()
            },
        )
        mount(issuer, approval)
        compose.onNodeWithText("Password").performTextInput("discarded password")
        assertEquals(0, discoveries)
        compose.onNodeWithText("Send email code").performClick()
        fun assertPending() {
            compose.onNodeWithText("Authenticator code").assertDoesNotExist()
            compose.onNodeWithText("Email code").assertIsEnabled().assertIsFocused()
            compose.onNodeWithText("Password").assertDoesNotExist()
            compose.onNodeWithText("Sign in").assertDoesNotExist()
            compose.onNodeWithText("Sending…").assertIsNotEnabled()
            compose.onNodeWithText("Change email").assertIsNotEnabled()
            assertEquals(0, submissions)
        }
        assertPending()
        compose.onNodeWithText("Email code").performTextInput("01")
        discovery.complete("https://accounts.example.test")
        assertPending()
        assertEquals(1, starts)
        compose.onNodeWithText("Email code").performTextInput("2345")
        approval.complete(grant)
        assertPending()
        compose.onNodeWithText("Email code").performTextInput("67")
        assertEquals(0, sends)
        proof.complete("test-proof")
        assertPending()
        assertEquals(1, sends)
        delivery.complete(NativeAccountLogin.Delivery.SENT)
        compose.onNodeWithText("Email code").assertIsEnabled().assertIsFocused()
        compose.onNodeWithText("Sign in").assertIsEnabled()
        assertEquals(0, submissions)
        compose.onNodeWithText("Authenticator code").assertDoesNotExist()
        compose.onNodeWithText("Sign in").performClick()
        compose.onNodeWithText("Authenticator code").assertDoesNotExist()
        compose.onNodeWithText("Sign in").assertIsNotEnabled()
        assertEquals(1, submissions)
        verificationReply.complete(NativeAccountLogin.Challenge.AUTHENTICATOR)
        compose.onNodeWithText("Authenticator code").assertIsEnabled().assertIsFocused()
        compose.onNodeWithText("Email code").assertDoesNotExist()
        compose.onNodeWithText("Sign in").assertIsNotEnabled()
        compose.onNodeWithText("Authenticator code").performTextInput("654321")
        compose.onNodeWithText("Sign in").assertIsEnabled()
        assertEquals(1, submissions)
        compose.onNodeWithText("Sign in").performClick()
        compose.waitForIdle()
        assertEquals(1, discoveries)
        assertEquals(1, starts)
        assertEquals(1, sends)
        assertEquals(2, submissions)
    }
}
