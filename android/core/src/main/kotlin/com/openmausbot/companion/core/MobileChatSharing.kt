package com.openmausbot.companion.core

import java.security.MessageDigest
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

/** A choice belongs to one authenticated session on this device. */
class MobileChatSharing(
    private val read: (String) -> String? = { null },
    private val write: (String, String?) -> Unit = { _, _ -> },
    private val readPairing: suspend (String) -> TokenStore.ReadResult = { TokenStore.ReadResult.Missing },
) {
    class Choice internal constructor(val connectionId: String, val allowed: Boolean)
    class ShareConsent internal constructor(
        val connection: Connection,
        internal val active: Choice?,
        internal val savedSession: String?,
    )
    private val current = MutableStateFlow<Choice?>(null)
    val choice = current.asStateFlow()
    private var environment: String? = null
    private var fingerprint: String? = null

    private fun digest(value: String) = MessageDigest.getInstance("SHA-256").digest(value.toByteArray())
        .joinToString("") { "%02x".format(it.toInt() and 255) }

    private fun sessionKey(connection: Connection, token: String): String {
        val scope = if (connection.isMobileAccount) "mobile-ai-v1" else "paired-chat-v1"
        return digest("$scope\u0000${connection.serverEnvironmentId}\u0000$token")
    }

    internal fun activateComposer(connection: Connection, token: String) = activate(connection, token)

    @Synchronized
    internal fun permitsSaved(account: Connection, token: String): Boolean =
        token.isNotBlank() && read(digest(account.id)) == sessionKey(account, token)

    private suspend fun savedSession(connection: Connection): String? {
        val stored = readPairing(connection.id) as? TokenStore.ReadResult.Found ?: return null
        return stored.token.takeIf { it.isNotBlank() }?.let { sessionKey(connection, it) }
    }

    suspend fun consentForShare(connection: Connection): ShareConsent? {
        val active = current.value
        if (active?.connectionId == connection.id) {
            return if (active.allowed) null else ShareConsent(connection, active, null)
        }
        val session = savedSession(connection) ?: return null
        return if (read(digest(connection.id)) == session) null else ShareConsent(connection, active, session)
    }

    suspend fun approveShare(request: ShareConsent): Boolean {
        val target = request.connection
        val session = request.savedSession
        if (session != null && savedSession(target) != session) return false
        return synchronized(this) {
            if (current.value !== request.active) return@synchronized false
            if (session == null) {
                val active = request.active ?: return@synchronized false
                active.connectionId == target.id && environment == target.serverEnvironmentId && set(active, true)
            } else {
                write(digest(target.id), session)
                true
            }
        }
    }

    @Synchronized
    internal fun activate(account: Connection, token: String, explicitChoice: Boolean? = null) {
        clear()
        if (token.isBlank()) return
        val key = digest(account.id)
        val session = sessionKey(account, token)
        val allowed = explicitChoice ?: (read(key) == session)
        if (explicitChoice != null) write(key, if (allowed) session else null)
        environment = account.serverEnvironmentId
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

    @Synchronized
    internal fun permits(connection: Connection): Boolean {
        val active = current.value ?: return false
        return active.connectionId == connection.id && environment == connection.serverEnvironmentId && active.allowed
    }

    @Synchronized
    internal fun forget(id: String) {
        if (current.value?.connectionId == id) clear()
        write(digest(id), null)
    }

    @Synchronized
    internal fun clear() {
        current.value = null
        environment = null
        fingerprint = null
    }
}
