package com.openmausbot.companion.pdf

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PdfTextTest {
    @Test fun clipsOnUtf8CodePointBoundaries() {
        val clipped = clipPdfText(listOf("界".repeat(3_000)), 8_192)
        assertTrue(clipped.clipped)
        assertEquals(2_730, clipped.text.length)
        assertEquals(8_190, clipped.text.toByteArray(Charsets.UTF_8).size)
        assertEquals(PdfTextSlice("a😀", true), clipPdfText(listOf("a😀b"), 5))
        assertEquals(PdfTextSlice("a\nb", false), clipPdfText(listOf("a", "b"), 3))
        assertEquals(PdfTextSlice("a\n", true), clipPdfText(listOf("a", "b"), 2))
    }

    @Test fun preservesVisibleUnicodeAndRejectsAmbiguousControlText() {
        assertTrue(isReadablePdfText("Tổng: −42\t🌱\r\nGiá trị"))
        for (bad in listOf("\u0000","\u0007","\u0085","\uFFFD","\uD800","\uDC00","\u202E","\u2067")) {
            assertFalse(isReadablePdfText("12" + bad + "34"))
        }
    }
}
