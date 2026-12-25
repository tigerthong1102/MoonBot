package com.openmausbot.companion.core

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long

data class UsageSection(val source: String, val total: Metrics, val models: List<Metrics>) {
    data class Metrics(val model: String?, val cost: Long, val input: Long?, val output: Long?, val tokens: Long?)

    data class Pending(val model: String, val reserved: Long, val input: Long?, val output: Long?, val tokens: Long?)

    companion object {
        internal fun pending(row: JsonObject): Pending {
            val model = row.getValue("model").jsonPrimitive
            require(model.isString && model.content.isNotEmpty())
            return Pending(model.content, requireNotNull(row.count("reserved")), row.count("input"), row.count("output"), row.count("tokens"))
        }

        private fun JsonObject.count(name: String): Long? {
            val value = getValue(name).jsonPrimitive
            if (value == JsonNull) return null
            require(!value.isString && value.long >= 0)
            return value.long
        }

        private fun metrics(row: JsonObject) = Metrics(
            row["model"]?.takeUnless { it == JsonNull }?.jsonPrimitive?.also { require(it.isString) }?.content,
            requireNotNull(row.count("cost")), row.count("input"), row.count("output"), row.count("tokens"),
        )

        internal fun read(value: JsonObject): UsageSection {
            val source = value.getValue("source").jsonPrimitive.content
            require(source in setOf("plan", "wallet", "openrouter", "openai-direct"))
            return UsageSection(source, metrics(value), value.getValue("models").jsonArray.map { metrics(it.jsonObject) })
        }
    }
}
