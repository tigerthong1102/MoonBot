package com.openmausbot.companion.core

import java.util.UUID
import kotlinx.serialization.json.JsonArray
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
    private val pendingTier: BillingTarget?,
    val statusUnavailable: Boolean = false,
    private val allowedTiers: List<BillingTarget>? = null,
    private val renewalOmitted: Boolean = false,
) {
    val current = BillingTarget.plans.firstOrNull { it.id == plan?.tier }
    val resumePlan = pendingTier?.takeIf { allowedTiers == null || it in allowedTiers }
    internal val generation get() = owner.historyGeneration

    internal fun matches(other: CompanionClient.MobileHistoryScope) =
        owner.account == other.account && generation == other.historyGeneration

    internal fun unchanged(other: MobileBilling) =
        clientID == other.clientID && matches(other.owner) && scope == other.scope &&
            statusUnavailable == other.statusUnavailable && allowedTiers == other.allowedTiers &&
            pendingTier == other.pendingTier && renewalOmitted == other.renewalOmitted &&
            (if (plan == null) other.plan == null else other.plan != null &&
                plan.sharesHistory(other.plan) && plan.autoRenew == other.plan.autoRenew)

    private fun available() = !statusUnavailable && (plan == null || (plan.ends > System.currentTimeMillis() &&
        !plan.settling && !plan.receiptReview && !plan.reconciling))

    // The web service verifies its own account. This exception never permits a tier handoff.
    fun permitsRenewalService(target: BillingTarget) = available() && renewalOmitted &&
        plan?.chatScope != null && target == current && allowedTiers?.singleOrNull() == target

    fun permits(target: BillingTarget): Boolean {
        if (target == BillingTarget.Billing) return true
        if (!available()) return false
        if (target.monthlyUsd != null && allowedTiers != null && target !in allowedTiers) return false
        if (pendingTier != null) return target == resumePlan
        if (plan == null) return target != BillingTarget.Credits
        if (plan.chatScope != null) {
            // A cancellation in progress can omit autoRenew. A tier handoff can authorize a new order.
            return when (plan.autoRenew) {
                true -> true
                false -> target == BillingTarget.Credits
                null -> false
            }
        }
        // Only verified Plus and Pro one-time passes can switch to a higher monthly tier.
        if (plan.autoRenew != false || (current != BillingTarget.Plus && current != BillingTarget.Pro)) return false
        val price = current?.monthlyUsd ?: return false
        return (target.monthlyUsd ?: return false) > price
    }
}

internal suspend fun CompanionClient.readMobileBilling(
    scope: AccountWorkspaceScope, confirm: suspend () -> Unit,
): MobileBilling? {
    require(hasAccountExportSession && connection.id == scope.connectionId)
    val owner = mobileHistoryScope(confirm)
    require(owner.account.isNotBlank() && owner.historyGeneration >= 0)
    val status = try {
        plusStatus(owner.historyGeneration, confirm) ?: return null
    } catch (_: CompanionClient.PlanStatusUnavailable) {
        return MobileBilling(scope, plusSessionID, owner, null, null, statusUnavailable = true)
            .takeIf { it.matches(mobileHistoryScope(confirm)) }
    }
    val plan = MobilePlus.read(plusSessionID, scope, owner, status)
    // Only an absent list leaves all existing choices intact. Malformed lists allow no tier.
    val allowedTiers = status["allowedTiers"]?.let { value ->
        val id = (value as? JsonArray)?.singleOrNull() as? JsonPrimitive
        BillingTarget.plans.filter { id?.isString == true && it.id == id.content }
    }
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
    val snapshot = MobileBilling(scope, plusSessionID, owner, plan, resumePlan, allowedTiers = allowedTiers,
        renewalOmitted = "autoRenew" !in status)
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
