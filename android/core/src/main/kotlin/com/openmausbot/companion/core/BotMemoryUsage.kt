package com.openmausbot.companion.core

import kotlinx.serialization.Serializable
fun mayReadBotMemoryUsage(connection: Connection?): Boolean = when {
    connection == null -> false
    connection.pairedWithServer -> !connection.serverEnvironmentId.isNullOrEmpty() && !connection.isMobileAccount && connection.serverScopes?.contains("admin") == true
    else -> mayReadAppsDashboard(connection)
}
@Serializable data class BotMemoryUsage(val lines: Long,val bytes: Long,val maxLines: Long,val maxBytes: Long,val loadedLines: Long,val loadedBytes: Long,val truncated: Boolean) {
    val isValid: Boolean get() = listOf(lines,bytes,maxLines,maxBytes,loadedLines,loadedBytes).all { it in 0L..9_007_199_254_740_991L } && maxLines>0 && maxBytes>0 &&
        loadedLines<=lines && loadedBytes<=bytes && loadedLines<=maxLines && loadedBytes<=maxBytes && truncated==(loadedLines<lines || loadedBytes<bytes)
}
@Serializable internal data class BotMemoryUsageWire(val index: BotMemoryUsage)
