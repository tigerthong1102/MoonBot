package com.openmausbot.companion.core

import java.io.OutputStream
import kotlinx.serialization.Serializable

typealias CompanyMemoryAccess = suspend (String, MemoryRequest) -> MemoryResult

sealed interface MemoryRequest {
    data object Load : MemoryRequest
    class Save(val item: MemoryItem, val replacement: MemoryAttachment? = null) : MemoryRequest
    class Delete(val item: MemoryItem) : MemoryRequest
    class Download(val item: MemoryItem) : MemoryRequest
}

sealed interface MemoryResult {
    data object Deleted : MemoryResult
}

@Serializable
data class CompanyMemory(val id: String, val companies: List<Company>, val items: List<MemoryItem>) : MemoryResult {
    @Serializable
    data class Company(val id: String, val name: String, val paused: Boolean, val work: List<Work>) {
        override fun toString() = "Company(redacted)"
    }

    @Serializable
    data class Work(val id: String, val title: String) {
        override fun toString() = "Work(redacted)"
    }

    val paused: Boolean get() = companies.single { it.id == id }.paused

    internal fun checked(selected: String): CompanyMemory {
        require(id == selected && companies.any { it.id == id })
        require(companies.distinctBy { it.id }.size == companies.size)
        val workKeys = mutableSetOf<String>()
        companies.forEach { company ->
            require(companyId.matches(company.id) && companyField(company.name))
            company.work.forEach {
                require(validWorkKey(it.id) && workKeys.add(it.id) && it.title.isNotBlank() && it.title.length <= 300)
            }
        }
        require(items.distinctBy { it.key }.size == items.size)
        val ids = companies.mapTo(mutableSetOf()) { it.id }
        items.forEach {
            require(companyId.matches(it.key) && it.revision in 1..9_007_199_254_740_991L)
            require(it.validContent() && it == it.normalized && it.companyIds.contains(id))
            require(ids.containsAll(it.companyIds) && it.companyIds.distinct() == it.companyIds)
            // A deleted task can leave a reference. It must never become approval for all work.
            require(it.workIds.all(::validWorkKey) && it.workIds.distinct() == it.workIds)
        }
        return this
    }

    fun active(ids: List<String>) = id in ids && ids.distinct() == ids &&
        ids.all { key -> companies.any { it.id == key && !it.paused } }

    fun validWork(item: MemoryItem, replacement: MemoryAttachment? = null): Boolean {
        if (item.workIds.isEmpty()) return true
        val work = item.workIds.toSet()
        val selected = companies.filter { it.id in item.companyIds }
        if (work.size == item.workIds.size && selected.all { it.work.any { task -> task.id in work } } &&
            selected.sumOf { it.work.count { task -> task.id in work } } == work.size) return true
        if (replacement != null || item.approved || item.key.isEmpty() || !active(item.companyIds)) return false
        val prior = items.find { it.key == item.key } ?: return false
        return prior.approved && item.equivalent(prior.copy(approved = false))
    }

    fun canSave(item: MemoryItem, replacement: MemoryAttachment?): Boolean {
        val prior = items.find { it.key == item.key }
        if (prior == null) {
            if (item.key != "" || item.revision != 0L || item.file != null) return false
        } else if (prior.revision != item.revision || prior.file != item.file || !active(prior.companyIds) ||
            (replacement == null && item.normalized.equivalent(prior))) return false
        return active(item.companyIds) && validWork(item, replacement) && item.validContent(replacement?.file ?: item.file)
    }

    override fun toString() = "CompanyMemory(redacted)"
}

private fun validWorkKey(value: String) = value.isNotBlank() && BusinessRegistration.allowed(value, 100)

@Serializable
data class MemoryItem(
    val key: String, val revision: Long, val kind: String, val title: String, val note: String, val location: String,
    val approved: Boolean, val companyIds: List<String>, val workIds: List<String>, val file: MemoryFile? = null,
) : MemoryResult {
    companion object {
        val kinds = listOf("note", "skill", "file", "image", "license")
        fun new(company: String) = MemoryItem("", 0, "note", "", "", "", false, listOf(company), emptyList())
        fun validNote(text: String) = text.length <= 3000 &&
            BusinessRegistration.naturalText(text.replace('\r', ' ').replace('\n', ' ').replace('\t', ' '), 3000)
    }

    val normalized: MemoryItem get() = copy(title = title.trim(), note = note.trim(), location = location.trim())

    internal fun validContent(attachment: MemoryFile? = file): Boolean {
        val hasText = note.isNotBlank() || location.isNotBlank()
        return kind in kinds && title.isNotBlank() && BusinessRegistration.naturalText(title, 120) &&
            validNote(note) && BusinessRegistration.naturalText(location, 180) && (!approved || hasText) &&
            (hasText || attachment != null) && attachment?.valid != false && (kind != "file" || attachment != null) &&
            (kind != "image" || attachment?.type?.startsWith("image/") == true)
    }

    fun equivalent(other: MemoryItem) = copy(companyIds = other.companyIds, workIds = other.workIds) == other &&
        companyIds.sorted() == other.companyIds.sorted() && workIds.sorted() == other.workIds.sorted()

    override fun toString() = "MemoryItem(redacted)"
}

@Serializable
data class MemoryFile(val name: String, val type: String, val size: Int) {
    companion object {
        const val MAX_BYTES = 4 * 1024 * 1024
        fun typeFor(name: String) = when (name.substringAfterLast('.', "").lowercase()) {
            "jpg", "jpeg" -> "image/jpeg"
            "png" -> "image/png"
            "webp" -> "image/webp"
            "pdf" -> "application/pdf"
            "md", "markdown" -> "text/markdown"
            "txt" -> "text/plain"
            else -> null
        }
    }

    internal val valid: Boolean get() {
        val expected = typeFor(name) ?: return false
        return name == name.trim() && name.none { it in "/\\:" } && BusinessRegistration.allowed(name, 160) &&
            size in 1..MAX_BYTES && (type == expected || expected.startsWith("text/") && type in setOf("text/plain", "text/markdown"))
    }

    override fun toString() = "MemoryFile(redacted)"
}

class MemoryAttachment(val file: MemoryFile, bytes: ByteArray) : MemoryResult {
    internal val data: ByteArray
    val excerpt: String?

    init {
        require(file.valid && bytes.size == file.size)
        data = bytes.copyOf()
        fun startsWith(vararg prefix: Int) = data.size >= prefix.size && prefix.indices.all { data[it] == prefix[it].toByte() }
        when (file.type) {
            "image/jpeg" -> require(startsWith(0xff, 0xd8, 0xff))
            "image/png" -> require(startsWith(137, 80, 78, 71, 13, 10, 26, 10))
            "image/webp" -> require(startsWith(82, 73, 70, 70) && data.size >= 12 && data.decodeToString(8, 12) == "WEBP")
            "application/pdf" -> require(startsWith(37, 80, 68, 70, 45))
        }
        excerpt = if (file.type.startsWith("text/")) {
            require(0.toByte() !in data)
            data.decodeToString(throwOnInvalidSequence = true).removePrefix("\uFEFF").trim().takeIf(MemoryItem::validNote)
        } else null
    }

    fun writeTo(output: OutputStream) = output.write(data)
}
