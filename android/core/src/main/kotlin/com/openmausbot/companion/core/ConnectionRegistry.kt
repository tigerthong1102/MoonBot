// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.core

import kotlinx.serialization.Serializable

@Serializable
data class ConnectionRegistry(
    val connections: List<Connection> = emptyList(),
    val activeConnectionId: String? = null,
    val accountDesktops: List<AccountDesktopLink> = emptyList(),
) {
    val activeConnection: Connection?
        get() = activeConnectionId?.let(::connection)

    fun connection(id: String): Connection? = connections.firstOrNull { it.id == id }

    fun normalized(): ConnectionRegistry {
        val unique = connections.distinctBy(Connection::id)
        val active = activeConnectionId?.takeIf { candidate -> unique.any { it.id == candidate } }
            ?: unique.firstOrNull()?.id
        val links = if (accountDesktops.isEmpty()) emptyList() else {
            val owners = unique.mapNotNull { PhoneTwinOwner.from(it)?.directoryKey }.toSet()
            accountDesktops.filter { link -> link.owner in owners && unique.any(link::matches) }
        }
        return ConnectionRegistry(unique, active, links)
    }

    fun upsert(connection: Connection, makeActive: Boolean = true): ConnectionRegistry {
        val position = connections.indexOfFirst { it.id == connection.id }
        val next = if (position < 0) connections + connection else connections.toMutableList().apply {
            set(position, connection)
        }
        return ConnectionRegistry(
            next,
            if (makeActive || activeConnectionId == null) connection.id else activeConnectionId,
            accountDesktops,
        ).normalized()
    }

    fun select(id: String): ConnectionRegistry? =
        if (connections.any { it.id == id }) copy(activeConnectionId = id) else null

    fun remove(id: String): ConnectionRegistry {
        val next = connections.filterNot { it.id == id }
        val active = if (activeConnectionId == id) next.firstOrNull()?.id else activeConnectionId
        return ConnectionRegistry(next, active, accountDesktops).normalized()
    }

    fun matchingConnection(candidate: Connection): Connection? {
        val candidateRoutes = candidate.orderedEndpoints.map { it.url }.toSet()
        if (candidateRoutes.isEmpty()) return null
        return connections.firstOrNull { saved ->
            saved.orderedEndpoints.any { it.url in candidateRoutes }
        }
    }

    companion object {
        /** Decode untrusted persisted data while repairing duplicate/missing selection. */
        fun restoring(connections: List<Connection>, activeConnectionId: String?): ConnectionRegistry {
            val unique = connections.distinctBy(Connection::id)
            val active = activeConnectionId?.takeIf { candidate -> unique.any { it.id == candidate } }
                ?: unique.firstOrNull()?.id
            return ConnectionRegistry(unique, active)
        }
    }
}

data class ConnectionRegistryRestore(
    val registry: ConnectionRegistry,
    val migratedLegacyConnection: Boolean,
)
