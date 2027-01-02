// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.core

import java.io.IOException
import java.net.Inet6Address
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.URI
import java.net.UnknownHostException
import java.util.Locale
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Dns
import okhttp3.Headers
import okhttp3.HttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okio.Buffer

internal data class ConnectionEndpoint(val baseUrl: HttpUrl, val dns: Dns)

data class PairingOutcome(
    val response: PairResponse,
    val connection: Connection,
)

class PairingRouteError(val attemptedRoutes: List<String>) : IOException(
    "Couldn't reach this computer through any available route " +
        "(${attemptedRoutes.joinToString()}). Keep Phone access turned on in StartupBot, then try again.",
)

class ServerPairingRetryError(cause: IOException) : IOException(
    if (cause is APIError.Status && cause.code == 429) cause.message
    else "Could not finish connecting to the server. Try again with the same code.", cause,
)

internal const val SCOPED_IPV6_HTTP_HOST = "scoped-ipv6.openmausbot.invalid"

/**
 * OkHttp deliberately rejects RFC 6874 zone identifiers in HttpUrl hosts.
 * A bare IPv6 literal makes OkHttp bypass Dns entirely, so a zoned address
 * uses a private synthetic hostname in HttpUrl. ScopedIpv6Dns maps that name
 * straight to the scoped Inet6Address OkHttp passes to Socket.connect.
 */
internal fun Connection.httpEndpoint(fallbackDns: Dns): ConnectionEndpoint? {
    val dialingEndpoint = activeEndpoint
        ?: CompanionEndpoint.direct(host, port, priority = 0)
        ?: return null
    if (!allowsEndpoint(dialingEndpoint)) return null
    return runCatching {
        val dialingHost = dialingEndpoint.host
        val dialingPort = dialingEndpoint.port
        val dialingScheme = if (dialingEndpoint.isSecure) "https" else "http"
        val bareHost = if (dialingHost.startsWith('[') && dialingHost.endsWith(']')) {
            dialingHost.substring(1, dialingHost.length - 1)
        } else {
            dialingHost
        }
        val zoneAt = if (':' in bareHost) bareHost.indexOf('%') else -1
        require(zoneAt < 0 || zoneAt < bareHost.lastIndex) { "IPv6 zone identifier is empty" }
        val addressHost = if (zoneAt >= 0) bareHost.substring(0, zoneAt) else bareHost
        val httpHost = if (zoneAt >= 0) SCOPED_IPV6_HTTP_HOST else addressHost
        val zone = if (zoneAt >= 0) bareHost.substring(zoneAt + 1) else null
        val url = HttpUrl.Builder()
            .scheme(dialingScheme)
            .host(httpHost)
            .port(dialingPort)
            .build()
        val dns = if (zone == null) {
            fallbackDns
        } else {
            ScopedIpv6Dns(url.host, addressHost, zone, fallbackDns)
        }
        ConnectionEndpoint(url, dns)
    }.getOrNull()
}

internal class ScopedIpv6Dns(
    private val targetHost: String,
    private val addressHost: String,
    private val zone: String,
    private val fallback: Dns,
) : Dns {
    override fun lookup(hostname: String): List<InetAddress> {
        if (!hostname.equals(targetHost, ignoreCase = true)) return fallback.lookup(hostname)
        val unscoped = InetAddress.getByName(addressHost) as? Inet6Address
            ?: throw UnknownHostException("$addressHost is not an IPv6 address")
        val scoped = zone.toIntOrNull()?.let { scopeId ->
            if (scopeId <= 0) throw UnknownHostException("Invalid IPv6 scope id: $zone")
            Inet6Address.getByAddress(addressHost, unscoped.address, scopeId)
        } ?: run {
            val networkInterface = NetworkInterface.getByName(zone)
                ?: throw UnknownHostException("No network interface named $zone")
            Inet6Address.getByAddress(addressHost, unscoped.address, networkInterface)
        }
        return listOf(scoped)
    }
}

