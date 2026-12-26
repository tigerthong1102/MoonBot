package com.openmausbot.companion.ui

import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.junit.Test

class AccountingDirectoryTest {
    @Test fun pasteRequiresThreeValidFieldsAndPreservesSpecialCharacters() {
        for (text in listOf("sample\ndemo\nsynthetic+/=", " sample \r\ndemo\r\nsynthetic+/=\r\n", "sample\tdemo\tsynthetic+/=")) {
            assertEquals(listOf("sample", "demo", "synthetic+/="), pastedMisaCodes(text))
        }
        for (text in listOf("single", "a\n\nb", "a\nb\nc\nd", "a\nb\nbad value", "a\nb\n" + "x".repeat(8193))) {
            assertEquals(null, pastedMisaCodes(text))
        }
    }

    @Test fun vietnamOnlyChangesPlacementWithinFinance() {
        val visible = setOf("Productivity", "Communication", "Finance", "Other apps")
        val regular = listOf("Productivity", "Communication", "Finance", "Other apps")
        assertEquals(regular, MobileConnectorDirectory.sectionOrder(visible, true))
        assertEquals(regular, MobileConnectorDirectory.sectionOrder(visible, false))
        assertTrue(MobileConnectorDirectory.accountingFirst("VN"))
        assertFalse(MobileConnectorDirectory.accountingFirst("US"))
        assertFalse(MobileConnectorDirectory.accountingFirst(null))
        assertTrue(MobileConnectorDirectory.sectionOrder(emptySet(), false).isEmpty())
        assertEquals(listOf("Finance"), MobileConnectorDirectory.sectionOrder(emptySet(), true))
    }

    @Test fun searchMatchesNamesAndLocalizedCategory() {
        for (query in listOf("MISA kế toán", "AMIS", "Finance", "Tài chính", "tai chinh")) {
            assertTrue(matchesMisa(query, "Tài chính"))
        }
        assertFalse(matchesMisa("notion", "Tài chính"))
    }
}
