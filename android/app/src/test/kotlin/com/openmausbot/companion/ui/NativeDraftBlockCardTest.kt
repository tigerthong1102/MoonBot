// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextReplacement
import com.openmausbot.companion.core.DraftBlockCardData
import com.openmausbot.companion.core.DraftBlockSaveReceipt
import kotlin.test.assertEquals
import kotlin.test.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class NativeDraftBlockCardTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val block = DraftBlockCardData("b1", "Fixture article", "First draft", 1.0)

    @Test
    fun editInsertAndSaveUseExactTextAndAuthoritativeReceipt() {
        var inserted: String? = null
        var saved: String? = null
        compose.setContent {
            MaterialTheme {
                NativeDraftBlockCard(block, true, { inserted = it }) { text ->
                    saved = text
                    DraftBlockSaveReceipt(true, block.copy(text = "Server redacted", editedAt = 2.0))
                }
            }
        }
        val field = compose.onNodeWithTag("native-draft-block-text")
        field.performTextReplacement("Edited draft")
        compose.onNodeWithTag("native-draft-block-use").performClick()
        compose.runOnIdle {
            assertEquals("Edited draft", inserted)
            assertNull(saved)
        }
        compose.onNodeWithTag("native-draft-block-save").performClick()
        compose.runOnIdle { assertEquals("Edited draft", saved) }
        field.assertTextContains("Server redacted")
        compose.onNodeWithTag("native-draft-block-save").assertDoesNotExist()
    }

    @Test
    fun failedSaveKeepsEditAndCancelRestoresSavedText() {
        compose.setContent { MaterialTheme { NativeDraftBlockCard(block, true, null) { null } } }
        val field = compose.onNodeWithTag("native-draft-block-text")
        field.performTextReplacement("Keep this text")
        compose.onNodeWithTag("native-draft-block-save").performClick()
        compose.onNodeWithText("Could not save draft.").assertIsDisplayed()
        field.assertTextContains("Keep this text")
        compose.onNodeWithText("Cancel").performClick()
        field.assertTextContains("First draft")
        compose.onNodeWithTag("native-draft-block-save").assertDoesNotExist()
    }

    @Test
    fun pendingLegacySaveCannotRepeatUntilEdited() {
        val submissions = mutableListOf<String>()
        compose.setContent {
            MaterialTheme {
                NativeDraftBlockCard(block, true, null) { text ->
                    submissions.add(text)
                    DraftBlockSaveReceipt(true)
                }
            }
        }
        val field = compose.onNodeWithTag("native-draft-block-text")
        val save = compose.onNodeWithTag("native-draft-block-save")
        field.performTextReplacement("  ")
        save.assertIsNotEnabled()
        field.performTextReplacement("First submission")
        save.performClick()
        compose.onNodeWithText("Pending").assertIsDisplayed()
        compose.onNodeWithText("Could not save draft.").assertDoesNotExist()
        save.assertIsNotEnabled()
        field.assertTextContains("First submission")
        field.performTextReplacement("Edited again")
        save.assertIsEnabled()
        compose.onNodeWithText("Pending").assertDoesNotExist()
        compose.runOnIdle { assertEquals(listOf("First submission"), submissions) }
    }

    @Test
    fun readOnlyCardHasNoEditorSaveOrInsert() {
        var inserted: String? = null
        var saved: String? = null
        compose.setContent {
            MaterialTheme {
                NativeDraftBlockCard(block, false, { inserted = it }) { saved = it; null }
            }
        }
        compose.onNodeWithText("First draft").assertIsDisplayed()
        compose.onNodeWithTag("native-draft-block-text").assertDoesNotExist()
        compose.onNodeWithTag("native-draft-block-save").assertDoesNotExist()
        compose.onNodeWithTag("native-draft-block-use").assertDoesNotExist()
        compose.runOnIdle {
            assertNull(inserted)
            assertNull(saved)
        }
    }
}
