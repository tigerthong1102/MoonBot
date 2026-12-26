package com.openmausbot.companion.ui

import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.junit.Test

class AccountingDirectoryTest {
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
