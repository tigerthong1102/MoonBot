package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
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
class CompanyRegistrationUiTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>(
        effectContext = object : MotionDurationScale { override val scaleFactor = 0f },
    )
    private val index = CompanyIndex(2, listOf(CompanyIndex.Entry("a", "Orchard"), CompanyIndex.Entry("b", "Shop")), false)
    private val draft = CompanyDraftBuffer().apply { authorize("owner", index) }
    private val company = CompanyRecord("a", "Orchard", 8, false, false, false, emptyList(), emptyList(),
        registrationAvailable = true)
    private val original = BusinessRegistration("Orchard Legal", "Private number", "Old issuer", "2024-02-29")
    private var server = CompanyRegistration(company.id, 3, original)
    private val requests = mutableListOf<CompanyRegistration?>()
    private val presentation = mutableIntStateOf(0)
    private var invalidated = false

    private fun node(tag: String) = compose.onNodeWithTag("registration-$tag")
    private fun edit(tag: String, value: String) = node(tag).performScrollTo().performTextReplacement(value)
    private fun click(tag: String) = node(tag).performScrollTo().performClick()

    private fun mount() {
        compose.setContent {
            CompanionTheme(darkTheme = false) {
                key(presentation.intValue) {
                    RegistrationEditor(company, draft, access = { id, change ->
                        assertEquals(company.id, id)
                        requests.add(change)
                        if (change != null) throw APIError.Status(409, "opc_changed")
                        server
                    }, setBusy = {}, invalidate = { invalidated = true }, back = {})
                }
            }
        }
    }

    @Test fun remoteEraseShowsOnlyLocalChangesAfterReadAndDiscardPreservesOtherDrafts() {
        val other = CompanyRegistration("b", 2, BusinessRegistration("Shop draft"))
        val rename = CompanyOperation.Rename(company.id, 8, "Orchard South")
        draft.registrations[other.id] = other
        draft.registrationFields[other.id] = listOf(RegistrationField.Name)
        draft.renames[company.id] = rename
        mount()
        edit("name", "Local edit")
        edit("authority", "")
        val change = server.copy(registration = original.copy(legalName = "Local edit", authority = ""))
        server = CompanyRegistration(company.id, 4, null)
        click("save")
        node("draft-name").assertDoesNotExist()
        assertEquals(listOf(null, change), requests)
        click("refresh")
        node("draft-name").performScrollTo().assertTextContains("Local edit")
        node("draft-label-authority").assertTextContains(compose.activity.getString(R.string.company_authority))
        node("draft-authority").performScrollTo().assertTextContains("—")
        node("draft-number").assertDoesNotExist()
        node("draft-date").assertDoesNotExist()
        compose.onNodeWithText(original.number, substring = true).assertDoesNotExist()
        compose.onNodeWithText(original.issuedOn, substring = true).assertDoesNotExist()
        compose.onNodeWithText(original.authority, substring = true).assertDoesNotExist()
        node("save").assertDoesNotExist()
        node("delete").assertDoesNotExist()
        click("discard")
        compose.onNodeWithTag("discard-edits-cancel").performClick()
        node("draft-name").assertTextContains("Local edit")
        click("discard")
        compose.onNodeWithTag("discard-edits-confirm").performClick()
        node("draft-name").assertDoesNotExist()
        node("save").assertIsNotEnabled()
        compose.runOnIdle {
            assertNull(draft.registrations[company.id])
            assertNull(draft.registrationFields[company.id])
            assertEquals(other, draft.registrations[other.id])
            assertEquals(listOf(RegistrationField.Name), draft.registrationFields[other.id])
            assertEquals(rename, draft.renames[company.id])
            assertEquals(listOf(null, change, null), requests)
            assertFalse(invalidated)
        }
    }

    @Test fun reopenedDraftHidesRevertedAndUnchangedFieldsAndExpiresWithOwner() {
        mount()
        edit("number", "Temporary")
        edit("date", "2026-")
        edit("number", original.number)
        compose.runOnIdle {
            server = CompanyRegistration(company.id, 4, BusinessRegistration("Current legal name"))
            presentation.intValue++
        }
        node("name").assertTextContains("Current legal name")
        node("draft-label-date").assertTextContains(compose.activity.getString(R.string.company_issued_on))
        node("draft-date").performScrollTo().assertTextContains("2026-")
        node("draft-number").assertDoesNotExist()
        node("draft-name").assertDoesNotExist()
        compose.onNodeWithText(original.number, substring = true).assertDoesNotExist()
        compose.onNodeWithText(original.legalName, substring = true).assertDoesNotExist()
        compose.runOnIdle { draft.authorize("other-owner", index) }
        node("draft-date").assertDoesNotExist()
        node("name").assertDoesNotExist()
        compose.runOnIdle {
            assertTrue(draft.registrations.isEmpty())
            assertTrue(draft.registrationFields.isEmpty())
            assertEquals(listOf<CompanyRegistration?>(null, null), requests)
        }
    }

    @Test fun olderReadCannotAuthorizeComparisonOrDiscard() {
        mount()
        edit("name", "Local edit")
        compose.runOnIdle {
            server = CompanyRegistration(company.id, 2, BusinessRegistration("Stale legal name"))
            presentation.intValue++
        }
        node("draft-name").assertDoesNotExist()
        node("discard").assertDoesNotExist()
        compose.onNodeWithText("Stale legal name", substring = true).assertDoesNotExist()
        compose.runOnIdle {
            assertTrue(invalidated)
            assertEquals("Local edit", draft.registrations[company.id]?.registration?.legalName)
            assertEquals(listOf<CompanyRegistration?>(null, null), requests)
        }
    }
}
