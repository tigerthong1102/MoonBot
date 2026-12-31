package com.openmausbot.companion.core

import java.util.UUID
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody
import okio.BufferedSink

enum class BillingTarget(val id: String, val monthlyUsd: Int? = null) {
    Starter("starter", 10), Plus("plus", 20), Pro("pro", 50),
    Super("super", 100), Max("max", 200), Ultra("ultra", 500),
    Credits("credits"), Billing("billing");

    companion object {
        val plans = entries.filter { it.monthlyUsd != null }
    }
}

class MobileBilling internal constructor(
    internal val scope: AccountWorkspaceScope,
    internal val clientID: UUID,
    private val owner: CompanionClient.MobileHistoryScope,
    val plan: MobilePlus?,
    val resumePlan: BillingTarget?,
) {
    val current = BillingTarget.plans.firstOrNull { it.id == plan?.tier }
    internal val generation get() = owner.historyGeneration

    internal fun matches(other: CompanionClient.MobileHistoryScope) =
        owner.account == other.account && generation == other.historyGeneration

    internal fun unchanged(other: MobileBilling) =
        clientID == other.clientID && matches(other.owner) && scope == other.scope && resumePlan == other.resumePlan &&
            (if (plan == null) other.plan == null else other.plan != null &&
                plan.sharesHistory(other.plan) && plan.autoRenew == other.plan.autoRenew)

    fun permits(target: BillingTarget): Boolean {
        if (plan != null && plan.ends <= System.currentTimeMillis()) return false
        if (target == BillingTarget.Billing) return true
        if (resumePlan != null) return target == resumePlan
        if (plan == null) return true
        if (target == current) return plan.autoRenew == true
        if (plan.settling || plan.receiptReview || plan.reconciling) return false
        if (target == BillingTarget.Credits) return true
        val price = current?.monthlyUsd ?: return false
        return requireNotNull(target.monthlyUsd) > price || plan.autoRenew == true
    }
}

internal suspend fun CompanionClient.readMobileBilling(
    scope: AccountWorkspaceScope, confirm: suspend () -> Unit,
): MobileBilling? {
    require(hasAccountExportSession && connection.id == scope.connectionId)
    val owner = mobileHistoryScope(confirm)
    require(owner.account.isNotBlank() && owner.historyGeneration >= 0)
    val status = plusStatus(owner.historyGeneration, confirm) ?: return null
    val plan = MobilePlus.read(plusSessionID, scope, owner, status)
    fun pendingTier(field: String): BillingTarget {
        val id = status.getValue(field)
        require(id is JsonPrimitive && id.isString)
        return BillingTarget.plans.single { it.id == id.content }
    }
    val resumePlan = when {
        "resumePlan" in status -> {
            require(plan == null && status.keys == setOf("ready", "resumePlan"))
            pendingTier("resumePlan")
        }
        "pendingUpgrade" in status -> {
            require(plan != null && plan.autoRenew == false && "chatScope" !in status)
            require(!plan.settling && !plan.receiptReview && !plan.reconciling)
            val pass = BillingTarget.plans.single { it.id == plan.tier }
            val upgrade = pendingTier("pendingUpgrade")
            require(pass == BillingTarget.Plus || pass == BillingTarget.Pro)
            require(requireNotNull(upgrade.monthlyUsd) > requireNotNull(pass.monthlyUsd))
            upgrade
        }
        else -> null
    }
    val snapshot = MobileBilling(scope, plusSessionID, owner, plan, resumePlan)
    return snapshot.takeIf { it.matches(mobileHistoryScope(confirm)) }
}

internal class BillingRequest(target: BillingTarget, language: String) : RequestBody() {
    private val bytes = buildJsonObject {
        put("target", target.id)
        put("lang", if (language == "vi") "vi" else "en")
    }.toString().toByteArray()

    override fun isOneShot() = true
    override fun contentLength() = bytes.size.toLong()
    override fun contentType() = "application/json".toMediaType()
    override fun writeTo(sink: BufferedSink) { sink.write(bytes) }
}
