package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w390dp-h844dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class InvitationCardTest {
    @get:Rule val compose = createComposeRule()
    private val code = "K7N3Q8TX52"

    private fun show(locale: String, scale: Float = 1f, submit: () -> Unit = {}): Invitation {
        val rows = Invitation.load(RuntimeEnvironment.getApplication())
        val ui = Invitation.resolve(rows, locale)
        compose.setContent {
            var address by remember { mutableStateOf("") }
            var letter by remember { mutableStateOf(ui) }
            CompositionLocalProvider(
                LocalLayoutDirection provides if (ui.rtl) LayoutDirection.Rtl else LayoutDirection.Ltr,
                LocalDensity provides Density(LocalDensity.current.density, scale),
            ) {
                CompanionTheme(darkTheme = false) {
                    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        InvitationCard(
                            rows, ui, letter, InviteContent(address, "", "", true, code, false, false),
                            onLetter = { letter = it }, onAddress = { address = it },
                            onSubmit = submit, onRetry = {}, onClose = {},
                        )
                    }
                }
            }
        }
        return ui
    }

    @Test fun phoneShowsLinkAndEnablesSendOnlyForAValidRecipient() {
        var sends = 0
        val ui = show("vi") { sends++ }
        compose.onNodeWithText(ui.link(code)).assertIsDisplayed()
        compose.onNodeWithContentDescription(ui["copy"]).assertIsDisplayed()
        compose.onNodeWithContentDescription(ui["share"]).assertIsDisplayed()
        compose.onNodeWithContentDescription(ui["close"]).assertIsDisplayed()
        val send = compose.onNodeWithText(ui["send"])
        send.assertIsNotEnabled()
        val field = compose.onNode(hasSetTextAction())
        field.performTextInput("friend")
        send.assertIsNotEnabled()
        field.performTextInput("@example.test")
        send.assertIsEnabled().performClick()
        compose.runOnIdle { assertEquals(1, sends) }
    }

    @Test @Config(qualifiers = "w320dp-h640dp-xhdpi")
    fun rtlAndLargeTextKeepCopyAndShareReachable() {
        val ui = show("ar", 1.5f)
        compose.onNodeWithContentDescription(ui["language"] + ", " + ui.label).assertIsDisplayed()
        compose.onNodeWithContentDescription(ui["copy"]).performScrollTo().assertIsDisplayed()
        compose.onNodeWithContentDescription(ui["share"]).performScrollTo().assertIsDisplayed()
    }
}
