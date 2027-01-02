package com.openmausbot.companion.ui

import com.openmausbot.companion.core.APIError
import com.openmausbot.companion.core.CompanyMemory
import com.openmausbot.companion.core.MemoryAttachment
import com.openmausbot.companion.core.MemoryFile
import com.openmausbot.companion.core.MemoryItem
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.junit.Test

class CompanyMemoryDraftTest {
    private fun text(name: String, content: String): MemoryAttachment {
        val bytes = content.encodeToByteArray()
        return MemoryAttachment(MemoryFile(name, requireNotNull(MemoryFile.typeFor(name)), bytes.size), bytes)
    }

    @Test fun replacementRefreshesGeneratedFieldsAndRemovalRestoresEmptyDraft() {
        val empty = MemoryDraft(MemoryItem.new("hq"))
        val first = empty.attach(text("A.txt", "Old prices"))
        val second = text("B.txt", "New prices")
        val updated = first.edit(first.item.copy(approved = true)).attach(second)
        assertEquals(second, updated.replacement)
        assertEquals("B", updated.item.title)
        assertEquals("New prices", updated.item.note)
        assertFalse(updated.item.approved)

        val photo = updated.attach(MemoryAttachment(MemoryFile("Shop.jpg", "image/jpeg", 3),
            byteArrayOf(0xff.toByte(), 0xd8.toByte(), 0xff.toByte())))
        assertEquals("image", photo.item.kind)
        assertEquals("", photo.item.note)
        val skill = photo.attach(text("SKILL.md", "Count stock"))
        assertEquals("skill", skill.item.kind)
        assertEquals("Count stock", skill.item.note)
        assertEquals("note", skill.attach(second).item.kind)
        assertEquals(empty, skill.edit(skill.item.copy(approved = true)).removeAttachment())
    }

    @Test fun removedCompanyLeavesUnknownWorkForExplicitRemovalAndNeverBroadensWorkOrKeepsApproval() {
        val hq = CompanyMemory.Company("hq", "Studio", false, listOf(CompanyMemory.Work("stock", "Stock")))
        val shop = CompanyMemory.Company("shop", "Shop", false, listOf(CompanyMemory.Work("desk", "Desk")))
        val page = CompanyMemory(hq.id, listOf(hq, shop), emptyList())
        val file = text("Hours.txt", "Weekdays")
        val initial = MemoryDraft(MemoryItem.new(hq.id)).attach(file)
        val item = initial.item.copy(companyIds = listOf(hq.id, "gone", shop.id),
            workIds = listOf("stock", "retired", "desk"), approved = true)
        val form = initial.copy(item = item, scoped = true)
        assertEquals(listOf("gone"), form.unavailableCompanies(page))
        val recovered = form.removeUnavailableCompanies(page)
        assertEquals(item.copy(companyIds = listOf(hq.id, shop.id), approved = false), recovered.item)
        assertEquals(file, recovered.replacement)
        assertFalse(page.canSave(recovered.item, recovered.replacement))
        val resolved = recovered.edit(recovered.item.copy(workIds = listOf("stock", "desk")))
        assertTrue(page.canSave(resolved.item, resolved.replacement))
        val limited = form.copy(item = item.copy(workIds = listOf("retired"))).removeUnavailableCompanies(page)
        assertEquals(listOf("retired"), limited.item.workIds)
        assertFalse(page.canSave(limited.item, limited.replacement))
        val cleared = limited.edit(limited.item.copy(workIds = emptyList()))
        assertTrue(cleared.item.workIds.isEmpty())
        assertTrue(cleared.scoped)
        val saved = item.copy(key = "existing", revision = 1)
        val unchanged = form.copy(item = saved)
        assertEquals(unchanged, unchanged.removeUnavailableCompanies(page.copy(items = listOf(saved))))
    }

    @Test fun removingADraftCompanyPreservesHiddenSavedWorkAndNeverRestoresDeselectedWork() {
        val hq = CompanyMemory.Company("hq", "Studio", false, listOf(CompanyMemory.Work("stock", "Stock")))
        val saved = MemoryItem.new(hq.id).copy(key = "entry", revision = 1, title = "Hours", note = "Weekdays",
            approved = true, workIds = listOf("stock", "hidden", "deselected"))
        val page = CompanyMemory(hq.id, listOf(hq), listOf(saved))
        val form = MemoryDraft(saved.copy(companyIds = listOf(hq.id, "gone"),
            workIds = listOf("stock", "hidden", "gone-task"), note = "Weekends"))
        val recovered = form.removeUnavailableCompanies(page)
        assertEquals(saved.copy(workIds = listOf("stock", "hidden", "gone-task"), note = "Weekends", approved = false),
            recovered.item)
        assertTrue(recovered.scoped)
        assertFalse(page.canSave(recovered.item, null))
        assertEquals(form, form.removeUnavailableCompanies(page.copy(items = listOf(saved.copy(revision = 2)))))
        assertEquals(form, form.removeUnavailableCompanies(page.copy(items = emptyList())))
    }

