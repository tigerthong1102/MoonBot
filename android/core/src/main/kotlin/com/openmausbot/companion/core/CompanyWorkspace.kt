package com.openmausbot.companion.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

data class CompanyProfileInput(
    val name: String = "",
    val goal: String = "",
    val product: String = "",
    val audience: String = "",
    val source: String = "",
    val business: String = "",
    val stage: String = "",
    val locale: String = "en",
) {
    companion object {
        val languages = listOf("en", "vi", "de", "es", "fr", "hi", "ja", "pt-br", "zh", "zh-tw",
            "uk", "tr", "pl", "ru", "it", "ko", "id", "th", "fa")
    }

    val complete: Boolean get() = companyField(name) && companyField(goal, 300) && companyField(product, 300) &&
        companyField(audience, 200) && companyField(source, 200) && (business.isEmpty() || companyField(business)) &&
        stage in setOf("new", "existing") && locale in languages
}

@Serializable
data class CompanyRecord(
    val id: String,
    val name: String,
    val revision: Long,
    val paused: Boolean,
    val revoked: Boolean,
    val stale: Boolean,
    val available: List<String>,
    val tasks: List<Draft>,
    val goal: String? = null,
    val source: String? = null,
    val businessLabel: String? = null,
    val priority: String? = null,
    val deadline: String? = null,
    val blocker: String? = null,
    val hasRemaining: Boolean = false,
    val registrationAvailable: Boolean = false,
    val profilesOnly: Boolean = false,
    val renameAvailable: Boolean = false,
    val pauseAvailable: Boolean = true,
) {
    @Serializable
    data class Draft(val id: String, val kind: String, val output: String, val status: String,
                     val incomplete: Boolean = false)

    val writable: Boolean get() = !revoked && (profilesOnly || !stale)
    val draftKinds: List<String> get() = if (profilesOnly || paused || !writable) emptyList() else
        available.distinct().filter { it in setOf("brief", "sales", "marketing", "week", "cash") }

    fun forDirectory(index: CompanyIndex): CompanyRecord {
        val restricted = profilesOnly || index.profilesOnly
        return copy(
            profilesOnly = restricted,
            tasks = if (restricted) emptyList() else tasks,
            available = if (restricted || index.reviewOnly) emptyList() else available,
            hasRemaining = !restricted && hasRemaining,
            registrationAvailable = registrationAvailable && index.canManageProfiles && !revoked,
            renameAvailable = renameAvailable && index.canManageProfiles && !revoked,
            // A profiles-only projection cannot show the plan cancellation warning.
            pauseAvailable = pauseAvailable && !index.reviewOnly && !revoked && !(restricted && hasRemaining),
        )
    }

    internal fun validated(): CompanyRecord {
        require(companyId.matches(id) && companyField(name) && revision in 1..9_007_199_254_740_991L)
        require(tasks.all { it.id.isNotBlank() && it.status in setOf("review", "accepted", "rejected") })
        require(tasks.map { it.id }.distinct().size == tasks.size)
        return this
    }
}

sealed interface CompanyOperation {
    data class Read(val id: String) : CompanyOperation
    data class Create(val profile: CompanyProfileInput) : CompanyOperation
    data class Rename(val id: String, val revision: Long, val name: String) : CompanyOperation {
        fun validFor(record: CompanyRecord): Boolean = record.renameAvailable && !record.revoked &&
            id == record.id && revision == record.revision && companyField(name) && name.trim() != record.name
    }
    data class Pause(val paused: Boolean) : CompanyOperation
    data class Draft(val kind: String) : CompanyOperation
    data class Review(val task: String, val accept: Boolean) : CompanyOperation
}

internal fun CompanyOperation.permitted(index: CompanyIndex): Boolean = when (this) {
    is CompanyOperation.Read -> true
    is CompanyOperation.Create, is CompanyOperation.Rename -> index.canManageProfiles
    is CompanyOperation.Pause, is CompanyOperation.Draft, is CompanyOperation.Review -> !index.reviewOnly
}

internal fun CompanyOperation.payload(account: String, index: CompanyIndex, record: CompanyRecord?): JsonObject {
    require(validCompanyAccount(account))
    require(permitted(index))
    val operation = this
    return buildJsonObject {
        put("account", account)
        when (operation) {
            is CompanyOperation.Read -> {
                require(companyId.matches(operation.id) && index.companies.any { it.id == operation.id })
                put("action", "read")
                put("id", operation.id)
            }
            is CompanyOperation.Create -> {
                val input = operation.profile
                require(input.complete)
                put("action", "create")
                put("version", index.version)
                putJsonObject("profile") {
                    put("version", 1)
                    put("approved", true)
                    put("consent", false)
                    put("locale", input.locale)
                    put("name", input.name.trim())
                    put("goal", input.goal.trim())
                    put("product", input.product.trim())
                    put("audience", input.audience.trim())
                    put("source", input.source.trim())
                    put("stage", input.stage)
                    put("template", if (input.business.isBlank()) "unknown" else "custom")
                    if (input.business.isNotBlank()) put("businessLabel", input.business.trim())
                }
            }
            else -> {
                val current = requireNotNull(record).forDirectory(index).validated()
                require(current.writable || operation is CompanyOperation.Rename)
                put("id", current.id)
                put("revision", current.revision)
                when (operation) {
                    is CompanyOperation.Rename -> {
                        require(operation.validFor(current))
                        put("action", "rename")
                        put("name", operation.name.trim())
                    }
                    is CompanyOperation.Pause -> {
                        require(current.pauseAvailable && current.paused != operation.paused)
                        put("action", if (operation.paused) "pause" else "resume")
                    }
                    is CompanyOperation.Draft -> {
                        require(operation.kind in current.draftKinds)
                        put("action", "draft")
                        put("kind", operation.kind)
                    }
                    is CompanyOperation.Review -> {
                        require(!current.paused && current.tasks.any {
                            it.id == operation.task && it.status == "review" && (!operation.accept || !it.incomplete)
                        })
                        put("action", if (operation.accept) "accept" else "reject")
                        put("task", operation.task)
                    }
                }
            }
        }
    }
}

