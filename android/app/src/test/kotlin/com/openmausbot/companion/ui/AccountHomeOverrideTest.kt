package com.openmausbot.companion.ui

import com.openmausbot.companion.core.CompanionClient
import org.junit.Assert.assertEquals
import org.junit.Test

class AccountHomeOverrideTest {
    @Test fun preserveDeviceHomeUntilTheAccountChoosesOrResetsIt() {
        val unselected = CompanionClient.AccountAppearance("owner", "", "animal-cat", "", "1")
        fun display(snapshot: CompanionClient.AccountAppearance?) = accountHomeOverride(snapshot) ?: "JP:machiya"

        assertEquals("JP:machiya", display(null))
        assertEquals("JP:machiya", display(unselected))
        assertEquals("JP:gassho", display(unselected.copy(home = "JP:gassho", homeRevision = "2")))
        assertEquals("", display(unselected.copy(homeRevision = "3")))
    }
}
