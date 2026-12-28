package com.openmausbot.companion.core

import java.security.MessageDigest
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

/** A choice belongs to one authenticated account session on this device. */
class MobileChatSharing(
    private val read: (String) -> String? = { null },
    private val write: (String, String?) -> Unit = { _, _ -> },
) {
    class Choice internal constructor(val connectionId: String, val allowed: Boolean)
    private val current = MutableStateFlow<Choice?>(null)
    val choice = current.asStateFlow()
    private var fingerprint: String? = null

    private fun digest(value: String) = MessageDigest.getInstance("SHA-256").digest(value.toByteArray())
        .joinToString("") { "%02x".format(it.toInt() and 255) }

    private fun sessionKey(account: Connection, token: String) =
        digest("mobile-ai-v1\u0000${account.serverEnvironmentId}\u0000$token")

    internal fun permitsSaved(account: Connection, token: String): Boolean =
        !account.isMobileAccount || (token.isNotBlank() && read(digest(account.id)) == sessionKey(account, token))

    @Synchronized
    internal fun activate(account: Connection, token: String, explicitChoice: Boolean? = null) {
        clear()
        if (!account.isMobileAccount || token.isBlank()) return
        val key = digest(account.id)
        val session = sessionKey(account, token)
        val allowed = explicitChoice ?: (read(key) == session)
        if (explicitChoice != null) write(key, if (allowed) session else null)
        fingerprint = session
        current.value = Choice(account.id, allowed)
    }

    @Synchronized
    fun set(expected: Choice, enabled: Boolean): Boolean {
        val session = fingerprint ?: return false
        if (current.value !== expected) return false
        write(digest(expected.connectionId), if (enabled) session else null)
        current.value = Choice(expected.connectionId, enabled)
        return true
    }

    fun permitsStep(connectionId: String, expected: Choice?): Boolean =
        expected != null && expected === current.value && expected.connectionId == connectionId && expected.allowed

    internal fun permits(connection: Connection): Boolean {
        if (!connection.isMobileAccount) return true
        val active = current.value ?: return false
        return active.connectionId == connection.id && active.allowed
    }

    internal fun forget(id: String) = write(digest(id), null)

    @Synchronized
    internal fun clear() {
        current.value = null
        fingerprint = null
    }
}
