package com.openmausbot.companion.core

import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.longOrNull

/** Only the standalone account's index. No company detail, plan, goal, schedule or provider data. */
data class CompanyIndex(val version: Long, val companies: List<Entry>, val reviewOnly: Boolean) {
    data class Entry(val id: String, val name: String)
}

private const val MAX_VERSION = 9_007_199_254_740_991L
private val companyId = Regex("[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}")

/** Same owner-advertisement match as iOS. An absent or mismatched hint is not authority to request anything. */
internal fun advertisedCompanyAccount(today: String?, reminders: String?): String? =
    today?.takeIf { it == reminders && validCompanyAccount(it) }

internal fun validCompanyAccount(account: String): Boolean =
    account.isNotBlank() && account == account.trim() && account.toByteArray(Charsets.UTF_8).size in 1..256 &&
        account.none { it.isISOControl() || it.category == CharCategory.FORMAT ||
            it.category in setOf(CharCategory.LINE_SEPARATOR, CharCategory.PARAGRAPH_SEPARATOR, CharCategory.SURROGATE) }

private fun companyName(value: String): Boolean {
    if (value.isBlank() || value.length > 100 || value.toByteArray(Charsets.UTF_8).size > 400) return false
    val code = value.codePoints().toArray()
    return code.indices.all { i ->
        val c = code[i]
        if (c == 0x200c) i > 0 && i + 1 < code.size && Character.isLetter(code[i - 1]) && Character.isLetter(code[i + 1])
        else !Character.isISOControl(c) && c !in 0xd800..0xdfff &&
            Character.getType(c) !in setOf(Character.FORMAT.toInt(), Character.LINE_SEPARATOR.toInt(), Character.PARAGRAPH_SEPARATOR.toInt())
    }
}

/** Strictly project the real gateway list schema, and reject details or malformed/oversized indexes. */
internal fun decodeCompanyIndex(bytes: ByteArray): CompanyIndex {
    require(bytes.size in 1..16_384)
    val text = Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
        .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes)).toString()
    val root = CompanionJson.parseToJsonElement(text) as? JsonObject ?: error("Invalid company index")
    require(root.keys.all { it in setOf("version", "companies", "reviewOnly") })
    fun JsonObject.number(key: String): Long =
        ((get(key) as? JsonPrimitive)?.takeUnless { it.isString }?.longOrNull ?: error("Invalid index number"))
    fun JsonObject.string(key: String): String =
        ((get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content ?: error("Invalid index string"))
    val version = root.number("version")
    require(version in 0..MAX_VERSION)
    val list = root["companies"] as? JsonArray ?: error("Invalid companies")
    require(list.size <= 8)
    val seen = mutableSetOf<String>()
    val companies = list.map {
        val row = it as? JsonObject ?: error("Invalid company")
        require(row.keys == setOf("id", "revision", "name"))
        val id = row.string("id")
        val name = row.string("name")
        require(companyId.matches(id) && seen.add(id) && row.number("revision") in 1..MAX_VERSION && companyName(name))
        CompanyIndex.Entry(id, name)
    }
    val reviewOnly = if (!root.containsKey("reviewOnly")) false else
        (root["reviewOnly"] as? JsonPrimitive)?.takeUnless { it.isString }?.booleanOrNull ?: error("Invalid review status")
    return CompanyIndex(version, companies, reviewOnly)
}
