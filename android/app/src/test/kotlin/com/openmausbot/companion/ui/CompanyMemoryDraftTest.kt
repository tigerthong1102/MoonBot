package com.openmausbot.companion.ui

import com.openmausbot.companion.core.MemoryAttachment
import com.openmausbot.companion.core.MemoryFile
import com.openmausbot.companion.core.MemoryItem
import kotlin.test.assertEquals
import kotlin.test.assertFalse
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
