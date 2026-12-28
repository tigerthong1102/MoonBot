package com.openmausbot.companion.core

import kotlinx.serialization.Serializable

/** Local registry metadata. Never accepted from a QR code, a device name or a network response. */
@Serializable
data class AccountDesktopLink(
    val owner: String, val desktopId: String, val pairingId: String,
    val origin: String = "", val identity: String = "",
) {
    internal fun matches(computer: Connection) = this == create(owner, computer)

    companion object {
        internal fun create(owner: String, computer: Connection): AccountDesktopLink? {
            val pairingId = computer.localPairingId ?: return null
            val route = computer.activeEndpoint ?: return null
            if (owner.isBlank() || computer.id.isBlank() || pairingId.isBlank() ||
                !computer.canReadProviderDiagnostics || !route.protectsCredentials || !route.isSecure ||
                !computer.allowsEndpoint(route) || computer.allowedRouteKinds == null) return null
            val server = computer.serverEnvironmentId
            val device = computer.companionDeviceId
            val identity = when {
                !server.isNullOrBlank() && device == null -> "server:$server"
                !device.isNullOrBlank() && server == null -> "device:$device"
                else -> return null
            }
            return AccountDesktopLink(owner, computer.id, pairingId, route.url, identity)
        }
    }
}

internal fun Connection.acceptsDesktopCredential(token: String): Boolean =
    !isMobileAccount && token.isNotBlank() && !token.startsWith("sb_mobile_") &&
        !token.startsWith("omb_pair_") && pairedWithServer == token.startsWith("omb_sess_")

internal fun ConnectionRegistry.removingLinksFor(connection: Connection): ConnectionRegistry {
    val owner = PhoneTwinOwner.from(connection)?.directoryKey
    return copy(accountDesktops = accountDesktops.filterNot { it.owner == owner || it.matches(connection) })
}

internal fun ConnectionRegistry.linkedComputer(owner: PhoneTwinOwner): Connection? {
    if (PhoneTwinOwner.from(activeConnection ?: return null) != owner) return null
    val link = accountDesktops.singleOrNull { it.owner == owner.directoryKey } ?: return null
    val computer = connections.singleOrNull(link::matches) ?: return null
    // Only the route the normal switch would use. Never scan alternates or downgrade a saved route.
    val route = computer.activeEndpoint ?: return null
    if (computer.orderedEndpoints.firstOrNull()?.url != route.url) return null
    return computer
}

internal fun ProviderDiagnostics.hasHealthyProvider(now: Long = System.currentTimeMillis()): Boolean =
    valid() && now - cachedAt in -5_000.0..900_000.0 && providers.any {
        it.healthState == ProviderDiagnostic.Health.AVAILABLE && it.healthAt != null &&
            now - it.healthAt in -5_000.0..900_000.0
    }

class AccountDesktop internal constructor(
    internal val account: PhoneTwinScope,
    internal val computer: Connection,
    internal val version: Any?,
    internal val runtime: Any,
) {
    val name: String get() = computer.name.filterNot { it.isISOControl() }.trim().take(80)
}
