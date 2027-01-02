package com.openmausbot.companion.core

import java.util.Base64
import java.util.UUID
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put

private const val PART_BYTES = 12_288
private const val BATCH_BYTES = 7 * PART_BYTES

private fun JsonObjectBuilder.batch(start: Int, size: Int) {
    put("part", start / PART_BYTES)
    val count = (size + PART_BYTES - 1) / PART_BYTES
    if (count > 1) put("count", count)
}

private fun JsonObject.pageToken(key: String): String? {
    val value = get(key) ?: return null
    require(value is JsonPrimitive && value.isString && value.content.isNotBlank() && value.content.encodeToByteArray().size <= 256)
    return value.content
}

private inline fun <reified T> exactMemoryResponse(wire: JsonObject): T {
    val decoded = try {
        CompanionJson.decodeFromJsonElement<T>(wire)
    } catch (_: IllegalArgumentException) {
        error("Invalid company memory receipt")
    }
    require(CompanionJson.encodeToJsonElement(decoded) == wire)
    return decoded
}

internal class CompanyMemoryWire(
    private val account: String,
    private val record: CompanyRecord,
    private val post: suspend (JsonObject, Int) -> ByteArray,
) {
    private val id get() = record.id

    private suspend fun request(action: String, limit: Int = 1024, fields: JsonObjectBuilder.() -> Unit = {}): JsonObject {
        currentCoroutineContext().ensureActive()
        val bytes = post(buildJsonObject {
            put("account", account)
            put("id", id)
            put("action", action)
            fields()
        }, limit)
        currentCoroutineContext().ensureActive()
        require(bytes.size <= limit)
        return try {
            CompanionJson.parseToJsonElement(bytes.decodeToString(throwOnInvalidSequence = true)) as? JsonObject
                ?: error("Invalid company memory response")
        } catch (_: IllegalArgumentException) {
            error("Invalid company memory response")
        }
    }

    private suspend fun load(): CompanyMemory {
        var after: String? = null
        var version: String? = null
        var companies: List<CompanyMemory.Company>? = null
        val cursors = mutableSetOf<String>()
        val keys = mutableSetOf<String>()
        val items = mutableListOf<MemoryItem>()
        while (true) {
            val response = request("memoryList", 4_194_304) {
                after?.let { put("after", it); put("version", requireNotNull(version)) }
            }
            val next = response.pageToken("next")
            val snapshot = response.pageToken("version")
            require((next == null) == (snapshot == null))
            val body = if (next == null) response else JsonObject(response - "next" - "version")
            val page = exactMemoryResponse<CompanyMemory>(body).checked(id)
            currentCoroutineContext().ensureActive()
            if (after == null && next == null) return page
            require(page.items.isNotEmpty() && page.items.all { keys.add(it.key) })
            if (companies == null) companies = page.companies else require(page.companies == companies)
            items.addAll(page.items)
            if (next == null) return page.copy(items = items)
            require(cursors.add(next) && cursors.size < 128 && (version == null || snapshot == version))
            after = next
            version = snapshot
        }
    }

    suspend fun execute(page: CompanyMemory?, operation: MemoryRequest): MemoryResult {
        currentCoroutineContext().ensureActive()
        require(validCompanyAccount(account) && companyId.matches(id) && record.registrationAvailable && !record.revoked)
        if (operation == MemoryRequest.Load) return load()
        require(page != null && page.id == id)
        if (operation is MemoryRequest.Download) {
            require(operation.item in page.items)
            return download(operation.item)
        }
        require(!record.paused && !page.paused)
        return when (operation) {
            is MemoryRequest.Save -> {
                require(page.canSave(operation.item, operation.replacement))
                save(page, operation.item.normalized, operation.replacement)
            }
            is MemoryRequest.Delete -> {
                val item = operation.item
                require(item in page.items && page.active(item.companyIds))
                val result = request("memoryDelete") {
                    put("key", item.key)
                    put("revision", item.revision)
                }
                require(result == buildJsonObject { put("id", id); put("key", item.key); put("deleted", true) })
                MemoryResult.Deleted
            }
        }
    }

    private suspend fun save(page: CompanyMemory, item: MemoryItem, file: MemoryAttachment?): MemoryItem {
        val uploadId = file?.let { UUID.randomUUID().toString() }
        try {
            if (file != null) upload(requireNotNull(uploadId), file.data)
            val wire = request("memorySave", 262_144) {
                put("item", CompanionJson.encodeToJsonElement(item.copy(file = null)))
                if (file != null) {
                    put("upload", requireNotNull(uploadId))
                    put("file", CompanionJson.encodeToJsonElement(file.file))
                }
            }
            val saved = exactMemoryResponse<MemoryItem>(wire)
            require(companyId.matches(saved.key) && (item.key.isEmpty() || saved.key == item.key))
            if (item.key.isEmpty()) require(page.items.none { it.key == saved.key })
            val expected = item.copy(key = saved.key, revision = item.revision + 1, file = file?.file ?: item.file)
            require(saved.equivalent(expected))
            return saved
        } catch (error: Exception) {
            if (uploadId != null) discard(uploadId, error)
            throw error
        }
    }

    private suspend fun discard(upload: String, failure: Exception) {
        if (failure is CompanyWorkspace.ScopeChanged) return
        if (failure is APIError.Status && (failure.code == 401 || failure.code == 403 ||
                failure.serverMessage in setOf("account_changed", "history_changed"))) return
        try {
            withContext(NonCancellable) {
                withTimeout(5_000L) {
                    val receipt = request("memoryPart") {
                        put("upload", upload)
                        put("discard", true)
                    }
                    require(receipt == buildJsonObject { put("id", id); put("upload", upload); put("discarded", true) })
                }
            }
        } catch (_: Exception) {
            // Discard removes only staged bytes. Its outcome cannot resolve an uncertain save.
        }
    }

    private suspend fun upload(upload: String, bytes: ByteArray) {
        for (start in bytes.indices step BATCH_BYTES) {
            // Full parts are divisible by three, so their concatenated Base64 has no interior padding.
            val fragment = bytes.copyOfRange(start, minOf(start + BATCH_BYTES, bytes.size))
            val receipt = request("memoryPart") {
                put("upload", upload)
                batch(start, fragment.size)
                put("data", Base64.getEncoder().encodeToString(fragment))
            }
            require(receipt == buildJsonObject { put("id", id); put("upload", upload); batch(start, fragment.size) })
        }
    }

    private suspend fun download(item: MemoryItem): MemoryAttachment {
        val file = requireNotNull(item.file)
        require(file.valid)
        val bytes = ByteArray(file.size)
        for (start in bytes.indices step BATCH_BYTES) {
            val size = minOf(BATCH_BYTES, bytes.size - start)
            val encodedSize = (size + 2) / 3 * 4
            val receipt = request("memoryFile", encodedSize + 1024) {
                put("key", item.key)
                put("revision", item.revision)
                batch(start, size)
            }
            val data = (receipt["data"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: error("Missing file data")
            require(data.length == encodedSize)
            require(receipt == buildJsonObject {
                put("id", id)
                put("key", item.key)
                put("revision", item.revision)
                batch(start, size)
                put("data", data)
            })
            val decoded = Base64.getDecoder().decode(data)
            require(decoded.size == size && Base64.getEncoder().encodeToString(decoded) == data)
            decoded.copyInto(bytes, start)
        }
        currentCoroutineContext().ensureActive()
        return MemoryAttachment(file, bytes)
    }
}
