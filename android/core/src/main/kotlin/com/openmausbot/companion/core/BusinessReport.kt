package com.openmausbot.companion.core

import java.time.ZoneId
import java.util.Locale
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

val BotTask.canReceiveBusinessReport: Boolean
    get() = archivedAt == null && closedBy == null && closedAt == null && routineRunId == null

fun businessReportLanguage(locale: Locale): String = when (locale.language) {
    "zh" -> when (locale.script) {
        "Hans" -> "zh"
        "Hant" -> "zh-tw"
        else -> if (locale.country in setOf("HK", "TW", "MO")) "zh-tw" else "zh"
    }
    "pt" -> "pt-br"
    "in" -> "id"
    "iw" -> "he"
    "tl" -> "fil"
    "no" -> "nb"
    else -> locale.language
}

@Serializable
data class BusinessReportOffer(val key: String, val source: String, val template: String) {
    val access: String? get() = when {
        template == "meetings" && source == "Google Calendar" -> "read-calendar"
        template !in setOf("invoices", "receivables") -> null
        source == "Gmail" -> "read-gmail"
        source == "Outlook" -> "read-outlook"
        else -> null
    }
}

@Serializable
internal data class ReportOffersResponse(val offers: List<BusinessReportOffer>)

data class BusinessReportDraft(
    val offer: BusinessReportOffer, val botId: String, val name: String, val prompt: String,
    val days: Int, val hour: Int, val minute: Int, val week: String, val zone: String, val thread: String?,
) {
    internal fun body() = buildJsonObject {
        require(offer.key.startsWith("business-offer:") && botId.isNotBlank())
        require(name.isNotBlank() && prompt.isNotBlank() && thread?.isBlank() != true)
        require(days in setOf(1, 7, 30) && hour in 0..23 && minute in 0..59 && week in setOf("*", "1-5", "0,6"))
        put("fromBusinessOffer", true)
        put("businessOfferKey", offer.key)
        put("enabled", false)
        put("access", requireNotNull(offer.access))
        put("botId", botId)
        put("name", name)
        put("prompt", prompt)
        put("resultsThreadId", thread?.let(::JsonPrimitive) ?: JsonNull)
        put("businessReport", buildJsonObject {
            put("template", offer.template)
            put("days", days)
        })
        put("schedule", buildJsonObject {
            put("type", "cron")
            put("expression", "$minute $hour * * $week")
            put("timeZone", ZoneId.of(zone).id)
        })
    }
}
