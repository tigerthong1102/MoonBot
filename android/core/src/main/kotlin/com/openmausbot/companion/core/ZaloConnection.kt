package com.openmausbot.companion.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

@Serializable
data class ZaloShopSummary(val slot: String, val name: String? = null, val phase: String)

@Serializable
class ZaloConnection(
    val phase: String, val binding: String? = null, val slot: String? = null, val account: String? = null,
    val name: String? = null, val id: String? = null, val accountId: String? = null,
    val termsVersion: String? = null, val terms: List<String> = emptyList(), val providerPlan: Boolean? = null,
    val limit: Int? = null, val accounts: List<ZaloShopSummary> = emptyList(),
)

sealed interface ZaloRequest {
    data object ListBots : ZaloRequest
    class Verify(val owner: ZaloConnection, val token: String, val vi: Boolean) : ZaloRequest
    class Approve(val owner: ZaloConnection, val candidate: ZaloConnection) : ZaloRequest
}

internal fun ZaloRequest.payload() = buildJsonObject {
    when (val input = this@payload) {
        ZaloRequest.ListBots -> put("action", "list")
        is ZaloRequest.Verify -> {
            require(input.token.matches(Regex("[0-9]{1,32}:[A-Za-z0-9_-]{1,256}")))
            put("action", "begin")
            put("slot", requireNotNull(input.owner.slot))
            put("binding", requireNotNull(input.owner.binding))
            put("language", if (input.vi) "vi" else "en")
            put("token", input.token)
        }
        is ZaloRequest.Approve -> {
            val candidate = input.candidate
            require(candidate.slot == input.owner.slot && candidate.phase == "candidate" && candidate.terms.isNotEmpty())
            put("action", "activate")
            put("slot", requireNotNull(input.owner.slot))
            put("binding", requireNotNull(input.owner.binding))
            put("id", requireNotNull(candidate.id))
            put("accountId", requireNotNull(candidate.accountId))
            put("termsVersion", requireNotNull(candidate.termsVersion))
            put("providerPlan", requireNotNull(candidate.providerPlan))
            put("consent", true)
        }
    }
}
