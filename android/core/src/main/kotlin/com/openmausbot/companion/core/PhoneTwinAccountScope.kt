package com.openmausbot.companion.core

import java.io.File
import java.net.URI
import java.security.MessageDigest
import java.util.Locale

/** Stable mobile account identity returned by the authenticated gateway, never an email or bearer. */
@ConsistentCopyVisibility
data class PhoneTwinOwner private constructor(val directoryKey: String) {
    fun database(inDirectory: File): File {
        val folder = File(inDirectory, "PhoneTwin/accounts/$directoryKey")
        check(folder.isDirectory || folder.mkdirs() || folder.isDirectory)
        return File(folder, "chat.sqlite")
    }

    companion object {
        fun from(connection: Connection): PhoneTwinOwner? {
            if (!Regex("^mobile-[a-f0-9]{64}$").matches(connection.id)) return null
            val environment = connection.serverEnvironmentId ?: return null
            val prefix = "startupbot-mobile:"
            if (!environment.startsWith(prefix)) return null
            val issuer = origin(runCatching { URI(environment.removePrefix(prefix)) }.getOrNull()) ?: return null
            if (origin(connection.baseUrl) != issuer) return null
            val bytes = ("phone-twin-account-v1\u0000" + environment + "\u0000" + connection.id).toByteArray(Charsets.UTF_8)
            val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
            return PhoneTwinOwner(digest.joinToString("") { "%02x".format(Locale.ROOT, it.toInt() and 255) })
        }

        private fun origin(uri: URI?): String? {
            if (uri == null || uri.scheme != "https" || uri.host.isNullOrBlank() || uri.rawUserInfo != null ||
                uri.rawQuery != null || uri.rawFragment != null || uri.rawPath !in listOf("", "/") ||
                uri.port != -1 && uri.port !in 1..65535) return null
            return uri.host.lowercase(Locale.ROOT) + ":" + (if (uri.port == -1) 443 else uri.port)
        }

        /** Metadata only: never open, export, migrate or delete data without an assigned owner. */
        fun hasUnassignedLegacyData(inDirectory: File): Boolean =
            File(inDirectory, "phone-twin-chat.sqlite").exists()
    }
}

/** The epoch changes when even the same account receives a replacement client/credential. */
data class PhoneTwinScope(val owner: PhoneTwinOwner, val clientEpoch: Long)