    @Test fun pausedCompanyRemovalDropsOnlyItsKnownWorkAndRetainsNewlyHiddenDraftWork() {
        val hq = CompanyMemory.Company("hq", "Studio", false, listOf(CompanyMemory.Work("stock", "Stock")))
        val shop = CompanyMemory.Company("shop", "Shop", true, listOf(CompanyMemory.Work("desk", "Desk")))
        val page = CompanyMemory(hq.id, listOf(hq, shop), emptyList())
        val item = MemoryItem.new(hq.id).copy(title = "Hours", note = "Weekdays", approved = true,
            companyIds = listOf(hq.id, shop.id), workIds = listOf("stock", "hidden", "desk"))
        val recovered = MemoryDraft(item).removeUnavailableCompanies(page)
        assertEquals(item.copy(companyIds = listOf(hq.id), workIds = listOf("stock", "hidden"), approved = false),
            recovered.item)
        assertFalse(page.canSave(recovered.item, null))
        val resolved = recovered.edit(recovered.item.copy(workIds = listOf("stock")))
        assertTrue(page.canSave(resolved.item, null))
    }

    @Test fun onlyConfirmedCreateRejectionsClearTheAttemptWithAConcurrentMatchingTitle() {
        val item = MemoryItem.new("hq").copy(title = "Hours", note = "Weekdays", approved = true)
        val draft = MemoryDraft(item, replacement = text("Hours.txt", "Weekdays"), attempted = emptySet())
        val other = item.copy(key = "other", revision = 1, note = "Different")
        val hq = CompanyMemory.Company("hq", "Studio", false, emptyList())
        val page = CompanyMemory(hq.id, listOf(hq), listOf(other))
        for (status in listOf(null, APIError.Status(409, "opc_changed"), APIError.Status(409, "opc_locked"),
            APIError.Status(409, "opc_sensitive"), APIError.Status(400, "opc_limit"), APIError.Status(503, "opc_limit"),
            APIError.Status(503, "opc_busy"), APIError.Status(503, "opc_paused"))) {
            val uncertain = draft.afterCreateFailure(status)
            assertEquals(draft, uncertain)
            assertEquals(other, uncertain.conflictingItem(page))
        }
        for (reason in listOf("opc_paused", "opc_busy", "opc_limit")) {
            assertEquals(draft.copy(attempted = null), draft.afterCreateFailure(APIError.Status(409, reason)))
        }
        val sensitive = APIError.Status(400, "opc_sensitive")
        assertEquals(draft.copy(attempted = null, item = item.copy(approved = false)), draft.afterCreateFailure(sensitive))
        val update = draft.copy(item = other)
        assertEquals(update, update.afterCreateFailure(sensitive))
        val editing = draft.copy(attempted = null)
        assertEquals(editing, editing.afterCreateFailure(sensitive))
    }

    @Test fun manualChangesSurviveReplacementAndRemovalIndependently() {
        val first = MemoryDraft(MemoryItem.new("hq")).attach(text("A.txt", "First"))
        val second = first.edit(first.item.copy(title = "My title")).attach(text("B.txt", "Second"))
        assertEquals("My title", second.item.title)
        assertEquals("Second", second.item.note)
        val manual = second.item.copy(note = "My notes", kind = "license")
        val third = second.edit(manual).attach(text("SKILL.md", "Third"))
        assertEquals(manual, third.item)
        assertEquals(manual, third.removeAttachment().item)
    }

    @Test fun paddingGeneratedTextDoesNotKeepOldFileContentOnReplacementOrRemoval() {
        val empty = MemoryDraft(MemoryItem.new("hq"))
        val first = empty.attach(text("A.txt", "Old prices"))
        val padded = first.edit(first.item.copy(title = " A ", note = "\nOld prices\t"))
        assertEquals(null, padded.editedTitle)
        assertEquals(null, padded.editedNote)
        assertEquals(empty, padded.removeAttachment())
        val second = padded.attach(text("B.txt", "New prices"))
        assertEquals("B", second.item.title)
        assertEquals("New prices", second.item.note)
        assertFalse(second.item.approved)
    }

    @Test fun blockedOrManuallyClearedExcerptCannotLeaveOldFacts() {
        val initial = MemoryDraft(MemoryItem.new("hq").copy(title = "A"))
        val first = initial.attach(text("A.txt", "First"))
        val blocked = first.attach(text("B.txt", "password: sample"))
        assertEquals("", blocked.item.note)
        assertEquals("A", blocked.item.title)
        val cleared = first.edit(first.item.copy(note = "")).attach(text("C.txt", "Third"))
        assertEquals("", cleared.item.note)
        assertEquals(initial, cleared.removeAttachment())
    }
}
