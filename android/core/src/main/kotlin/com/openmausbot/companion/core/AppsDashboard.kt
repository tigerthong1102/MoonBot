package com.openmausbot.companion.core

import java.net.URI
import java.net.URLDecoder
import java.util.UUID
import kotlinx.serialization.Serializable

private val dashboardLinkMarkers = listOf("://", "/api/published-pages", "/api/owner-page-files", "omb_page_code", ".mausbot.page", ".netlify.app")

internal fun dashboardLabel(value: String): String {
    var inspected = value
    repeat(2) {
        inspected = try { URLDecoder.decode(inspected, "UTF-8") } catch (_: IllegalArgumentException) { inspected }
    }
    val normalized = inspected.lowercase().replace(Regex("[\\s\\p{Cf}]+"), "")
    return if (dashboardLinkMarkers.any { it in normalized }) "" else value
}

data class DashboardAppBot(val name: String)

@Serializable
internal data class DashboardAppBotWire(val name: String) {
    fun visible() = DashboardAppBot(dashboardLabel(name))
}

data class DashboardSavedApp(
    val id: String,
    val name: String,
    val bot: DashboardAppBot?,
    val manifest: DashboardSavedManifest,
)

data class DashboardSavedManifest(val description: String?)

@Serializable
internal data class DashboardSavedManifestWire(val description: String? = null) {
    fun visible() = DashboardSavedManifest(description?.let(::dashboardLabel))
}

@Serializable
internal data class DashboardSavedAppWire(
    val id: String,
    val name: String,
    val bot: DashboardAppBotWire? = null,
    val manifest: DashboardSavedManifestWire,
) {
    fun visible() = DashboardSavedApp(id, dashboardLabel(name), bot?.visible(), manifest.visible())
}

@Serializable
internal data class DashboardSavedAppsWire(val apps: List<DashboardSavedAppWire>)

data class DashboardSavedApps(val apps: List<DashboardSavedApp>)

/** Raw site URLs are retained only inside the decode projection; never in the screen's model. */
@Serializable
internal data class DashboardPublishedSiteWire(
    val id: String,
    val title: String,
    val bot: DashboardAppBotWire,
    val status: String? = null,
    val source: String,
    val access: String,
    val url: String,
) {
    fun visible() = DashboardPublishedSite(id, dashboardLabel(title), bot.visible(), status, dashboardPublicUrl(url, id, source, access, status))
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

fun mayReadAppsDashboard(connection: Connection?): Boolean {
    connection ?: return false
    if (connection.pairedWithServer) return !connection.isMobileAccount && connection.serverScopes?.contains("admin") == true
    val pairingID = connection.localPairingId ?: return false
    val validPairing = try { UUID.fromString(pairingID).toString() == pairingID.lowercase() } catch (_: IllegalArgumentException) { false }
    return connection.serverScopes == null && validPairing && connection.companionDeviceId?.let { Regex("[A-Za-z0-9_-]{1,128}").matches(it) } == true
}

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
    if (raw != authority && raw != "$authority/") return null
    return when (source) {
        "page" -> {
            val page = id.removePrefix("page-")
            url.takeIf { id.startsWith("page-") && pageId.matches(page) && host == "$page.mausbot.page" }
        }
        "netlify" -> url.takeIf { access == "public" && netlifyHost.matches(host) }
        else -> null
    }
}
