package com.openmausbot.companion.core

import kotlinx.serialization.Serializable

@Serializable
data class DeviceSource(val scope: String, val name: String, val kind: String, val text: String) {
    companion object {
        const val FORMAT = "startupbot-memory-v1"
        const val MAX_BYTES = 524288
        const val LOCAL_ALLOWANCE = 2_000_000_000L
    }
}
