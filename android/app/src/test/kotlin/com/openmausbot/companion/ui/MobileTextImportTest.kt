package com.openmausbot.companion.ui

import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertSame
import kotlin.test.assertTrue
import org.junit.Test

class MobileTextImportTest {
    @Test
    fun acceptsPlainTextAndMarkdownWithMatchingMime() {
        assertTrue(MobileTextImport.accepts("Ghi chú.TXT", "text/plain"))
        assertTrue(MobileTextImport.accepts("Ghi chú.md", "text/markdown"))
        assertTrue(MobileTextImport.accepts("Ghi chú.md", "text/plain"))
        assertTrue(MobileTextImport.accepts("Sổ.CSV", "text/csv"))
        assertTrue(MobileTextImport.accepts("Sổ.csv", "text/plain"))
        assertFalse(MobileTextImport.accepts("Sổ.md", "text/csv"))
        assertFalse(MobileTextImport.accepts("Sổ.csv", "application/vnd.ms-excel"))
        assertFalse(MobileTextImport.accepts("workbook.xlsx", "text/plain"))
        assertFalse(MobileTextImport.accepts("disguised.txt", "application/pdf"))
        assertFalse(MobileTextImport.accepts("disguised.md", "application/octet-stream"))
        assertFalse(MobileTextImport.accepts("disguised.txt", "text/markdown"))
        assertFalse(MobileTextImport.accepts(null, "text/plain"))
        assertFalse(MobileTextImport.accepts("document.txt", null))
    }

    @Test
    fun importsVietnameseIntoAnEditableDraftWithItsLineBreaks() {
        val text = "Tiếng Việt\r\nCó dấu\tđầy đủ"
        val imported = MobileTextImport.decode(("\uFEFF" + text).byteInputStream())
        assertEquals(text, imported)
        assertEquals("Tóm tắt:\n$text", MobileTextImport.append("Tóm tắt:", imported))
        assertEquals("Tóm tắt:\n$text", MobileTextImport.append("Tóm tắt:\n", imported))
        assertEquals(text, MobileTextImport.append("", imported))
    }

    @Test
    fun preservesCsvAsLiteralDraftText() {
        val csv = "Mã;Tiền;Ghi chú\r\n0012;-12,50;\"dòng 1\r\ndòng 2\"\r\n0013;=1+2;\"a,b\""
        val preview = MobileTextImport.decode(("\uFEFF" + csv).byteInputStream())
        assertEquals(csv, preview)
        assertEquals("Sổ\n$csv", MobileTextImport.append("Sổ", preview))
    }

    @Test
    fun rejectsMalformedUtf8AndBinaryControlBytes() {
        for (bytes in listOf(byteArrayOf(0xC3.toByte(), 0x28), byteArrayOf(0x41, 0x00, 0x42))) {
            val failure = assertFailsWith<MobileTextImport.Rejected> {
                MobileTextImport.decode(bytes.inputStream())
            }
            assertEquals(MobileTextImport.Problem.FORMAT, failure.problem)
        }
    }

    @Test
    fun appliesTheByteLimitToBothTheReadAndTheCombinedDraft() {
        val exact = "ế".repeat(2730) + "ok"
        assertEquals(exact, MobileTextImport.decode(exact.byteInputStream()))
        assertEquals(MobileTextImport.Problem.TOO_LARGE, assertFailsWith<MobileTextImport.Rejected> {
            MobileTextImport.decode((exact + "a").byteInputStream())
        }.problem)
        assertEquals(8192, MobileTextImport.append("a", "ế".repeat(2730)).toByteArray().size)
        assertEquals(MobileTextImport.Problem.TOO_LARGE, assertFailsWith<MobileTextImport.Rejected> {
            MobileTextImport.append("aa", "ế".repeat(2730))
        }.problem)
    }

    @Test
    fun invalidationDuringDisconnectReservesPickerUntilTheOldResultReturns() {
        val alice = MobileTextImport.Destination("alice", "thread1")
        val saved = alice.saveRequest()
        assertSame(saved, MobileTextImport.retainPickerSlot(saved, null, connectionResolved = false))
        val disconnected = assertNotNull(MobileTextImport.retainPickerSlot(saved, null, connectionResolved = true))
        val reconnected = MobileTextImport.retainPickerSlot(disconnected, alice, connectionResolved = true)
        assertSame(disconnected, reconnected)
        assertFalse(alice.matchesRequest(reconnected))
    }

    @Test
    fun invalidationDuringAccountSwitchKeepsSecondPickerRequestFromReplacingTheFirst() {
        val alice = MobileTextImport.Destination("alice", "thread1")
        val bob = MobileTextImport.Destination("bob", "thread2")
        val pending = assertNotNull(MobileTextImport.retainPickerSlot(alice.saveRequest(), bob, connectionResolved = true))
        assertFalse(bob.matchesRequest(pending))
        assertFalse(alice.matchesRequest(pending))
        assertEquals(null, MobileTextImport.retainPickerSlot(null, bob, connectionResolved = true))
        assertTrue(bob.matchesRequest(bob.saveRequest()))
    }

    @Test
    fun anOldSelectionCannotPopulateADifferentThreadOrAccount() {
        val original = MobileTextImport.Destination("alice", "thread1")
        val anotherThread = MobileTextImport.Destination("alice", "thread2")
        val anotherAccount = MobileTextImport.Destination("bob", "thread1")
        val saved = original.saveRequest()
        assertTrue(MobileTextImport.Destination("alice", "thread1").matchesRequest(saved))
        assertFalse(anotherThread.matchesRequest(saved))
        assertFalse(anotherAccount.matchesRequest(saved))
        assertTrue(original.isCurrent(original, "alice"))
        assertFalse(original.isCurrent(anotherThread, "alice"))
        assertFalse(original.isCurrent(anotherAccount, "bob"))
        assertFalse(original.isCurrent(original, "bob"))
        assertFalse(original.isCurrent(null, null))
    }
}
