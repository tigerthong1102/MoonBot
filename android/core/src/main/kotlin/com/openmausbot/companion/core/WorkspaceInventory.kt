package com.openmausbot.companion.core

import java.net.URLDecoder
import kotlinx.serialization.Serializable

fun mayReadTeamFileInventory(connection: Connection?): Boolean =
    connection != null && !connection.serverEnvironmentId.isNullOrEmpty() && !connection.isMobileAccount &&
        connection.serverScopes?.any { it == "client" || it == "admin" } == true
fun mayReadWorkspaceInventory(connection: Connection?): Boolean =
    if (connection?.pairedWithServer == true) mayReadTeamFileInventory(connection) else mayReadAppsDashboard(connection)
object WorkspaceInventoryPath {
    private val leaf = Regex("[^/\\\\:?#\\p{Cc}\\p{Cf}]+")
    private val url = Regex("%[0-9a-f]{2}|omb_page_code|\\.mausbot\\.page|\\.netlify\\.app", RegexOption.IGNORE_CASE)
    private val botId = Regex("[A-Za-z0-9_-]+")
    fun safeName(name: String): Boolean {
        if (name.isEmpty() || name.length > 255 || name.trim() != name) return false
        var decoded = name
        repeat(2) { decoded = try { URLDecoder.decode(decoded.replace("+", "%2B"), "UTF-8") } catch (_: IllegalArgumentException) { decoded } }
        return decoded != "." && decoded != ".." && decoded.trim() == decoded && leaf.matches(decoded) && !url.containsMatchIn(decoded)
    }
    fun isCanonical(path: String): Boolean = path.length <= 1024 && (path.isEmpty() || (!path.startsWith('/') && !path.endsWith('/') && path.split('/').all(::safeName)))
    fun joined(parent: String, name: String): String? {
        if (!isCanonical(parent) || !safeName(name)) return null
        return (if (parent.isEmpty()) name else "$parent/$name").takeIf(::isCanonical)
    }
    fun isBotID(id: String): Boolean = id.length <= 128 && botId.matches(id)
}
@Serializable internal data class WorkspaceSharedFileWire(val name: String? = null, val sharedAt: Double) {
    fun visible() = WorkspaceSharedFile(name?.takeIf(WorkspaceInventoryPath::safeName), sharedAt)
}
@Serializable internal data class WorkspaceSharedFilesWire(val files: List<WorkspaceSharedFileWire>, val limited: Boolean)
data class WorkspaceSharedFile(val name: String?, val sharedAt: Double)
data class WorkspaceSharedFiles(val files: List<WorkspaceSharedFile>, val limited: Boolean)
@Serializable internal data class TeamInventoryWire(val path: String, val entries: List<Entry>) {
    @Serializable data class Entry(val name: String, val path: String, val kind: String, val size: Long)
    fun projected(expected: String): WorkspaceTeamFiles {
        if (path != expected || !WorkspaceInventoryPath.isCanonical(path)) throw APIError.Transport("Invalid team file listing.")
        val seen = mutableSetOf<String>()
        var limited = entries.size > 200
        val rows = entries.take(200).mapNotNull { row ->
            val full = WorkspaceInventoryPath.joined(path, row.name)
            val kind = when (row.kind) { "file" -> WorkspaceTeamFile.Kind.File; "folder" -> WorkspaceTeamFile.Kind.Folder; else -> null }
            if (full == null || full != row.path || kind == null || row.size < 0 || !seen.add(full)) { limited = true; null }
            else WorkspaceTeamFile(row.name, full, kind, row.size)
        }
        return WorkspaceTeamFiles(rows, limited)
    }
}
data class WorkspaceTeamFile(val name: String, val relativePath: String, val kind: Kind, val size: Long) { enum class Kind { File, Folder } }
data class WorkspaceTeamFiles(val entries: List<WorkspaceTeamFile>, val limited: Boolean)
