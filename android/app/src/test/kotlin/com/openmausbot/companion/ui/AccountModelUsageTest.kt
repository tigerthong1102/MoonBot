package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import com.openmausbot.companion.core.CompanionClient
import com.openmausbot.companion.core.UsageSection
import java.util.Locale
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "en-w320dp-h540dp")
class AccountModelUsageTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun expandsModelTotalsWithoutChangingTheBalance() {
        val total = UsageSection.Metrics(null, 526, 48, 63, 111)
        val rows = listOf(UsageSection.Metrics("fixture/alpha", 511, 18, 23, 41),
                          UsageSection.Metrics("fixture/beta", 15, 30, 40, 70))
        val usage = CompanionClient.AccountUsage(1200000, null, 0, 0, breakdown = listOf(UsageSection("wallet", total, rows)))
        compose.setContent {
            Column(Modifier.verticalScroll(rememberScrollState())) { AccountModelUsage(usage, Locale.US) }
        }
        compose.onNodeWithText("111", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("By model").performScrollTo().performClick()
        compose.onNodeWithText("fixture/alpha").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("70", useUnmergedTree = true).performScrollTo().assertIsDisplayed()
    }
}
