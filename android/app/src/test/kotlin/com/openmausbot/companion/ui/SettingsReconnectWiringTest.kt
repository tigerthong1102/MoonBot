// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import androidx.compose.ui.test.onNodeWithContentDescription
import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.ContextWrapper
import android.content.Intent
import android.content.res.Configuration
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.lifecycle.Lifecycle
import com.openmausbot.companion.BuildConfig
import com.openmausbot.companion.R
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.Frame
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.StreamFrame
import java.util.Locale
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.flow
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SettingsReconnectWiringTest {

    init {
        val app = RuntimeEnvironment.getApplication()
        shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
    }

    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private val plansPage = when (BuildConfig.AI_BILLING_ORIGIN) {
        "https://billing.startupbot.ai", "https://app.startupbot.ai" -> "https://app.startupbot.ai/billing"
        else -> BuildConfig.AI_BILLING_ORIGIN + "/"
    }
    private val reconnect = "Try reconnecting"
    private val mac = Connection(id = "c1", name = "Mac", host = "127.0.0.1", port = 8810)

    @Test
    @Config(qualifiers = "de")
    fun `language opens settings for this app on Android 13 and above`() {
        val intent = openSetting("Sprache")
        assertEquals(Settings.ACTION_APP_LOCALE_SETTINGS, intent.action)
        assertEquals("package:" + compose.activity.packageName, intent.dataString)
    }

    @Test
    @Config(sdk = [30])
    fun `Android 11 follows the system language`() {
        assertEquals(Settings.ACTION_LOCALE_SETTINGS, openSetting("Language").action)
    }

    @Test
    fun `Android resolves regional packs legacy Indonesian and English fallback`() {
        val activity = compose.activity
        val languages = mapOf(
            "zh-CN" to "语言",
            "zh-TW" to "語言",
            "pt-BR" to "Idioma",
            "id-ID" to "Bahasa",
            "fa-IR" to "زبان",
            "sv-SE" to "Language",
        )
        for ((tag, expected) in languages) {
            val config = Configuration().apply { setLocale(Locale.forLanguageTag(tag)) }
            val context = activity.createConfigurationContext(config)
            assertEquals(expected, context.getString(R.string.ui_language), tag)
        }
    }

    @Test
    @Config(qualifiers = "vi")
    fun `privacy and account deletion open a public page without any account or device details`() {
        val intent = openSetting("Quyền riêng tư và xóa tài khoản")
        assertEquals(Intent.ACTION_VIEW, intent.action)
        assertEquals("https://startupbot.ai/vi/privacy/#delete-account", intent.dataString)
        assertEquals(null, intent.extras)
    }

    @Test
    fun `privacy links follow the website editions including regional packs`() {
        val editions = mapOf(
            "de" to "de", "es" to "es", "fa" to "fa", "fr" to "fr", "hi" to "hi", "id-ID" to "id",
            "it" to "it", "ja" to "ja", "ko" to "ko", "pl" to "pl", "pt-BR" to "pt-br", "ru" to "ru",
            "th" to "th", "tr" to "tr", "uk" to "uk", "vi" to "vi", "zh-CN" to "zh-cn", "zh-TW" to "zh-tw",
            "en-US" to "en", "sv-SE" to "en",
        )
        for ((tag, expected) in editions) {
            val config = Configuration().apply { setLocale(Locale.forLanguageTag(tag)) }
            val context = compose.activity.createConfigurationContext(config)
            assertEquals(expected, context.getString(R.string.startupbot_privacy_edition), tag)
            assertTrue(context.getString(R.string.startupbot_privacy_delete).isNotBlank(), tag)
        }
    }

    private fun setInstaller(installer: String) {
        val activity = compose.activity
        shadowOf(activity.packageManager).setInstallSourceInfo(
            activity.packageName, installer, null, null, installer, null, 0,
        )
    }

    private fun showAccount(installer: String) {
        setInstaller(installer)
        val scene = WiringScene(connection = mac.copy(port = 1, serverEnvironmentId = "startupbot-mobile:fixture"))
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) { SettingsScreen(onBack = {}) }
            }
        }
        compose.waitUntil(5_000) { scene.session.connection.value != null }
    }

    @Test
    @Config(qualifiers = "vi-w390dp-h800dp")
    fun `account settings keep browser plans exclusive to direct distribution`() {
        showAccount("com.android.packageinstaller")
        compose.onNodeWithText("TÀI KHOẢN").assertIsDisplayed()
        val usage = compose.onNodeWithText("Số dư và mức sử dụng").assertIsEnabled()
        val plans = compose.onNodeWithText("Xem Startup AI Plan")
        val billing = compose.onNodeWithText("Thanh toán")
        val credits = compose.onNodeWithText("Credit StartupBot")
        val guidance = compose.onNodeWithText(compose.activity.getString(R.string.usage_plans_account))
        if (BuildConfig.BUILD_TYPE == "direct") {
            guidance.assertIsDisplayed()
            plans.assertIsDisplayed().assertIsEnabled().performClick()
            val intent = shadowOf(compose.activity).nextStartedActivity
            assertEquals(Intent.ACTION_VIEW, intent.action)
            assertEquals(setOf(Intent.CATEGORY_BROWSABLE), intent.categories)
            assertEquals(plansPage + "?lang=vi#plans", intent.dataString)
            assertEquals(null, intent.extras)
            assertEquals(null, intent.clipData)
            billing.assertIsEnabled().performScrollTo().performClick()
            val opened = shadowOf(compose.activity).nextStartedActivity
            assertEquals(Intent.ACTION_VIEW, opened.action)
            assertEquals(setOf(Intent.CATEGORY_BROWSABLE), opened.categories)
            assertEquals(plansPage + "?lang=vi#billing", opened.dataString)
            assertEquals(null, opened.extras)
            assertEquals(null, opened.clipData)
            credits.assertIsEnabled().performScrollTo().performClick()
            val topUp = shadowOf(compose.activity).nextStartedActivity
            assertEquals(plansPage + "?lang=vi#credits", topUp.dataString)
            assertEquals(null, topUp.extras)
            assertEquals(null, topUp.clipData)
            compose.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
            compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
            assertEquals(null, shadowOf(compose.activity).nextStartedActivity)
        } else {
            plans.assertDoesNotExist()
            guidance.assertDoesNotExist()
            billing.assertDoesNotExist()
            credits.assertDoesNotExist()
        }
        usage.performScrollTo().performClick()
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_close)).performScrollTo().performClick()
    }

    @Test
    fun `Google Play installs never show an external purchase link`() {
        showAccount("com.android.vending")
        compose.onNodeWithText("Billing").assertDoesNotExist()
        compose.onNodeWithText("StartupBot credits").assertDoesNotExist()
        compose.onNodeWithText("Balance and usage").assertExists()
        compose.onNodeWithText("View Startup AI Plan").assertDoesNotExist()
        compose.onNodeWithText(compose.activity.getString(R.string.usage_plans_account)).assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "de-w320dp-h600dp-night")
    fun `missing browser offers the public address only in the direct APK`() {
        setInstaller("com.android.packageinstaller")
        val noBrowser = object : ContextWrapper(compose.activity) {
            override fun startActivity(intent: Intent) = throw ActivityNotFoundException()
        }
        compose.setContent {
            CompositionLocalProvider(LocalContext provides noBrowser) {
                CompanionTheme(darkTheme = true) { AiPlansButton() }
            }
        }
        val plans = compose.onNodeWithText("KI-Tarife ansehen")
        val address = compose.onNodeWithText(plansPage + "?lang=en#plans")
        address.assertDoesNotExist()
        if (BuildConfig.BUILD_TYPE == "direct") {
            plans.assertIsDisplayed().performClick()
            address.assertIsDisplayed()
            compose.onNodeWithText("Abrechnung").assertIsDisplayed().performClick()
            address.assertDoesNotExist()
            compose.onNodeWithText(plansPage + "?lang=en#billing").assertIsDisplayed()
        } else {
            plans.assertDoesNotExist()
        }
    }

    @Test
    fun `analytics consent is optional and reversible inside Privacy`() {
        val scene = WiringScene(connection = mac)
        val analytics = compose.activity.getString(R.string.share_google_analytics)
        assertEquals("Help improve StartupBot", analytics)
        val privacy = compose.activity.getString(R.string.startupbot_privacy_title)
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) { SettingsScreen(onBack = {}) }
            }
        }
        compose.onNodeWithText(analytics).assertDoesNotExist()
        compose.onNodeWithText(privacy).performScrollTo().performClick()
        val disclosure = compose.activity.getString(R.string.google_analytics_details)
        assertTrue(disclosure.contains("Google Analytics"))
        compose.onNodeWithText(disclosure).assertExists()
        compose.onNodeWithText(analytics).assertIsOff().performClick()
        compose.onNodeWithText(analytics).assertIsOn()
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_done)).performClick()
        compose.onNodeWithText(privacy).performScrollTo().performClick()
        compose.onNodeWithText(analytics).assertIsOn().performClick()
        compose.onNodeWithText(analytics).assertIsOff()
    }

    private fun openSetting(label: String): Intent {
        val scene = WiringScene(connection = mac)
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) { SettingsScreen(onBack = {}) }
            }
        }
        compose.onNodeWithText(label).performScrollTo().performClick()
        return shadowOf(compose.activity).nextStartedActivity
    }

    @Test
    fun `the reconnect button opens one stream and stays dead until it settles`() {
        val hello = CompletableDeferred<Unit>()
        val scene = WiringScene(connection = mac) {
            flow {
                hello.await()
                emit(StreamFrame(Frame.Hello(cursor = "s:1", resumed = true), seq = 1))
                awaitCancellation()
            }
        }

        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) {
                    SettingsScreen(onBack = {})
                }
            }
        }
        compose.waitUntil(5_000) { scene.session.connection.value != null }
        compose.waitForIdle()
        assertEquals(0, scene.streamStarts.get(), "mounting Settings must not dial anything")

        compose.onNodeWithText(reconnect).performScrollTo().assertIsEnabled().performClick()
        compose.waitUntil(5_000) { scene.streamStarts.get() == 1 }

        compose.onNodeWithText(reconnect).assertIsNotEnabled()

        hello.complete(Unit)
        compose.waitUntil(5_000) { scene.session.status.value == Session.Status.Live }
        compose.waitUntil(5_000) { reconnectEnabled() }
        assertEquals(1, scene.streamStarts.get(), "one tap, one reconnect")
    }

    @Test
    fun `switching accounts dismisses the old removal confirmation`() {
        val mobile = requireNotNull(Connection.parse("https://mobile.example.invalid")).copy(
            id = "mobile", serverEnvironmentId = "startupbot-mobile:https://mobile.example.invalid",
        )
        val scene = WiringScene(connection = mac, additionalConnections = mapOf(mobile to "sb_mobile_fixture"))
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) { SettingsScreen(onBack = {}) }
            }
        }
        compose.waitUntil(5_000) { scene.session.connection.value?.id == mac.id }
        compose.onNodeWithText("View Startup AI Plan").assertDoesNotExist()
        compose.onNodeWithText("Remove this computer").performScrollTo().performClick()
        compose.onNodeWithText("Cancel").assertExists()
        compose.runOnIdle { scene.session.switchComputer(mobile.id) }
        compose.waitUntil(5_000) { scene.session.connection.value?.id == mobile.id }
        compose.onNodeWithText("Cancel").assertDoesNotExist()
        compose.onNodeWithText("Sign out").performScrollTo().assertIsEnabled()
        assertEquals(2, scene.session.connections.value.size)
    }

    @Test
    fun `the troubleshooting line says what the connection is doing`() {
        assertEquals(
            "This computer is connected and responding normally.",
            troubleshootingText(compose.activity.resources, Session.Status.Live),
        )
        assertEquals(
            "StartupBot is trying the saved connection automatically.",
            troubleshootingText(compose.activity.resources, Session.Status.Connecting),
        )
        assertEquals(
            "This phone was removed from the computer. Pair it again to reconnect.",
            troubleshootingText(compose.activity.resources, Session.Status.Unauthorized),
        )
        assertEquals(
            "This phone is not paired with a computer.",
            troubleshootingText(compose.activity.resources, Session.Status.Unpaired),
        )
        assertEquals(
            "Could not reach the computer.",
            troubleshootingText(compose.activity.resources, Session.Status.Offline("Could not reach the computer.")),
        )
    }

    @Test
    fun `a hidden address keeps both ends and loses its middle`() {
        assertEquals("192.168.1.42", shortenedAddress("192.168.1.42"))
        assertEquals("short.lan", shortenedAddress("short.lan"))
        assertEquals("192.168.1…2:8810", shortenedAddress("192.168.1.42:8810"))

        val long = "https://macbook-pro.tail1234abcd.ts.net:8811"
        val short = shortenedAddress(long)
        assertEquals("https://macbook-pro.…t:8811", short)
        assertTrue(long.startsWith(short.substringBefore("…")), "the head is the real head")
        assertTrue(long.endsWith(short.substringAfter("…")), "the tail is the real tail")
    }

    private fun reconnectEnabled(): Boolean =
        compose.onNodeWithText(reconnect).fetchSemanticsNode()
            .config.getOrNull(SemanticsProperties.Disabled) == null
}
