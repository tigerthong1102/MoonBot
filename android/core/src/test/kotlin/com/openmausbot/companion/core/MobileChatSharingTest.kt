package com.openmausbot.companion.core

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking

class MobileChatSharingTest {
    private val account = requireNotNull(Connection.parse("https://mobile.example.invalid")).copy(
        id = "account-a", serverEnvironmentId = "startupbot-mobile:https://mobile.example.invalid",
    )

    @Test
    fun paidStepsRequireTheExactActiveApproval() {
        val sharing = MobileChatSharing()
        sharing.activate(account, "first-session", false)
        assertFalse(sharing.permitsStep(account.id, sharing.choice.value))
        sharing.activate(account, "first-session", true)
        val approved = checkNotNull(sharing.choice.value)
        assertTrue(sharing.permitsStep(account.id, approved))
        assertFalse(sharing.permitsStep("other", approved))
        sharing.set(approved, false)
        assertFalse(sharing.permitsStep(account.id, approved))
        sharing.activate(account, "next-session", true)
        assertFalse(sharing.permitsStep(account.id, approved))
    }

    @Test
    fun pairedComposerRestoresOnlyForTheSameComputerAndCredentialAndCanBeRevoked() {
        val store = mutableMapOf<String, String?>()
        fun open() = MobileChatSharing({ store[it] }, { key, value -> store[key] = value })
        val computer = account.copy(serverEnvironmentId = null)
        val first = open()
        first.activateComposer(computer, "paired-fixture")
        val pending = requireNotNull(first.choice.value)
        assertFalse(pending.allowed)
        assertTrue(first.set(pending, true))
        assertFalse(store.toString().contains("paired-fixture"))
        val restored = open()
        restored.activateComposer(computer, "paired-fixture")
        val approved = requireNotNull(restored.choice.value)
        assertTrue(restored.permitsStep(computer.id, approved))
        restored.activateComposer(computer.copy(id = "different"), "paired-fixture")
        assertFalse(requireNotNull(restored.choice.value).allowed)
        restored.activateComposer(computer, "replacement")
        assertFalse(requireNotNull(restored.choice.value).allowed)
        assertFalse(restored.set(approved, true))
        restored.activateComposer(computer, "paired-fixture")
        assertTrue(restored.set(requireNotNull(restored.choice.value), false))
        restored.activateComposer(computer, "paired-fixture")
        assertFalse(requireNotNull(restored.choice.value).allowed)
        restored.activateComposer(account, "paired-fixture")
        assertFalse(requireNotNull(restored.choice.value).allowed)
    }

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
    fun declineAndLogoutClearExistingConsentAndDoNotAuthorizePairedHosts() {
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
        assertFalse(requireNotNull(state.choice.value).allowed)
        assertFalse(state.permits(computer))
    }

    @Test
    fun shareApprovalIsExplicitForTheSelectedPairingAndExpiresOnReplacement() = runBlocking {
        val prefs = mutableMapOf<String, String?>()
        val desktop = account.copy(id = "desktop", serverEnvironmentId = "studio")
        val saved = desktop.copy(id = "laptop", serverEnvironmentId = "work")
        var stored = "saved-session"
        val state = MobileChatSharing({ prefs[it] }, { k, v -> prefs[k] = v }) { id ->
            check(id == saved.id)
            TokenStore.ReadResult.Found(stored)
        }
        state.activateComposer(desktop, "first")
        val stale = requireNotNull(state.consentForShare(desktop))
        assertFalse(state.permits(desktop))
        state.activateComposer(desktop, "second")
        assertFalse(state.approveShare(stale))
        assertFalse(state.permits(desktop))
        assertTrue(state.approveShare(requireNotNull(state.consentForShare(desktop))))
        assertNull(state.consentForShare(desktop))
        assertTrue(state.permits(desktop))
        val active = state.choice.value
        val pending = requireNotNull(state.consentForShare(saved))
        assertFalse(state.permitsSaved(saved, stored))
        stored = "replacement"
        assertFalse(state.approveShare(pending))
        assertFalse(state.permitsSaved(saved, stored))
        assertTrue(state.approveShare(requireNotNull(state.consentForShare(saved))))
        assertNull(state.consentForShare(saved))
        assertTrue(state.permitsSaved(saved, stored))
        assertFalse(state.permitsSaved(saved.copy(serverEnvironmentId = "other"), stored))
        assertTrue(state.choice.value === active)
        assertTrue(state.permitsStep(desktop.id, active))
        state.activateComposer(saved, stored)
        assertTrue(state.set(requireNotNull(state.choice.value), false))
        assertFalse(state.permitsSaved(saved, stored))
        assertFalse(state.approveShare(pending))
    }

    @Test
    fun pairedCallsAndSavedSharesRequireTheApprovedComputerAndCredential() {
        val prefs = mutableMapOf<String, String?>()
        val state = MobileChatSharing({ prefs[it] }, { k, v -> prefs[k] = v })
        val computer = account.copy(serverEnvironmentId = "studio")
        val other = computer.copy(serverEnvironmentId = "other")
        state.activateComposer(computer, "paired")
        assertFalse(state.permits(computer))
        assertFalse(state.permitsSaved(computer, "paired"))
        assertTrue(state.set(requireNotNull(state.choice.value), true))
        assertTrue(state.permits(computer))
        assertTrue(state.permitsSaved(computer, "paired"))
        assertFalse(state.permitsSaved(computer, ""))
        assertFalse(state.permitsSaved(computer, "replacement"))
        assertFalse(state.permitsSaved(other, "paired"))
        assertFalse(state.permits(other))
        assertFalse(state.permits(account))
        state.activateComposer(computer, "replacement")
        assertFalse(state.permits(computer))
        state.activateComposer(computer, "paired")
        assertTrue(state.set(requireNotNull(state.choice.value), false))
        assertFalse(state.permits(computer))
        assertFalse(state.permitsSaved(computer, "paired"))
        assertTrue(state.set(requireNotNull(state.choice.value), true))
        state.forget(computer.id)
        assertFalse(state.permits(computer))
        assertFalse(state.permitsSaved(computer, "paired"))
    }
}

internal fun approvedPairedSharing(connection: Connection, token: String): MobileChatSharing {
    val prefs = mutableMapOf<String, String?>()
    return MobileChatSharing({ prefs[it] }, { key, value -> prefs[key] = value }).apply {
        activateComposer(connection, token)
        check(set(requireNotNull(choice.value), true))
        clear()
    }
}
