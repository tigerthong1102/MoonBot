// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.onboarding

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.ui.LocalCompanion
import com.openmausbot.companion.ui.WelcomeScreen
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w320dp-h540dp")
class LocalizationLayoutTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private fun narrowScreen(tag: String) {
        val scene = OnboardingScene()
        compose.setContent {
            CompositionLocalProvider(
                LocalDensity provides Density(LocalDensity.current.density, 1.5f),
                LocalCompanion provides scene.environment,
            ) {
                Box(Modifier.size(320.dp, 520.dp)) { WelcomeScreen({}, {}) }
            }
        }
        compose.waitForIdle()
        val localized = compose.activity
        val slogan = localized.getString(R.string.ui_onboardingcopy_welcome_subtitle)
        if (tag != "en") assertNotEquals("Build Your AI Team", slogan, tag)
        for (id in listOf(R.string.ui_onboardingcopy_welcome_subtitle, R.string.ui_onboardingcopy_welcome_connect, R.string.ui_not_now)) {
            val text = localized.getString(id)
            val node = compose.onNodeWithText(text, useUnmergedTree = true)
            node.performScrollTo().assertIsDisplayed()
            val results = mutableListOf<TextLayoutResult>()
            node.performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(results) }
            val layout = results.single()
            assertFalse(layout.didOverflowHeight, "$tag $text")
            assertEquals(text.length, layout.getLineEnd(layout.lineCount - 1), "$tag $text")
            for (line in 0 until layout.lineCount) {
                assertFalse(layout.isLineEllipsized(line), "$tag $text")
                val width = layout.getLineRight(line) - layout.getLineLeft(line)
                assertTrue(width <= layout.size.width + 1f, "$tag $text $width vs ${layout.size.width}")
            }
        }
        if (localized.getString(R.string.startupbot_mobile_origin).isNotEmpty()) {
            compose.onNodeWithText(localized.getString(R.string.mobile_standalone_chat)).performScrollTo().performClick()
            compose.onNodeWithText(localized.getString(R.string.mobile_send_code)).performScrollTo().assertIsDisplayed()
            compose.onNodeWithText(localized.getString(android.R.string.cancel)).performScrollTo().performClick()
        }
    }

    @Test @Config(qualifiers = "en-w320dp-h540dp")
    fun enWelcome() = narrowScreen("en")

    @Test @Config(qualifiers = "de-w320dp-h540dp")
    fun deWelcome() = narrowScreen("de")

    @Test @Config(qualifiers = "es-w320dp-h540dp")
    fun esWelcome() = narrowScreen("es")

    @Test @Config(qualifiers = "fr-w320dp-h540dp")
    fun frWelcome() = narrowScreen("fr")

    @Test @Config(qualifiers = "hi-w320dp-h540dp")
    fun hiWelcome() = narrowScreen("hi")

    @Test @Config(qualifiers = "ja-w320dp-h540dp")
    fun jaWelcome() = narrowScreen("ja")

    @Test @Config(qualifiers = "pt-rBR-w320dp-h540dp")
    fun pt_brWelcome() = narrowScreen("pt-br")

    @Test @Config(qualifiers = "zh-w320dp-h540dp")
    fun zhWelcome() = narrowScreen("zh")

    @Test @Config(qualifiers = "zh-rTW-w320dp-h540dp")
    fun zh_twWelcome() = narrowScreen("zh-tw")

    @Test @Config(qualifiers = "uk-w320dp-h540dp")
    fun ukWelcome() = narrowScreen("uk")

    @Test @Config(qualifiers = "vi-w320dp-h540dp")
    fun viWelcome() = narrowScreen("vi")

    @Test @Config(qualifiers = "tr-w320dp-h540dp")
    fun trWelcome() = narrowScreen("tr")

    @Test @Config(qualifiers = "pl-w320dp-h540dp")
    fun plWelcome() = narrowScreen("pl")

    @Test @Config(qualifiers = "ru-w320dp-h540dp")
    fun ruWelcome() = narrowScreen("ru")

    @Test @Config(qualifiers = "it-w320dp-h540dp")
    fun itWelcome() = narrowScreen("it")

    @Test @Config(qualifiers = "ko-w320dp-h540dp")
    fun koWelcome() = narrowScreen("ko")

    @Test @Config(qualifiers = "in-w320dp-h540dp")
    fun idWelcome() = narrowScreen("id")

    @Test @Config(qualifiers = "th-w320dp-h540dp")
    fun thWelcome() = narrowScreen("th")

    @Test @Config(qualifiers = "fa-w320dp-h540dp")
    fun faWelcome() = narrowScreen("fa")
}
