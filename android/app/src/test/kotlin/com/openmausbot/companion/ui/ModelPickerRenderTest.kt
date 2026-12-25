// Modified for StartupBot.
package com.openmausbot.companion.ui

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.hasSetTextAction
import kotlin.test.assertEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ModelPickerRenderTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun `large catalog opens on the current route and searches a late entry by id`() {
        val models = (1..512).map { ModelChoice("provider/route-$it", "Model $it") }
        var selected = models.first().id
        compose.setContent {
            CompanionTheme(darkTheme = false) {
                SearchableModelPicker(models, models.map { it.id }.toSet(), selected, true) { selected = it }
            }
        }
        compose.onNodeWithText("Model 1", substring = true).performClick()
        compose.onNode(hasSetTextAction()).performTextInput("route-512")
        compose.onNodeWithText("Model 512").assertIsDisplayed().performClick()
        compose.runOnIdle { assertEquals("provider/route-512", selected) }
    }

    @Test
    fun `model menu exposes two separate exact live price rows, not a suggested effort`() {
        val id="gpt-6.3-astra"
        val instance=com.openmausbot.companion.core.Instance(instanceId="openai",driverKind="openai-compat",access="api",
            snapshot=com.openmausbot.companion.core.ProviderSnapshot(state="available",authenticated=true,billing="metered"),
            models=com.openmausbot.companion.core.ModelCatalog(id,listOf(com.openmausbot.companion.core.ModelOption(id,"Astra",
                tokenRates=com.openmausbot.companion.core.ModelTokenRates(8.0,40.0,expiresAt=System.currentTimeMillis()+60000)))))
        compose.setContent {
            val guide=rememberModelGuidance(instance)
            SearchableModelPicker(listOf(ModelChoice(id,"Astra")),setOf(id),id,true,details={guide.detail(instance,it)}) {}
        }
        compose.onNodeWithText("Astra", substring = true).performClick()
        compose.onNodeWithText("Input: 8 USD/1M").assertIsDisplayed()
        compose.onNodeWithText("Output: 40 USD/1M").assertIsDisplayed()
        compose.onNodeWithText("Coding · Web games").assertIsDisplayed()
    }

    @Test
    fun `the model field keeps its label separate from the selected model`() {
        compose.setContent {
            CompanionTheme(darkTheme = false) {
                ChoicePicker(
                    label = "Model",
                    choices = listOf(VoiceChoice("test-model", "Test Model", null, true)),
                    selected = "test-model",
                    onSelect = {},
                )
            }
        }
        compose.onNodeWithText("Model").assertIsDisplayed()
        compose.onNodeWithText("Test Model").assertIsDisplayed()
    }
}