typealias CompanyRegistrationAccess = suspend (id: String, change: CompanyRegistration?, beforeSave: () -> Unit) -> CompanyRegistration

class CompanyWorkspace internal constructor(
    val scopeKey: String,
    val index: CompanyIndex,
    val perform: suspend (CompanyOperation) -> CompanyRecord,
    val registration: CompanyRegistrationAccess,
    val memory: CompanyMemoryAccess,
) {
    class ScopeChanged internal constructor() : IllegalArgumentException("Company account or history changed")
}

@Serializable
data class BusinessRegistration(
    val legalName: String = "",
    val number: String = "",
    val authority: String = "",
    val issuedOn: String = "",
) {
    companion object {
        private val forbidden = Regex("[\\p{Cc}\\p{Cf}\\p{Cs}\\p{Zl}\\p{Zp}]")
        private val datePattern = Regex("[0-9]{4}-[0-9]{2}-[0-9]{2}")
        fun allowed(value: String, limit: Int) = value.length <= limit && !forbidden.containsMatchIn(value)
        fun naturalText(value: String, limit: Int) = allowed(value, limit) ||
            ('\u200c' in value && companyField(value, limit))
    }
    val normalized: BusinessRegistration get() = copy(legalName = legalName.trim(), number = number.trim(), authority = authority.trim())
    val validDate: Boolean get() = issuedOn.isEmpty() || (datePattern.matches(issuedOn) &&
        runCatching { java.time.LocalDate.parse(issuedOn).year > 0 }.getOrDefault(false))
    val valid: Boolean get() = legalName.isNotBlank() && naturalText(legalName, 160) &&
        allowed(number, 80) && naturalText(authority, 160) && validDate

    override fun toString(): String = "BusinessRegistration(redacted)"
}

@Serializable
data class CompanyRegistration(val id: String, val revision: Long, val registration: BusinessRegistration?) {
    internal fun validate(company: String) {
        require(id == company && companyId.matches(id) && revision in 0..9_007_199_254_740_991L)
        require(registration == null || registration.valid)
    }
}

internal fun registrationResponse(bytes: ByteArray, id: String, change: CompanyRegistration?): CompanyRegistration {
    val wire = try {
        CompanionJson.parseToJsonElement(bytes.decodeToString(throwOnInvalidSequence = true)) as? JsonObject
            ?: error("Invalid registration response")
    } catch (_: SerializationException) {
        // A truncated receipt cannot establish that a dispatched write was rejected.
        throw java.io.IOException("Unreadable registration response")
    }
    require(wire.keys == setOf("id", "revision", "registration"))
    require((wire["revision"] as? JsonPrimitive)?.takeUnless { it.isString }?.longOrNull != null)
    val details = wire["registration"]
    require(details == JsonNull || details is JsonObject &&
        details.keys == setOf("legalName", "number", "authority", "issuedOn") &&
        details.values.all { it is JsonPrimitive && it.isString })
    val result = CompanionJson.decodeFromJsonElement<CompanyRegistration>(wire)
    result.validate(id)
    require(result.registration == null || (result.revision > 0 && result.registration == result.registration.normalized))
    if (change != null) {
        require(result.revision == change.revision + 1 && result.registration == change.registration?.normalized)
    }
    return result
}

// Legal identifiers belong only to the private registration endpoint, never to company profiles or drafts.
internal fun registrationPayload(account: String, id: String, change: CompanyRegistration?): JsonObject {
    require(companyId.matches(id) && validCompanyAccount(account))
    return buildJsonObject {
        put("account", account)
        put("id", id)
        if (change == null) {
            put("action", "registrationRead")
        } else {
            change.validate(id)
            put("action", "registrationSave")
            put("revision", change.revision)
            val details = change.registration
            if (details == null) {
                require(change.revision > 0)
                put("registration", JsonNull)
            } else {
                putJsonObject("registration") {
                    put("legalName", details.legalName.trim())
                    put("number", details.number.trim())
                    put("authority", details.authority.trim())
                    put("issuedOn", details.issuedOn)
                }
            }
        }
    }
}
