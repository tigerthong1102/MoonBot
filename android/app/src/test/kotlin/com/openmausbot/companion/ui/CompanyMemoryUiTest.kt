package com.openmausbot.companion.ui

import android.app.Activity
import android.content.Intent
import android.net.Uri
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.core.app.ActivityOptionsCompat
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
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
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
                        }, registration = { _, _, _ -> error("No implicit registration read") }, memory = access) {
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

    @Test fun duplicateSourcesKeepTheirNumberInDeleteConfirmationWithOnlyAffectedCompanies() {
        val first = MemoryItem.new(hq.id).copy(key = "10000000-0000-4000-8000-000000000001", revision = 1,
            title = "Hours", note = "Weekdays")
        val second = first.copy(key = "10000000-0000-4000-8000-000000000002", note = "Weekends",
            companyIds = listOf(hq.id, shop.id))
        val unique = first.copy(key = "10000000-0000-4000-8000-000000000003", title = "Contact")
        val unrelated = hq.copy(id = "branch", work = emptyList())
        var current = page.copy(companies = listOf(hq, shop, unrelated), items = listOf(second, first, unique))
        val deleted = mutableListOf<MemoryItem>()
        mount { _, request ->
            when (request) {
                MemoryRequest.Load -> current
                is MemoryRequest.Delete -> {
                    deleted.add(request.item)
                    current = current.copy(items = current.items - request.item)
                    MemoryResult.Deleted
                }
                else -> error("Unexpected operation")
            }
        }
        fun dialogText(text: String) = compose.onNode(hasText(text) and hasAnyAncestor(isDialog()))
        node("list").performScrollToNode(hasText("Contact"))
        compose.onNodeWithText("Contact").assertIsDisplayed()
        node("list").performScrollToNode(hasText("#1 · Hours"))
        compose.onNodeWithText("#1 · Hours").assertIsDisplayed()
        node("list").performScrollToNode(hasText("#2 · Hours"))
        compose.onNodeWithText("#2 · Hours").performClick()
        node("title").assertTextContains("Hours")
        node("note").assertTextContains("Weekends")
        click("delete")
        dialogText("#2 · Hours").assertIsDisplayed()
        dialogText("#1 · Hours").assertDoesNotExist()
        dialogText("#2 · Orchard").assertIsDisplayed()
        dialogText("Shop").assertIsDisplayed()
        dialogText("#1 · Orchard").assertDoesNotExist()
        compose.onNodeWithText(second.key, substring = true).assertDoesNotExist()
        dialogText(compose.activity.getString(R.string.ui_cancel)).performClick()
        assertTrue(deleted.isEmpty())
        click("delete")
        node("delete-confirm").performClick()
        compose.onNodeWithText("Hours").performScrollTo().assertIsDisplayed()
        assertEquals(listOf(second), deleted)
        assertEquals(listOf(first, unique), current.items)
    }

    @Test fun confirmedAttachmentCanCloseDuringSlowRefreshWithoutResubmitting() {
        val bytes = "Weekdays".encodeToByteArray()
        val file = MemoryAttachment(MemoryFile("Hours.txt", "text/plain", bytes.size), bytes)
        val receipt = CompletableDeferred<Unit>()
        var current = page
        var writes = 0
        var loads = 0
        var cancelled = false
        mount { _, request ->
            when (request) {
                MemoryRequest.Load -> {
                    loads++
                    if (loads == 2) {
                        try { awaitCancellation() } finally { cancelled = true }
                    }
                    current
                }
                is MemoryRequest.Save -> {
                    writes++
                    assertEquals(file, request.replacement)
                    receipt.await()
                    val saved = request.item.copy(key = "saved", revision = 1, file = file.file)
                    current = page.copy(items = listOf(saved))
                    saved
                }
                else -> error("Unexpected operation")
            }
        }
        click("add")
        compose.runOnIdle { drafts.memories[hq.id] = MemoryDraft(MemoryItem.new(hq.id)).attach(file) }
        node("save").performScrollTo().assertIsEnabled().performClick()
        val close = compose.onNodeWithContentDescription(compose.activity.getString(R.string.ui_close))
        close.assertIsNotEnabled()
        node("stop").assertIsEnabled()
        compose.runOnIdle { receipt.complete(Unit) }
        compose.onNodeWithText(compose.activity.getString(R.string.ui_ken_status_updated)).assertIsDisplayed()
        compose.onNodeWithText(compose.activity.getString(R.string.company_write_uncertain)).assertDoesNotExist()
        node("stop").assertDoesNotExist()
        node("save").assertDoesNotExist()
        assertFalse(drafts.edited)
        assertEquals(2, loads)
        assertFalse(cancelled)
        close.assertIsEnabled().performClick()
        compose.onNodeWithTag("companySummary").assertDoesNotExist()
        compose.runOnIdle { assertTrue(cancelled) }
        open()
        compose.onNodeWithText("Hours").performScrollTo().assertIsDisplayed()
        assertEquals(3, loads)
        assertEquals(1, writes)
    }

    @Test fun confirmedSaveSurvivesChangedPageAndOfflineRefreshWithoutResubmission() {
        checkConfirmedRefresh(deleting = false, failures = listOf(APIError.Status(409, "opc_changed"), java.io.IOException()))
    }

    @Test fun confirmedDeleteSurvivesOfflineRefreshAndChangedPageWithoutResubmission() {
        checkConfirmedRefresh(deleting = true, failures = listOf(java.io.IOException(), APIError.Status(409, "opc_changed")))
    }

    private fun checkConfirmedRefresh(deleting: Boolean, failures: List<Exception>) {
        val previous = MemoryItem.new(hq.id).copy(key = "saved", revision = 1, title = "Hours", note = "Weekdays")
        var current = page.copy(items = listOf(previous))
        var writes = 0
        var loads = 0
        mount { _, request ->
            when (request) {
                MemoryRequest.Load -> {
                    loads++
                    if (loads > 1) failures.getOrNull(loads - 2)?.let { throw it }
                    current
                }
                is MemoryRequest.Save -> {
                    assertFalse(deleting)
                    writes++
                    assertEquals(previous.copy(title = "New hours"), request.item)
                    val saved = request.item.copy(revision = 2)
                    current = page.copy(items = listOf(saved))
                    saved
                }
                is MemoryRequest.Delete -> {
                    assertTrue(deleting)
                    writes++
                    assertEquals(previous, request.item)
                    current = page
                    MemoryResult.Deleted
                }
                else -> error("Unexpected transfer")
            }
        }
        compose.onNodeWithText("Hours").performScrollTo().performClick()
        if (deleting) {
            click("delete")
            node("delete-confirm").performClick()
        } else {
            node("title").performScrollTo().performTextReplacement("New hours")
            click("save")
        }
        for (attempt in failures.indices) {
            compose.onNodeWithText(compose.activity.getString(R.string.ui_ken_status_updated)).assertExists()
            compose.onNodeWithText(compose.activity.getString(R.string.workspace_resource_unavailable)).assertExists()
            compose.onNodeWithText(compose.activity.getString(R.string.company_registration_changed)).assertDoesNotExist()
            compose.onNodeWithText(compose.activity.getString(R.string.company_write_uncertain)).assertDoesNotExist()
            compose.onNodeWithText("Hours").assertDoesNotExist()
            for (tag in listOf("add", "save", "delete", "stop")) node(tag).assertDoesNotExist()
            assertFalse(drafts.edited)
            assertEquals(1, writes)
            assertEquals(attempt + 2, loads)
            click("refresh")
        }
        val result = if (deleting) compose.activity.getString(R.string.company_memory_empty) else "New hours"
        compose.onNodeWithText(result).performScrollTo().assertIsDisplayed()
        compose.onNodeWithText(compose.activity.getString(R.string.workspace_resource_unavailable)).assertDoesNotExist()
        assertEquals(failures.size + 2, loads)
        assertEquals(1, writes)
    }

    @Test fun historyChangeDuringConfirmedDeleteRefreshStillClosesThePreviousWorkspace() {
        val previous = MemoryItem.new(hq.id).copy(key = "saved", revision = 1, title = "Hours", note = "Weekdays")
        var writes = 0
        mount { _, request ->
            when (request) {
                MemoryRequest.Load -> {
                    if (writes > 0) throw APIError.Status(409, "history_changed")
                    page.copy(items = listOf(previous))
                }
                is MemoryRequest.Delete -> {
                    writes++
                    MemoryResult.Deleted
                }
                else -> error("Unexpected operation")
            }
        }
        compose.onNodeWithText("Hours").performScrollTo().performClick()
        click("delete")
        node("delete-confirm").performClick()
        compose.onNodeWithTag("companySummary").assertDoesNotExist()
        node("refresh").assertDoesNotExist()
        assertNull(drafts.scopeKey)
        assertEquals(1, writes)
    }

    @Test fun pausedCompanyAddedOnlyToADraftCanBeRemovedAfterTheAppResumes() {
        resumeWithUnavailableShop(missing = false)
    }

    @Test fun missingCompanyRequiresExplicitRemovalOfWorkWithUnknownOwnership() {
        resumeWithUnavailableShop(missing = true)
    }

    private fun resumeWithUnavailableShop(missing: Boolean) {
        var current = page
        val saves = mutableListOf<MemoryItem>()
        mount { _, request ->
            when (request) {
                MemoryRequest.Load -> current
                is MemoryRequest.Save -> {
                    saves.add(request.item)
                    val saved = request.item.copy(key = "key", revision = 1)
                    current = current.copy(items = listOf(saved))
                    saved
                }
                else -> error("Unexpected operation")
            }
        }
        click("add")
        node("title").performTextInput("Opening hours")
        node("note").performScrollTo().performTextInput("Weekdays")
        click("companies")
        compose.onNodeWithText("Shop").performClick()
        node("scope-done").performClick()
        click("work")
        compose.onNodeWithText("Orchard · Stock check").performClick()
        compose.onNodeWithText("Shop · Welcome desk").performClick()
        node("scope-done").performClick()
        click("approve")
        node("save").performScrollTo().assertIsEnabled()
        compose.runOnIdle {
            owner.lifecycle.currentState = Lifecycle.State.STARTED
            current = page.copy(companies = if (missing) listOf(hq) else listOf(hq, shop.copy(paused = true)))
        }
        compose.onNodeWithTag("companySummary").assertDoesNotExist()
        compose.runOnIdle { owner.lifecycle.currentState = Lifecycle.State.RESUMED }
        open()
        node("save").performScrollTo().assertIsNotEnabled()
        val label = if (missing) compose.activity.getString(R.string.routine_calendar_unknown) else "Shop"
        node("remove-unavailable-companies").performScrollTo().assertTextContains(label, substring = true).performClick()
        node("remove-unavailable-companies").assertDoesNotExist()
        node("approve").assertIsOff()
        if (missing) {
            node("save").performScrollTo().assertIsNotEnabled()
            compose.runOnIdle { assertEquals(listOf("stock", "desk"), drafts.memories.getValue(hq.id).item.workIds) }
            click("remove-unavailable-work")
        }
        node("remove-unavailable-work").assertDoesNotExist()
        assertTrue(saves.isEmpty())
        node("save").performScrollTo().assertIsEnabled().performClick()
        compose.onNodeWithText("Opening hours").performScrollTo().assertIsDisplayed()
        assertEquals(MemoryItem.new(hq.id).copy(title = "Opening hours", note = "Weekdays", workIds = listOf("stock")), saves.single())
    }

    @Test fun removingAPausedCompanyRequiresSeparateConfirmationToDropHiddenSavedWork() {
        val prior = MemoryItem.new(hq.id).copy(key = "saved", revision = 1, title = "Hours", note = "Weekdays",
            approved = true, workIds = listOf("stock", "ken"))
        val full = hq.copy(work = hq.work + listOf(CompanyMemory.Work("ken", "Plan"), CompanyMemory.Work("new", "Draft task")))
        var current = page.copy(companies = listOf(full, shop), items = listOf(prior))
        val saves = mutableListOf<MemoryItem>()
        mount { _, request ->
            when (request) {
                MemoryRequest.Load -> current
                is MemoryRequest.Save -> {
                    saves.add(request.item)
                    val saved = request.item.copy(revision = 2)
                    current = current.copy(items = listOf(saved))
                    saved
                }
                else -> error("Unexpected operation")
            }
        }
        compose.onNodeWithText("Hours").performScrollTo().performClick()
        node("note").performScrollTo().performTextReplacement("Weekends")
        click("companies")
        compose.onNodeWithText("Shop").performClick()
        node("scope-done").performClick()
        click("work")
        compose.onNodeWithText("Orchard · Draft task").performClick()
        compose.onNodeWithText("Shop · Welcome desk").performClick()
        node("scope-done").performClick()
        click("approve")
        compose.runOnIdle {
            owner.lifecycle.currentState = Lifecycle.State.STARTED
            current = current.copy(companies = listOf(hq, shop.copy(paused = true)))
        }
        compose.onNodeWithTag("companySummary").assertDoesNotExist()
        compose.runOnIdle { owner.lifecycle.currentState = Lifecycle.State.RESUMED }
        open()
        click("remove-unavailable-companies")
        node("approve").assertIsOff()
        node("save").performScrollTo().assertIsNotEnabled()
        compose.runOnIdle { assertEquals(prior.workIds + "new", drafts.memories.getValue(hq.id).item.workIds) }
        click("approve")
        click("remove-unavailable-work")
        node("approve").assertIsOff()
        assertTrue(saves.isEmpty())
        node("save").performScrollTo().assertIsEnabled().performClick()
        compose.onNodeWithText("Hours").performScrollTo().assertIsDisplayed()
        assertEquals(prior.copy(note = "Weekends", workIds = listOf("stock"), approved = false), saves.single())
    }

    @Test fun rejectedCreateCanRecoverAPausedCompanyEvenIfAnotherSourceHasTheSameTitle() {
        var current = page
        var writes = 0
        mount { _, request ->
            if (request is MemoryRequest.Save) {
                writes++
                val other = MemoryItem.new(hq.id).copy(key = "other", revision = 1, title = "Hours", note = "Other")
                current = page.copy(companies = listOf(hq, shop.copy(paused = true)), items = listOf(other))
                throw APIError.Status(409, "opc_paused")
            }
            current
        }
        click("add")
        node("title").performTextInput("Hours")
        node("note").performScrollTo().performTextInput("Weekdays")
        click("companies")
        compose.onNodeWithText("Shop").performClick()
        node("scope-done").performClick()
        click("approve")
        click("save")
        click("refresh")
        click("remove-unavailable-companies")
        node("note").assertTextContains("Weekdays")
        node("approve").assertIsOff()
        node("save").performScrollTo().assertIsEnabled()
        assertEquals(1, writes)
    }

    @Test fun rejectedSizeLimitAllowsCorrectionDespiteANewMatchingTitle() {
        correctRejectedCreate(APIError.Status(409, "opc_limit"), R.string.company_memory_limit)
    }

    @Test fun rejectedSensitiveSourceReturnsToPrivateDespiteANewMatchingTitle() {
        correctRejectedCreate(APIError.Status(400, "opc_sensitive"), R.string.company_memory_sensitive)
    }

    private fun correctRejectedCreate(failure: APIError.Status, message: Int) {
        var current = page
        var writes = 0
        mount { _, request ->
            if (request is MemoryRequest.Save) {
                writes++
                val other = MemoryItem.new(hq.id).copy(key = "other", revision = 1, title = "Hours", note = "Other")
                current = page.copy(items = listOf(other))
                throw failure
            }
            current
        }
        click("add")
        node("title").performTextInput("Hours")
        node("note").performScrollTo().performTextInput("Weekdays")
        click("approve")
        click("save")
        compose.onNodeWithText(compose.activity.getString(message)).assertExists()
        click("refresh")
        node("note").assertTextContains("Weekdays")
        if (failure.code == 400) node("approve").assertIsOff()
        node("note").performScrollTo().performTextReplacement("Monday")
        node("approve").assertIsOff()
        node("save").performScrollTo().assertIsEnabled()
        assertEquals(1, writes)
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
                        }, registration = { company, _, _ ->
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

    private class PickerRegistry : ActivityResultRegistry(), ActivityResultRegistryOwner {
        override val activityResultRegistry: ActivityResultRegistry get() = this
        val launches = mutableListOf<Int>()
        override fun <I, O> onLaunch(
            requestCode: Int, contract: ActivityResultContract<I, O>, input: I, options: ActivityOptionsCompat?,
        ) {
            assertEquals(Intent.ACTION_OPEN_DOCUMENT, (input as Intent).action)
            launches += requestCode
        }
    }

    @Test fun pickerSurvivesReconnectAndAbandonedResultsCannotCompleteTheNextRequest() {
        val registry = PickerRegistry()
        val mounted = mutableStateOf(true)
        val attempt = mutableStateOf(1)
        val item = MemoryItem.new(hq.id).copy(title = "Unsaved title")
        drafts.authorize(scope, CompanyIndex(1, listOf(CompanyIndex.Entry(hq.id, hq.name)), false))
        drafts.memories[hq.id] = MemoryDraft(item)
        compose.runOnUiThread { owner.lifecycle.currentState = Lifecycle.State.RESUMED }
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides registry, LocalLifecycleOwner provides owner) {
                if (mounted.value) {
                    val launch = rememberCompanyFileLauncher(drafts)
                    key(attempt.value) {
                        androidx.compose.material3.Button(onClick = { launch(hq.id, item, false) }) {
                            androidx.compose.material3.Text("Attach")
                        }
                    }
                }
            }
        }
        val attach = compose.onNodeWithText("Attach")
        attach.performClick()
        compose.runOnIdle {
            owner.lifecycle.currentState = Lifecycle.State.STARTED
            attempt.value++
        }
        compose.runOnIdle {
            assertTrue(registry.dispatchResult(registry.launches.single(), Activity.RESULT_CANCELED, null))
            assertEquals(hq.id, drafts.files.returned?.company)
            drafts.files.clear()
            owner.lifecycle.currentState = Lifecycle.State.RESUMED
        }
        attach.performClick()
        compose.runOnIdle { mounted.value = false }
        attach.assertDoesNotExist()
        compose.runOnIdle { mounted.value = true }
        attach.performClick()
        compose.runOnIdle {
            assertEquals(3, registry.launches.size)
            val stale = Intent().setData(Uri.parse("content://fixture/old"))
            registry.dispatchResult(registry.launches[1], Activity.RESULT_OK, stale)
            assertNull(drafts.files.returned)
            val fresh = Intent().setData(Uri.parse("content://fixture/new"))
            assertTrue(registry.dispatchResult(registry.launches[2], Activity.RESULT_OK, fresh))
            assertEquals(fresh.data, drafts.files.returned?.uri)
            assertEquals(item, drafts.memories[hq.id]?.item)
        }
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

    @Test fun removedSourceShowsOnlyTheManuallyEditedTitleUntilDiscarded() {
        reviewPrivateChanges(removed = true)
    }

    @Test fun changedSourceShowsOnlyTheManuallyEditedTitleUntilDiscarded() {
        reviewPrivateChanges(removed = false)
    }

    @Test fun onlyPermissionChangedBeforeAnotherSessionReplacedTheSource() {
        val previous = MemoryItem.new(hq.id).copy(key = "saved", revision = 1, title = "Guide", note = "Former notes", approved = true)
        var current = page.copy(items = listOf(previous))
        mount { _, request ->
            assertEquals(MemoryRequest.Load, request)
            current
        }
        compose.onNodeWithText(previous.title).performScrollTo().performClick()
        click("approve")
        compose.runOnIdle {
            owner.lifecycle.currentState = Lifecycle.State.STARTED
            current = page.copy(items = listOf(previous.copy(revision = 2, note = "Revised")))
        }
        compose.onNodeWithTag("companySummary").assertDoesNotExist()
        compose.runOnIdle { owner.lifecycle.currentState = Lifecycle.State.RESUMED }
        open()
        compose.onNodeWithText(compose.activity.getString(R.string.ui_ken_status_updated), substring = true).assertExists()
        compose.onNodeWithText(compose.activity.getString(R.string.company_index_review_only)).assertDoesNotExist()
        compose.onNodeWithText(compose.activity.getString(R.string.draft_block_title)).assertDoesNotExist()
        node("note").assertDoesNotExist()
        node("save").assertDoesNotExist()
        node("cancel").assertExists()
    }

    private fun reviewPrivateChanges(removed: Boolean) {
        val previous = MemoryItem.new(hq.id).copy(key = "saved", revision = 1, title = "Former title",
            note = "Former notes", location = "Former office", file = MemoryFile("Former.txt", "text/plain", 4),
            companyIds = listOf(hq.id, shop.id), approved = true)
        val fresh = previous.copy(revision = 2, title = "Changed remotely", note = "", location = "New office",
            file = null, approved = false, companyIds = listOf(hq.id))
        var current = page.copy(items = listOf(previous))
        mount { _, request ->
            assertEquals(MemoryRequest.Load, request)
            current
        }
        compose.onNodeWithText(previous.title).performScrollTo().performClick()
        node("title").performScrollTo().performTextReplacement("My unsaved title")
        node("approve").assertIsOn()
        compose.runOnIdle {
            owner.lifecycle.currentState = Lifecycle.State.STARTED
            current = if (removed) page else page.copy(items = listOf(fresh))
        }
        compose.onNodeWithTag("companySummary").assertDoesNotExist()
        compose.runOnIdle { owner.lifecycle.currentState = Lifecycle.State.RESUMED }
        open()
        fun checkPrivateDraft() {
            node("title").assertTextEquals("My unsaved title")
            for (tag in listOf("note", "location", "approve", "kind", "companies", "work", "export", "attach", "save", "delete")) {
                node(tag).assertDoesNotExist()
            }
            for (value in listOf(previous.title, previous.note, previous.location, "Former.txt", fresh.title, fresh.location,
                compose.activity.getString(R.string.company_registration_changed))) {
                compose.onNodeWithText(value, substring = true).assertDoesNotExist()
            }
            assertTrue(drafts.edited)
        }
        checkPrivateDraft()
        click("cancel")
        compose.onNodeWithTag("discard-edits-cancel").performClick()
        checkPrivateDraft()
        click("back")
        compose.onNodeWithTag("company-memory").performScrollTo().performClick()
        checkPrivateDraft()
        click("cancel")
        compose.onNodeWithTag("discard-edits-confirm").performClick()
        val result = if (removed) compose.activity.getString(R.string.company_memory_empty) else fresh.title
        compose.onNodeWithText(result).performScrollTo().assertIsDisplayed()
        assertFalse(drafts.edited)
    }

    @Test fun removedSourceNeverRestoresFieldsEditedOnlyAroundTheirEdges() {
        val previous = MemoryItem.new(hq.id).copy(key = "saved", revision = 1, title = "Former title",
            note = "Former notes", location = "Former office", approved = true)
        var current = page.copy(items = listOf(previous))
        mount { _, request ->
            assertEquals(MemoryRequest.Load, request)
            current
        }
        compose.onNodeWithText(previous.title).performScrollTo().performClick()
        node("title").performScrollTo().performTextReplacement(" ${previous.title} ")
        node("note").performScrollTo().performTextReplacement("\n${previous.note} ")
        node("location").performScrollTo().performTextReplacement(" ${previous.location} ")
        compose.runOnIdle {
            owner.lifecycle.currentState = Lifecycle.State.STARTED
            current = page
        }
        compose.onNodeWithTag("companySummary").assertDoesNotExist()
        compose.runOnIdle { owner.lifecycle.currentState = Lifecycle.State.RESUMED }
        open()
        node("cancel").assertExists()
        for (tag in listOf("title", "note", "location", "save", "approve")) node(tag).assertDoesNotExist()
        for (value in listOf(previous.title, previous.note, previous.location, compose.activity.getString(R.string.draft_block_title))) {
            compose.onNodeWithText(value, substring = true).assertDoesNotExist()
        }
    }

    @Test fun lostSourcePreservesManualNotesAndLocationButNotARevertedTitle() {
        val previous = MemoryItem.new(hq.id).copy(key = "saved", revision = 1, title = "Original", note = "Prior note",
            location = "Prior address", approved = true)
        var current = page.copy(items = listOf(previous))
        mount { _, request ->
            assertEquals(MemoryRequest.Load, request)
            current
        }
        compose.onNodeWithText(previous.title).performScrollTo().performClick()
        node("title").performScrollTo().performTextReplacement("Temporary")
        node("note").performScrollTo().performTextReplacement("My new note")
        node("location").performScrollTo().performTextReplacement("My new address")
        node("title").performScrollTo().performTextReplacement(previous.title)
        compose.runOnIdle {
            owner.lifecycle.currentState = Lifecycle.State.STARTED
            current = page
        }
        compose.onNodeWithTag("companySummary").assertDoesNotExist()
        compose.runOnIdle { owner.lifecycle.currentState = Lifecycle.State.RESUMED }
        open()
        node("title").assertDoesNotExist()
        node("note").assertTextEquals("My new note")
        node("location").assertTextEquals("My new address")
        node("save").assertDoesNotExist()
        node("approve").assertDoesNotExist()
        compose.onNodeWithText(previous.note, substring = true).assertDoesNotExist()
        compose.onNodeWithText(previous.location, substring = true).assertDoesNotExist()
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
        node("remove-unavailable-companies").assertDoesNotExist()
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