class CompanionClient(
    val connection: Connection,
    private val token: String?,
    baseClient: OkHttpClient = OkHttpClient(),
) {
    private val endpoint = connection.httpEndpoint(baseClient.dns)

    private val actionClient = baseClient.newBuilder()
        .followRedirects(baseClient.followRedirects && !connection.pairedWithServer)
        .followSslRedirects(baseClient.followSslRedirects && !connection.pairedWithServer)
        .dns(endpoint?.dns ?: baseClient.dns)
        .callTimeout(ACTION_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .connectTimeout(ACTION_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .readTimeout(ACTION_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .writeTimeout(ACTION_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .build()

    // Metadata-only paired GETs must not become a different request at a redirect target.
    private val pairedMetadataClient = actionClient.newBuilder().followRedirects(false).followSslRedirects(false).build()
    private val nativeDataClient = pairedMetadataClient.newBuilder().retryOnConnectionFailure(false).build()

    private val uploadClient = baseClient.newBuilder()
        .followRedirects(baseClient.followRedirects && !connection.pairedWithServer)
        .followSslRedirects(baseClient.followSslRedirects && !connection.pairedWithServer)
        .dns(endpoint?.dns ?: baseClient.dns)
        .callTimeout(0, TimeUnit.MILLISECONDS)
        .connectTimeout(ACTION_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .readTimeout(ACTION_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .writeTimeout(ACTION_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .build()

    private val streamingClient = baseClient.newBuilder()
        .followRedirects(baseClient.followRedirects && !connection.pairedWithServer)
        .followSslRedirects(baseClient.followSslRedirects && !connection.pairedWithServer)
        .dns(endpoint?.dns ?: baseClient.dns)
        .callTimeout(0, TimeUnit.MILLISECONDS)
        .connectTimeout(ACTION_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .readTimeout(STREAM_IDLE_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .writeTimeout(ACTION_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .build()

    private val avatarGenerationClient = baseClient.newBuilder()
        .followRedirects(baseClient.followRedirects && !connection.pairedWithServer)
        .followSslRedirects(baseClient.followSslRedirects && !connection.pairedWithServer)
        .dns(endpoint?.dns ?: baseClient.dns)
        .callTimeout(AVATAR_GENERATION_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .connectTimeout(AVATAR_GENERATION_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .readTimeout(AVATAR_GENERATION_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .writeTimeout(AVATAR_GENERATION_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .build()

    private val claudeUpdateClient = baseClient.newBuilder()
        .followRedirects(baseClient.followRedirects && !connection.pairedWithServer)
        .followSslRedirects(baseClient.followSslRedirects && !connection.pairedWithServer)
        .dns(endpoint?.dns ?: baseClient.dns)
        .callTimeout(CLAUDE_UPDATE_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .connectTimeout(ACTION_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .readTimeout(CLAUDE_UPDATE_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .writeTimeout(ACTION_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .build()

    /** Read identity without sending the saved bearer to a potentially replaced server. */
    suspend fun environment(): ServerEnvironment {
        connection.requireServerTransport()
        val publicClient = CompanionClient(connection, null, actionClient)
        return publicClient.send(
            publicClient.makeRequest("GET", "/.well-known/openmausbot/environment"),
            publicClient.actionClient.newBuilder().followRedirects(false).followSslRedirects(false).build(),
        )
    }

    private val reviewClient by lazy{actionClient.newBuilder().retryOnConnectionFailure(false).followRedirects(false).followSslRedirects(false).build()}
    private fun pageReviewPath(thread:String,message:String,publishing:Boolean=false):String {
        require(!connection.pairedWithServer&&!token.isNullOrBlank()&&!token.startsWith("sb_mobile_")&&listOf(thread,message).all{it.matches(Regex("[A-Za-z0-9_-]{1,128}"))})
        return "/api/companion/threads/"+thread+"/messages/"+message+(if(publishing)"/private-page-publication-requests" else "/page-publication-requests")
    }
    suspend fun pageReviewCandidate(thread:String,message:String,publishing:Boolean=false):PageReviewCandidate=send<PageReviewCandidate>(makeRequest("GET",pageReviewPath(thread,message,publishing)),reviewClient).also{require(it.isValid&&(!publishing||it.hasPrivateManifest))}
    suspend fun requestPageReview(thread:String,message:String,id:UUID,doc:String,rev:Int,visibility:String,manifest:String?=null,publishing:Boolean=false):MobilePageReviewReceipt{
        require(if(publishing)visibility=="owner"&&manifest!=null else visibility=="owner"||visibility=="public")
        return send<MobilePageReviewReceipt>(makeRequest("POST",pageReviewPath(thread,message,publishing),body=buildJsonObject{put("requestId",id.toString());put("expectedDoc",doc);put("expectedRev",rev);put("visibility",visibility);if(publishing)put("expectedManifest",manifest)}),reviewClient).also{require(it.valid(publishing)&&it.rev==rev&&it.visibility==visibility)}
    }
    suspend fun pageReviewReceipt(id:UUID,publishing:Boolean=false):MobilePageReviewReceipt{
        require(!connection.pairedWithServer&&!token.isNullOrBlank()&&!token.startsWith("sb_mobile_"))
        return send<MobilePageReviewReceipt>(makeRequest("GET",(if(publishing)"/api/companion/private-page-publication-requests/" else "/api/companion/page-publication-requests/")+id.toString()),reviewClient).also{require(it.valid(publishing)&&it.id==id.toString())}
    }

    suspend fun health(): JsonObject = send(makeRequest("GET", "/api/health"))

    suspend fun connectionMetadata(): CompanionConnectionMetadata =
        send(makeRequest("GET", "/api/companion/endpoints"))

    suspend fun fleet(messages: Int? = 50): Fleet = send(makeRequest(
        method = "GET",
        path = "/api/bots",
        query = messages?.let { listOf("messages" to it.toString()) }.orEmpty(),
    ))

    suspend fun messages(threadId: String, before: String? = null, limit: Int = 50): ThreadPage {
        val query = buildList {
            add("limit" to limit.toString())
            before?.let { add("before" to it) }
        }
        return send(makeRequest("GET", "/api/threads/${segment(threadId)}/messages", query))
    }

    suspend fun messagesAround(threadId: String, messageId: String, limit: Int = 50): ThreadPage = send(
        makeRequest(
            "GET",
            "/api/threads/${segment(threadId)}/messages",
            listOf("limit" to limit.toString(), "around" to messageId),
        ),
    )

    suspend fun search(query: String, limit: Int = 40): List<SearchHit> = send<SearchResponse>(
        makeRequest("GET", "/api/search", listOf("q" to query, "limit" to limit.toString())),
    ).hits

    internal val hasAccountExportSession: Boolean get() {
        val origin = connection.activeEndpoint?.url ?: return false
        return token?.startsWith("sb_mobile_") == true && origin.startsWith("https://") &&
            connection.serverEnvironmentId == "startupbot-mobile:" + origin
    }

    suspend fun export(threadId: String, format: String, beforeDispatch: suspend () -> Unit = {}): TranscriptExport {
        if (!threadId.matches(Regex("[A-Za-z0-9_-]+"))) throw APIError.BadUrl
        val raw = perform(makeRequest(
            "GET",
            "/api/threads/${segment(threadId)}/export",
            listOf("format" to format),
        ), beforeDispatch = beforeDispatch)
        check(raw)
        if (!hasAccountExportSession && raw.headers.values("X-StartupBot-Transcript") != listOf("published-page-v1")) {
            throw APIError.Transport("This computer cannot safely export this chat.")
        }
        val fallback = "transcript.${if (format == "json") "json" else "md"}"
        val filename = raw.headers["Content-Disposition"]
            .orEmpty()
            .split(';')
            .map(String::trim)
            .firstOrNull { it.startsWith("filename=", ignoreCase = true) }
            ?.drop("filename=".length)
            ?.trim('"')
            ?: fallback
        return TranscriptExport(
            data = raw.data,
            filename = filename,
            contentType = raw.headers["Content-Type"] ?: "application/octet-stream",
        )
    }

    suspend fun instances(): List<Instance> = send<InstanceList>(
        makeRequest("GET", "/api/instances"),
    ).instances

    suspend fun imageCapableInstanceIds(): Set<String> = instances()
        .filter { it.capabilities?.images == true }
        .mapTo(mutableSetOf(), Instance::instanceId)

    private fun protectedTwinClient(): CompanionClient {
        if (endpoint != null && connection.activeEndpoint?.protectsCredentials == true) return this
        val route = connection.orderedEndpoints.firstOrNull { it.protectsCredentials }
            ?: throw APIError.Transport("Use HTTPS or Tailscale to open AI Twin.")
        return CompanionClient(connection.dialing(route), token, actionClient)
    }

    private fun twinRequestClient(timeout: Long = ACTION_TIMEOUT_SECONDS): OkHttpClient = actionClient.newBuilder()
        .followRedirects(false)
        .followSslRedirects(false)
        .callTimeout(timeout, TimeUnit.SECONDS)
        .readTimeout(timeout, TimeUnit.SECONDS)
        .build()

    suspend fun aiTwin(): AiTwinStatus {
        val client = protectedTwinClient()
        return client.send(client.makeRequest("GET", "/api/ai-twin"), client.twinRequestClient(130))
    }

    suspend fun askAiTwin(profile: AiTwinProfile, question: String, action: AiTwinAction, provider: AiTwinProvider?): AiTwinAnswer {
        require(action == AiTwinAction.Exact || provider != null)
        val client = protectedTwinClient()
        val body = buildJsonObject {
            put("id", profile.id)
            put("revision", profile.revision)
            put("question", question)
            if (action != AiTwinAction.Exact && provider != null) {
                put("key", provider.key)
                put("useProvider", true)
            }
            if (action == AiTwinAction.Draft) put("useMemory", true)
        }
        val path = if (action == AiTwinAction.Draft) "preview" else "lookup"
        val timeout = when (action) {
            AiTwinAction.Exact -> 130L
            AiTwinAction.Semantic, AiTwinAction.Draft -> 200L
        }
        return client.send(client.makeRequest("POST", "/api/ai-twin/$path", body = body), client.twinRequestClient(timeout)) { error ->
            if (error.error == "twin_source_verifying" && error.verification in setOf("scanning", "workspace_changed", "incomplete")) {
                AiTwinAnswer(verification = error.verification)
            } else null
        }
    }

    suspend fun config(): ConfigStatus = send(makeRequest("GET", "/api/config"))

    // Synthesis-provider selection does not transport provider credentials.
    suspend fun updateVoiceProvider(provider: VoiceProvider): ConfigStatus = send(
        makeRequest(
            "PUT",
            "/api/config",
            body = buildJsonObject {
                put("tts", buildJsonObject { put("provider", provider.wire) })
            },
        ),
    )

    suspend fun workspaceSharedFiles(botId: String, beforeDispatch: suspend () -> Unit = {}): WorkspaceSharedFiles {
        if (!mayReadWorkspaceInventory(connection) || !WorkspaceInventoryPath.isBotID(botId) || token.isNullOrEmpty() ||
            token.startsWith("sb_mobile_") || (connection.pairedWithServer && !token.startsWith("omb_sess_"))) {
            throw APIError.Transport("Workspace inventory unavailable for this connection.")
        }
        val wire: WorkspaceSharedFilesWire = send(makeRequest("GET", "/api/bots/$botId/library/inventory")
            .newBuilder().header("Cache-Control", "no-cache, no-store").build(), pairedMetadataClient, beforeDispatch = beforeDispatch)
        return WorkspaceSharedFiles(wire.files.take(200).map { it.visible() }, wire.limited || wire.files.size > 200)
    }
    suspend fun workspaceTeamFiles(folder: String, beforeDispatch: suspend () -> Unit = {}): WorkspaceTeamFiles {
        if (!mayReadTeamFileInventory(connection) || !WorkspaceInventoryPath.isCanonical(folder) || token?.startsWith("omb_sess_") != true)
            throw APIError.Transport("Team files unavailable for this connection.")
        val wire: TeamInventoryWire = send(makeRequest("GET", "/api/team-files", query = listOf("path" to folder))
            .newBuilder().header("Cache-Control", "no-cache, no-store").build(), pairedMetadataClient, beforeDispatch = beforeDispatch)
        return wire.projected(folder)
    }

    suspend fun dashboardSavedApps(beforeDispatch: suspend () -> Unit = {}): DashboardSavedApps {
        if (!mayReadAppsDashboard(connection) || token.isNullOrEmpty() || token.startsWith("sb_mobile_")) throw APIError.Transport("Dashboard unavailable for this connection.")
        val wire: DashboardSavedAppsWire = send(makeRequest("GET", "/api/local-apps").newBuilder().header("Cache-Control", "no-cache, no-store").build(), pairedMetadataClient, beforeDispatch = beforeDispatch)
        return DashboardSavedApps(wire.apps.map { it.visible() })
    }

    suspend fun dashboardPublishedSites(beforeDispatch: suspend () -> Unit = {}): DashboardPublishedSites {
        if (!mayReadAppsDashboard(connection) || token.isNullOrEmpty() || token.startsWith("sb_mobile_")) throw APIError.Transport("Dashboard unavailable for this connection.")
        val wire: DashboardPublishedSitesWire = send(makeRequest("GET", "/api/published-apps").newBuilder().header("Cache-Control", "no-cache, no-store").build(), pairedMetadataClient, beforeDispatch = beforeDispatch)
        return DashboardPublishedSites(wire.apps.map { it.visible() })
    }

    suspend fun nativeDataSummary(botId: String, beforeDispatch: suspend () -> Unit = {}): NativeDataSummary {
        val result: NativeDataSummary = nativeDataRead(botId, "GET", "summary", null, beforeDispatch)
        if (!result.valid(botId)) throw APIError.Transport("Invalid data summary.")
        return result
    }

    suspend fun nativeDataPreview(botId: String, selected: NativeDataTable, beforeDispatch: suspend () -> Unit = {}): NativeDataPreview {
        if (!selected.valid()) throw APIError.Transport("Invalid data table.")
        val result: NativeDataPreview = nativeDataRead(botId, "POST", "preview", buildJsonObject { put("ref", selected.ref) }, beforeDispatch)
        if (!result.valid(botId, selected)) throw APIError.Transport("Invalid data preview.")
        return result
    }

    private suspend inline fun <reified T> nativeDataRead(botId: String, method: String, suffix: String, body: JsonObject?, noinline beforeDispatch: suspend () -> Unit): T {
        if (!mayReadNativeData(connection) || token.isNullOrEmpty() || token.startsWith("sb_mobile_") || !NativeDataPolicy.botId(botId)) throw APIError.Transport("Data tables unavailable for this connection.")
        val request = makeRequest(method, "/api/bots/$botId/data-$suffix", body = body).newBuilder().header("Cache-Control", "no-cache, no-store").build()
        val raw = perform(request, nativeDataClient, maximumBytes = NativeDataPolicy.MAX_BYTES, beforeDispatch = beforeDispatch)
        check(raw)
        if (raw.headers["Content-Type"]?.substringBefore(';')?.trim()?.equals("application/json", ignoreCase = true) != true) throw APIError.Transport("Invalid data response.")
        return try {
            val text = Charsets.UTF_8.newDecoder().onMalformedInput(java.nio.charset.CodingErrorAction.REPORT)
                .onUnmappableCharacter(java.nio.charset.CodingErrorAction.REPORT).decode(java.nio.ByteBuffer.wrap(raw.data)).toString()
            CompanionJson.decodeFromString(text)
        } catch (error: Exception) { throw APIError.Transport("Invalid data response.", error) }
    }

    private fun requireConnectorAccess() {
        if (connection.isMobileAccount || token.isNullOrBlank() || token.startsWith("sb_mobile_") ||
            (connection.pairedWithServer && (!token.startsWith("omb_sess_") ||
                connection.serverScopes?.contains("admin") != true))) throw APIError.BadUrl
    }

    suspend fun connectorCatalog(confirm: suspend () -> Unit = {}): ConnectorCatalog {
        requireConnectorAccess()
        return send(makeRequest("GET", "/api/connectors/catalog").newBuilder()
            .header("Cache-Control", "no-cache").build(), pairedMetadataClient, beforeDispatch = confirm)
    }

    suspend fun allConnectorStatuses(confirm: suspend () -> Unit = {}): ConnectorStatuses {
        requireConnectorAccess()
        return send(makeRequest("GET", "/api/connectors/connected").newBuilder()
            .header("Cache-Control", "no-cache").build(), pairedMetadataClient, beforeDispatch = confirm)
    }

    // A single-account confirmation never authorizes removal of a toolkit.
    internal suspend fun disconnectConnectorAccount(
        card: ConnectorCard, account: ConnectorAccount, confirm: suspend () -> Unit,
    ): Boolean {
        requireConnectorAccess()
        if (!ConnectedAppsRules.validDisconnectTarget(card.slug, account)) throw APIError.BadUrl
        val catalog = connectorCatalog(confirm)
        if (!catalog.configured || catalog.cards.singleOrNull { it.slug == card.slug } != card) return false
        if (!allConnectorStatuses(confirm).permitsDisconnect(card.slug, account)) return false
        // A response can be lost after the host has already committed. Even a 503 must not replay the DELETE.
        val once = object : RequestBody() {
            override fun contentType(): okhttp3.MediaType? = null
            override fun contentLength(): Long = 0
            override fun isOneShot(): Boolean = true
            override fun writeTo(sink: okio.BufferedSink) = Unit
        }
        val path = "/api/connectors/${card.slug}/accounts/${account.id}"
        val receipt = send<JsonObject>(makeRequest("DELETE", path, rawBody = once), nativeDataClient,
            beforeDispatch = confirm)
        return receipt["removed"] == JsonPrimitive(1)
    }

    suspend fun image(threadId: String, messageId: String): ByteArray {
        val raw = perform(makeRequest("GET", "/api/threads/${segment(threadId)}/messages/${segment(messageId)}/image"))
        check(raw)
        return raw.data
    }

    /**
     * Fetch an app-owned file mentioned by one transcript message. The path
     * still names the file on the paired computer, so it is sent in an
     * authenticated JSON body rather than placed in the URL. The server
     * verifies both message provenance and its attachment roots.
     */
    suspend fun downloadFile(threadId: String, messageId: String, path: String): DownloadedFile {
        val link = LocalMessageLink.resolve(path) as? LocalMessageLink.DesktopFile ?: throw APIError.BadUrl
        val raw = perform(
            makeRequest(
                "POST",
                "/api/threads/${safeRouteId(threadId)}/messages/${safeRouteId(messageId)}/file",
                body = jsonBody("path" to link.path),
            ),
            maximumBytes = MAXIMUM_FILE_DOWNLOAD_BYTES.toLong(),
        )
        check(raw)
        val declared = raw.headers["Content-Length"]?.trim()?.toLongOrNull() ?: -1L
        if (declared > MAXIMUM_FILE_DOWNLOAD_BYTES || raw.data.size > MAXIMUM_FILE_DOWNLOAD_BYTES) {
            throw APIError.Transport("That file is larger than 25 MB.")
        }
        val rawContentType = raw.headers["Content-Type"].orEmpty()
        val contentType = if (AttachmentPolicy.validMime(rawContentType)) {
            AttachmentPolicy.normalizedMime(rawContentType)
        } else {
            "application/octet-stream"
        }
        return DownloadedFile(
            data = raw.data,
            filename = downloadFilename(raw.headers["Content-Disposition"], link.path),
            contentType = contentType,
        )
    }

    suspend fun avatar(path: String, confirm: suspend () -> Unit = {}): ByteArray {
        if (!validAvatarPath(path)) throw APIError.BadUrl
        val raw = perform(makeRequest("GET", path), pairedMetadataClient, beforeDispatch = confirm)
        check(raw)
        return raw.data
    }

    suspend fun voices(): List<Voice> = send<VoiceListResponse>(
        makeRequest("GET", "/api/tts/voices"),
    ).voices

    suspend fun reportOffers(botId: String, beforeDispatch: suspend () -> Unit = {}): List<BusinessReportOffer> {
        require(botId.isNotBlank() && token?.startsWith("sb_mobile_") != true)
        return send<ReportOffersResponse>(makeRequest("GET", "/api/routines", query = listOf("reportBot" to botId)), beforeDispatch = beforeDispatch)
            .offers.filter { it.access != null }
    }

    suspend fun saveReport(draft: BusinessReportDraft, beforeDispatch: suspend () -> Unit = {}): Routine {
        require(token?.startsWith("sb_mobile_") != true)
        return send<RoutineResponse>(makeRequest("POST", "/api/routines", body = draft.body()), beforeDispatch = beforeDispatch).routine
    }

    suspend fun routines(beforeDispatch: suspend () -> Unit = {}): RoutinesResponse = send(makeRequest("GET", "/api/routines"), beforeDispatch = beforeDispatch)

    suspend fun botMemoryUsage(botId: String, beforeDispatch: suspend () -> Unit = {}): BotMemoryUsage {
        if (!mayReadBotMemoryUsage(connection) || !WorkspaceInventoryPath.isBotID(botId) || token.isNullOrEmpty() || token.startsWith("sb_mobile_") ||
            (connection.pairedWithServer && !token.startsWith("omb_sess_"))) throw APIError.Transport("Memory usage unavailable for this connection.")
        val wire: BotMemoryUsageWire = send(makeRequest("GET", "/api/bots/$botId/memory/capacity-summary")
            .newBuilder().header("Cache-Control", "no-cache, no-store").build(), pairedMetadataClient, beforeDispatch = beforeDispatch)
        if (!wire.index.isValid) throw APIError.Transport("Invalid memory usage counters.")
        return wire.index
    }

    suspend fun installedSkills(botId: String): InstalledSkillsSummary {
        if (connection.pairedWithServer || token.isNullOrBlank() || token.startsWith("sb_mobile_")) throw APIError.BadUrl
        val raw = perform(makeRequest("GET", "/api/bots/${safeRouteId(botId)}/skills-summary"),
            requestClient = actionClient.newBuilder().followRedirects(false).followSslRedirects(false).build(), maximumBytes = 128L * 1024)
        check(raw)
        return CompanionJson.decodeFromString<InstalledSkillsSummary>(raw.data.toString(Charsets.UTF_8)).validated(botId)
            ?: throw APIError.Transport("Installed skills receipt invalid.")
    }

    suspend fun overview(botId: String): BotOverview =
        send(makeRequest("GET", "/api/bots/${segment(botId)}/overview"))

    private fun workspaceMetadata(path: String): Request {
        if (connection.isMobileAccount || token.isNullOrBlank() || token.startsWith("sb_mobile_") ||
            (connection.pairedWithServer && (!token.startsWith("omb_sess_") ||
                connection.serverScopes?.contains("admin") != true))) throw APIError.BadUrl
        return makeRequest("GET", path).newBuilder().header("Cache-Control", "no-cache, no-store").build()
    }

    suspend fun workspaceSkills(botId: String, beforeDispatch: suspend () -> Unit = {}): WorkspaceSkills =
        send(workspaceMetadata("/api/bots/${safeRouteId(botId)}/skills"), pairedMetadataClient, beforeDispatch = beforeDispatch)

    suspend fun workspaceMemoryCapacity(botId: String, beforeDispatch: suspend () -> Unit = {}): WorkspaceMemoryCapacity =
        send(workspaceMetadata("/api/bots/${safeRouteId(botId)}/memory/capacity"), pairedMetadataClient, beforeDispatch = beforeDispatch)

    suspend fun workspaceVaultIndex(beforeDispatch: suspend () -> Unit = {}): WorkspaceVaultIndex =
        send(workspaceMetadata("/api/vault"), pairedMetadataClient, beforeDispatch = beforeDispatch)

    private suspend inline fun <reified T> accountRequest(
        request: Request, noinline confirm: suspend () -> Unit,
    ): T = send(request.newBuilder().header("Cache-Control", "no-cache, no-store").build(),
        nativeDataClient, beforeDispatch = confirm)

    suspend fun accountAgentCapabilities(confirm: suspend () -> Unit = {}): AccountAgentCapabilities =
        accountRequest(makeRequest("GET", "/api/account-agents", query = listOf("messages" to "1")), confirm)

    suspend fun accountGroups(confirm: suspend () -> Unit = {}): AccountGroups =
        accountRequest(makeRequest("GET", "/api/account-groups"), confirm)

    suspend fun createAccountAgent(input: AccountCreateAgent, confirm: suspend () -> Unit = {}): Bot {
        require(AccountAgentRules.name(input.name) == input.name && AccountAgentRules.id(input.requestId))
        return accountRequest<CreatedBot>(makeRequest("POST", "/api/account-agents",
            body = jsonBody("name" to input.name, "requestId" to input.requestId)), confirm).bot
    }

    internal suspend fun createAccountAgentBatch(
        workspace: AccountAgentWorkspace, command: AgentBatchCommand, request: java.util.UUID,
        confirm: suspend () -> Unit,
    ): Boolean {
        require(hasAccountExportSession && workspace.scope.connectionId == connection.id &&
            workspace.agents.agentCreationSupported && workspace.account.isNotBlank() && workspace.historyGeneration >= 0)
        val receipt = accountRequest<AgentBatchReceipt>(makeRequest("POST", "/api/account-agents", body = buildJsonObject {
            put("account", workspace.account)
            put("historyGeneration", workspace.historyGeneration)
            put("count", command.count)
            command.mascotBody?.let { put("mascotBody", it) }
            put("requestId", request.toString())
        }), confirm)
        return receipt.confirms(command, request)
    }

    suspend fun createAccountGroup(input: AccountCreateGroup, confirm: suspend () -> Unit = {}): AccountGroup {
        require(AccountAgentRules.name(input.name) == input.name && AccountAgentRules.id(input.requestId) &&
            AccountAgentRules.members(input.memberIds) && input.responderId in input.memberIds)
        return accountRequest<AccountCreatedGroup>(makeRequest("POST", "/api/account-groups", body = buildJsonObject {
            put("name", input.name)
            put("requestId", input.requestId)
            put("memberIds", JsonArray(input.memberIds.map(::JsonPrimitive)))
            put("defaultResponderId", input.responderId)
        }), confirm).group
    }

    suspend fun accountGroupPage(
        id: String, before: String? = null, around: String? = null, confirm: suspend () -> Unit = {},
    ): AccountGroupPage {
        require(AccountAgentRules.id(id) && (around == null || before == null && AccountAgentRules.id(around)))
        return accountRequest(makeRequest("GET", "/api/account-groups/$id/messages", query =
            listOfNotNull("limit" to if (around == null) "50" else "1", before?.let { "before" to it },
                around?.let { "around" to it })), confirm)
    }

    suspend fun accountGroupConsent(groupId: String, confirm: suspend () -> Unit = {}): AccountGroupConsent {
        require(AccountAgentRules.id(groupId))
        return accountRequest<AccountGroupConsent>(makeRequest("GET", "/api/account-groups/$groupId/consent"), confirm)
            .also { require(it.matches(it.account, groupId)) }
    }

    suspend fun decideAccountGroupConsent(groupId: String, expected: AccountGroupConsent, accepted: Boolean,
                                           confirm: suspend () -> Unit = {}): AccountGroupConsent {
        require(expected.matches(expected.account, groupId))
        return accountRequest<AccountGroupConsent>(makeRequest("POST", "/api/account-groups/$groupId/consent", body = buildJsonObject {
            put("account", expected.account)
            put("version", expected.version)
            put("revision", expected.revision)
            put("accepted", accepted)
        }), confirm).also { require(it.matches(expected.account, groupId)) }
    }

    suspend fun sendAccountGroup(input: AccountGroupSend, consent: AccountGroupConsentGrant,
                                 confirm: suspend () -> Unit = {}): Boolean {
        require(listOf(input.groupId, input.threadId, input.responderId, input.sendId).all(AccountAgentRules::id) &&
            AccountAgentRules.text(input.text) && consent.valid())
        val receipt: AccountGroupReceipt = accountRequest(makeRequest("POST", "/api/account-groups/${input.groupId}/messages",
            body = buildJsonObject {
                put("threadId", input.threadId)
                put("text", input.text)
                put("sendId", input.sendId)
                put("responderId", input.responderId)
                put("consent", CompanionJson.encodeToJsonElement(AccountGroupConsentGrant.serializer(), consent))
            }), confirm)
        return receipt.ok && receipt.threadId == input.threadId
    }

    suspend fun interruptAccountGroup(input: AccountGroupSend, confirm: suspend () -> Unit = {}): Boolean {
        require(listOf(input.groupId, input.threadId, input.sendId).all(AccountAgentRules::id))
        return accountRequest<AccountInterruptReceipt>(makeRequest("POST", "/api/account-groups/${input.groupId}/interrupt",
            body = jsonBody("threadId" to input.threadId, "turnId" to input.sendId)), confirm).ok
    }

    suspend fun createBot(language: String = Locale.getDefault().toLanguageTag(), councilAdvisor: Boolean = false): Bot =
        send<CreatedBot>(makeRequest("POST", "/api/bots", body = if (councilAdvisor) buildJsonObject {
            put("councilAdvisor", true)
            put("useDefaults", false)
        } else null)
        .newBuilder().header("Accept-Language", language).build()).bot

    suspend fun assignSection(name: String, botIds: List<String>): List<Bot> = send<SidebarSectionResponse>(
        makeRequest(
            "POST",
            "/api/sidebar-sections",
            body = buildJsonObject {
                put("name", name)
                put("botIds", JsonArray(botIds.map(::JsonPrimitive)))
            },
        ),
    ).bots

    suspend fun updateProfile(botId: String, patch: BotProfilePatch): Bot {
        val body = CompanionJson.encodeToJsonElement(BotProfilePatch.serializer(), patch).jsonObject
        return send<BotResponse>(
            makeRequest("PATCH", "/api/bots/${segment(botId)}/profile", body = body),
        ).bot
    }

    suspend fun updateModel(botId: String, selection: ModelSelection, threadId: String? = null, botDefault: Boolean = false): Bot {
        val model = CompanionJson.encodeToJsonElement(ModelSelection.serializer(), selection).jsonObject
        val base = "/api/bots/${segment(botId)}"
        val task = threadId?.let { segment(it) }
        val path = when {
            task == null || (botDefault && hasAccountExportSession) -> "$base/model"
            botDefault -> base
            else -> "$base/tasks/$task"
        }
        val body = if (path == "$base/model") model else buildJsonObject {
            if (botDefault) {
                put("threadId", requireNotNull(threadId))
                put("keepThreadModels", true)
            }
            put("modelSelection", model)
            put("requireAvailableModel", true)
        }
        return send<BotResponse>(
            makeRequest("PATCH", path, body = body),
        ).bot
    }

    private val guardedUploadClient by lazy {
        uploadClient.newBuilder().followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false).build()
    }

    suspend fun uploadImage(
        data: ByteArray, mime: String, uploadId: String? = null, beforeDispatch: (suspend () -> Unit)? = null,
    ): String {
        if (!validUploadId(uploadId)) throw APIError.BadUrl
        val normalized = mime.lowercase()
        if (normalized !in AVATAR_MIME_TYPES || data.size > AVATAR_MAX_BYTES) {
            throw APIError.Transport("Choose a PNG, JPEG, GIF, or WebP image up to 10 MB.")
        }
        val saved = send<AttachmentResponse>(
            makeRequest(
                "POST",
                "/api/attachments",
                query = uploadId?.let { listOf("uploadId" to it) }.orEmpty(),
                rawBody = data.toRequestBody(normalized.toMediaType()),
            ),
            if (beforeDispatch == null) uploadClient else guardedUploadClient,
            beforeDispatch = { beforeDispatch?.invoke() },
        )
        if (!validUploadedPath(saved.path)) {
            throw APIError.Transport("The uploaded image could not be used.")
        }
        return saved.path
    }

    suspend fun uploadAvatar(data: ByteArray, mime: String): String {
        val path = uploadImage(data, mime)
        val name = path.substringAfterLast('/')
        if (name.isEmpty() || '/' in name) throw APIError.Transport("The uploaded image could not be used.")
        return "/api/attachments/$name"
    }

    suspend fun uploadFile(
        data: ByteArray, name: String, mime: String, uploadId: String? = null,
        beforeDispatch: (suspend () -> Unit)? = null,
    ): UploadedFile {
        if (!validUploadId(uploadId)) throw APIError.BadUrl
        val displayName = name.substringAfterLast('/').substringAfterLast('\\').trim()
        val normalized = mime.lowercase()
        if (
            displayName.isEmpty() || displayName.toByteArray().size > 255 ||
            !validUploadMime(normalized) || data.size > SHARE_FILE_MAX_BYTES
        ) throw APIError.Transport("Choose a file up to 25 MB with a valid filename.")
        val saved = send<FileUploadResponse>(
            makeRequest(
                "POST",
                "/api/files",
                query = buildList {
                    add("name" to displayName)
                    uploadId?.let { add("uploadId" to it) }
                },
                rawBody = data.toRequestBody(normalized.toMediaType()),
            ),
            if (beforeDispatch == null) uploadClient else guardedUploadClient,
            beforeDispatch = { beforeDispatch?.invoke() },
        )
        val returnedName = saved.name.trim()
        if (!validUploadedPath(saved.path) || !validUploadedName(returnedName)) {
            throw APIError.Transport("The uploaded file could not be used.")
        }
        return UploadedFile(saved.path, returnedName)
    }

    suspend fun generateAvatar(botId: String, prompt: String): Bot =
        send<GeneratedAvatarResponse>(
            makeRequest(
                "POST",
                "/api/bots/${segment(botId)}/avatar/generate",
                body = jsonBody("prompt" to prompt.take(400)),
            ),
            avatarGenerationClient,
        ).bot

    suspend fun updateClaude(instanceId: String): String {
        if (!isSafeInstanceId(instanceId)) throw APIError.BadUrl
        return send<ClaudeUpdateResponse>(
            makeRequest(
                "POST",
                "/api/instances/$instanceId/claude-update",
                body = JsonObject(emptyMap()),
            ),
            claudeUpdateClient,
        ).version
    }

    suspend fun previewVoice(text: String, voiceId: String): ByteArray = speak(text, voiceId)

    suspend fun speak(text: String, voiceId: String?): ByteArray {
        val raw = perform(makeRequest(
            "POST",
            "/api/tts/speak",
            body = buildJsonObject {
                put("text", text.take(500))
                if (!voiceId.isNullOrEmpty()) put("voiceId", voiceId)
            },
        ))
        check(raw)
        return raw.data
    }

    suspend fun prepareSpeech(text: String, voiceId: String?): PreparedSpeech = send(
        makeRequest(
            "POST",
            "/api/tts/prepare",
            body = buildJsonObject {
                put("text", text)
                if (!voiceId.isNullOrEmpty()) put("voiceId", voiceId)
            },
        ),
    )

    suspend fun updateVoiceKey(key: String) {
        if (endpoint?.baseUrl?.isHttps != true) {
            throw APIError.Transport("API keys require HTTPS. Set up the voice key on your computer.")
        }
        val trimmed = key.trim()
        if (trimmed.toByteArray().size > 512 || trimmed.any(Char::isISOControl)) {
            throw APIError.Transport("That doesn't look like an API key.")
        }
        sendUnit(makeRequest("PUT", "/api/config", body = buildJsonObject {
            put("tts", buildJsonObject { put("key", trimmed) })
        }))
    }

    suspend fun updateVoiceProvider(provider: String) {
        sendUnit(makeRequest("PUT", "/api/config", body = buildJsonObject {
            put("tts", buildJsonObject { put("provider", provider) })
        }))
    }

    suspend fun createRoutine(input: RoutineInput): Routine {
        requireSupported(input.schedule)
        requireValidTimeout(input.timeoutMinutes)
        return send<RoutineResponse>(
            makeRequest("POST", "/api/routines", body = routineBody(input)),
        ).routine
    }

    suspend fun updateRoutine(id: String, input: RoutineInput): Routine {
        requireSupported(input.schedule)
        requireValidTimeout(input.timeoutMinutes)
        return send<RoutineResponse>(
            makeRequest("PATCH", "/api/routines/${segment(id)}", body = routineBody(input)),
        ).routine
    }

    suspend fun setRoutineEnabled(id: String, enabled: Boolean): Routine =
        send<RoutineResponse>(
            makeRequest("PATCH", "/api/routines/${segment(id)}", body = buildJsonObject { put("enabled", enabled) }),
        ).routine

    suspend fun runRoutine(id: String): RoutineRun = send<RoutineRunResponse>(
        makeRequest("POST", "/api/routines/${segment(id)}/run"),
    ).run

    /** The bounded cached projection only; never fall back to raw instances or limits on older hosts. */
    suspend fun providerDiagnostics(beforeDispatch: suspend () -> Unit = {}): ProviderDiagnostics {
        if (token.isNullOrBlank() || token.startsWith("sb_mobile_") || !connection.canReadProviderDiagnostics) throw APIError.BadUrl
        val request = makeRequest("GET", "/api/provider-diagnostics")
        if (connection.serverEnvironmentId != null && environment().environmentId != connection.serverEnvironmentId) {
            throw APIError.Status(401, "This address belongs to a different server. Pair again to continue.")
        }
        val oneOrigin = actionClient.newBuilder().followRedirects(false).followSslRedirects(false).build()
        currentCoroutineContext().ensureActive()
        beforeDispatch()
        currentCoroutineContext().ensureActive()
        val raw = performUnchecked(request, requestClient = oneOrigin, maximumBytes = 128L * 1024L)
        check(raw)
        val value = try { CompanionJson.decodeFromString<ProviderDiagnostics>(raw.data.toString(Charsets.UTF_8)) }
        catch (error: SerializationException) { throw APIError.Transport("Could not read provider diagnostics.", error) }
        if (!value.valid()) throw APIError.Transport("Could not read provider diagnostics.")
        return value
    }

    suspend fun routineCalendar(range: RoutineCalendarRange, beforeDispatch: suspend () -> Unit = {}): RoutineCalendarSnapshot {
        if (token.isNullOrBlank() || token.startsWith("sb_mobile_") || connection.isMobileAccount) throw APIError.BadUrl
        val request = makeRequest("GET", "/api/routines", listOf("from" to range.from.toString(), "to" to range.toInclusive.toString()))
        if (connection.serverEnvironmentId != null && environment().environmentId != connection.serverEnvironmentId) {
            throw APIError.Status(401, "This address belongs to a different server. Pair again to continue.")
        }
        val oneOrigin = actionClient.newBuilder().followRedirects(false).followSslRedirects(false).build()
        currentCoroutineContext().ensureActive(); beforeDispatch(); currentCoroutineContext().ensureActive()
        val raw = performUnchecked(request, requestClient = oneOrigin, maximumBytes = 16L * 1024 * 1024)
        check(raw)
        val wire = try { CompanionJson.decodeFromString<RoutineCalendarWire>(raw.data.toString(Charsets.UTF_8)) }
        catch (error: SerializationException) { throw APIError.Transport("Could not read the schedule calendar.", error) }
        return wire.snapshot(range)
    }

    suspend fun changeRoutineRun(id: String, action: RoutineRunAction, beforeDispatch: suspend () -> Unit = {}): RoutineRun {
        if (token.isNullOrBlank() || token.startsWith("sb_mobile_") || connection.isMobileAccount || !id.matches(Regex("[A-Za-z0-9_-]+"))) throw APIError.BadUrl
        val request = makeRequest("POST", "/api/routine-runs/$id/${action.wire}")
        if (connection.serverEnvironmentId != null && environment().environmentId != connection.serverEnvironmentId) {
            throw APIError.Status(401, "This address belongs to a different server. Pair again to continue.")
        }
        val oneAttempt = actionClient.newBuilder().retryOnConnectionFailure(false).followRedirects(false).followSslRedirects(false).build()
        currentCoroutineContext().ensureActive()
        beforeDispatch()
        currentCoroutineContext().ensureActive()
        val raw = performUnchecked(request, requestClient = oneAttempt)
        check(raw)
        val run = try {
            CompanionJson.decodeFromString<RoutineRunResponse>(raw.data.toString(Charsets.UTF_8)).run
        } catch (error: SerializationException) {
            throw APIError.Transport("The computer sent something this app couldn't read.", error)
        }
        if (run.id != id || !action.acknowledged(run)) throw APIError.Transport(
            "Could not confirm this action. Refresh and check the source before trying again.",
        )
        return run
    }

    suspend fun deleteRoutine(id: String) {
        sendUnit(makeRequest("DELETE", "/api/routines/${segment(id)}"))
    }

    suspend fun createRoom(name: String?, memberIds: List<String>): Room {
        val body = buildJsonObject {
            put("memberIds", JsonArray(memberIds.map(::JsonPrimitive)))
            name?.let { value ->
                val trimmed = value.trim { character ->
                    character == '\t' || character.category == CharCategory.SPACE_SEPARATOR
                }
                if (trimmed.isNotEmpty()) put("name", value)
            }
        }
        return send<CreatedRoom>(makeRequest("POST", "/api/groups", body = body)).group
    }

    suspend fun sendToBot(botId: String, text: String, threadId: String? = null): SendReceipt =
        sendForReceipt(
            makeRequest("POST", "/api/bots/${segment(botId)}/messages", body = jsonBody("text" to text, "threadId" to threadId)),
        )

    suspend fun sendToRoom(groupId: String, text: String, threadId: String? = null): SendReceipt =
        sendForReceipt(
            makeRequest("POST", "/api/groups/${segment(groupId)}/messages", body = jsonBody("text" to text, "threadId" to threadId)),
        )

    @Serializable
    private data class SteerReply(val steered: Boolean = false, val queued: Boolean = false)

    suspend fun steerQueued(queueId: String, botId: String, threadId: String): Boolean {
        if (!isSafeRouteId(queueId) || threadId.isBlank()) throw APIError.BadUrl
        val reply = send<SteerReply>(makeRequest("POST", "/api/bots/${safeRouteId(botId)}/queue/$queueId/steer",
            body = jsonBody("threadId" to threadId)))
        return reply.steered && !reply.queued
    }

    suspend fun cancelQueued(queueId: String, to: MessageDestination): Boolean {
        if (!isSafeRouteId(queueId)) throw APIError.BadUrl
        val route = when (to) {
            is MessageDestination.Bot -> "/api/bots/${safeRouteId(to.id)}/queue/$queueId"
            is MessageDestination.Room -> "/api/groups/${safeRouteId(to.id)}/queue/$queueId"
        }
        try {
            sendUnit(makeRequest("DELETE", route, body = jsonBody("threadId" to to.threadId)))
            return true
        } catch (error: APIError.Status) {
            if (error.code != 404) throw error
            if (error.serverMessage?.contains(ALREADY_DRAINED, ignoreCase = true) == true) return false
            throw APIError.Status(
                404,
                "This computer is too old to take back a queued message. Update StartupBot on it.",
            )
        }
    }

    suspend fun send(
        text: String, to: MessageDestination, sendId: String, beforeDispatch: (suspend () -> Unit)? = null,
        localMemory: List<DeviceSource> = emptyList(),
        selectedModel: ModelSelection? = null,
    ): SendReceipt {
        val route = when (to) {
            is MessageDestination.Bot -> "/api/bots/${safeRouteId(to.id)}/messages"
            is MessageDestination.Room -> "/api/groups/${safeRouteId(to.id)}/messages"
        }
        if (!isSafeRouteId(to.threadId) || !isSafeSendId(sendId)) throw APIError.BadUrl
        val pairedEvidence = if (connection.isMobileAccount || token.isNullOrBlank() || token.startsWith("sb_mobile_")) null else {
            buildJsonObject {
                put("sendId", sendId)
                put("threadId", to.threadId)
                when (to) {
                    is MessageDestination.Bot -> put("botId", to.id)
                    is MessageDestination.Room -> put("groupId", to.id)
                }
            }
        }
        return sendForReceipt(makeRequest(
            "POST",
            route,
            body = buildJsonObject {
                put("text", text)
                put("threadId", to.threadId)
                put("sendId", sendId)
                if (connection.isMobileAccount && to is MessageDestination.Bot && selectedModel?.instanceId == "startupbot-text") {
                    if (!selectedModel.model.matches(Regex("[A-Za-z0-9][A-Za-z0-9_.:-]*(/[A-Za-z0-9][A-Za-z0-9_.:-]*)*"))) {
                        throw APIError.BadUrl
                    }
                    put("model", selectedModel.model)
                }
                if (connection.isMobileAccount && to is MessageDestination.Bot && localMemory.isNotEmpty() && ChatMemory.allowed(text)) {
                    put("localMemory", kotlinx.serialization.json.JsonArray(localMemory.filter { it.scope=="ken" || it.scope=="personal" }.map {
                        jsonBody("scope" to it.scope,"name" to it.name,"kind" to it.kind,"text" to it.text)
                    }))
                }
            },
        ), beforeDispatch, pairedEvidence)
    }

    // Quotes and notes must never follow another origin or be replayed by the transport.
    private fun fileReviewClient() = actionClient.newBuilder().followRedirects(false)
        .followSslRedirects(false).retryOnConnectionFailure(false).build()

    suspend fun downloadFileForReview(target: NativeFileReviewTarget): NativeFileReviewSnapshot {
        if (connection.pairedWithServer || token.isNullOrBlank() || token.startsWith("sb_mobile_")) throw APIError.BadUrl
        val raw = perform(makeRequest("POST", "/api/threads/${safeRouteId(target.threadId)}/messages/${safeRouteId(target.messageId)}/file",
            body = jsonBody("path" to target.path)), requestClient = fileReviewClient(), maximumBytes = NativeFileReviewSnapshot.MAXIMUM_BYTES.toLong())
        check(raw)
        if ((raw.headers["Content-Length"]?.toLongOrNull() ?: -1) > NativeFileReviewSnapshot.MAXIMUM_BYTES) throw APIError.Transport("This file cannot be reviewed.")
        return NativeFileReviewSnapshot.create(target, raw.data, downloadFilename(raw.headers["Content-Disposition"], target.path), raw.headers["Content-Type"].orEmpty())
            ?: throw APIError.Transport("This file cannot be reviewed.")
    }

    suspend fun sendFileReview(review: NativeFileReviewSend): SendReceipt {
        if (connection.pairedWithServer || token.isNullOrBlank() || token.startsWith("sb_mobile_")) throw APIError.BadUrl
        val raw = perform(makeRequest("POST", "/api/bots/${safeRouteId(review.target.botId)}/messages/file-comment", body = review.body()), requestClient = fileReviewClient())
        check(raw)
        return runCatching { CompanionJson.decodeFromString<NativeFileReviewAck>(raw.data.toString(Charsets.UTF_8)) }.getOrNull()?.receipt(review)
            ?: throw APIError.Transport("File review receipt missing.")
    }

    suspend fun respond(
        threadId: String,
        requestId: String,
        behavior: String,
        message: String? = null,
        reviewedSha256: String? = null,
    ) {
        val body = buildJsonObject {
            put("requestId", requestId)
            put("behavior", behavior)
            message?.let { put("message", it) }
            reviewedSha256?.let { put("reviewedSha256", it) }
        }
        sendUnit(makeRequest("POST", "/api/threads/${segment(threadId)}/respond", body = body))
    }

    suspend fun alwaysAllow(botId: String, key: String, threadId: String? = null) {
        sendUnit(makeRequest("POST", "/api/bots/${segment(botId)}/always-allow", body = jsonBody("allowKey" to key, "threadId" to threadId)))
    }

    suspend fun authorizeConnector(slug: String, alias: String?, confirm: suspend () -> Unit = {}): URI {
        requireConnectorAccess()
        if (!validConnectorSlug(slug)) throw APIError.BadUrl
        val body = ConnectedAppsRules.trimmedAlias(alias)?.let { jsonBody("alias" to it) }
        val response = send<ConnectorAuthorizationResponse>(makeRequest(
            "POST",
            "/api/connectors/$slug/authorize",
            body = body,
        ), nativeDataClient, beforeDispatch = confirm)
        val url = runCatching { URI(response.url) }.getOrNull()
        if (url == null || !url.scheme.equals("https", ignoreCase = true) || url.host.isNullOrEmpty() ||
            url.rawUserInfo != null || (url.port != -1 && url.port !in 1..65535)) {
            throw APIError.BadUrl
        }
        return url
    }

    suspend fun toggleReaction(threadId: String, messageId: String, emoji: String): Message =
        send<MessageResponse>(makeRequest(
            "POST",
            "/api/threads/${segment(threadId)}/messages/${segment(messageId)}/reactions",
            body = jsonBody("emoji" to emoji),
        )).message

    suspend fun saveDraftBlock(threadId: String, messageId: String, text: String, baseEditedAt: Double? = null, beforeDispatch: suspend () -> Unit = {}): DraftBlockSaveReceipt =
        DraftBlockSaveReceipt.decode(send(makeRequest(
            "POST", "/api/draft-block",
            body = jsonBody("threadId" to threadId, "messageId" to messageId, "text" to text),
        ).newBuilder().header("If-Match", "\"draft-${baseEditedAt?.toLong() ?: 0L}\"").build(), beforeDispatch = beforeDispatch))

    suspend fun edit(
        botId: String,
        messageId: String,
        text: String,
        threadId: String? = null,
        sendId: String? = null,
    ): Message? {
        val raw = perform(makeRequest(
            "POST",
            "/api/bots/${segment(botId)}/messages/${segment(messageId)}/edit",
            body = jsonBody("text" to text, "threadId" to threadId, "sendId" to sendId),
        ))
        check(raw)
        return runCatching {
            CompanionJson.decodeFromString<EditResponse>(raw.data.toString(Charsets.UTF_8)).message
        }.getOrNull()
    }

    suspend fun setActiveBranch(botId: String, messageId: String, threadId: String? = null): String =
        send<ActiveBranchResponse>(makeRequest(
            "POST",
            "/api/bots/${segment(botId)}/active-branch",
            body = jsonBody("messageId" to messageId, "threadId" to threadId),
        )).activeLeafId

    suspend fun createTask(botId: String, title: String? = null): Bot {
        val body = buildJsonObject {
            title?.takeIf(String::isNotEmpty)?.let { put("title", it) }
        }
        return send<BotResponse>(makeRequest("POST", "/api/bots/${segment(botId)}/tasks", body = body)).bot
    }

    suspend fun switchTask(botId: String, threadId: String): Bot = send<BotResponse>(
        makeRequest("POST", "/api/bots/${segment(botId)}/tasks/${segment(threadId)}"),
    ).bot

    suspend fun moveTaskFolder(botId: String, threadId: String, projectId: String?, beforeDispatch: suspend () -> Unit = {}): Boolean {
        if (connection.isMobileAccount || token.isNullOrEmpty() || token.startsWith("sb_mobile_")) throw APIError.BadUrl
        val valid = Regex("[A-Za-z0-9_-]+")
        if (!valid.matches(botId) || !valid.matches(threadId) || (projectId != null && !valid.matches(projectId))) {
            throw APIError.BadUrl
        }
        val receipt = send<ThreadFolderMoveReceipt>(makeRequest(
            "PATCH", "/api/bots/${segment(botId)}/tasks/${segment(threadId)}",
            body = buildJsonObject { put("projectId", projectId?.let { JsonPrimitive(it) } ?: JsonNull) },
        ), beforeDispatch = beforeDispatch)
        val move = receipt.folderMove ?: return false
        return receipt.bot.id == botId && receipt.task.threadId == threadId && receipt.task.projectId == projectId &&
            move.botId == botId && move.threadId == threadId && move.projectId == projectId
    }

    suspend fun renameTask(botId: String, threadId: String, title: String) {
        sendUnit(makeRequest(
            "PATCH",
            "/api/bots/${segment(botId)}/tasks/${segment(threadId)}",
            body = jsonBody("title" to title),
        ))
    }

    suspend fun snoozeTask(botId: String, threadId: String, snoozedUntil: Long?) {
        sendUnit(makeRequest(
            "PATCH",
            "/api/bots/${segment(botId)}/tasks/${segment(threadId)}",
            body = buildJsonObject { put("snoozedUntil", JsonPrimitive(snoozedUntil)) },
        ))
    }

    suspend fun setTaskPinned(botId: String, threadId: String, pinned: Boolean) {
        sendUnit(makeRequest(
            "PATCH",
            "/api/bots/${segment(botId)}/tasks/${segment(threadId)}",
            body = buildJsonObject { put("pinned", pinned) },
        ))
    }

    suspend fun setRoomTaskPinned(groupId: String, threadId: String, pinned: Boolean, title: String) {
        sendUnit(makeRequest(
            "PATCH",
            "/api/groups/${segment(groupId)}/tasks/${segment(threadId)}",
            body = buildJsonObject {
                put("pinned", pinned)
                put("title", title)
            },
        ))
    }

    suspend fun setTaskArchived(botId: String, threadId: String, archivedAt: Double?) {
        sendUnit(makeRequest(
            "PATCH",
            "/api/bots/${segment(botId)}/tasks/${segment(threadId)}",
            body = buildJsonObject { put("archivedAt", JsonPrimitive(archivedAt?.toLong())) },
        ))
    }

    suspend fun deleteTask(botId: String, threadId: String): Bot = send<BotResponse>(
        makeRequest("DELETE", "/api/bots/${segment(botId)}/tasks/${segment(threadId)}"),
    ).bot

    suspend fun addAdvisors(room: Room, advisors: List<Bot>, tasks: Map<String, String> = emptyMap()): Room {
        val ids = advisors.map { it.id }
        val body = buildJsonObject {
            put("expectedMemberIds", JsonArray(room.memberIds.map(::JsonPrimitive)))
            put("memberIds", JsonArray((room.memberIds + ids).distinct().map(::JsonPrimitive)))
            put("expectedKenBoardIds", JsonArray(room.kenBoardIds.orEmpty().map(::JsonPrimitive)))
            put("kenBoardIds", JsonArray(ids.map(::JsonPrimitive)))
            put("expectedKenBoardModels", JsonArray(advisors.map {
                JsonArray(listOf(it.id, it.modelSelection.instanceId, it.modelSelection.model).map(::JsonPrimitive))
            }))
            put("expectedKenBoardTasks", buildJsonObject { room.kenBoardTasks.orEmpty().forEach { (id, task) -> put(id, task) } })
            put("kenBoardTasks", buildJsonObject { tasks.forEach { (id, task) -> put(id, task) } })
        }
        return send<RoomResponse>(makeRequest("PATCH", "/api/groups/${segment(room.id)}", body = body)).group
    }

    suspend fun createRoomTask(groupId: String, title: String? = null): Room {
        val body = buildJsonObject {
            title?.takeIf(String::isNotEmpty)?.let { put("title", it) }
        }
        return send<RoomResponse>(
            makeRequest("POST", "/api/groups/${segment(groupId)}/tasks", body = body),
        ).group
    }

    suspend fun switchRoomTask(groupId: String, threadId: String): Room = send<RoomResponse>(
        makeRequest("POST", "/api/groups/${segment(groupId)}/tasks/${segment(threadId)}"),
    ).group

    suspend fun renameRoomTask(groupId: String, threadId: String, title: String) {
        sendUnit(makeRequest(
            "PATCH",
            "/api/groups/${segment(groupId)}/tasks/${segment(threadId)}",
            body = jsonBody("title" to title),
        ))
    }

    suspend fun deleteRoomTask(groupId: String, threadId: String): Room = send<RoomResponse>(
        makeRequest("DELETE", "/api/groups/${segment(groupId)}/tasks/${segment(threadId)}"),
    ).group

    suspend fun interrupt(botId: String, threadId: String? = null, turnId: String? = null) {
        sendUnit(makeRequest("POST", "/api/bots/${segment(botId)}/interrupt", body = jsonBody("threadId" to threadId, "turnId" to turnId))
            .newBuilder().header("Accept-Language", Locale.getDefault().toLanguageTag()).build())
    }

    suspend fun cloudDesktop(botId: String): CloudDesktopSession = send(
        makeRequest("POST", "/api/bots/${segment(botId)}/computer/join"),
    )

    suspend fun markBotRead(
        botId: String, threadId: String? = null, throughId: String? = null, beforeDispatch: suspend () -> Unit = {},
    ) {
        sendUnit(makeRequest("POST", "/api/bots/${segment(botId)}/read", body = jsonBody(
            "threadId" to threadId, "throughId" to throughId,
            "reason" to "seen".takeIf { throughId != null && !connection.isMobileAccount },
        )), beforeDispatch)
    }

    suspend fun markRoomRead(
        roomId: String, threadId: String? = null, throughId: String? = null, beforeDispatch: suspend () -> Unit = {},
    ) {
        sendUnit(makeRequest("POST", "/api/groups/${segment(roomId)}/read", body = jsonBody(
            "threadId" to threadId, "throughId" to throughId,
        )), beforeDispatch)
    }

    @Serializable data class AiSchedule(val id: String, val prompt: String, val time: String, val timeZone: String,
        val model: String, val remaining: Int, val active: Int, val version: Int, val expires: Long, val cap: Long)
    @Serializable data class AiRun(val routine: String, val due: Long, val status: String, val output: String? = null)
    @Serializable data class AiScheduleList(val schedules: List<AiSchedule>, val runs: List<AiRun>)
    @Serializable data class AiQuote(val model: String, val perRunMicros: Long, val totalMicros: Long,
        val nextAt: Long, val expires: Long, val quoteId: String)
    @Serializable data class AiReceipt(val schedule: Entry?) {
        @Serializable data class Entry(val id: String, val model: String, val cap: Long, val expires: Long, val active: Int)
    }
    data class AiInstruction(val prompt: String, val time: String, val timeZone: String, val runs: Int)
    private fun aiScheduleRequest(op: String, account: String, input: AiInstruction? = null,
        fields: kotlinx.serialization.json.JsonObjectBuilder.() -> Unit = {}) = makeRequest("POST", "/api/ai-routines/$op", body = buildJsonObject {
        put("account", account)
        input?.let { put("prompt", it.prompt); put("time", it.time); put("timeZone", it.timeZone); put("runs", it.runs) }
        fields()
    })
    @Serializable private data class DeviceDraft(val draft: String)
    internal suspend fun deviceTwinDraft(id: String, question: String, sources: List<DeviceSource>, confirm: suspend () -> Unit): String {
        require(connection.isMobileAccount && sources.isNotEmpty() && sources.all { it.scope=="twin" })
        // This endpoint returns only after the model finishes, just like a mobile chat receipt.
        val draftClient = nativeDataClient.newBuilder()
            .callTimeout(120, TimeUnit.SECONDS).readTimeout(120, TimeUnit.SECONDS).build()
        val request = makeRequest("POST","/api/device-twin/preview",body=buildJsonObject {
            put("connection",connection.id)
            put("id",id)
            put("question",question)
            put("consent","one-managed-twin-draft")
            put("localMemory",kotlinx.serialization.json.JsonArray(sources.map {
                jsonBody("scope" to it.scope,"name" to it.name,"kind" to it.kind,"text" to it.text)
            }))
        }).newBuilder().header("Cache-Control", "no-cache, no-store").build()
        return send<DeviceDraft>(request, draftClient, beforeDispatch=confirm).draft
    }

    suspend fun aiSchedules(account: String): AiScheduleList = send(aiScheduleRequest("list",account))
    suspend fun aiReceipt(account: String,id: String): AiReceipt = send(aiScheduleRequest("receipt",account) { put("id",id) })
    suspend fun aiQuote(account: String,input: AiInstruction): AiQuote = send(aiScheduleRequest("quote",account,input) { put("afterLogout",true) })
    suspend fun enableAiSchedule(account: String,input: AiInstruction,id: String,q: AiQuote): AiScheduleList =
        send(aiScheduleRequest("enable",account,input) {
            put("id",id); put("consent","schedule-managed-ai-account"); put("model",q.model); put("perRunMicros",q.perRunMicros)
            put("totalMicros",q.totalMicros); put("nextAt",q.nextAt); put("expires",q.expires); put("quoteId",q.quoteId)
        })
    suspend fun revokeAiSchedule(account: String,row: AiSchedule): AiScheduleList =
        send(aiScheduleRequest("revoke",account) { put("id",row.id); put("version",row.version) })

    @Serializable data class TodayReply(val id: String, val title: String, val at: Long)
    @Serializable data class TodayReceipt(val id: String, val title: String, val scheduledFor: Long, val recordedAt: Long)
    @Serializable data class TodayActivity(val lines: List<TodayReply>, val moreLines: Int, val reminders: List<TodayReceipt>, val opcAccount: String? = null)
    @Serializable data class ReminderSchedule(val id: String, val title: String, val time: String, val timeZone: String, val nextAt: Long)
    @Serializable data class ReminderList(val account: String? = null, val revision: Long, val reminders: List<ReminderSchedule>, val canEdit: Boolean = false)

    suspend fun mobileToday(since: Long, beforeDispatch: suspend () -> Unit = {}): TodayActivity =
        send(makeRequest("GET", "/api/today", query = listOf("since" to since.toString())), beforeDispatch = beforeDispatch)
    suspend fun mobileReminders(beforeDispatch: suspend () -> Unit = {}): ReminderList =
        send(makeRequest("GET", "/api/reminders"), beforeDispatch = beforeDispatch)

    internal val hasCompanySession: Boolean get() = hasAccountExportSession && connection.isMobileAccount &&
        token?.matches(Regex("sb_mobile_(?:(?:owned|review)1_)?[A-Za-z0-9_-]{43}")) == true

    /** Fixed, bounded list operation only. Never use visit: that can execute scheduled company work. */
    internal suspend fun mobileCompanyIndex(owner: MobileHistoryScope, stillCurrent: suspend () -> Boolean): CompanyIndex {
        require(hasCompanySession && validCompanyAccount(owner.account))
        suspend fun page(previous: CompanyIndexPage? = null): CompanyIndexPage {
            val after = previous?.nextAfter
            val payload = buildJsonObject {
                put("action", "list")
                put("account", owner.account)
                put("paged", true)
                if (previous != null) {
                    put("after", requireNotNull(after))
                    put("version", previous.version)
                }
            }
            val bytes = postCompany(owner, payload, COMPANY_INDEX_PAGE_BYTES, confirm = {
                currentCoroutineContext().ensureActive()
                require(stillCurrent()) { "Company scope changed" }
            })
            val result = decodeCompanyIndex(bytes, after)
            require(previous == null || (result.version == previous.version && result.reviewOnly == previous.reviewOnly &&
                result.profilesOnly == previous.profilesOnly && result.profileAccess == previous.profileAccess))
            return result
        }
        var current = page()
        val companies = current.companies.toMutableList()
        while (current.nextAfter != null) {
            current = page(current)
            companies.addAll(current.companies)
        }
        return CompanyIndex(current.version, companies, current.reviewOnly, current.profilesOnly, current.profileAccess)
    }

    private suspend fun postCompany(
        owner: MobileHistoryScope, body: JsonObject, maximum: Int, confirm: suspend () -> Unit,
        beforeWrite: (() -> Unit)? = null,
    ): ByteArray {
        require(hasCompanySession && validCompanyAccount(owner.account) && body["account"] == JsonPrimitive(owner.account))
        require(owner.historyGeneration in 0..9_007_199_254_740_991L)
        confirm()
        // OkHttp can replay a POST on a 503 with Retry-After: 0 even when connection retries are off.
        val payload = CompanionJson.encodeToString(JsonObject.serializer(), body).toByteArray()
        val once = object : RequestBody() {
            override fun contentType() = JSON_MEDIA_TYPE
            override fun contentLength() = payload.size.toLong()
            override fun isOneShot() = true
            override fun writeTo(sink: okio.BufferedSink) { sink.write(payload) }
        }
        val request = makeRequest("POST", "/api/opc", rawBody = once).newBuilder()
            .header("X-StartupBot-History-Generation", owner.historyGeneration.toString())
            .header("Cache-Control", "no-store").build()
        val raw = perform(request, nativeDataClient, maximum.toLong(), beforeDispatch = {
            confirm()
            beforeWrite?.invoke()
        })
        confirm()
        check(raw)
        require(raw.headers["Content-Type"]?.substringBefore(';')?.trim()?.equals("application/json", true) == true)
        return raw.data
    }

    internal suspend fun companyRegistration(
        owner: MobileHistoryScope, record: CompanyRecord, change: CompanyRegistration?,
        beforeSave: (() -> Unit)? = null, confirm: suspend () -> Unit,
    ): CompanyRegistration {
        require(record.registrationAvailable && !record.revoked && (change == null || !record.paused))
        val bytes = postCompany(owner, registrationPayload(owner.account, record.id, change), 16_384, confirm,
            beforeWrite = if (change != null) beforeSave else null)
        return registrationResponse(bytes, record.id, change)
    }

    internal suspend fun companyMemory(
        owner: MobileHistoryScope, record: CompanyRecord, page: CompanyMemory?, request: MemoryRequest,
        confirmDiscard: (suspend () -> Unit)? = null,
        confirm: suspend () -> Unit,
    ): MemoryResult = CompanyMemoryWire(owner.account, record) { body, limit ->
        val discard = body["action"] == JsonPrimitive("memoryPart") && body["discard"] == JsonPrimitive(true)
        val guard = if (discard) confirmDiscard ?: confirm else confirm
        if (discard) {
            guard()
            val active = mobileHistoryScope(guard)
            if (active.account != owner.account || active.historyGeneration != owner.historyGeneration)
                throw CompanyWorkspace.ScopeChanged()
        }
        postCompany(owner, body, limit, guard)
    }.execute(page, request)

    internal suspend fun companyOperation(
        owner: MobileHistoryScope, index: CompanyIndex, record: CompanyRecord?, operation: CompanyOperation,
        confirm: suspend () -> Unit,
    ): CompanyRecord {
        require(hasCompanySession)
        require(validCompanyAccount(owner.account) && operation.permitted(index))
        val target = if (operation is CompanyOperation.Create) {
            require(operation.profile.complete)
            val maximum = 1_048_576
            val bytes = postCompany(owner, buildJsonObject { put("action", "list"); put("account", owner.account) }, maximum, confirm)
            val snapshot = decodeCompanyIndex(bytes, maximum = maximum)
            require(snapshot.nextAfter == null && snapshot.reviewOnly == index.reviewOnly &&
                snapshot.profileAccess == index.profileAccess && snapshot.profilesOnly == index.profilesOnly &&
                snapshot.companies == index.companies)
            index.copy(version = snapshot.version)
        } else index
        val bytes = postCompany(owner, operation.payload(owner.account, target, record), 2_097_152, confirm)
        val result = CompanionJson.decodeFromString<CompanyRecord>(bytes.decodeToString(throwOnInvalidSequence = true))
            .forDirectory(target).validated()
        when (operation) {
            is CompanyOperation.Read -> require(result.id == operation.id)
            is CompanyOperation.Create -> require(result.name == operation.profile.name.trim() &&
                result.revision == 1L && index.companies.none { it.id == result.id })
            is CompanyOperation.Rename -> require(result.id == operation.id && result.revision == operation.revision + 1 &&
                result.name == operation.name.trim())
            else -> require(record != null && result.id == record.id && result.revision > record.revision)
        }
        return result
    }

    @Serializable
    data class MobileHistoryScope(val account: String, val historyGeneration: Long, val draftPrompts: Boolean? = null)

    suspend fun editMobileReminder(scope: ReminderList, id: String, title: String?, time: String, timeZone: String,
                                   updating: Boolean = false, beforeDispatch: suspend () -> Unit = {}): ReminderList {
        require(!updating || (scope.canEdit && title != null && scope.reminders.any { it.id == id }))
        val path = if (updating) "/api/reminders/update" else if (title == null) "/api/reminders/remove" else "/api/reminders/create"
        return send(makeRequest("POST", path, body = buildJsonObject {
            put("account", requireNotNull(scope.account))
            put("revision", scope.revision)
            put("id", id)
            if (title != null) {
                put("title", title)
                put("time", time)
                put("timeZone", timeZone)
            }
        }), beforeDispatch = beforeDispatch)
    }

    @Serializable
    data class PlanWindow(val hours: Int, val limit: Long, val remaining: Long, val nextAt: Long? = null) {
        init {
            require(hours > 0 && limit > 0 && remaining in 0L..limit && (nextAt == null || nextAt > 0))
        }
    }

    @Serializable
    data class PlanUsage(
        val period: String, val name: String, val end: Long, val allowance: Long,
        val used: Long, val pending: Long, val remaining: Long, val active: Boolean, val models: List<String>,
        val spendable: Long? = null,
        val windows: List<PlanWindow> = emptyList(),
        val noticeAt: Int? = null,
    ) {
        val availableNow: Long get() = if (active) spendable ?: remaining else 0L
        init {
            require(period.isNotEmpty() && name.isNotBlank() && end > 0 && (!active || models.isNotEmpty()) && models.none { it.isBlank() })
            require(allowance > 0 && used >= 0 && pending >= 0)
            require(spendable == null || spendable in 0L..remaining)
            require(windows.distinctBy { it.hours }.size == windows.size)
            require(windows.all { it.remaining >= availableNow && (it.nextAt == null || it.nextAt < end) })
            require(remaining == ((allowance - used).coerceAtLeast(0) - pending).coerceAtLeast(0))
        }
    }

    @Serializable
    data class PlanTurn(
        val account: String, val task: String, val steps: Int, val done: Boolean, val reply: String,
        val commercial: PlanUsage, val continuation: String? = null,
    )

    private fun planRequest(route: String, generation: Long, body: JsonObject): Request {
        require(generation >= 0)
        return makeRequest("POST", "/api/commercial-$route", body = body).newBuilder()
            .header("X-StartupBot-History-Generation", generation.toString()).build()
    }

    suspend fun planChat(account: String, plan: PlanUsage, model: String, text: String, prior: PlanTurn?, historyGeneration: Long, initialTask: UUID = UUID.randomUUID()): PlanTurn {
        val step = prior?.steps ?: 0
        require(account.isNotBlank() && plan.active && plan.availableNow > 0 && model in plan.models)
        require(step in 0..29 && text.isNotBlank() && text.toByteArray().size <= 6000)
        require(prior == null || prior.account == account && prior.commercial.period == plan.period && !prior.done)
        val task = prior?.task ?: initialTask.toString()
        val request = planRequest("work", historyGeneration, buildJsonObject {
            put("account", account); put("period", plan.period); put("operation", "step"); put("kind", "chat")
            put("task", task); put("step", step); put("model", model); put("text", text); put("budget", 50000)
            prior?.continuation?.let { put("continuation", it) }
        })
        val result: PlanTurn = send(request, twinRequestClient(300).newBuilder().retryOnConnectionFailure(false).build())
        require(result.account == account && result.task == task && result.steps == step + 1)
        require(result.commercial.period == plan.period && result.reply.isNotBlank())
        require(result.done || !result.continuation.isNullOrBlank())
        return result
    }

    private fun archiveRequest(account: String, period: String, operation: String, item: SavedTeam?, historyGeneration: Long) =
        planRequest("work", historyGeneration, buildJsonObject {
            put("account", account)
            put("period", period)
            put("operation", operation)
            put("kind", "kenTeam")
            if (operation == "recent") put("showBrief", true)
            if (item != null) {
                require(item.valid)
                put("task", item.task)
                put("budget", item.budget)
            }
        })

    suspend fun savedTeams(account: String, period: String, historyGeneration: Long): List<SavedTeam> {
        val r: SavedTeams = send(archiveRequest(account, period, "recent", null, historyGeneration))
        require(r.account == account && r.commercial.period == period)
        return requireNotNull(r.jobs).filter { it.valid }
    }

    suspend fun openTeam(account: String, period: String, item: SavedTeam, historyGeneration: Long): PlanTeamReceipt {
        val r: PlanTeamReceipt = send(archiveRequest(account, period, "restore", item, historyGeneration))
        require(r.account == account && r.commercial?.period == period && r.task == item.task)
        return r
    }

    suspend fun deleteTeam(account: String, period: String, item: SavedTeam, historyGeneration: Long) {
        val r: SavedTeams = send(archiveRequest(account, period, "forget", item, historyGeneration))
        require(r.account == account && r.commercial.period == period && r.task == item.task && r.stopped == true)
    }

    suspend fun planTeam(input: PlanTeamRequest, historyGeneration: Long): PlanTeamReceipt {
        val request = planRequest("work", historyGeneration, input.toJson())
        val result: PlanTeamReceipt = send(request, twinRequestClient(300).newBuilder().retryOnConnectionFailure(false).build())
        require(result.account == input.account && result.task == input.task && result.commercial?.period == input.period)
        require(result.cost >= 0 && result.pending >= 0 && result.steps in 0..input.maxSteps)
        if (input.operation == "step") {
            require(result.steps == input.step!! + 1)
            require(!result.reply.isNullOrBlank() || (input.adaptive && result.stopped == true && result.done == true))
            require(result.done == true || !result.continuation.isNullOrBlank())
        } else require(result.stopped != null)
        return result
    }

    @Serializable
    data class PlanReply(val account: String, val id: String, val reply: String, val commercial: PlanUsage)

    suspend fun planReply(account: String, plan: PlanUsage, model: String, text: String, id: String, historyGeneration: Long): PlanReply {
        require(account.isNotBlank() && plan.active && plan.availableNow > 0 && model in plan.models)
        require(text.isNotBlank() && text.toByteArray().size <= 12000)
        val result: PlanReply = send(planRequest("draft", historyGeneration, jsonBody(
            "account" to account, "id" to id, "period" to plan.period, "model" to model, "text" to text,
        )), twinRequestClient(300).newBuilder().retryOnConnectionFailure(false).build())
        require(result.account == account && result.id == id && result.commercial.period == plan.period && result.reply.isNotBlank())
        return result
    }

    data class AccountUsage(
        val available: Long,
        val expires: Long?,
        val settled: Long,
        val pending: Long,
        val pendingBeforeToday: Long? = null,
        val commercial: PlanUsage? = null,
        val breakdown: List<UsageSection>? = null,
        val openaiPending: List<UsageSection.Pending> = emptyList(),
    )

    @Serializable
    data class UpdateItem(val title: String, val href: String, val topic: String, val guide: Long? = null, val reason: String? = null, val pinned: Boolean = false)

    @Serializable
    data class UpdateProfile(val owner: String, val revision: String, val settings: UpdateSettings)

    suspend fun recordQuestion(code: String, profile: UpdateProfile) {
        val body = buildJsonObject {
            put("owner", profile.owner)
            put("revision", profile.revision)
            put("action", "pulse")
            put("key", "q.$code")
        }
        send<JsonObject>(makeRequest("POST", "/api/discovery", body = body))
    }

    @Serializable
    data class ArticleAlert(val subscribed: Boolean, val profile: UpdateProfile? = null, val story: UpdateItem? = null)

    suspend fun nextArticle(language: String): ArticleAlert {
        val body = buildJsonObject {
            put("action", "next")
            put("lang", language)
        }
        return send(makeRequest("POST", "/api/discovery", body = body))
    }

    @Serializable
    data class UpdateSettings(
        val questions: Boolean = false,
        val less: List<String> = emptyList(),
        val alerts: Boolean = false,
        val enabled: Boolean,
        val follow: List<String>, val mute: List<String>,
        val learn: Boolean, val measure: Boolean,
    )

    @Serializable
    data class Updates(
        val owner: String, val revision: String, val settings: UpdateSettings,
        val news: List<UpdateItem>, val blog: List<UpdateItem>, val topics: Map<String,String>,
        val tip: String? = null,
        val edition: String? = null,
        private val stories: List<UpdateItem>? = null,
    ) {
        val headlines: List<UpdateItem>
            get() = (stories ?: (0..4).flatMap { listOfNotNull(news.getOrNull(it), blog.getOrNull(it)) }).take(5)
    }

    @Serializable
    data class AccountAppearance(
        val owner: String, val home: String, val mascot: String,
        val homeRevision: String, val mascotRevision: String
    )

    suspend fun accountAppearance(snapshot: AccountAppearance?, field: String, value: String): AccountAppearance {
        val body = buildJsonObject {
            if (snapshot == null) put("action", "appearance.read")
            else {
                require(field == "home" || field == "mascot")
                put("action", "appearance.save")
                put("owner", snapshot.owner)
                put("field", field)
                put("value", value)
                put("revision", if (field == "home") snapshot.homeRevision else snapshot.mascotRevision)
            }
        }
        return send(makeRequest("POST", "/api/discovery", body = body))
    }

    suspend fun updates(language: String): Updates {
        val body = buildJsonObject {
            put("action", "read")
            put("lang", language)
            put("region", "auto")
        }
        return send(makeRequest("POST", "/api/discovery", body = body))
    }

    suspend fun changeUpdates(data: Updates, action: String, choices: UpdateSettings? = null, topic: String? = null, guide: Long? = null, language: String? = null) {
        val body = buildJsonObject {
            put("action", action)
            put("owner", data.owner)
            put("revision", data.revision)
            if (choices != null) put("preferences", buildJsonObject {
                put("follow", JsonArray(choices.follow.map { JsonPrimitive(it) }))
                put("mute", JsonArray(choices.mute.map { JsonPrimitive(it) }))
                put("less", JsonArray(choices.less.map { JsonPrimitive(it) }))
                put("questions", choices.questions)
                put("learn", choices.learn)
                put("measure", choices.measure)
                put("alerts", choices.alerts)
            })
            if (guide != null && language != null) {
                put("stamp", guide)
                put("lang", language)
            }
            if (topic != null) {
                put("kind", "open")
                put("topic", topic)
            }
        }
        val result = send<JsonObject>(makeRequest("POST", "/api/discovery", body = body))
        require(result["ok"] == JsonPrimitive(true))
    }

    data class InvitationProfile(val sender: String, val code: String?, val title: String? = null)

    suspend fun invitationProfile(locale: String): InvitationProfile {
        require(token?.startsWith("sb_mobile_") == true)
        val result = send<JsonObject>(makeRequest("GET", "/api/friend-invites")
            .newBuilder().header("X-StartupBot-Invite-Locale", locale).build())
        val email = (result.getValue("sender") as JsonPrimitive).also { require(it.isString) }.content
        val code = (result["code"] as? JsonPrimitive)?.takeIf { it.isString }?.content
        val title = (result["title"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() && it.length <= 80 }
        return InvitationProfile(email, code, title)
    }

    suspend fun inviteFriend(sender: String, email: String, language: String) {
        require(token?.startsWith("sb_mobile_") == true)
        val body = buildJsonObject {
            put("sender", sender)
            put("email", email)
            put("lang", language)
        }
        val result = send<JsonObject>(makeRequest("POST", "/api/friend-invites", body = body))
        require(result["accepted"] == JsonPrimitive(true))
    }

    internal suspend fun zaloConnection(action: ZaloRequest, confirm: suspend () -> Unit): ZaloConnection {
        require(connection.isMobileAccount && token?.startsWith("sb_mobile_") == true)
        val request = makeRequest("POST", "/api/connections/zalo", body = action.payload())
            .newBuilder().header("Cache-Control", "no-store").build()
        return send(request, nativeDataClient, beforeDispatch = confirm)
    }

    internal val plusSessionID = UUID.randomUUID()

    internal class PlanStatusUnavailable : IOException()

    internal suspend fun plusStatus(generation: Long, confirm: suspend () -> Unit): JsonObject? {
        require(hasAccountExportSession && generation >= 0)
        val request = makeRequest("POST", "/api/mobile-plan/status", body = JsonObject(emptyMap())).newBuilder()
            .header("X-StartupBot-History-Generation", generation.toString())
            .header("Cache-Control", "no-store").header("Accept", "application/json").build()
        val response = perform(request, nativeDataClient, maximumBytes = 1_048_576, beforeDispatch = confirm)
        // An uninvited account (403) or unsupported gateway (404) has no available plan entry.
        if (response.code == 403 || response.code == 404) return null
        if (response.code == 503) throw PlanStatusUnavailable()
        require(response.code == 200 && response.headers["Content-Type"]?.substringBefore(';')?.trim() == "application/json")
        return CompanionJson.decodeFromString<JsonObject>(response.data.toString(Charsets.UTF_8))
    }

    internal suspend fun billingHandoff(
        snapshot: MobileBilling, target: BillingTarget, language: String, confirm: suspend () -> Unit,
    ): String {
        require(hasAccountExportSession && plusSessionID == snapshot.clientID && snapshot.permits(target))
        val request = makeRequest("POST", "/api/mobile-plan/handoff", rawBody = BillingRequest(target, language))
            .newBuilder().header("X-StartupBot-History-Generation", snapshot.generation.toString())
            .header("Cache-Control", "no-store").header("Accept", "application/json").build()
        val response = perform(request, nativeDataClient, maximumBytes = 4096) {
            confirm()
            check(snapshot.permits(target))
        }
        if (response.code == 401) throw APIError.Status(401)
        require(response.code == 200 && response.headers["Content-Type"]?.substringBefore(';')?.trim() == "application/json")
        val body = kotlinx.serialization.json.Json.decodeFromString<JsonObject>(response.data.toString(Charsets.UTF_8))
        require(body.keys == setOf("code"))
        val code = body.getValue("code") as JsonPrimitive
        require(code.isString && code.content.matches(Regex("[0-9a-f]{64}")))
        return code.content
    }

    internal suspend fun plusDraft(
        plan: MobilePlus, id: UUID, model: String, text: String, history: List<PlusTurn>,
        attachments: List<PendingMessageAttachment> = emptyList(), confirm: suspend () -> Unit,
    ): Flow<PlusEvent> {
        require(hasAccountExportSession && connection.id == plan.scope.connectionId && plusSessionID == plan.clientID)
        require(plan.canSend(model) && history.all { it.matches(plan) })
        require(plan.supportsImages(model) || attachments.none { it.kind == PendingMessageAttachment.Kind.IMAGE })
        val body = plusBody(id, model, text, history,
            attachments.takeIf { it.isNotEmpty() }?.let { PlusAttachments.encode(plan, it, text) }, chatScope = plan.chatScope)
        val request = makeRequest("POST", "/api/mobile-plan/draft", rawBody = body).newBuilder()
            .header("X-StartupBot-History-Generation", plan.generation.toString())
            .header("Cache-Control", "no-store").header("Accept", "application/x-ndjson").build()
        verifyRequestIdentity()
        val transport = twinRequestClient(180).newBuilder().retryOnConnectionFailure(false).build()
        return plusStream(transport.newCall(request), body.historyTruncated, confirm)
    }

    suspend fun accountUsage(account: String): AccountUsage {
        val request = makeRequest("GET", "/api/account-usage").newBuilder()
            .header("X-StartupBot-Usage", "models-v1").build()
        val data: JsonObject = send(request)
        fun JsonObject.amount(key: String): Long {
            val value = getValue(key) as JsonPrimitive
            require(!value.isString)
            return value.content.toLong()
        }
        require(account.isNotBlank() && data["account"] == JsonPrimitive(account) && data["unit"] == JsonPrimitive("microUSD"))
        val byok = data.getValue("byokTodayUTC").jsonObject
        val expires = if (data.getValue("expires") == JsonNull) null else data.amount("expires")
        val prior = if ("byokPendingBeforeTodayUTC" in data) {
            data.amount("byokPendingBeforeTodayUTC").also { require(it >= 0) }
        } else null
        val commercial = data["commercial"]?.let { CompanionJson.decodeFromString<PlanUsage>(it.toString()) }
        return AccountUsage(data.amount("available"), expires, byok.amount("settled"), byok.amount("pending"),
            prior, commercial = commercial, breakdown = data["breakdown"]?.jsonArray?.map { UsageSection.read(it.jsonObject) },
            openaiPending = data["openaiPending"]?.jsonArray?.map { UsageSection.pending(it.jsonObject) }.orEmpty())
    }

    suspend fun engineQuota(mobile: Boolean, refresh: Boolean): EngineQuota {
        if (!mobile) {
            val query = if (refresh) listOf("refresh" to "1") else emptyList()
            return send<EngineQuota>(makeRequest("GET", "/api/limit-resets", query)).also { require(it.account == null) }
        }
        val account = mobileHistoryScope().account
        val request = makeRequest("GET", "/api/account-usage").newBuilder().header("X-StartupBot-Usage", "quota-v1").build()
        return send<EngineQuota>(request).also { require(account.isNotBlank() && it.account == account && it.unit == "microUSD") }
    }

    suspend fun dailyTokens(day: String): DailyTokens = send(makeRequest("GET", "/api/usage",
        listOf("from" to day, "to" to day, "groupBy" to "bot", "splitBy" to "model")))

    suspend fun workspaceReview(change: WorkspaceReview? = null): WorkspaceReview = send(makeRequest(
        if (change == null) "GET" else "POST", "/api/workspace-review",
        body = change?.let { CompanionJson.encodeToJsonElement(WorkspaceReview.serializer(), it).jsonObject },
    ))

    suspend fun accountTranscript(thread: String? = null, before: String? = null, photo: String? = null): AccountTranscript {
        val query = listOfNotNull(thread?.let { "thread" to it }, before?.let { "before" to it }, photo?.let { "photo" to it })
        return send(makeRequest("GET", "/api/account-history", query = query))
    }

    suspend fun mobileHistoryScope(confirm: suspend () -> Unit = {}): MobileHistoryScope =
        accountRequest(makeRequest("GET", "/api/mobile-history"), confirm)

    suspend fun setDraftPrompts(scope: MobileHistoryScope, enabled: Boolean): MobileHistoryScope =
        send(makeRequest("POST", "/api/mobile-history/draft-prompts", body = buildJsonObject {
            put("account", scope.account)
            put("historyGeneration", scope.historyGeneration)
            put("draftPrompts", enabled)
        }))

    suspend fun eraseMobileHistory(scope: MobileHistoryScope, language: String) {
        sendUnit(makeRequest("POST", "/api/mobile-history/erase", body = buildJsonObject {
            put("account", scope.account)
            put("historyGeneration", scope.historyGeneration)
            put("confirm", "erase-standalone-history")
        }).newBuilder().header("Accept-Language", language).build())
    }

    @Serializable
    data class MobileLogin(val token: String, val environment: ServerEnvironment, val connectionId: String)

    private fun mobileRequest(path: String, body: JsonObject): Request {
        val origin = requireNotNull(connection.activeEndpoint?.url)
        require(token == null && origin.startsWith("https://"))
        val payload = LoginRequestBody(CompanionJson.encodeToString(JsonObject.serializer(), body))
        return makeRequest("POST", path, rawBody = payload).newBuilder()
            .header("Origin", origin).header("X-StartupBot-Client", "companion").build()
    }

    @Serializable
    private class MobileIssuer(private val issuer: String) {
        fun accountURL(): String {
            require(issuer == NativeAccountLogin.ISSUER)
            val url = URI(issuer)
            require(url.scheme == "https" && !url.host.isNullOrEmpty() && url.userInfo == null &&
                url.rawPath.isEmpty() && url.query == null && url.fragment == null)
            return "$issuer/account"
        }
    }

    @Serializable
    class MobileDevice(private val issuer: String, val code: String, internal val secret: String, val desktopHandoff: Boolean) {
        fun browserURL(): String {
            require(code.matches(Regex("[A-F0-9]{10}")) && secret.matches(Regex("[a-f0-9]{64}")))
            return MobileIssuer(issuer).accountURL() + "#code=" + code
        }
    }

    suspend fun mobileSecurityURL(): String = send<MobileIssuer>(
        mobileRequest("/mobile/device/issuer", jsonBody("client" to "companion")), mobileLoginClient(), MobileAuthStep.START_DEVICE,
    ).accountURL()

    suspend fun startMobileDevice(email: String): MobileDevice = send<MobileDevice>(
        mobileRequest("/mobile/device/start", jsonBody("client" to "companion", "email" to email)), mobileLoginClient(), MobileAuthStep.START_DEVICE,
    ).also { it.browserURL() }

    suspend fun pollMobileDevice(device: MobileDevice, email: String, allowDrafts: Boolean): MobileLogin? {
        device.browserURL()
        val request = mobileRequest("/mobile/device/poll", jsonBody("client" to "companion", "email" to email,
            "code" to device.code, "secret" to device.secret, "desktopDrafts" to if (allowDrafts) "confirm" else "deny"))
        val raw = perform(request, mobileLoginClient())
        if (raw.code == 202) return null
        if (raw.code != 200) throw MobileAuthStep.VERIFY_CODE.error(raw.code)
        return CompanionJson.decodeFromString<MobileLogin>(raw.data.toString(Charsets.UTF_8))
    }

    @Serializable
    data class MobileCodeResponse(val desktopHandoff: Boolean)

    suspend fun requestMobileCode(email: String): MobileCodeResponse {
        val request = mobileRequest("/mobile/code", jsonBody("client" to "companion", "email" to email))
        return send(request, mobileLoginClient(), MobileAuthStep.REQUEST_CODE)
    }

    suspend fun mobileLogin(email: String, code: String, allowDrafts: Boolean): MobileLogin = send(
        mobileRequest("/mobile/login", jsonBody("client" to "companion", "email" to email, "otp" to code,
            "desktopDrafts" to if (allowDrafts) "confirm" else "deny")),
        mobileLoginClient(), MobileAuthStep.VERIFY_CODE,
    )

    @Serializable
    private data class LogoutResponse(val ok: Boolean)

    internal suspend fun logoutMobileSession() {
        require(token?.startsWith("sb_mobile_") == true)
        val request = makeRequest("POST", "/api/auth/logout")
        check(send<LogoutResponse>(request, mobileLoginClient()).ok)
    }

    private fun mobileLoginClient() = actionClient.newBuilder().retryOnConnectionFailure(false)
        .followRedirects(false).followSslRedirects(false).build()

    fun events(since: String?, screens: Boolean = false): Flow<StreamFrame> {
        val query = buildList {
            add("screens" to if (screens) "on" else "off")
            if (token?.startsWith("sb_mobile_") == true) add("mobileStream" to "1")
            since?.let { add("since" to it) }
        }
        val request = makeRequest("GET", "/api/events", query).newBuilder()
            .header("Accept", "text/event-stream")
            .build()
        return eventStream(request, streamingClient)
    }

    private fun makeRequest(
        method: String,
        path: String,
        query: List<Pair<String, String>> = emptyList(),
        body: JsonObject? = null,
        rawBody: RequestBody? = null,
    ): Request {
        require(body == null || rawBody == null)
        if (connection.pairedWithServer) connection.requireServerTransport()
        val base = endpoint?.baseUrl ?: throw APIError.BadUrl
        if (token?.startsWith("sb_mobile_") == true) {
            require(base.isHttps && connection.serverEnvironmentId == "startupbot-mobile:" + base.toString().trimEnd('/'))
        }
        val url = base.newBuilder().encodedPath(path).apply {
            query.forEach { (name, value) -> addQueryParameter(name, value) }
        }.build()
        val requestBody = when {
            rawBody != null -> rawBody
            body != null -> CompanionJson.encodeToString(JsonObject.serializer(), body)
                .toRequestBody(JSON_MEDIA_TYPE)
            method == "POST" || method == "PATCH" -> EMPTY_BODY
            else -> null
        }
        return Request.Builder()
            .url(url)
            .method(method, requestBody)
            .apply {
                token?.let {
                    header("Authorization", "Bearer $it")
                    if (path.startsWith("/api/")) header("X-StartupBot-Transfer-Source", "1")
                    if (it.startsWith("sb_mobile_") && (path == "/api/bots" || path.startsWith("/api/bots/") ||
                            path == "/api/account-agents" || path == "/api/account-groups")) {
                        header("X-StartupBot-Account-Roster", "2")
                    }
                }
            }
            .build()
    }

    private suspend inline fun <reified T> send(
        request: Request,
        requestClient: OkHttpClient = actionClient,
        mobileAuth: MobileAuthStep? = null,
        noinline beforeDispatch: suspend () -> Unit = {},
        noinline recoverConflict: ((APIErrorBody) -> T?)? = null,
    ): T {
        val raw = perform(request, requestClient, beforeDispatch = beforeDispatch)
        if (mobileAuth != null && raw.code !in 200..299) throw mobileAuth.error(raw.code, raw.data)
        if (raw.code == 409 && recoverConflict != null) {
            val body = try {
                CompanionJson.decodeFromString<APIErrorBody>(raw.data.toString(Charsets.UTF_8))
            } catch (_: SerializationException) { null }
            if (body != null) recoverConflict(body)?.let { return it }
        }
        check(raw)
        return try {
            CompanionJson.decodeFromString(raw.data.toString(Charsets.UTF_8))
        } catch (error: SerializationException) {
            throw APIError.Transport("The computer sent something this app couldn't read.", error)
        }
    }

    private suspend fun sendUnit(request: Request, beforeDispatch: suspend () -> Unit = {}) {
        val raw = perform(request, beforeDispatch = beforeDispatch)
        check(raw)
    }

    private suspend fun sendForReceipt(
        request: Request, beforeDispatch: (suspend () -> Unit)? = null,
        pairedEvidence: JsonObject? = null,
    ): SendReceipt {
        val base = if (beforeDispatch == null && pairedEvidence == null) actionClient else nativeDataClient
        val client = if (token?.startsWith("sb_mobile_") == true) {
            base.newBuilder().callTimeout(120, TimeUnit.SECONDS).readTimeout(120, TimeUnit.SECONDS).build()
        } else base
        val raw = perform(request, client, beforeDispatch = { beforeDispatch?.invoke() })
        if (pairedEvidence != null && (raw.code == 400 || raw.code == 409)) {
            val body = runCatching { kotlinx.serialization.json.Json.decodeFromString<JsonObject>(raw.data.toString(Charsets.UTF_8)) }.getOrNull()
            val reason = body?.get("error") as? JsonPrimitive
            val code = body?.get("code") as? JsonPrimitive
            if (body != null && body["pairedUnadmitted"] == pairedEvidence && reason?.isString == true && reason.content.isNotBlank() &&
                (body.size == 2 || (body.size == 3 && raw.code == 409 && code?.isString == true &&
                    code.content in setOf("spend_cap", "restarting", "moved")))) {
                throw PairedSendRefusal(raw.code, reason.content)
            }
        }
        check(raw)
        return try {
            val data = raw.data.toString(Charsets.UTF_8)
            if (beforeDispatch != null) {
                val body = CompanionJson.decodeFromString<JsonObject>(data)
                if (body["ok"] != JsonPrimitive(true)) throw APIError.Transport("Unconfirmed message receipt.")
            }
            CompanionJson.decodeFromString<SendReceiptBody>(data).receipt()
        } catch (error: SerializationException) {
            if (beforeDispatch != null) throw APIError.Transport("Unconfirmed message receipt.", error)
            SendReceipt.Sent(threadId = null, steered = false)
        }
    }

    /** Every authenticated action, including shares to inactive saved servers, checks identity. */
    private suspend fun perform(
        request: Request,
        requestClient: OkHttpClient = actionClient,
        maximumBytes: Long = MAXIMUM_RESPONSE_BYTES,
        beforeDispatch: suspend () -> Unit = {},
    ): RawResponse {
        verifyRequestIdentity()
        beforeDispatch()
        return performUnchecked(request, requestClient, maximumBytes)
    }

    private suspend fun verifyRequestIdentity() {
        if (token != null && connection.serverEnvironmentId != null &&
            environment().environmentId != connection.serverEnvironmentId
        ) {
            throw APIError.Status(401, "This address belongs to a different server. Pair again to continue.")
        }
    }

    private suspend fun performUnchecked(
        request: Request,
        requestClient: OkHttpClient = actionClient,
        maximumBytes: Long = MAXIMUM_RESPONSE_BYTES,
    ): RawResponse = suspendCancellableCoroutine { continuation ->
        val call = requestClient.newCall(request)
        continuation.invokeOnCancellation { call.cancel() }
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                if (continuation.isActive) {
                    continuation.resumeWithException(
                        APIError.Transport(e.message ?: "Could not reach the computer.", e),
                    )
                }
            }

            override fun onResponse(call: Call, response: Response) {
                try {
                    response.use {
                        val result = RawResponse(
                            code = response.code,
                            headers = response.headers,
                            data = readBounded(response, maximumBytes),
                        )
                        if (continuation.isActive) continuation.resume(result)
                    }
                } catch (error: IOException) {
                    if (continuation.isActive) {
                        continuation.resumeWithException(
                            APIError.Transport(error.message ?: "Could not reach the computer.", error),
                        )
                    }
                }
            }
        })
    }

    private fun readBounded(response: Response, maximumBytes: Long): ByteArray {
        val body = response.body ?: return ByteArray(0)
        val message = if (maximumBytes == MAXIMUM_FILE_DOWNLOAD_BYTES.toLong()) "That file is larger than 25 MB."
            else "The response exceeds this phone's safety limit."
        if (body.contentLength() > maximumBytes) throw IOException(message)
        val buffer = Buffer()
        val source = body.source()
        while (source.read(buffer, minOf(8192L, maximumBytes + 1 - buffer.size)) != -1L) {
            if (buffer.size > maximumBytes) throw IOException(message)
        }
        return buffer.readByteArray()
    }

    internal class PairedSendRefusal(code: Int, message: String) : APIError.Status(code, message)

    internal class UnadmittedSend(code: Int, message: String, private val evidence: JsonObject) :
        APIError.Status(code, message) {
        fun matches(sendId: String, threadId: String): Boolean =
            evidence == jsonBody("sendId" to sendId, "threadId" to threadId)
    }

    private fun check(response: RawResponse) {
        if (response.code in 200..299) return
        val data = response.data.toString(Charsets.UTF_8)
        if (connection.isMobileAccount && token?.startsWith("sb_mobile_") == true &&
            (response.code == 400 || response.code == 402 || response.code == 409)) {
            val body = runCatching { kotlinx.serialization.json.Json.decodeFromString<JsonObject>(data) }.getOrNull()
            val evidence = body?.get("unadmitted") as? JsonObject
            val reason = body?.get("error") as? JsonPrimitive
            if (body?.size == 2 && evidence != null && reason?.isString == true && reason.content.isNotBlank()) {
                throw UnadmittedSend(response.code, reason.content, evidence)
            }
        }
        val message = runCatching {
            CompanionJson.decodeFromString<APIErrorBody>(data).error
        }.getOrNull()
        throw APIError.Status(response.code, message)
    }

    private data class RawResponse(val code: Int, val headers: Headers, val data: ByteArray)

    companion object {
        const val ALREADY_DRAINED = "no such queued message"

        private const val MAXIMUM_RESPONSE_BYTES = 64L * 1024 * 1024
        private const val ACTION_TIMEOUT_SECONDS = 20L
        private const val AVATAR_GENERATION_TIMEOUT_SECONDS = 150L
        private const val CLAUDE_UPDATE_TIMEOUT_SECONDS = 200L
        private const val STREAM_IDLE_TIMEOUT_SECONDS = 90L
        private const val AVATAR_MAX_BYTES = 10 * 1_024 * 1_024
        const val SHARE_FILE_MAX_BYTES = 25 * 1_024 * 1_024
        const val MAXIMUM_FILE_DOWNLOAD_BYTES = AttachmentPolicy.MAXIMUM_FILE_BYTES

        internal fun downloadFilename(disposition: String?, fallbackPath: String): String {
            val parameters = disposition.orEmpty().split(';').map(String::trim)
            val encoded = parameters.firstOrNull { it.startsWith("filename*=", ignoreCase = true) }
                ?.drop("filename*=".length)
            val ordinary = parameters.firstOrNull { it.startsWith("filename=", ignoreCase = true) }
                ?.drop("filename=".length)
            val decodedEncoded = encoded?.let { value ->
                val unquoted = value.trim('"')
                val payload = unquoted.split('\'', limit = 3)
                val encodedValue = if (payload.size == 3) payload[2] else unquoted
                runCatching { java.net.URLDecoder.decode(encodedValue.replace("+", "%2B"), "UTF-8") }.getOrNull()
            }
            val candidate = decodedEncoded
                ?: ordinary?.trim('"')
                ?: fallbackPath.split('/', '\\').lastOrNull { it.isNotEmpty() }
                ?: "file"
            return sanitisePortableFilename(candidate, "file")
        }
        private val AVATAR_MIME_TYPES = setOf("image/png", "image/jpeg", "image/gif", "image/webp")
        private val JSON_MEDIA_TYPE = "application/json".toMediaType()
        private val EMPTY_BODY: RequestBody = ByteArray(0).toRequestBody(null)
        private const val HEX_DIGITS = "0123456789ABCDEF"

        private fun segment(value: String): String {
            if (value.isEmpty() || value == "." || value == "..") throw APIError.BadUrl
            val escaped = StringBuilder(value.length)
            for (byte in value.toByteArray(Charsets.UTF_8)) {
                val code = byte.toInt() and 0xFF
                val character = code.toChar()
                val unreserved = character in '0'..'9' ||
                    character in 'A'..'Z' ||
                    character in 'a'..'z' ||
                    character == '-' ||
                    character == '.' ||
                    character == '_' ||
                    character == '~'
                if (unreserved) {
                    escaped.append(character)
                } else {
                    escaped.append('%')
                        .append(HEX_DIGITS[code shr 4])
                        .append(HEX_DIGITS[code and 0x0F])
                }
            }
            return escaped.toString()
        }

        private fun validAvatarPath(path: String): Boolean {
            val prefix = "/api/attachments/"
            if (!path.startsWith(prefix)) return false
            val name = path.removePrefix(prefix)
            val dot = name.lastIndexOf('.')
            if (dot <= 0) return false
            val stem = name.substring(0, dot)
            val extension = name.substring(dot + 1)
            return stem.all { it in '0'..'9' || it in 'A'..'Z' || it in 'a'..'z' || it == '-' } &&
                extension in setOf("png", "jpg", "gif", "webp")
        }

        private fun validUploadMime(value: String): Boolean =
            value.isNotEmpty() && value.toByteArray().size <= 127 && '/' in value && value.all {
                it.isLetterOrDigit() || it in "!#$&+-. /^_".filterNot(Char::isWhitespace)
            }

        private fun validUploadId(value: String?): Boolean = value == null || runCatching {
            UUID.fromString(value).toString().equals(value, ignoreCase = true)
        }.getOrDefault(false)

        private fun validUploadedPath(value: String): Boolean =
            value.isNotEmpty() && value.toByteArray().size <= 4_096 && '\u0000' !in value

        private fun validUploadedName(value: String): Boolean =
            value.isNotEmpty() && value.toByteArray().size <= 255 && '/' !in value && '\\' !in value &&
                value.none(Char::isISOControl)

        private fun isSafeRouteId(value: String): Boolean =
            value.isNotEmpty() && value.all { it.isLetterOrDigit() || it == '-' || it == '_' }

        private fun safeRouteId(value: String): String = if (isSafeRouteId(value)) value else throw APIError.BadUrl

        private fun isSafeInstanceId(value: String): Boolean =
            value != "." && value != ".." && INSTANCE_ID.matches(value)

        private val INSTANCE_ID = Regex("^[A-Za-z0-9_.-]+$")

        private fun isSafeSendId(value: String): Boolean = value.length in 16..80 && isSafeRouteId(value)

        private fun validConnectorSlug(value: String): Boolean =
            value.isNotEmpty() && value.all {
                it in '0'..'9' || it in 'A'..'Z' || it in 'a'..'z' || it == '_' || it == '-'
            }

        private fun requireSupported(schedule: RoutineSchedule) {
            if (schedule.type == RoutineSchedule.Kind.UNKNOWN) {
                throw APIError.Transport("Choose a supported schedule before saving this routine.")
            }
            if (
                schedule.type == RoutineSchedule.Kind.INTERVAL &&
                ((schedule.everyMinutes ?: 0) !in 5..1_440 || schedule.anchorAt == null)
            ) {
                throw APIError.Transport(
                    "Choose an interval from 5 to 1,440 minutes and an alignment time.",
                )
            }
        }

        private fun requireValidTimeout(timeoutMinutes: Int?) {
            if (timeoutMinutes != null && timeoutMinutes !in 5..240) {
                throw APIError.Transport("Choose no timeout or a whole number from 5 to 240 minutes.")
            }
        }

        private fun routineBody(input: RoutineInput): JsonObject = buildJsonObject {
            put("name", input.name)
            put("prompt", input.prompt)
            put("botId", input.botId)
            put("runOn", input.runOn)
            input.enabled?.let { put("enabled", it) }
            put("schedule", buildJsonObject {
                put("type", input.schedule.type.name.lowercase())
                input.schedule.at?.let { put("at", it) }
                input.schedule.time?.let { put("time", it) }
                input.schedule.weekdays?.let { days ->
                    put("weekdays", JsonArray(days.map(::JsonPrimitive)))
                }
                input.schedule.everyMinutes?.let { put("everyMinutes", it) }
                input.schedule.anchorAt?.let { put("anchorAt", it) }
            })
            put("durationMinutes", input.durationMinutes)
            if (input.timeoutMinutes != null) put("timeoutMinutes", input.timeoutMinutes)
            else if (input.clearTimeout) put("timeoutMinutes", JsonNull)
        }

        suspend fun pairWithServer(
            connection: Connection,
            code: String,
            label: String,
            attemptId: String,
            client: OkHttpClient = OkHttpClient(),
        ): ServerPairResponse {
            connection.requireServerTransport()
            val companion = CompanionClient(connection, token = null, baseClient = client)
            val pairClient = client.newBuilder()
                .dns(companion.endpoint?.dns ?: client.dns)
                .followRedirects(false)
                .followSslRedirects(false)
                .callTimeout(PAIR_TIMEOUT_SECONDS, TimeUnit.SECONDS)
                .connectTimeout(PAIR_TIMEOUT_SECONDS, TimeUnit.SECONDS)
                .readTimeout(PAIR_TIMEOUT_SECONDS, TimeUnit.SECONDS)
                .writeTimeout(PAIR_TIMEOUT_SECONDS, TimeUnit.SECONDS)
                .build()
            return companion.send(companion.makeRequest(
                "POST", "/api/auth/pair",
                body = jsonBody("code" to code, "label" to label, "attemptId" to attemptId),
            ), pairClient)
        }

        suspend fun pair(
            connection: Connection,
            credential: String,
            deviceName: String,
            pairRequestId: String? = null,
            client: OkHttpClient = OkHttpClient(),
        ): PairResponse {
            val field = if (credential.length == 6 && credential.all { it in '0'..'9' }) {
                "code"
            } else {
                "credential"
            }
            val companion = CompanionClient(connection, token = null, baseClient = client)
            val body = buildList {
                add(field to credential)
                add("deviceName" to deviceName)
                pairRequestId?.let { add("pairRequestId" to it) }
            }
            val pairClient = client.newBuilder()
                .dns(companion.endpoint?.dns ?: client.dns)
                .callTimeout(PAIR_TIMEOUT_SECONDS, TimeUnit.SECONDS)
                .connectTimeout(PAIR_TIMEOUT_SECONDS, TimeUnit.SECONDS)
                .readTimeout(PAIR_TIMEOUT_SECONDS, TimeUnit.SECONDS)
                .writeTimeout(PAIR_TIMEOUT_SECONDS, TimeUnit.SECONDS)
                .build()
            return companion.send(companion.makeRequest(
                "POST",
                "/api/pair",
                body = jsonBody(*body.toTypedArray()),
            ), pairClient)
        }

        /**
         * Source-compatible entry point for callers written before request ids existed.
         *
         * This overload sends the credential directly to [connection], without a health/identity
         * preflight or request id. It is not safe for new multi-route pairing invitations; those
         * callers must use [pairFirstReachable].
         */
        suspend fun pair(
            connection: Connection,
            credential: String,
            deviceName: String,
            client: OkHttpClient,
        ): PairResponse = pair(
            connection,
            credential,
            deviceName,
            pairRequestId = null,
            client = client,
        )

        /**
         * Identify every automatically permitted route before presenting the one-time credential.
         * Probes run together, but the advertised order wins rather than response speed.
         */
        suspend fun pairFirstReachable(
            connection: Connection,
            credential: String,
            deviceName: String,
            pairRequestId: String = UUID.randomUUID().toString(),
            client: OkHttpClient = OkHttpClient(),
        ): PairingOutcome {
            val endpoints = connection.automaticEndpoints
            val attemptedRoutes = endpoints.map(CompanionEndpoint::url)
            val remaining = endpoints.map(connection::dialing).toMutableList()

            while (remaining.isNotEmpty()) {
                val winnerIndex = firstHealthy(remaining, client)
                    ?: throw PairingRouteError(attemptedRoutes)
                val winner = remaining.removeAt(winnerIndex)
                try {
                    val response = pair(
                        connection = winner,
                        credential = credential,
                        deviceName = deviceName,
                        pairRequestId = pairRequestId,
                        client = client,
                    )
                    return PairingOutcome(response, winner)
                } catch (error: CancellationException) {
                    throw error
                } catch (error: APIError) {
                    if (ConnectionAdvice.shouldRetryPairingOnAnotherRoute(error)) continue
                    throw error
                } catch (_: Exception) {
                    continue
                }
            }
            throw PairingRouteError(attemptedRoutes)
        }

        private suspend fun firstHealthy(
            candidates: List<Connection>,
            client: OkHttpClient,
        ): Int? = coroutineScope {
            val probes = candidates.map { candidate ->
                async { healthy(candidate, client) }
            }
            try {
                for (index in probes.indices) {
                    if (probes[index].await()) {
                        probes.forEachIndexed { offset, probe ->
                            if (offset != index) probe.cancel()
                        }
                        return@coroutineScope index
                    }
                }
                null
            } finally {
                probes.forEach { it.cancel() }
            }
        }

        private suspend fun healthy(connection: Connection, client: OkHttpClient): Boolean {
            val companion = CompanionClient(connection, token = null, baseClient = client)
            val probeClient = client.newBuilder()
                .dns(companion.endpoint?.dns ?: client.dns)
                .callTimeout(PROBE_TIMEOUT_SECONDS, TimeUnit.SECONDS)
                .connectTimeout(PROBE_TIMEOUT_SECONDS, TimeUnit.SECONDS)
                .readTimeout(PROBE_TIMEOUT_SECONDS, TimeUnit.SECONDS)
                .writeTimeout(PROBE_TIMEOUT_SECONDS, TimeUnit.SECONDS)
                .build()
            return try {
                val identity = companion.send<HealthIdentity>(
                    companion.makeRequest("GET", "/api/health"),
                    probeClient,
                )
                identity.app == "openmausbot"
            } catch (error: CancellationException) {
                throw error
            } catch (_: Exception) {
                false
            }
        }

        @Serializable
        private data class HealthIdentity(val app: String)

        private fun jsonBody(vararg values: Pair<String, String?>): JsonObject = buildJsonObject {
            values.forEach { (name, value) -> value?.let { put(name, it) } }
        }

        private const val PROBE_TIMEOUT_SECONDS = 4L
        private const val PAIR_TIMEOUT_SECONDS = 8L
    }
}
