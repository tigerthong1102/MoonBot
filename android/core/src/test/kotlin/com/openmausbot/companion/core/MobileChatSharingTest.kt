package com.openmausbot.companion.core

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class MobileChatSharingTest {
    private val account = requireNotNull(Connection.parse("https://mobile.example.invalid")).copy(
        id = "account-a", serverEnvironmentId = "startupbot-mobile:https://mobile.example.invalid",
    )

    @Test
    fun consentFollowsOnlyTheApprovedLoginAndCanBeRevoked() {
        val prefs = mutableMapOf<String, String?>()
        fun open() = MobileChatSharing({ prefs[it] }, { k, v -> prefs[k] = v })
        val first = open()
        assertFalse(first.permits(account))
        first.activate(account, "first-session", true)
        assertTrue(first.permits(account))
        assertFalse(first.permits(account.copy(id = "different")))
        assertFalse(prefs.toString().contains("first-session"))
        assertTrue(first.permitsSaved(account, "first-session"))
        assertFalse(first.permitsSaved(account, "second-session"))
        val restored = open()
        restored.activate(account, "first-session")
        assertTrue(restored.permits(account))
        val stale = requireNotNull(restored.choice.value)
        restored.activate(account, "second-session")
        assertFalse(restored.permits(account))
        assertFalse(restored.set(stale, true))
        restored.activate(account.copy(serverEnvironmentId = "startupbot-mobile:https://other.example.invalid"), "first-session")
        assertFalse(restored.permits(account))
        restored.activate(account, "first-session")
        assertTrue(restored.set(requireNotNull(restored.choice.value), false))
        assertFalse(restored.permits(account))
        assertFalse(first.permitsSaved(account, "first-session"))
        first.activate(account, "first-session")
        assertFalse(first.permits(account))
    }

    @Test
    fun declineAndLogoutClearExistingConsentAndDoNotAffectPairedHosts() {
        val prefs = mutableMapOf<String, String?>()
        val state = MobileChatSharing({ prefs[it] }, { k, v -> prefs[k] = v })
        state.activate(account, "one", true)
        state.activate(account, "one", false)
        assertFalse(state.permits(account))
        state.activate(account, "one", true)
        state.forget(account.id)
        state.clear()
        assertNull(state.choice.value)
        state.activate(account, "one")
        assertFalse(state.permits(account))
        val computer = account.copy(serverEnvironmentId = null)
        state.activate(computer, "desktop")
        assertNull(state.choice.value)
        assertTrue(state.permits(computer))
    }
}
