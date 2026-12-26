package com.openmausbot.companion.ui

import org.junit.Assert.*
import org.junit.Test

class AppearanceChoiceTest {
    @Test fun systemFollowsOsAndStoredChoiceOverrides() {
        assertEquals(AppearanceChoice.SYSTEM, AppearanceChoice.resolved(null))
        assertEquals(AppearanceChoice.SYSTEM, AppearanceChoice.resolved("invalid"))
        assertTrue(AppearanceChoice.SYSTEM.dark(true))
        assertFalse(AppearanceChoice.SYSTEM.dark(false))
        assertFalse(AppearanceChoice.resolved("light").dark(true))
        assertTrue(AppearanceChoice.resolved("dark").dark(false))
        assertEquals("daylight", AppearanceChoice.inboxSkin(false))
        assertEquals("midnight", AppearanceChoice.inboxSkin(true))
    }
}
