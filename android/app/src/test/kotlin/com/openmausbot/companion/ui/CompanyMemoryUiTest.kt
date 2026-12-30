package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.compose.LocalLifecycleOwner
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
@Config(sdk = [34], qualifiers = "en-w390dp-h844dp-mdpi")
@OptIn(ExperimentalTestApi::class)
class CompanyMemoryUiTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>(
        effectContext = object : MotionDurationScale { override val scaleFactor = 0f },
    )
    private val drafts = CompanyDraftBuffer()
    private val owner = object : LifecycleOwner { override val lifecycle = LifecycleRegistry.createUnsafe(this) }
    private val hq = CompanyMemory.Company("hq", "Orchard", false, listOf(CompanyMemory.Work("stock", "Stock check")))
    private val shop = CompanyMemory.Company("shop", "Shop", false, listOf(CompanyMemory.Work("desk", "Welcome desk")))
    private val paused = CompanyMemory.Company("old", "Closed", true, emptyList())
    private val page = CompanyMemory(hq.id, listOf(hq, shop, paused), emptyList())
    private val record = CompanyRecord("hq", "Orchard", 3, false, false, true, emptyList(), emptyList(),
        registrationAvailable = true)
    private var scope = "owner"
    private var openings = 0
    private var reads = 0

    private fun node(tag: String) = compose.onNodeWithTag("memory-$tag")
    private fun click(tag: String) = node(tag).performScrollTo().performClick()
    private fun open() {
        compose.onNodeWithTag("my-company").performClick()
        compose.onNodeWithText("Orchard").performClick()
        compose.onNodeWithTag("company-pause").assertDoesNotExist()
        compose.onNodeWithTag("company-memory").performScrollTo().performClick()
    }

    private fun mount(access: CompanyMemoryAccess) {
        val scene = WiringScene()
        compose.runOnUiThread { owner.lifecycle.currentState = Lifecycle.State.RESUMED }
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment, LocalLifecycleOwner provides owner) {
                CompanionTheme(darkTheme = false) {
                    CompanySummaryPanel(current = { true }, draft = drafts) {
                        openings++
                        CompanyAccess.Granted(scope, perform = {
                            assertEquals(CompanyOperation.Read(hq.id), it)
                            reads++
                            record.copy(hasRemaining = true)
                        }, registration = { _, _ -> error("No implicit registration read") }, memory = access) {
                            CompanyIndex(1, listOf(CompanyIndex.Entry(hq.id, hq.name)), false, profilesOnly = true)
                        }
                    }
                }
            }
        }
        open()
    }

    @Test fun withdrawingApprovalForRetiredWorkKeepsTheTargetWithoutAScopeWarning() {
        val prior = MemoryItem.new("hq").copy(key = "key", revision = 1, title = "Hours", note = "Weekdays",
            approved = true, workIds = listOf("retired"))
        var current = prior
        mount { _, request ->
            when (request) {
                MemoryRequest.Load -> page.copy(items = listOf(current))
                is MemoryRequest.Save -> {
                    assertNull(request.replacement)
                    assertEquals(prior.copy(approved = false), request.item)
                    current = request.item.copy(revision = 2)
                    current
                }
                else -> error("Unexpected operation")
            }
        }
        compose.onNodeWithText("Hours").performScrollTo().performClick()
        node("approve").performScrollTo().assertIsOn().performClick()
        compose.onNodeWithText(compose.activity.getString(R.string.company_memory_scope)).assertDoesNotExist()
        node("save").performScrollTo().assertIsEnabled().performClick()
        compose.onNodeWithText("Hours").performScrollTo().assertIsDisplayed()
        assertEquals(prior.copy(approved = false, revision = 2), current)
    }

    @Test fun multipleCompaniesAndWorkRequireExplicitApprovalAndDeleteConfirmation() {
        var current = page
        val actions = mutableListOf<MemoryRequest>()
        mount { id, request ->
            assertEquals(hq.id, id)
            actions.add(request)
            when (request) {
                MemoryRequest.Load -> current
                is MemoryRequest.Save -> {
                    val saved = request.item.copy(key = "key", revision = request.item.revision + 1)
                    current = page.copy(items = listOf(saved))
                    saved
                }
                is MemoryRequest.Delete -> {
                    assertEquals(current.items.single(), request.item)
                    current = page
                    MemoryResult.Deleted
                }
                else -> error("Unexpected download")
            }
        }
        node("add").assertIsEnabled()
        assertEquals(listOf<MemoryRequest>(MemoryRequest.Load), actions)
        click("add")
        node("title").performTextInput("Opening hours")
        node("note").performScrollTo().performTextInput("Weekdays")
        node("location").performScrollTo().performTextInput("District 1")
        node("approve").performScrollTo().assertIsOff().performClick()
        click("companies")
        compose.onNodeWithText("Closed").assertDoesNotExist()
        compose.onNodeWithText("Shop").performClick()
        node("scope-done").performClick()
        node("approve").assertIsOff()
        click("approve")
        click("work")
        node("all-work").assertIsOn()
        compose.onNodeWithText("Orchard · Stock check").performClick()
        node("all-work").assertIsOff()
        node("scope-done").performClick()
        node("approve").assertIsOff()
        node("save").performScrollTo().assertIsNotEnabled()
        click("work")
        compose.onNodeWithText("Shop · Welcome desk").performClick()
        node("scope-done").performClick()
        click("approve")
        click("save")
        compose.onNodeWithText("Opening hours").performScrollTo().assertIsDisplayed()
        val saved = current.items.single()
        assertEquals(listOf("hq", "shop"), saved.companyIds)
        assertEquals(listOf("stock", "desk"), saved.workIds)
        assertTrue(saved.approved)
        assertFalse(drafts.edited)
        compose.onNodeWithText("Opening hours").performScrollTo().performClick()
        node("note").performScrollTo().performTextReplacement("Updated note")
        node("approve").assertIsOff()
        click("save")
        compose.onNodeWithText("Opening hours").performScrollTo().assertIsDisplayed()
        assertEquals(2L, current.items.single().revision)
        assertFalse(current.items.single().approved)
        compose.onNodeWithText("Opening hours").performScrollTo().performClick()
        click("delete")
        compose.onNodeWithText(compose.activity.getString(R.string.company_memory_delete)).assertExists()
        assertTrue(actions.none { it is MemoryRequest.Delete })
        node("delete-confirm").performClick()
        compose.onNodeWithText(compose.activity.getString(R.string.company_memory_empty)).assertExists()
        assertEquals(1, actions.count { it is MemoryRequest.Delete })
        assertEquals(4, actions.count { it == MemoryRequest.Load })
        assertTrue(current.items.isEmpty())
    }

    @Test fun optionalProfilePermissionNeverUnlocksPriorWork() {
        val scene = WiringScene()
        val previous = CompanyRecord.Draft("old", "brief", "Earlier report", "review")
        var allowed = false
        var memoryReads = 0
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) {
                    CompanySummaryPanel(current = { true }, draft = drafts) {
                        CompanyAccess.Granted(scope, perform = {
                            assertEquals(CompanyOperation.Read(hq.id), it)
                            record.copy(stale = false, renameAvailable = true, tasks = listOf(previous), available = listOf("week"))
                        }, registration = { company, _ ->
                            CompanyRegistration(company, 0, null)
                        }, memory = { _, action ->
                            assertEquals(MemoryRequest.Load, action)
                            memoryReads++
                            page
                        }) {
                            CompanyIndex(1, listOf(CompanyIndex.Entry(hq.id, hq.name)), reviewOnly = true, profileAccess = allowed)
                        }
                    }
                }
            }
        }
        for (permitted in listOf(false, true)) {
            allowed = permitted
            compose.onNodeWithTag("my-company").performClick()
            val create = compose.onNodeWithTag("company-create")
            if (permitted) create.assertIsEnabled() else create.assertDoesNotExist()
            compose.onNodeWithText("Orchard").performClick()
            compose.onNodeWithText("Earlier report").performScrollTo().assertIsDisplayed()
            compose.onNodeWithTag("company-draft-week").assertDoesNotExist()
            compose.onNodeWithTag("company-pause").assertDoesNotExist()
            compose.onNodeWithText(compose.activity.getString(R.string.company_accept)).assertDoesNotExist()
            compose.onNodeWithText(compose.activity.getString(R.string.company_reject)).assertDoesNotExist()
            for (tag in listOf("company-registration", "company-memory", "company-rename")) {
                val entry = compose.onNodeWithTag(tag)
                if (permitted) entry.performScrollTo().assertIsEnabled() else entry.assertDoesNotExist()
            }
            if (permitted) {
                compose.onNodeWithTag("company-registration").performScrollTo().performClick()
                compose.onNodeWithTag("registration-name").assertIsEnabled()
                compose.onNodeWithTag("registration-back").performClick()
                compose.onNodeWithTag("company-memory").performScrollTo().performClick()
                node("add").assertIsEnabled()
            }
            compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_close)).performClick()
        }
        assertEquals(1, memoryReads)
    }

    @Test @Config(qualifiers = "en-w320dp-h568dp-mdpi")
    fun pickerRequiresFreshReadAndFailedSaveRetainsDraftWithoutAutomaticRetry() {
        var writes = 0
        val prior = MemoryItem.new(hq.id).copy(key = "old", revision = 1, title = "Hours", note = "Old hours")
        mount { _, request ->
            if (request is MemoryRequest.Save) {
                writes++
                throw java.io.IOException()
            }
            page.copy(items = listOf(prior))
        }
        click("add")
        node("title").performScrollTo().performTextInput("Hours")
        node("note").performScrollTo().performTextInput("Weekdays")
        compose.runOnIdle {
            val form = drafts.memories.getValue(hq.id)
            assertTrue(drafts.files.begin(scope, hq.id, form.item, false))
            owner.lifecycle.currentState = Lifecycle.State.STARTED
        }
        compose.onNodeWithTag("companySummary").assertDoesNotExist()
        compose.runOnIdle {
            drafts.files.finish(null)
            owner.lifecycle.currentState = Lifecycle.State.RESUMED
        }
        node("title").assertTextContains("Hours")
        assertEquals(2, openings)
        assertEquals(2, reads)
        click("save")
        click("refresh")
        node("note").assertTextContains("Weekdays")
        node("save").performScrollTo().assertIsEnabled()
        assertEquals(1, writes)
        click("cancel")
        compose.onNodeWithTag("discard-edits-cancel").performClick()
        node("note").assertTextContains("Weekdays")
        compose.runOnIdle {
            scope = "different"
            owner.lifecycle.currentState = Lifecycle.State.STARTED
            owner.lifecycle.currentState = Lifecycle.State.RESUMED
        }
        open()
        node("note").assertDoesNotExist()
        assertFalse(drafts.edited)
        assertEquals(1, writes)
    }

    @Test fun lostCreateReceiptAndNewMatchingKeyBlockDuplicateEvenAfterRefresh() {
        var writes = 0
        var current = page
        mount { _, request ->
            if (request is MemoryRequest.Save) {
                writes++
                current = page.copy(items = listOf(request.item.normalized.copy(key = "new", revision = 1)))
                throw java.io.IOException()
            }
            current
        }
        click("add")
        node("title").performScrollTo().performTextInput("Hours")
        node("note").performScrollTo().performTextInput("Weekdays")
        click("approve")
        click("save")
        click("refresh")
        node("save").assertDoesNotExist()
        node("note").assertTextContains("Weekdays")
        compose.onNodeWithText(compose.activity.getString(R.string.company_registration_changed)).assertExists()
        assertTrue(drafts.edited)
        click("cancel")
        compose.onNodeWithTag("discard-edits-confirm").performClick()
        compose.onNodeWithText("Hours").performScrollTo().assertIsDisplayed()
        assertEquals(1, writes)
        assertTrue(current.items.single().approved)
        assertFalse(drafts.edited)
    }

    @Test fun privateSkillExtractAndStalePickerCannotCarryApprovalOrCrossAccountBoundaries() {
        val text = "Measure stock"
        val file = MemoryAttachment(MemoryFile("SKILL.md", "text/markdown", text.length), text.encodeToByteArray())
        val form = MemoryDraft(MemoryItem.new("hq").copy(location = "HQ", approved = true)).attach(file)
        assertEquals("skill", form.item.kind)
        assertEquals(text, form.item.note)
        assertFalse(form.item.approved)
        val secretText = "password: sample"
        val blocked = MemoryAttachment(MemoryFile("note.txt", "text/plain", secretText.length), secretText.encodeToByteArray())
        assertTrue(MemoryDraft(MemoryItem.new("hq")).attach(blocked).item.note.isEmpty())
        val index = CompanyIndex(1, listOf(CompanyIndex.Entry("hq", "HQ")), false)
        drafts.authorize(scope, index)
        drafts.memories["hq"] = form
        assertTrue(drafts.edited)
        assertTrue(drafts.files.begin(scope, "hq", form.item, false))
        drafts.authorize("other", index)
        drafts.files.finish(null)
        assertNull(drafts.files.returned)
        assertFalse(drafts.edited)
        val uncertain = form.copy(attempted = emptySet())
        val match = form.item.copy(key = "saved", revision = 1, file = file.file)
        assertEquals(match, uncertain.conflictingItem(page.copy(items = listOf(match))))
    }

    @Test fun pausedLinkIsReadOnlyAndSensitiveNotesCannotBeApproved() {
        val item = MemoryItem.new("hq").copy(title = "Paused reference", key = "saved", revision = 1,
            companyIds = listOf("hq", "old"), note = "Old notes")
        mount { _, request ->
            assertEquals(MemoryRequest.Load, request)
            page.copy(items = listOf(item))
        }
        compose.onNodeWithText("Paused reference").performScrollTo().performClick()
        node("save").assertDoesNotExist()
        node("delete").assertDoesNotExist()
        node("note").assertTextContains("Old notes")
        click("cancel")
        click("add")
        node("title").performTextInput("Credential test")
        node("note").performScrollTo().performTextInput("password: sample")
        node("approve").performScrollTo().assertIsNotEnabled()
        click("cancel")
        compose.onNodeWithTag("discard-edits-confirm").performClick()
        node("add").assertIsEnabled()
        assertFalse(drafts.edited)
    }
}
