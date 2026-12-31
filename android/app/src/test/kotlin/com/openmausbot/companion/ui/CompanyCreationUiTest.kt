package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.openmausbot.companion.R
import com.openmausbot.companion.core.*
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "en-w320dp-h568dp-mdpi")
@OptIn(ExperimentalTestApi::class)
class CompanyCreationUiTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>(
        effectContext = object : MotionDurationScale { override val scaleFactor = 0f },
    )
    private val existing = CompanyIndex(1, listOf(CompanyIndex.Entry("a", "Orchard")), false)
    private val drafts = CompanyDraftBuffer().apply { authorize("owner", existing) }
    private var writes = 0

    private fun mount(index: CompanyIndex) {
        val scene = WiringScene()
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) {
                    CompanySummaryPanel(current = { true }, draft = drafts) {
                        CompanyAccess.Granted("owner", perform = {
                            writes++
                            error("Discard must not submit a company operation")
                        }) { index }
                    }
                }
            }
        }
        compose.onNodeWithTag("my-company").performClick()
    }

    private fun node(tag: String) = compose.onNodeWithTag("company-$tag")

    @Test fun backKeepsCreationAndConfirmedDiscardPreservesOtherDrafts() {
        val registration = CompanyRegistration("a", 3, BusinessRegistration("Orchard Legal"))
        val rename = CompanyOperation.Rename("a", 4, "New orchard")
        val memory = MemoryDraft(MemoryItem.new("a").copy(note = "Private note"))
        drafts.registrations["a"] = registration
        drafts.renames["a"] = rename
        drafts.memories["a"] = memory
        mount(existing)
        node("create").performClick()
        node("name").performTextInput("My draft")
        node("create-back").performScrollTo().performClick()
        node("create").assertTextContains(compose.activity.getString(R.string.ui_continue)).performClick()
        node("name").assertTextContains("My draft")
        node("create-discard").performScrollTo().performClick()
        compose.onNodeWithTag("discard-edits-cancel").performClick()
        node("name").assertTextContains("My draft")
        node("create-discard").performScrollTo().performClick()
        compose.onNodeWithTag("discard-edits-confirm").performClick()
        node("create").assertTextContains(compose.activity.getString(R.string.company_create))
        compose.runOnIdle {
            assertNull(drafts.input)
            assertEquals("owner", drafts.scopeKey)
            assertEquals(registration, drafts.registrations["a"])
            assertEquals(rename, drafts.renames["a"])
            assertEquals(memory, drafts.memories["a"])
            assertTrue(drafts.edited)
            assertEquals(0, writes)
        }
    }

    @Test fun possibleDuplicateStaysBlockedUntilTheCreationIsExplicitlyDiscarded() {
        val profile = CompanyProfileInput("Orchard", "Grow", "Books", "Readers", "Owner", stage = "new")
        drafts.input = profile
        drafts.beginCreate(profile, existing)
        mount(CompanyIndex(2, existing.companies + CompanyIndex.Entry("b", "Orchard"), false))
        node("create").performClick()
        node("preview").performScrollTo().assertIsNotEnabled()
        node("create-discard").performScrollTo().performClick()
        compose.onNodeWithTag("discard-edits-cancel").performClick()
        node("preview").performScrollTo().assertIsNotEnabled()
        node("create-discard").performScrollTo().performClick()
        compose.onNodeWithTag("discard-edits-confirm").performClick()
        node("create").assertTextContains(compose.activity.getString(R.string.company_create))
        compose.runOnIdle {
            assertNull(drafts.input)
            assertFalse(drafts.uncertain)
            assertFalse(drafts.edited)
            assertEquals(0, writes)
        }
    }
}
