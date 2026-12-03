package com.openmausbot.companion.pdf

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PdfTextTest {
    @Test fun preservesVisibleUnicodeAndRejectsAmbiguousControlText() {
        assertTrue(isReadablePdfText("Tổng: −42\t🌱\r\nGiá trị"))
        for (bad in listOf("\u0000","\u0007","\u0085","\uFFFD","\uD800","\uDC00","\u202E","\u2067")) {
            assertFalse(isReadablePdfText("12" + bad + "34"))
        }
    }
}
