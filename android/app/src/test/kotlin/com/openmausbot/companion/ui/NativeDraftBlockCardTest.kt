// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusManager
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.core.DraftBlockEditorIdentity
import com.openmausbot.companion.core.Message
import kotlinx.coroutines.CompletableDeferred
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
    fun scrollingAwayRetainsUnsavedTextAndLegacyReceiptOnlyForTheCurrentEditor() {
        val owner = mutableStateOf(DraftBlockEditorIdentity("computer", 1))
        val posted = mutableListOf<String>()
        val revision = mutableStateOf(0L)
        val reply = CompletableDeferred<DraftBlockSaveReceipt>()
        lateinit var current: DraftBlockEditors
        var disposed = 0
        lateinit var focus: FocusManager
        compose.setContent {
            focus = LocalFocusManager.current
            val currentOwner = owner.value
            val editors = rememberDraftBlockEditors(currentOwner, "thread", revision.value)
            current = editors
            MaterialTheme {
                CompositionLocalProvider(LocalDraftBlockEditors provides editors) {
                    LazyColumn(Modifier.testTag("draft-list").height(480.dp)) {
                        item(key = "article") {
                            DisposableEffect(Unit) { onDispose { disposed++ } }
                            NativeDraftBlockCard(block, true, null, "article", currentOwner, "thread") {
                                posted.add(it)
                                reply.await()
                            }
                        }
                        items(100) { Spacer(Modifier.height(96.dp)) }
                    }
                }
            }
        }
        fun scrollAwayAndBack() {
            val prior = compose.runOnIdle { focus.clearFocus(force = true); disposed }
            compose.onNodeWithTag("draft-list").performScrollToIndex(98)
            compose.waitForIdle()
            compose.runOnIdle {
                check(disposed > prior)
                current.retain(emptyList())
            }
            compose.onNodeWithTag("draft-list").performScrollToIndex(0)
            compose.waitForIdle()
        }
        val field = compose.onNodeWithTag("native-draft-block-text")
        val saveButton = compose.onNodeWithTag("native-draft-block-save")
        val local = "Nội dung chưa lưu 🌙"
        field.performTextReplacement(local)
        scrollAwayAndBack()
        field.assertTextContains(local)
        saveButton.assertIsEnabled().performClick()
        saveButton.assertIsNotEnabled()
        scrollAwayAndBack()
        saveButton.assertIsNotEnabled()
        compose.runOnIdle {
            assertEquals(listOf(local), posted)
            reply.complete(DraftBlockSaveReceipt(true))
        }
        compose.waitForIdle()
        field.assertIsEnabled()
        compose.runOnIdle { check(current.editor("article", block).edit.value.awaitingConfirmation) }
        scrollAwayAndBack()
        field.assertIsEnabled().assertTextContains(local)
        saveButton.assertIsNotEnabled()
        compose.runOnIdle { owner.value = DraftBlockEditorIdentity("computer", 2) }
        field.assertTextContains(block.text)
        saveButton.assertDoesNotExist()
        field.performTextReplacement("Second edit")
        compose.runOnIdle { owner.value = DraftBlockEditorIdentity("other", 2) }
        field.assertTextContains(block.text)
        saveButton.assertDoesNotExist()
        field.performTextReplacement("Cleared edit")
        compose.runOnIdle { revision.value++ }
        field.assertTextContains(block.text)
        saveButton.assertDoesNotExist()
        compose.runOnIdle { assertEquals(listOf(local), posted) }
    }

    @Test
    fun replacingTheDraftWithPlainTextDropsEvenADirtyEditor() {
        lateinit var editors: DraftBlockEditors
        compose.setContent {
            editors = rememberDraftBlockEditors(DraftBlockEditorIdentity("computer", 1), "thread")
        }
        compose.runOnIdle {
            val first = editors.editor("article", block)
            first.edit.value = first.edit.value.copy(text = "Private notes")
            editors.retain(emptyList())
            assertEquals("Private notes", editors.editor("article", block).edit.value.text)
            editors.retain(listOf(Message(id = "article", role = Message.Role.BOT, kind = Message.Kind.TEXT, at = 1.0)))
            assertEquals(block.text, editors.editor("article", block).edit.value.text)
        }
    }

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
