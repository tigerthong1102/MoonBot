package com.openmausbot.companion.ui

import android.content.res.Configuration
import android.os.LocaleList
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.openmausbot.companion.R
import java.util.Locale
import kotlinx.coroutines.runBlocking
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class RegionalHomeStyleTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun englishOffersOtherCountriesWithoutChangingStoredPreferences() {
        val catalog = HomeCatalog(compose.activity.assets.open("RegionalHomeCatalog.json").bufferedReader().use { it.readText() })
        val codes = catalog.orderedRegions(Locale.US).map { it.first }
        check(codes.take(3) == listOf("GB", "AU", "NZ"))
        check(codes.size == 69 && codes.toSet() == catalog.orderedRegions(Locale.JAPAN).map { it.first }.toSet())
    }

    @Test fun staleStyleDisplaysTheAutomaticChoiceUntilTheDeviceRegionReturns() {
        val activity = compose.activity
        val region = mutableStateOf("VN")
        val prefs = HomePreferences(activity) { region.value }
        runBlocking { prefs.prepare() }
        prefs.choose("", "VN:hoian")
        val label = activity.getString(R.string.hub_home_auto_style)
        compose.setContent {
            val config = Configuration(activity.resources.configuration).apply {
                setLocales(LocaleList(Locale.ENGLISH, Locale("en", region.value)))
            }
            CompositionLocalProvider(LocalConfiguration provides config) {
                CompanionTheme(darkTheme = false) { HomeIconSettings(prefs) }
            }
        }
        compose.onNodeWithText(activity.getString(R.string.hub_home_icon)).performClick()
        compose.onNodeWithText(label).assertIsNotSelected()
        compose.runOnIdle { region.value = "JP" }
        compose.onNodeWithText(label).assertIsSelected()
        compose.runOnIdle { region.value = "VN" }
        compose.onNodeWithText(label).assertIsNotSelected()
    }

    @Test fun appLanguageOnlyChangesDisplayNamesAndTalkBackReadsTheEffectiveChoice() {
        val activity = compose.activity
        val prefs = HomePreferences(activity) { "VN" }
        runBlocking { prefs.prepare() }
        prefs.choose("", "VN:hoian")
        val language = mutableStateOf(Locale.ENGLISH)
        val label = activity.getString(R.string.hub_home_icon)
        compose.setContent {
            val config = Configuration(activity.resources.configuration).apply { setLocale(language.value) }
            CompositionLocalProvider(LocalConfiguration provides config) {
                CompanionTheme(darkTheme = false) { HomeIconSettings(prefs) }
            }
        }
        fun expect(region: String, style: String) {
            val design = requireNotNull(prefs.catalog).select(region, style, prefs.seed)
            val country = Locale.Builder().setRegion(region).build().getDisplayCountry(language.value)
            compose.onNodeWithText(label).assert(
                SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, country + " · " + design.name),
            )
        }
        expect("VN", "VN:hoian")
        compose.runOnIdle { language.value = Locale("pt", "BR") }
        expect("VN", "VN:hoian")
        compose.runOnIdle { prefs.choose("JP", "JP:machiya") }
        expect("JP", "JP:machiya")
        compose.runOnIdle { prefs.choose("001") }
        compose.onNodeWithText(label).assert(
            SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, activity.getString(R.string.hub_home_neutral)),
        )
    }
}
