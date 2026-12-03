package com.openmausbot.companion.ui

import kotlin.test.assertEquals
import kotlin.test.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ExcerptSelectionTest {
    @Test fun validatesUtf16AndWholeComposedCharactersWithoutNormalizing() {
        val source = "💡a\u0301💡"
        assertEquals("a\u0301", selectedExcerpt(source, 2, 4))
        assertEquals("💡", selectedExcerpt(source, 4, 6))
        assertNull(selectedExcerpt(source, 1, 2))
        assertNull(selectedExcerpt(source, 2, 3))
        assertNull(selectedExcerpt(source, 3, 4))
        assertEquals(true, matchesCitation(source, 3, 4, "\u0301"))
        assertEquals(false, matchesCitation(source, 1, 2, source.substring(1, 2)))
        assertEquals(false, matchesCitation(source, 3, 4, "a"))
        assertNull(selectedExcerpt(source, 4, 4))
        assertNull(selectedExcerpt("x".repeat(2001), 0, 2001))
    }
}
