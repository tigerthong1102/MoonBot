package com.openmausbot.companion.core

import java.net.URI
import kotlinx.serialization.Serializable

@Serializable
data class DashboardAppBot(val name: String)

@Serializable
data class DashboardSavedApp(
    val id: String,
    val name: String,
    val bot: DashboardAppBot? = null,
    val manifest: DashboardSavedManifest,
)

@Serializable
data class DashboardSavedManifest(val description: String? = null)

@Serializable
data class DashboardSavedApps(val apps: List<DashboardSavedApp>)

/** Raw site URLs are retained only inside the decode projection; never in the screen's model. */
@Serializable
internal data class DashboardPublishedSiteWire(
    val id: String,
    val title: String,
    val bot: DashboardAppBot,
    val status: String? = null,
    val source: String,
    val access: String,
    val url: String,
) {
    fun visible() = DashboardPublishedSite(id, title, bot, status, dashboardPublicUrl(url, id, source, access, status))
}

@Serializable
internal data class DashboardPublishedSitesWire(val apps: List<DashboardPublishedSiteWire>)

data class DashboardPublishedSite(
    val id: String,
    val title: String,
    val bot: DashboardAppBot,
    val status: String?,
    val safeOpenUrl: URI?,
)

data class DashboardPublishedSites(val apps: List<DashboardPublishedSite>)

fun mayReadAppsDashboard(connection: Connection?): Boolean =
    connection != null && !connection.isMobileAccount &&
        (!connection.pairedWithServer || connection.serverScopes?.contains("admin") == true)

private val pageId = Regex("[a-z0-9]{20,63}")
private val netlifyHost = Regex("[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.netlify\\.app")

internal fun dashboardPublicUrl(raw: String, id: String, source: String, access: String, status: String?): URI? {
    if (status != null || access !in setOf("public", "link") || raw.length > 2048 ||
        raw.any { it.code !in 0x21..0x7e } || raw.contains('\\')) return null
    val url = try { URI(raw) } catch (_: Exception) { return null }
    if (url.scheme != "https" || url.rawUserInfo != null || url.port != -1 ||
        url.rawQuery != null || url.rawFragment != null) return null
    val host = url.host ?: return null
    val authority = "https://$host"
    if (raw != authority && !raw.startsWith("$authority/")) return null
    return when (source) {
        "page" -> {
            val page = id.removePrefix("page-")
            url.takeIf { id.startsWith("page-") && pageId.matches(page) &&
                host == "$page.mausbot.page" && (url.rawPath.isNullOrEmpty() || url.rawPath == "/") }
        }
        "netlify" -> url.takeIf { netlifyHost.matches(host) }
        else -> null
    }
}
