package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.openmausbot.companion.R
import com.openmausbot.companion.core.*
import java.io.IOException
import kotlinx.coroutines.awaitCancellation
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
    private val displayed = mutableStateOf(company)
    private val original = BusinessRegistration("Orchard Legal", "Private number", "Old issuer", "2024-02-29")
    private var server = CompanyRegistration(company.id, 3, original)
    private val requests = mutableListOf<CompanyRegistration?>()
    private val presentation = mutableIntStateOf(0)
    private var invalidated = false

    private fun node(tag: String) = compose.onNodeWithTag("registration-$tag")
    private fun edit(tag: String, value: String) = node(tag).performScrollTo().performTextReplacement(value)
    private fun click(tag: String) = node(tag).performScrollTo().performClick()

    private fun mount(
        setBusy: (Boolean) -> Unit = {},
        checkOwner: suspend () -> Unit = {},
        write: suspend (CompanyRegistration) -> CompanyRegistration = { throw APIError.Status(409, "opc_changed") },
    ) {
        compose.setContent {
            CompanionTheme(darkTheme = false) {
                key(presentation.intValue) {
                    RegistrationEditor(displayed.value, draft, access = { id, change, beforeSave ->
                        assertEquals(company.id, id)
                        if (change != null) {
                            checkOwner()
                            beforeSave()
                        }
                        requests.add(change)
                        if (change != null) write(change) else server
                    }, setBusy = setBusy, invalidate = { invalidated = true }, back = {})
                }
            }
        }
    }

    @Test fun pauseBeforeDispatchKeepsTheServerCopyAndNeverStartsTheWrite() {
        mount(setBusy = { busy -> if (busy) displayed.value = company.copy(paused = true) })
        edit("authority", "Local issuer")
        click("save")
        node("authority").assertTextContains(original.authority)
        node("draft-authority").assertTextContains("Local issuer")
        node("save").assertDoesNotExist()
        node("delete").assertDoesNotExist()
        node("updated").assertDoesNotExist()
        assertEquals(listOf<CompanyRegistration?>(null), requests)
        assertTrue(draft.registrationWrites.isEmpty())
    }

    @Test fun pauseDuringSaveShowsTheOriginalAndDraftSeparatelyEvenAtTheSameRevision() {
        mount { throw APIError.Status(409, "opc_paused") }
        edit("name", "Local edit")
        click("save")
        compose.onNodeWithText(compose.activity.getString(R.string.company_index_review_only)).assertExists()
        assertTrue(draft.registrationWrites.isEmpty())
        click("refresh")
        node("name").assertTextContains(original.legalName)
        node("draft-name").assertTextContains("Local edit")
        node("draft-number").assertDoesNotExist()
        node("updated").assertDoesNotExist()
        node("save").assertDoesNotExist()
        node("delete").assertDoesNotExist()
        click("discard")
        compose.onNodeWithTag("discard-edits-confirm").performClick()
        node("name").assertTextContains(original.legalName)
        node("draft-name").assertDoesNotExist()
        node("save").assertDoesNotExist()
        assertEquals(listOf(null, server.copy(registration = original.copy(legalName = "Local edit")), null), requests)
    }

    @Test fun conflictDoesNotRestoreFieldsEditedOnlyForSurroundingWhitespace() {
        mount()
        edit("number", "  ${original.number}  ")
        edit("authority", "  ${original.authority}  ")
        node("save").assertIsNotEnabled()
        assertFalse(draft.edited)
        edit("name", "Local edit")
        val change = server.copy(registration = original.copy(legalName = "Local edit"))
        server = CompanyRegistration(company.id, 4, original.copy(number = "New number", authority = "New issuer"))
        click("save")
        click("refresh")
        node("number").assertTextContains("New number")
        node("authority").assertTextContains("New issuer")
        node("draft-name").assertTextContains("Local edit")
        node("draft-number").assertDoesNotExist()
        node("draft-authority").assertDoesNotExist()
        node("save").assertDoesNotExist()
        node("updated").assertDoesNotExist()
        assertEquals(listOf(RegistrationField.Name), draft.registrationFields[company.id])
        assertEquals(listOf(null, change, null), requests)
    }

    @Test fun anExplicitConflictIsNotAcknowledgedEvenWhenTheOtherDeviceSavedIdenticalDetails() {
        mount()
        edit("name", "Local edit")
        val change = server.copy(registration = original.copy(legalName = "Local edit"))
        server = change.copy(revision = 4)
        click("save")
        click("refresh")
        node("updated").assertDoesNotExist()
        node("draft-name").assertTextContains("Local edit")
        node("save").assertDoesNotExist()
        assertTrue(draft.registrationWrites.isEmpty())
        assertEquals(listOf(null, change, null), requests)
    }

    @Test fun identicalRemoteEditCannotConfirmASaveThatNeverPassedTheOwnerCheck() {
        mount(checkOwner = { throw IOException("Offline before registration dispatch") })
        edit("name", "Local edit")
        click("save")
        server = server.copy(revision = server.revision + 1, registration = original.copy(legalName = "Local edit"))
        click("refresh")
        node("updated").assertDoesNotExist()
        node("draft-name").assertTextContains("Local edit")
        assertTrue(draft.edited)
        assertEquals(listOf<CompanyRegistration?>(null, null), requests)
    }

    @Test fun lostReplyConfirmsOnlyTheNextRevisionWithTheExactNormalizedDetails() {
        server = server.copy(revision = 2)
        val change = server.copy(registration = original.copy(legalName = "Local edit"))
        mount {
            server = it.copy(revision = 3)
            throw IOException("Response lost")
        }
        edit("name", "  Local edit  ")
        click("save")
        node("updated").assertDoesNotExist()
        assertEquals(change, draft.registrationWrites[company.id])
        assertEquals(listOf(null, change), requests)
        click("refresh")
        node("updated").assertExists()
        node("name").assertTextContains("Local edit")
        node("draft-name").assertDoesNotExist()
        node("save").assertIsNotEnabled()
        assertTrue(draft.registrationWrites.isEmpty())
        assertFalse(draft.edited)
        assertEquals(listOf(null, change, null), requests)
    }

    @Test fun aLaterIdenticalRevisionDoesNotConfirmAnInterruptedWrite() {
        mount {
            server = it.copy(revision = it.revision + 2)
            throw IOException("Response lost")
        }
        edit("name", "Local edit")
        click("save")
        click("refresh")
        node("draft-name").assertTextContains("Local edit")
        node("updated").assertDoesNotExist()
        node("save").assertDoesNotExist()
        assertEquals(1, requests.count { it != null })
    }

    @Test fun nextRevisionChangingAnUntouchedFieldCannotConfirmTheWrite() {
        val change = server.copy(registration = original.copy(legalName = "Local edit"))
        mount {
            server = it.copy(revision = it.revision + 1, registration = original.copy(
                legalName = "Local edit", number = "New number"))
            throw IOException("Response lost")
        }
        edit("number", "  ${original.number} ")
        edit("name", "Local edit")
        click("save")
        click("refresh")
        node("updated").assertDoesNotExist()
        node("number").assertTextContains("New number")
        node("draft-number").assertDoesNotExist()
        node("draft-name").assertTextContains("Local edit")
        node("save").assertDoesNotExist()
        assertEquals(listOf(null, change, null), requests)
    }

    @Test fun interruptedSaveRemainsBoundToTheCurrentOwnerWhenTheEditorReopens() {
        val change = server.copy(registration = original.copy(number = "AB-12"))
        mount {
            server = it.copy(revision = it.revision + 1)
            awaitCancellation()
        }
        edit("number", "AB-12")
        click("save")
        compose.runOnIdle {
            assertEquals(change, draft.registrationWrites[company.id])
            presentation.intValue++
        }
        node("updated").assertExists()
        node("number").assertTextContains("AB-12")
        assertFalse(draft.edited)
        assertTrue(draft.registrationWrites.isEmpty())
        assertEquals(listOf(null, change, null), requests)
    }

    @Test fun changingTheOwnerDropsAnUnconfirmedWriteBeforeReopeningTheSameCompanyId() {
        val change = server.copy(registration = original.copy(number = "AB-12"))
        mount {
            server = it.copy(revision = it.revision + 1)
            throw IOException("Response lost")
        }
        edit("number", "AB-12")
        click("save")
        compose.runOnIdle {
            assertEquals(change, draft.registrationWrites[company.id])
            draft.authorize("new-owner", index)
            assertTrue(draft.registrationWrites.isEmpty())
            presentation.intValue++
        }
        node("number").assertTextContains("AB-12")
        node("updated").assertDoesNotExist()
        assertFalse(draft.edited)
        assertEquals(listOf(null, change, null), requests)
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
