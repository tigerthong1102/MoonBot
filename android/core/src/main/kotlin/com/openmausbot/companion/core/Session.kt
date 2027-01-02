// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.core

import java.net.URI
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient


class Session(
    private val scope: CoroutineScope,
    private val connectionStore: ConnectionStore,
    private val tokenStore: TokenStore,
    private val onboardingStore: OnboardingStore,
    private val deviceNameProvider: () -> String,
    private val notificationSink: NotificationSink = NoOpNotificationSink,
    private val httpClient: OkHttpClient = OkHttpClient(),
    private val clientFactory: (Connection, String?) -> CompanionClient = { connection, token ->
        CompanionClient(connection, token, httpClient)
    },
    private val pairFn: suspend (Connection, String, String, String) -> PairingOutcome =
        { connection, credential, deviceName, pairRequestId ->
            CompanionClient.pairFirstReachable(
                connection = connection,
                credential = credential,
                deviceName = deviceName,
                pairRequestId = pairRequestId,
                client = httpClient,
            )
        },
    private val eventsFn: (CompanionClient, String?, Boolean) -> Flow<StreamFrame> = { client, since, screens ->
        client.events(since, screens)
    },
    private val hydrateFn: suspend (CompanionClient, Int?) -> Fleet = { client, messages ->
        client.fleet(messages)
    },
    private val instancesFn: suspend (CompanionClient) -> List<Instance> = { client ->
        client.instances()
    },
    /** Test seam: override the authenticated endpoint snapshot. */
    private val metadataFn: suspend (CompanionClient) -> CompanionConnectionMetadata = { client ->
        client.connectionMetadata()
    },
    val mobileSharing: MobileChatSharing = MobileChatSharing(),
    private val forgetBotLooks: suspend (String) -> Unit = {},
    private val afterAttachmentDownload: suspend () -> Unit = {},
    private val deviceReferences: suspend (PhoneTwinOwner, Boolean, String) -> List<DeviceSource> = { _,_,_ -> emptyList() },
) {
    sealed interface Status {
        data object Unpaired : Status
        data object Connecting : Status
        data object Live : Status
        data object Unauthorized : Status
        data class Offline(val message: String) : Status
    }

    sealed interface RestoreState {
        data object Pending : RestoreState
        data object Ready : RestoreState
        data object Unpaired : RestoreState
    }

    private val _loadingWork = MutableStateFlow<List<String>>(emptyList())
    val loadingWork = _loadingWork.asStateFlow()
    private val _state = MutableStateFlow(CompanionState())
    val state: StateFlow<CompanionState> = _state.asStateFlow()

    private val _steeringInstanceIds = MutableStateFlow<Set<String>>(emptySet())
    val steeringInstanceIds: StateFlow<Set<String>> = _steeringInstanceIds.asStateFlow()
    private val _providerRecipients = MutableStateFlow<Map<Pair<String, String>, String>>(emptyMap())
    val providerRecipients = _providerRecipients.asStateFlow()

    private val _connection = MutableStateFlow<Connection?>(null)
    val connection: StateFlow<Connection?> = _connection.asStateFlow()

    private val _connections = MutableStateFlow<List<Connection>>(emptyList())
    val connections: StateFlow<List<Connection>> = _connections.asStateFlow()

    private val _status = MutableStateFlow<Status>(Status.Unpaired)
    val status: StateFlow<Status> = _status.asStateFlow()
    private val _workspaceLiveEpoch = MutableStateFlow(0L)
    val workspaceLiveEpoch = _workspaceLiveEpoch.asStateFlow()
    private val _mobileReplies = MutableSharedFlow<MobileReplySignal>(extraBufferCapacity = 1)
    val mobileReplies = _mobileReplies.asSharedFlow()

    private val _restoreState = MutableStateFlow<RestoreState>(RestoreState.Pending)
    val restoreState: StateFlow<RestoreState> = _restoreState.asStateFlow()

    private val _actionError = MutableStateFlow<String?>(null)
    var actionError: String?
        get() = _actionError.value
        set(value) { _actionError.value = value }
    val actionErrorFlow: StateFlow<String?> = _actionError.asStateFlow()

    private val _focusedMessageId = MutableStateFlow<String?>(null)
    private val openingSearchHit = java.util.concurrent.atomic.AtomicReference<Any?>(null)
    val focusedMessageId: StateFlow<String?> = _focusedMessageId.asStateFlow()

    private val _pairingInvite = MutableStateFlow<PairingInvite?>(null)
    val pairingInvite: StateFlow<PairingInvite?> = _pairingInvite.asStateFlow()

    private val _pairingRequested = MutableStateFlow(false)
    val pairingRequested: StateFlow<Boolean> = _pairingRequested.asStateFlow()

    private var registry = ConnectionRegistry()
    private val pendingChatSends = PendingChatSends(AttachmentDraftKey::connectionId)
    val questionSelections = QuestionSelections()
    class QuestionConsent(
        val epoch: Long, val profile: CompanionClient.UpdateProfile, val match: (String) -> String?,
    )
    @Volatile var questionConsent: QuestionConsent? = null
    private val _draftBlockEditorGeneration = MutableStateFlow(0L)
    val draftBlockEditorGeneration = _draftBlockEditorGeneration.asStateFlow()
    private data class NativeReviewAttempt(val id: String, val count: Int, val inFlight: Boolean)
    // Opaque digest, ID and count only: no raw review material survives the sheet.
    private val nativeReviewAttempts = MutableStateFlow<Map<String, NativeReviewAttempt>>(emptyMap())

    private val _routineRunStreamEpoch = MutableStateFlow<String?>(null)
    val routineRunStreamEpoch = _routineRunStreamEpoch.asStateFlow()
    data class RoutineRunScope(val connectionId: String, val clientEpoch: Long, val streamEpoch: String)

    fun routineRunScope(): RoutineRunScope? = synchronized(pairedReadLock) {
        val connection = _connection.value ?: return@synchronized null
        val stream = _routineRunStreamEpoch.value ?: return@synchronized null
        if (!pairedScopeMatchesLocked(connection.id)) return@synchronized null
        RoutineRunScope(connection.id, _clientEpoch.value, stream)
    }

    private val pairedReadLock = Any()
    private val reviewRequests = PageReviewRequests()
    val pageReviewRequests = reviewRequests.state
    private class StreamAttempt(val origin: CompanionClient, val generation: Int, val clientEpoch: Long) {
        // A buffered greeting cannot reverse a 401 from the same transport.
        var revoked = false
        var workspaceGreeted = false
        var chatReady = false
        var latestSteeringRead: Any? = null
    }
    private data class PairedReadProof(val attempt: StreamAttempt, val greetingEpoch: Long)
    // These markers are only accessed with pairedReadLock held. Cancelling/replacing a runtime can
    // happen synchronously (disconnect), outside the suspend gate used to publish a genuine greeting.
    private var activeStreamAttempt: StreamAttempt? = null
    private var attemptBoundary = Any()
    private var pairedReadProof: PairedReadProof? = null
    private val _pairedReadStreamLive = MutableStateFlow(false)
    val pairedReadStreamLive = _pairedReadStreamLive.asStateFlow()
    private val _pairedReadStreamEpoch = MutableStateFlow(0L)
    val pairedReadStreamEpoch = _pairedReadStreamEpoch.asStateFlow()
    private val _clientEpoch = MutableStateFlow(0L)
    val clientEpoch = _clientEpoch.asStateFlow()
    // Live status without an authenticated greeting cannot authorize company reads.
    private val companyReadLock get() = pairedReadLock
    private var companyRuntime = UUID.randomUUID().toString()
    private var companyAttempt: String? = null
    private val _companyReadScope = MutableStateFlow<String?>(null)
    val companyReadScope: StateFlow<String?> = _companyReadScope.asStateFlow()

    private fun invalidateCompanyAttempt(): Unit = synchronized(companyReadLock) {
        companyAttempt = null
        _companyReadScope.value = null
    }

    private fun newCompanyRuntime(): String = synchronized(companyReadLock) {
        companyAttempt = null
        _companyReadScope.value = null
        UUID.randomUUID().toString().also { companyRuntime = it }
    }

    private fun beginCompanyAttempt(runtime: String, origin: CompanionClient): String? = synchronized(companyReadLock) {
        if (runtime != companyRuntime || client !== origin || !origin.connection.isMobileAccount) return@synchronized null
        _companyReadScope.value = null
        UUID.randomUUID().toString().also { companyAttempt = it }
    }

    private fun markCompanyGreeted(runtime: String, attempt: String?, origin: CompanionClient): Unit = synchronized(companyReadLock) {
        if (runtime == companyRuntime && attempt != null && companyAttempt == attempt &&
            client === origin && origin.connection.isMobileAccount) _companyReadScope.value = attempt
        Unit
    }

    private fun endCompanyAttempt(runtime: String, attempt: String?): Unit = synchronized(companyReadLock) {
        if (runtime == companyRuntime && attempt != null && companyAttempt == attempt) {
            companyAttempt = null
            _companyReadScope.value = null
        }
        Unit
    }


    private fun invalidatePairedReadLocked(endAttempt: Boolean = false) {
        pairedReadProof = null
        reviewRequests.clear()
        if (endAttempt) {
            val greeted = activeStreamAttempt?.workspaceGreeted == true
            activeStreamAttempt = null
            attemptBoundary = Any()
            if (greeted) _workspaceLiveEpoch.value++
        }
        nativeReviewAttempts.value = emptyMap()
        _routineRunStreamEpoch.value = null
        _pairedReadStreamLive.value = false
        if (endAttempt || activeStreamAttempt?.revoked == true) {
            _steeringInstanceIds.value = emptySet()
            _providerRecipients.value = emptyMap()
        }
    }

    @Volatile private var client: CompanionClient? = null
        set(value) {
            synchronized(pairedReadLock) {
                if (field !== value) {
                    invalidateCompanyAttempt()
                    field = value
                    questionSelections.clear()
                    invalidatePairedReadLocked(endAttempt = true)
                    _clientEpoch.value++
                }
            }
        }
    private var token: String? = null
    private val accountIntents = AccountOperationIntents()

    /** Device unlock is necessary but insufficient: local Twin access needs an active account. */
    val phoneTwinScope: PhoneTwinScope?
        get() {
            if (_restoreState.value != RestoreState.Ready ||
                (_status.value != Status.Live && _status.value !is Status.Offline) ||
                token?.startsWith("sb_mobile_") != true) return null
            val owner = _connection.value?.let { PhoneTwinOwner.from(it) } ?: return null
            if (client?.connection?.let { PhoneTwinOwner.from(it) } != owner) return null
            return PhoneTwinScope(owner, _clientEpoch.value)
        }

    private var rotation = CandidateRotation(emptyList())
    @Volatile private var streamJob: Job? = null
        set(value) {
            synchronized(pairedReadLock) {
                if (field !== value) {
                    field = value
                    invalidateCompanyAttempt()
                    invalidatePairedReadLocked(endAttempt = true)
                }
            }
        }
    private var endpointRefreshJob: Job? = null
    @Volatile private var streamGeneration = 0

    private fun attemptIsCurrentLocked(attempt: StreamAttempt): Boolean =
        activeStreamAttempt === attempt && !attempt.revoked && attempt.origin === client && attempt.generation == streamGeneration &&
            attempt.clientEpoch == _clientEpoch.value && streamJob?.isActive == true

    private fun pairedScopeMatchesLocked(connectionId: String? = null, expectedClient: Long? = null, expectedGreeting: Long? = null): Boolean {
        val active = _connection.value ?: return false
        val proof = pairedReadProof ?: return false
        return attemptIsCurrentLocked(proof.attempt) && proof.attempt.origin.connection.id == active.id &&
            !active.isMobileAccount && !proof.attempt.origin.connection.isMobileAccount && _status.value == Status.Live &&
            _pairedReadStreamLive.value && proof.greetingEpoch == _pairedReadStreamEpoch.value &&
            (connectionId == null || active.id == connectionId) && (expectedClient == null || proof.attempt.clientEpoch == expectedClient) &&
            (expectedGreeting == null || proof.greetingEpoch == expectedGreeting)
    }

    val hasActivePairedReadSession: Boolean get() = synchronized(pairedReadLock) { pairedScopeMatchesLocked() }

    /** Read/display/action scope from one authenticated current-client greeting, not independently collected flows. */
    fun isCurrentPairedReadScope(connectionId: String, clientEpoch: Long, streamEpoch: Long): Boolean =
        synchronized(pairedReadLock) { pairedScopeMatchesLocked(connectionId, clientEpoch, streamEpoch) }

    // A late 401 cannot revoke a replacement greeting.
    private fun revokePairedReadScopeIfCurrent(current: () -> Boolean): Boolean = synchronized(pairedReadLock) {
        val attempt = pairedReadProof?.attempt ?: return@synchronized false
        if (!current() || !attemptIsCurrentLocked(attempt)) return@synchronized false
        markUnauthorized(attempt)
        true
    }

    private fun markUnauthorized(expected: StreamAttempt? = null) {
        synchronized(pairedReadLock) {
            if (expected == null || attemptIsCurrentLocked(expected)) {
                val origin = client
                val job = streamJob
                val generation = streamGeneration
                activeStreamAttempt?.revoked = true
                invalidateCompanyAttempt()
                if (client !== origin || streamJob !== job || streamGeneration != generation) return
                invalidatePairedReadLocked()
                if (client === origin && streamJob === job && streamGeneration == generation) {
                    val revoked = origin?.connection?.id?.let(::capturedMobileSession)
                    val version = revoked?.let { credentialVersions[it.connection.id] }
                    _status.value = Status.Unauthorized
                    origin?.connection?.let { connection ->
                        val credential = credentialVersions[connection.id]
                        scope.launch {
                            gate.withLock {
                                if (credentialVersions[connection.id] === credential) forgetDesktopLinkLocked(connection)
                            }
                        }
                    }
                    if (revoked != null) scope.launch { clearRevokedPortraits(revoked, version) }
                    if (origin?.connection?.isMobileAccount == true &&
                        client === origin && streamJob === job && streamGeneration == generation) {
                        // A cancelled finally block cannot reliably reacquire gate.
                        streamGeneration += 1
                        streamJob = null
                        job?.cancel()
                    }
                }
            }
        }
    }
    private var reconnectDelaySeconds: Long = 0
    private var screenWatchers = 0
    private val gate = Mutex()
    private val credentialVersions = java.util.concurrent.ConcurrentHashMap<String, Any>()
    private val notificationGate = Mutex()
    private val attachmentDownloads = AttachmentDownloadCache(scope)
    private val restored = CompletableDeferred<Unit>()
    /** QR credentials authoritatively rejected or redeemed — never start a new request (§6). */
    private val spentQrCredentials = mutableSetOf<String>()

    private val inviteLock = Any()
    private var inviteRevision = 0L
    private var pairingInFlight = false
    private var deferredInvite: PairingInvite? = null

    init {
        scope.launch {
            try {
                restore()
            } finally {
                restored.complete(Unit)
            }
        }
    }

    suspend fun awaitRestored() {
        restored.await()
    }

    /** Rebuild the last connection at launch — three outcomes match iOS Keychain restore. */
    private suspend fun restore() = gate.withLock {
        restoreLocked()
    }

    /**
     * Redeem a one-time pairing credential. Persists only the long-lived device
     * token + connection — never the QR credential/code.
     *
     * A paired phone may add another computer. The active runtime is only
     * replaced after the new credential has committed; another [pair] still
     * cannot overlap this redeem+persist critical section.
     *
     * A route failure is retryable with the same in-memory request id because
     * it is either preflight-only or an ambiguous replay of the same logical
     * redemption. An authoritative response, or receiving the durable token,
     * burns a high-entropy QR before any local save. Six-digit codes remain
     * retryable for compatibility with manual pairing.
     *
     * This is also the one active attempt: from the moment it is marked in
     * flight until [settlePairingAttempt], a deep link waits in memory rather
     * than replacing the credential being redeemed.
     */
    suspend fun pair(
        connection: Connection,
        credential: String,
        pairRequestId: String = UUID.randomUUID().toString(),
    ) {
        val pairingOwner = phoneTwinScope?.takeIf { _status.value == Status.Live }
        awaitRestored()
        gate.withLock {
            if (pairingInFlight) throw PairingInProgressException()
            if (PairingInvite.normalizedServerCode(credential) != null) connection.requireServerTransport()
            if (isQrCredential(credential) && credential in spentQrCredentials) {
                _actionError.value = SPENT_QR_MESSAGE
                clearInviteIfCredential(credential)
                throw SpentPairingCredentialException()
            }

            // From here this is *the* active attempt. A deep link that arrives
            // now waits in memory instead of taking over the credential slot.
            synchronized(inviteLock) { pairingInFlight = true }
            try {
                val qr = isQrCredential(credential)
                val deviceName = deviceNameProvider()
                val invited = if (connection.allowedRouteKinds == null) {
                    connection.establishingRoutePolicyFromInvite()
                } else {
                    connection
                }
                val (pairedConnection, pairedToken) = try {
                    redeemPairing(invited, credential, deviceName, pairRequestId)
                } catch (error: Throwable) {
                    if (error is kotlinx.coroutines.CancellationException) throw error
                    val routeFailure = error is PairingRouteError || error is ServerPairingRetryError
                    if (qr && !routeFailure) burnQrCredential(credential)
                    _actionError.value = if (qr && !routeFailure) qrFailureMessage(error) else error.message
                    throw error
                }
                if (qr) burnQrCredential(credential)
                val owner = pairingOwner?.takeIf { _status.value == Status.Live && phoneTwinScope == it }
                commitConnectionLocked(pairedConnection, pairedToken, qr, owner)
            } finally {
                settlePairingAttempt()
            }
        }
        connect()
    }

    suspend fun signInToMobile(connection: Connection, email: String, code: String, allowDrafts: Boolean, aiSharing: Boolean = false) {
        awaitRestored()
        val result = CompanionClient(connection, null, httpClient).mobileLogin(email, code, allowDrafts)
        commitMobile(connection, result, aiSharing)
    }

    suspend fun finishMobileDevice(connection: Connection, email: String, device: CompanionClient.MobileDevice, allowDrafts: Boolean, aiSharing: Boolean = false): Boolean {
        awaitRestored()
        val result = CompanionClient(connection, null, httpClient).pollMobileDevice(device, email, allowDrafts) ?: return false
        commitMobile(connection, result, aiSharing)
        return true
    }

    private suspend fun commitMobile(connection: Connection, result: CompanionClient.MobileLogin, aiSharing: Boolean) {
        require(result.token.startsWith("sb_mobile_") &&
            result.environment.environmentId == "startupbot-mobile:" + connection.activeEndpoint?.url)
        val stored = connection.establishingRoutePolicyFromInvite().copy(
            id = result.connectionId, name = result.environment.label,
            serverEnvironmentId = result.environment.environmentId,
            serverScopes = listOf("chat"),
            companionDeviceId = null,
        )
        gate.withLock {
            commitConnectionLocked(stored, result.token, false)
            mobileSharing.activate(stored, result.token, aiSharing)
        }
        connect()
    }

    private suspend fun commitConnectionLocked(pairedConnection: Connection, pairedToken: String, qr: Boolean,
                                               pairingOwner: PhoneTwinScope? = null) {
        var stored = pairedConnection.forNewPairing()
        val winner = stored.activeEndpoint
            ?: CompanionEndpoint.direct(stored.host, stored.port, priority = 10_000)
        if (!pairedToken.startsWith("sb_mobile_")) {
            registry.matchingConnection(stored)?.takeUnless { it.isMobileAccount }?.let { existing -> stored = stored.copy(id = existing.id) }
            val old = registry.connection(stored.id)
            require(old?.isMobileAccount != true)
            if (old != null) forgetDesktopLinkLocked(old, requireSave = true)
        }
        try {
            persistConnectionLocked(stored, pairedToken, qr, winner, pairingOwner)
        } finally {
            credentialVersions[stored.id] = Any()
        }
    }

    private suspend fun persistConnectionLocked(stored: Connection, pairedToken: String, qr: Boolean, winner: CompanionEndpoint?,
                                                pairingOwner: PhoneTwinScope?) {
        val firstPairing = registry.connections.isEmpty()
        val updated = registry.upsert(stored)
        val link = if (pairingOwner != null && pairingOwner == phoneTwinScope && _status.value == Status.Live &&
            stored.acceptsDesktopCredential(pairedToken)) {
            AccountDesktopLink.create(pairingOwner.owner.directoryKey, stored)
        } else null
        val updatedRegistry = if (link != null) updated.copy(accountDesktops = updated.accountDesktops + link) else updated

        try {
            tokenStore.save(stored.id, pairedToken)
            PairingCommitSequence.persist(
                markNotificationOnboardingPending = {
                    if (firstPairing) onboardingStore.setNotificationOnboardingPending(true)
                },
                saveConnection = { connectionStore.saveRegistry(updatedRegistry) },
            )
        } catch (error: Throwable) {
            if (error is kotlinx.coroutines.CancellationException) throw error
            _actionError.value = if (qr) qrFailureMessage(error) else error.message
            throw error
        }

        if (!stored.isMobileAccount || registry.connection(stored.id)?.serverEnvironmentId != stored.serverEnvironmentId) {
            pendingChatSends.forget(stored.id)
        }
        accountIntents.keepOnlyOwner(PhoneTwinOwner.from(stored))
        stopActiveRuntimeLocked()
        registry = updatedRegistry
        _connections.value = registry.connections
        _connection.value = stored
        token = pairedToken
        if (!stored.isMobileAccount) mobileSharing.activateComposer(stored, pairedToken)
        // The route that just redeemed leads this session; later launches return to the
        // desktop's security-prioritized typed order.
        rotation = CandidateRotation(liveRoutes(stored, winner))
        client = clientFactory(stored, pairedToken)
        _state.value = CompanionState()
        _restoreState.value = RestoreState.Ready
        _pairingRequested.value = false
    }

    private suspend fun redeemPairing(
        invited: Connection,
        credential: String,
        deviceName: String,
        requestId: String,
    ): Pair<Connection, String> {
        val serverCode = PairingInvite.normalizedServerCode(credential)
        if (serverCode != null) {
            val descriptor: ServerEnvironment
            val paired: ServerPairResponse
            try {
                descriptor = CompanionClient(invited, null, httpClient).environment()
                paired = CompanionClient.pairWithServer(invited, serverCode, deviceName, requestId, httpClient)
            } catch (error: java.io.IOException) {
                if (error is APIError.Status && error.code < 500 && error.code != 429) throw error
                throw ServerPairingRetryError(error)
            }
            check(paired.environment.environmentId == descriptor.environmentId) {
                "The server changed while pairing. Scan a new code and try again."
            }
            return invited.copy(
                name = paired.environment.label.ifEmpty { invited.name },
                serverEnvironmentId = paired.environment.environmentId,
                serverScopes = paired.session.scopes,
                companionDeviceId = null,
            ) to paired.token
        }
        val outcome = pairFn(invited, credential, deviceName, requestId)
        val paired = outcome.response
        var stored = outcome.connection.copy(
            allowedRouteKinds = invited.allowedRouteKinds,
            allowedLocalRouteURLs = invited.allowedLocalRouteURLs,
            serverEnvironmentId = null,
            serverScopes = null,
            companionDeviceId = paired.device.id,
        )
        if (paired.serverName.isNotEmpty()) stored = stored.copy(name = paired.serverName)
        stored = stored.applyingPairingAdvertisement(paired.hosts, paired.endpoints)
        val winner = outcome.connection.activeEndpoint
            ?: CompanionEndpoint.direct(outcome.connection.host, outcome.connection.port, priority = 10_000)
        stored = winner?.let(stored::promoting) ?: stored.promoting(stored.host)
        return stored to paired.token
    }

    suspend fun pair(
        invite: PairingInvite,
        pairRequestId: String = UUID.randomUUID().toString(),
    ) = pair(invite.connection, invite.credential, pairRequestId)

    fun receivePairingURL(url: String) {
        val revision = synchronized(inviteLock) {
            val invite = PairingInvite.parse(url)
            if (invite != null && !(isQrCredential(invite.credential) && invite.credential in spentQrCredentials)) {
                ++inviteRevision
            } else null
        }
        if (restored.isCompleted) {
            acceptPairingURL(url, revision)
            return
        }
        scope.launch {
            restored.await()
            acceptPairingURL(url, revision)
        }
    }

    fun receivePairingURI(uri: URI) = receivePairingURL(uri.toString())

    fun consumePairingInvite() = synchronized(inviteLock) {
        _pairingInvite.value = null
    }

    fun beginPairing() {
        _pairingRequested.value = true
    }

    fun endPairing() {
        _pairingRequested.value = false
        consumePairingInvite()
    }

    private fun acceptPairingURL(url: String, revision: Long?) {
        synchronized(inviteLock) {
            if (revision != null && revision != inviteRevision) return
            val invite = PairingInvite.parse(url)
            if (invite == null) {
                _actionError.value =
                    "That pairing invitation is not valid. Start pairing again on your computer."
                return
            }
            if (isQrCredential(invite.credential) && invite.credential in spentQrCredentials) {
                _actionError.value = SPENT_QR_MESSAGE
                return
            }
            // An attempt already in flight owns the screen and the credential
            // slot. This invite waits in memory until that attempt settles;
            // publishing it now would let the finishing attempt erase a
            // credential it never redeemed, and the user would be sent back to
            // the computer for a third QR code (§6).
            if (pairingInFlight) {
                deferredInvite = invite
                return
            }
            _pairingInvite.value = invite
            _pairingRequested.value = true
        }
    }

    // A successfully redeemed one-time pairing credential cannot be offered again.
    private fun settlePairingAttempt() {
        synchronized(inviteLock) {
            pairingInFlight = false
            val waiting = deferredInvite
            deferredInvite = null
            if (_pairingRequested.value.not()) {
                _pairingInvite.value = null
                return
            }
            val invite = waiting ?: return
            if (isQrCredential(invite.credential) && invite.credential in spentQrCredentials) return
            _pairingInvite.value = invite
        }
    }

    private fun markRestoreInconclusive(error: Throwable) {
        _restoreState.value = RestoreState.Pending
        _status.value = Status.Offline(storeFailureMessage(error))
    }

    private fun storeFailureMessage(error: Throwable): String =
        error.message?.takeIf { it.isNotBlank() } ?: STORAGE_UNAVAILABLE_MESSAGE

    private fun burnQrCredential(credential: String) = synchronized(inviteLock) {
        spentQrCredentials += credential
        clearInviteIfCredential(credential)
    }

    private fun clearInviteIfCredential(credential: String) = synchronized(inviteLock) {
        val current = _pairingInvite.value
        if (current?.credential == credential) {
            _pairingInvite.value = null
        }
    }

    private fun qrFailureMessage(error: Throwable): String {
        val base = error.message?.takeIf { it.isNotBlank() } ?: "Pairing failed."
        return "$base Start pairing again on your computer and rescan the new QR code."
    }

    enum class LogoutNotice { LOCAL_REMOVAL_FAILED, REMOTE_UNCONFIRMED, PREVIOUS_SESSION_UNCONFIRMED, REPLACEMENT_RETAINED }

    private val _logoutNotice = MutableStateFlow<LogoutNotice?>(null)
    val logoutNotice = _logoutNotice.asStateFlow()

    fun dismissLogoutNotice() { _logoutNotice.value = null }

    fun signOut() = signOut(_connection.value?.id ?: registry.activeConnectionId)

    fun signOut(id: String?) = prepareRemoval(id, signOut = true).invoke()

    fun prepareRemoval(id: String?, signOut: Boolean): () -> Unit {
        val version = id?.let { credentialVersions[it] }
        val captured = id?.let(::capturedMobileSession)
        val invite = synchronized(inviteLock) { inviteRevision }
        return { scope.launch { removeConnection(id, captured, version, signOut, invite) } }
    }

    suspend fun signOutAndAwait() {
        val id = _connection.value?.id ?: registry.activeConnectionId
        val version = id?.let { credentialVersions[it] }
        val invite = synchronized(inviteLock) { inviteRevision }
        removeConnection(id, id?.let(::capturedMobileSession), version, signOut = true, invite)
    }

    private suspend fun forgetDesktopLinkLocked(connection: Connection, requireSave: Boolean = false) {
        if (registry.accountDesktops.isEmpty()) return
        val cleaned = registry.removingLinksFor(connection)
        if (cleaned == registry) return
        try {
            connectionStore.saveRegistry(cleaned)
        } catch (error: Exception) {
            if (requireSave || error is CancellationException) throw error
        }
        registry = cleaned
    }

    private fun linkedComputerLocked(account: PhoneTwinScope): Connection? {
        if (_status.value != Status.Live || phoneTwinScope != account || pairingInFlight ||
            registry.activeConnectionId != _connection.value?.id) return null
        return registry.linkedComputer(account.owner)
    }

    suspend fun accountDesktop(account: PhoneTwinScope, presented: () -> Boolean): AccountDesktop? =
        withTimeoutOrNull(3_500L) {
            val candidate = gate.withLock {
                val saved = linkedComputerLocked(account) ?: return@withTimeoutOrNull null
                if (!presented()) return@withTimeoutOrNull null
                AccountDesktop(account, saved, credentialVersions[saved.id], pairedReadLock)
            }
            val saved = candidate.computer
            fun current() = presented() && linkedComputerLocked(account) == saved && credentialVersions[saved.id] === candidate.version
            var dispatched = false
            try {
                val single = httpClient.newBuilder().followRedirects(false).followSslRedirects(false)
                    .retryOnConnectionFailure(false).build()
                if (saved.serverEnvironmentId?.isBlank() == true) return@withTimeoutOrNull null
                val desktop = gate.withLock {
                    if (!current()) return@withTimeoutOrNull null
                    val credential = tokenStore.read(saved.id) as? TokenStore.ReadResult.Found ?: return@withTimeoutOrNull null
                    if (!current() || !saved.acceptsDesktopCredential(credential.token)) return@withTimeoutOrNull null
                    CompanionClient(saved, credential.token, single)
                }
                val health = desktop.providerDiagnostics {
                    gate.withLock {
                        check(current())
                        dispatched = true
                    }
                }
                if (!health.hasHealthyProvider()) return@withTimeoutOrNull null
                gate.withLock { candidate.takeIf { current() } }
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                if (dispatched && (error as? APIError)?.isUnauthorized == true) gate.withLock {
                    if (current()) forgetDesktopLinkLocked(saved)
                }
                null
            }
        }

    private fun isLinkedLocked(candidate: AccountDesktop): Boolean =
        candidate.runtime === pairedReadLock && linkedComputerLocked(candidate.account) == candidate.computer &&
            credentialVersions[candidate.computer.id] === candidate.version

    suspend fun isAccountDesktopSaved(candidate: AccountDesktop): Boolean = gate.withLock { isLinkedLocked(candidate) }

    suspend fun selectAccountDesktop(candidate: AccountDesktop, presented: () -> Boolean): Boolean {
        val saved = candidate.computer
        fun current() = presented() && isLinkedLocked(candidate)
        if (!gate.withLock { current() }) return false
        val verified = accountDesktop(candidate.account, presented) ?: return false
        if (verified.computer != saved || verified.version !== candidate.version) return false
        gate.withLock {
            if (!current()) return false
            val credential = tokenStore.read(saved.id) as? TokenStore.ReadResult.Found ?: return false
            if (!current() || !saved.acceptsDesktopCredential(credential.token)) return false
            val selected = registry.select(saved.id) ?: return false
            currentCoroutineContext().ensureActive()
            withContext(NonCancellable) {
                connectionStore.saveRegistry(selected)
                if (!current()) {
                    connectionStore.saveRegistry(registry)
                    return@withContext
                }
                accountIntents.clear()
                stopActiveRuntimeLocked()
                registry = selected
                _connections.value = registry.connections
                configureActiveConnectionLocked(saved, credential.token)
            }
            if (registry.activeConnectionId != saved.id) return false
        }
        connect()
        return true
    }

    // A runtime cannot switch to a computer whose credential is unreadable.
    fun switchComputer(id: String) {
        scope.launch {
            awaitRestored()
            gate.withLock {
                val saved = registry.connection(id) ?: return@withLock
                if (_connection.value?.id == id) {
                    restartStreamLocked()
                    return@withLock
                }
                when (val stored = tokenStore.read(id)) {
                    is TokenStore.ReadResult.Found -> {
                        accountIntents.keepOnlyOwner(PhoneTwinOwner.from(saved))
                        stopActiveRuntimeLocked()
                        registry = registry.select(id) ?: registry
                        _connections.value = registry.connections
                        connectionStore.saveRegistry(registry)
                        configureActiveConnectionLocked(saved, stored.token)
                    }
                    is TokenStore.ReadResult.Unavailable -> {
                        _actionError.value = if (stored.locked) {
                            "Unlock this phone, then try switching computers again."
                        } else {
                            stored.message
                        }
                    }
                    TokenStore.ReadResult.Missing -> {
                        _actionError.value =
                            "This saved connection is no longer available on this phone. Remove it and pair again."
                    }
                }
            }
            connect()
        }
    }

    private class MobileSession(val connection: Connection, val bearer: String?)

    private fun capturedMobileSession(id: String): MobileSession? {
        val active = _connection.value ?: return null
        val bearer = token ?: return null
        return if (active.id == id && active.isMobileAccount) MobileSession(active, bearer) else null
    }

    private suspend fun clearRevokedPortraits(revoked: MobileSession, version: Any?) = gate.withLock {
        val id = revoked.connection.id
        if (registry.connection(id)?.isMobileAccount != true) return@withLock
        if (credentialVersions[id] !== version) {
            val saved = tokenStore.read(id) as? TokenStore.ReadResult.Found ?: return@withLock
            if (saved.token != revoked.bearer) return@withLock
        }
        forgetBotLooks(id)
    }

    fun forgetConnection(id: String) = prepareRemoval(id, signOut = false).invoke()

    private suspend fun removeConnection(id: String?, captured: MobileSession?, version: Any?, signOut: Boolean, invite: Long) {
        awaitRestored()
        try {
            val target = gate.withLock {
                if (id == null) {
                    if (registry.activeConnectionId == null) {
                        emptyInviteQueueIfUnchanged(invite, resetPairing = true)
                    }
                    return
                }
                val saved = registry.connection(id) ?: return
                if (credentialVersions[id] !== version) {
                    _logoutNotice.value = LogoutNotice.REPLACEMENT_RETAINED
                    return
                }
                if (captured != null) return@withLock captured
                val stored = tokenStore.read(saved.id)
                if (stored is TokenStore.ReadResult.Unavailable) {
                    if (stored.locked || !stored.damaged || capturedMobileSession(saved.id) != null) throw java.io.IOException(stored.message)
                    finishRemovalLocked(saved, null, signOut, confirmed = !saved.isMobileAccount, invite)
                    connect()
                    return
                }
                if (saved.isMobileAccount) capturedMobileSession(saved.id)
                    ?: MobileSession(saved, (stored as? TokenStore.ReadResult.Found)?.token)
                else null
            }
            val confirmed = target == null || revokeMobileSession(target)
            gate.withLock {
                val saved = id?.let(registry::connection) ?: return
                val persistedBearer = when (val stored = tokenStore.read(saved.id)) {
                    is TokenStore.ReadResult.Found -> stored.token
                    TokenStore.ReadResult.Missing -> null
                    is TokenStore.ReadResult.Unavailable -> throw java.io.IOException(stored.message)
                }
                if (credentialVersions[saved.id] !== version || saved.isMobileAccount != (target != null) ||
                    (target != null && persistedBearer != null && persistedBearer != target.bearer)
                ) {
                    if (target != null && persistedBearer != null && persistedBearer != target.bearer &&
                        _connection.value?.id == saved.id && token == target.bearer) {
                        stopActiveRuntimeLocked()
                        configureActiveConnectionLocked(saved, persistedBearer)
                        connect()
                    }
                    _logoutNotice.value = when {
                        !confirmed -> LogoutNotice.PREVIOUS_SESSION_UNCONFIRMED
                        target != null && persistedBearer == target.bearer -> LogoutNotice.LOCAL_REMOVAL_FAILED
                        else -> LogoutNotice.REPLACEMENT_RETAINED
                    }
                    return
                }
                finishRemovalLocked(saved, persistedBearer, signOut, confirmed, invite)
            }
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            _logoutNotice.value = LogoutNotice.LOCAL_REMOVAL_FAILED
        }
        connect()
    }

    private suspend fun finishRemovalLocked(saved: Connection, removedBearer: String?, signOut: Boolean, confirmed: Boolean, invite: Long) {
        val wasActive = registry.activeConnectionId == saved.id
        val updated = registry.remove(saved.id)
        currentCoroutineContext().ensureActive()
        withContext(NonCancellable) {
            try {
                tokenStore.remove(saved.id)
                connectionStore.saveRegistry(updated)
            } catch (error: Exception) {
                removedBearer?.let { tokenStore.save(saved.id, it) }
                throw error
            }
            pendingChatSends.forget(saved.id)
            mobileSharing.forget(saved.id)
            registry = updated
            _connections.value = updated.connections
            if (wasActive) {
                accountIntents.clear()
                stopActiveRuntimeLocked()
                if (signOut) emptyInviteQueueIfUnchanged(invite)
                _connection.value = null
                _status.value = Status.Unpaired
                _restoreState.value = RestoreState.Unpaired
            }
            if (saved.isMobileAccount) forgetBotLooks(saved.id)
            if (wasActive) restoreSelectedConnectionLocked()
            if (!confirmed) _logoutNotice.value = LogoutNotice.REMOTE_UNCONFIRMED
            if (updated.connections.isEmpty()) {
                try {
                    onboardingStore.setNotificationOnboardingPending(false)
                } catch (error: CancellationException) {
                    throw error
                } catch (error: Exception) {
                    _actionError.value = storeFailureMessage(error)
                }
            }
        }
    }

    private suspend fun revokeMobileSession(target: MobileSession): Boolean {
        val bearer = target.bearer?.takeIf { it.startsWith("sb_mobile_") } ?: return false
        return try {
            withTimeoutOrNull(8_000) {
                clientFactory(target.connection, bearer).logoutMobileSession()
                true
            } == true
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            false
        }
    }

    private fun stopActiveRuntimeLocked() {
        _draftBlockEditorGeneration.value++
        _loadingWork.value = emptyList()
        attachmentDownloads.clear()
        streamGeneration += 1
        newCompanyRuntime()
        streamJob?.cancel()
        streamJob = null
        endpointRefreshJob?.cancel()
        endpointRefreshJob = null
        reconnectDelaySeconds = 0
        screenWatchers = 0
        mobileSharing.clear()
        client = null
        token = null
        rotation = CandidateRotation(emptyList())
        _state.value = CompanionState()
        notificationSink.setBadge(0)
    }


    private fun emptyInviteQueueIfUnchanged(invite: Long, resetPairing: Boolean = false) = synchronized(inviteLock) {
        if (inviteRevision != invite) return@synchronized
        inviteRevision++
        _pairingInvite.value = null
        if (resetPairing) _pairingRequested.value = false
    }

    fun connect() {
        scope.launch {
            restored.await()
            gate.withLock {
                if (client == null && _restoreState.value is RestoreState.Pending) {
                    restoreLocked()
                }
                if (client == null || streamJob != null) return@withLock
                reconnectDelaySeconds = 0
                streamGeneration += 1
                val generation = streamGeneration
                val companyRuntime = newCompanyRuntime()
                streamJob = scope.launch {
                    try {
                        runStream(generation, companyRuntime)
                    } finally {
                        gate.withLock {
                            if (streamGeneration == generation) {
                                streamJob = null
                            }
                        }
                    }
                }
            }
        }
    }

    // A failed credential-store read is inconclusive and must not discard an existing pairing.
    private suspend fun restoreLocked() {
        try {
            restoreFromStoresLocked()
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (error: Exception) {
            markRestoreInconclusive(error)
        }
    }

    private suspend fun restoreFromStoresLocked() {
        val restoredRegistry = connectionStore.loadRegistry()
        registry = restoredRegistry.registry.normalized()
        _connections.value = registry.connections
        if (restoredRegistry.migratedLegacyConnection) {
            try {
                connectionStore.saveRegistry(registry)
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (_: Exception) {
            }
        }
        restoreSelectedConnectionLocked()
    }

    // An unreadable credential must not be treated as an absent credential.
    private suspend fun restoreSelectedConnectionLocked() {
        while (true) {
            val saved = registry.activeConnection
            if (saved == null) {
                _connection.value = null
                _restoreState.value = RestoreState.Unpaired
                _status.value = Status.Unpaired
                return
            }
            val stored = try {
                tokenStore.read(saved.id)
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                TokenStore.ReadResult.Unavailable(locked = false, message = storeFailureMessage(error))
            }
            when (stored) {
                is TokenStore.ReadResult.Unavailable -> {
                    _connection.value = saved
                    _restoreState.value = RestoreState.Pending
                    _status.value = Status.Offline(
                        if (stored.locked) "Unlock this phone to reach your computer." else stored.message,
                    )
                    return
                }
                TokenStore.ReadResult.Missing -> {
                    if (saved.isMobileAccount) forgetBotLooks(saved.id)
                    registry = registry.remove(saved.id)
                    _connections.value = registry.connections
                    connectionStore.saveRegistry(registry)
                    pendingChatSends.forget(saved.id)
                }
                is TokenStore.ReadResult.Found -> {
                    configureActiveConnectionLocked(saved, stored.token)
                    return
                }
            }
        }
    }

    private fun configureActiveConnectionLocked(saved: Connection, storedToken: String) {
        accountIntents.keepOnlyOwner(PhoneTwinOwner.from(saved))
        _connection.value = saved
        token = storedToken
        // A restored pairing walks the desktop's advertised priority, and it walks
        // it credential-safely: a connection already on a protected route never
        // reaches for a local one. Surviving a failover is not a promotion — the
        // computer still decides which protected route leads.
        rotation = CandidateRotation(saved.orderedEndpoints)
        val first = rotation.currentEndpoint?.let(saved::dialing) ?: saved
        mobileSharing.activateComposer(saved, storedToken)
        client = clientFactory(first, storedToken)
        _restoreState.value = RestoreState.Ready
        _status.value = Status.Connecting
    }

    private suspend fun persistActiveConnectionLocked(updated: Connection) {
        registry = registry.upsert(updated, makeActive = false)
        _connections.value = registry.connections
        _connection.value = updated
        connectionStore.saveRegistry(registry)
    }

    /** Unforgeable outside this module; only a matched authenticated Today/Reminders response creates it. */
    class CompanySummary internal constructor(
        val scopeKey: String,
        val greetedAttempt: String,
        val read: suspend () -> CompanyIndex?,
    )

    class TodaySnapshot internal constructor(
        val report: CompanionClient.TodayActivity,
        val list: CompanionClient.ReminderList,
        val company: CompanySummary?,
        private val write: suspend (String, String?, String, String, Boolean) -> CompanionClient.ReminderList?,
    ) {
        suspend fun remove(id: String): Boolean = write(id, null, "", "", false) != null

        suspend fun editMobileReminder(id: String, title: String, time: String, timeZone: String, updating: Boolean = false) =
            write(id, title, time, timeZone, updating)
    }

    suspend fun deviceTwinDraft(scope: PhoneTwinScope, id: String, question: String, sources: List<DeviceSource>,
                                stillApproved: () -> Boolean): String {
        val active = client ?: throw kotlinx.coroutines.CancellationException()
        fun checkAccess() {
            if (client !== active || phoneTwinScope != scope || _status.value != Status.Live ||
                !mobileSharing.permits(active.connection) || !stillApproved()) throw kotlinx.coroutines.CancellationException()
        }
        checkAccess()
        val result = active.deviceTwinDraft(id,question,sources) { checkAccess() }
        currentCoroutineContext().ensureActive()
        checkAccess()
        return result
    }

    suspend fun <T> mobileAccountRequest(connectionId: String, operation: suspend (CompanionClient) -> T): T? {
        val origin = mobileClient(connectionId) ?: return null
        return requestCurrent(origin, quietly = true, request = operation)
    }

    suspend fun <T> mobileUsageRequest(connectionId: String, operation: suspend (CompanionClient) -> T): T? {
        val origin = mobileClient(connectionId) ?: return null
        return usageRead(origin, operation)
    }

    private suspend fun <T> usageRead(origin: CompanionClient, operation: suspend (CompanionClient) -> T): T? {
        // Reconnects can keep both the client and Live status while replacing the stream.
        val (boundary, greeting) = synchronized(pairedReadLock) { attemptBoundary to _workspaceLiveEpoch.value }
        fun current() = synchronized(pairedReadLock) {
            client === origin && _status.value != Status.Unauthorized &&
                attemptBoundary === boundary && _workspaceLiveEpoch.value == greeting &&
                (activeStreamAttempt?.let(::attemptIsCurrentLocked) ?: (streamJob?.isActive != true))
        }
        return boundAccountRequest(origin, ::current) { active, _ -> operation(active) }
    }

    val accountWorkspaceScope: AccountWorkspaceScope?
        get() = synchronized(pairedReadLock) {
            val attempt = activeStreamAttempt ?: return@synchronized null
            if (!attempt.workspaceGreeted || !attemptIsCurrentLocked(attempt) || _status.value != Status.Live ||
                !attempt.origin.hasAccountExportSession) return@synchronized null
            val twin = phoneTwinScope ?: return@synchronized null
            val connection = _connection.value ?: return@synchronized null
            AccountWorkspaceScope(connection.id, twin.owner, twin.clientEpoch, _workspaceLiveEpoch.value)
        }

    fun permitsAccountWorkspace(workspace: AccountAgentWorkspace): Boolean = accountWorkspaceScope == workspace.scope

    private suspend fun <T> boundWorkspaceRequest(
        scope: AccountWorkspaceScope,
        operation: suspend (CompanionClient, suspend () -> Unit) -> T?,
    ): T? {
        val origin = mobileClient(scope.connectionId) ?: return null
        return boundAccountRequest(origin, { client === origin && accountWorkspaceScope == scope }, operation)
    }

    private suspend fun <T> boundAccountRequest(
        origin: CompanionClient,
        current: () -> Boolean,
        operation: suspend (CompanionClient, suspend () -> Unit) -> T?,
    ): T? {
        if (!current()) return null
        return try {
            val result = operation(origin) {
                currentCoroutineContext().ensureActive()
                gate.withLock { check(current()) }
            }
            currentCoroutineContext().ensureActive()
            gate.withLock { result.takeIf { current() } }
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (error: Exception) {
            currentCoroutineContext().ensureActive()
            if ((error as? APIError)?.isUnauthorized == true) gate.withLock {
                synchronized(pairedReadLock) {
                    if (current()) markUnauthorized(activeStreamAttempt)
                }
            }
            null
        }
    }

    suspend fun mobileBilling(scope: AccountWorkspaceScope): MobileBilling? =
        boundWorkspaceRequest(scope) { origin, confirm -> origin.readMobileBilling(scope, confirm) }

    suspend fun openMobileRenewalService(snapshot: MobileBilling, target: BillingTarget, launch: () -> Boolean): Boolean {
        if (!snapshot.permitsRenewalService(target)) return false
        val fresh = mobileBilling(snapshot.scope) ?: return false
        currentCoroutineContext().ensureActive()
        return snapshot.scope == accountWorkspaceScope && snapshot.unchanged(fresh) &&
            fresh.permitsRenewalService(target) && launch()
    }

    suspend fun openMobileBilling(
        snapshot: MobileBilling, target: BillingTarget, language: String, launch: (String) -> Boolean,
    ): Boolean {
        if (!snapshot.permits(target)) return false
        val code = boundWorkspaceRequest(snapshot.scope) { origin, confirm ->
            if (origin.plusSessionID != snapshot.clientID) return@boundWorkspaceRequest null
            val fresh = origin.readMobileBilling(snapshot.scope, confirm) ?: return@boundWorkspaceRequest null
            if (!snapshot.unchanged(fresh) || !fresh.permits(target)) return@boundWorkspaceRequest null
            val result = origin.billingHandoff(fresh, target, language, confirm)
            result.takeIf { fresh.matches(origin.mobileHistoryScope(confirm)) }
        } ?: return false
        currentCoroutineContext().ensureActive()
        return snapshot.scope == accountWorkspaceScope && snapshot.permits(target) && launch(code)
    }

    suspend fun checkMobilePlus(scope: AccountWorkspaceScope): MobilePlusCheck =
        boundWorkspaceRequest<MobilePlusCheck>(scope) { origin, confirm ->
            val owner = origin.mobileHistoryScope(confirm)
            val status = origin.plusStatus(owner.historyGeneration, confirm) ?: return@boundWorkspaceRequest MobilePlusCheck.Inactive
            val plan = MobilePlus.read(origin.plusSessionID, scope, owner, status) ?: return@boundWorkspaceRequest MobilePlusCheck.Inactive
            if (plan.matches(origin.mobileHistoryScope(confirm))) MobilePlusCheck.Active(plan) else MobilePlusCheck.Unavailable
        } ?: MobilePlusCheck.Unavailable

    suspend fun mobilePlus(scope: AccountWorkspaceScope): MobilePlus? = (checkMobilePlus(scope) as? MobilePlusCheck.Active)?.plan

    suspend fun sendPlus(
        plan: MobilePlus, approval: MobileChatSharing.Choice, id: UUID, model: String, text: String, history: List<PlusTurn>,
        attachments: List<PendingMessageAttachment> = emptyList(),
        onDispatch: () -> Unit = {},
        onTooLarge: () -> Unit = {},
        onText: (String) -> Unit,
    ): PlusTurn? = boundWorkspaceRequest(plan.scope) { origin, confirm ->
        fun permitted() = accountWorkspaceScope == plan.scope && mobileSharing.permits(origin.connection) &&
            mobileSharing.permitsStep(plan.scope.connectionId, approval)
        if (!permitted() || !plan.canSend(model) || !plan.matches(origin.mobileHistoryScope(confirm))) {
            return@boundWorkspaceRequest null
        }
        val reply = StringBuilder()
        var result: PlusTurn? = null
        origin.plusDraft(plan, id, model, text, history, attachments) {
            confirm()
            check(permitted() && plan.canSend(model))
            onDispatch()
        }.collect { event ->
            check(permitted())
            when (event) {
                PlusEvent.TooLarge -> onTooLarge()
                is PlusEvent.Text -> {
                    reply.append(event.value)
                    onText(event.value)
                }
                is PlusEvent.Done -> result = PlusTurn(
                    plan, text, reply.toString(), event.truncated, event.historyTruncated,
                    routedModel = event.model.takeIf { model == PlanModels.AUTO },
                    effectiveModel = event.model ?: model.takeUnless { it == PlanModels.AUTO },
                    attachmentNames = attachments.map { it.name },
                )
            }
        }
        if (!permitted() || !plan.matches(origin.mobileHistoryScope(confirm)) || !permitted()) null
        else result
    }

    suspend fun discoverAccountWorkspace(scope: AccountWorkspaceScope): AccountAgentWorkspace? {
        return boundWorkspaceRequest(scope) { origin, confirm ->
            val history = origin.mobileHistoryScope(confirm)
            if (accountWorkspaceScope != scope || history.account.isBlank() || history.historyGeneration < 0) return@boundWorkspaceRequest null
            val capabilities = origin.accountAgentCapabilities(confirm)
            if (accountWorkspaceScope != scope || !capabilities.supported) return@boundWorkspaceRequest null
            val groups = if (capabilities.groupStateSupported) AccountAgentRules.optionalGroups { origin.accountGroups(confirm) } else null
            if (accountWorkspaceScope != scope) return@boundWorkspaceRequest null
            val workspace = AccountAgentWorkspace.discovered(scope,history,capabilities,groups) ?: return@boundWorkspaceRequest null
            if (workspace.matches(origin.mobileHistoryScope(confirm))) workspace else null
        }?.takeIf { permitsAccountWorkspace(it) }?.also { accountIntents.activate(it) }
    }

    fun retainedAccountAgent(workspace: AccountAgentWorkspace): AccountCreateAgent? =
        accountIntents.agent(workspace).takeIf { permitsAccountWorkspace(workspace) }

    fun retainedAccountGroup(workspace: AccountAgentWorkspace): AccountCreateGroup? =
        accountIntents.group(workspace).takeIf { permitsAccountWorkspace(workspace) }

    fun beginAccountAgent(workspace: AccountAgentWorkspace, name: String): AccountCreateAgent? =
        if (permitsAccountWorkspace(workspace) && workspace.agents.agentCreationSupported) accountIntents.beginAgent(workspace,name) else null

    fun beginAccountGroup(workspace: AccountAgentWorkspace, name: String, members: List<String>, responder: String): AccountCreateGroup? {
        if (!permitsAccountWorkspace(workspace) || !workspace.durableGroupTurnState || !workspace.agents.groupConversationSupported) return null
        if (accountIntents.group(workspace) == null && !workspace.agents.bots.map { it.id }.containsAll(members)) return null
        return accountIntents.beginGroup(workspace,name,members,responder)
    }

    fun retainedAccountGroupChat(workspace: AccountAgentWorkspace, group: AccountGroup): AccountGroupIntent? =
        if (permitsAccountWorkspace(workspace)) accountIntents.chat(workspace,group) else null

    /** Caller must still own the current presentation/read nonce before publishing a verified page. */
    fun observeAccountGroup(workspace: AccountAgentWorkspace, page: AccountGroupPage): AccountGroupIntent? =
        if (permitsAccountWorkspace(workspace) && workspace.durableGroupTurnState) accountIntents.observe(workspace,page) else null

    fun editAccountGroupDraft(workspace: AccountAgentWorkspace, group: AccountGroup, draft: String, responder: String): AccountGroupIntent? =
        if (permitsAccountWorkspace(workspace) && workspace.durableGroupTurnState) accountIntents.edit(workspace,group,draft,responder) else null

    fun beginAccountGroupSend(workspace: AccountAgentWorkspace, group: AccountGroup, text: String, responder: String): AccountGroupSend? =
        if (permitsAccountWorkspace(workspace) && workspace.durableGroupTurnState) accountIntents.beginSend(workspace,group,text,responder) else null

    private fun definiteCreationRejection(error: APIError.Status): Boolean =
        (error.code == 400 && error.serverMessage in setOf("invalid_agent","invalid_group","invalid_name","invalid_responder")) ||
        (error.code == 409 && error.serverMessage in setOf("agent_limit","group_limit","request_conflict"))

    private suspend fun <T> accountWorkspaceRequest(
        workspace: AccountAgentWorkspace, mutation: Boolean = false,
        operation: suspend (CompanionClient, suspend () -> Unit) -> T?,
    ): T? = boundWorkspaceRequest(workspace.scope) { origin, confirm ->
        if (mutation && !workspace.matches(origin.mobileHistoryScope(confirm))) return@boundWorkspaceRequest null
        if (!permitsAccountWorkspace(workspace)) return@boundWorkspaceRequest null
        val result = operation(origin, confirm) ?: return@boundWorkspaceRequest null
        if (permitsAccountWorkspace(workspace) && workspace.matches(origin.mobileHistoryScope(confirm))) result else null
    }

    suspend fun createAccountAgent(workspace: AccountAgentWorkspace, input: AccountCreateAgent): Bot? {
        if (!workspace.agents.agentCreationSupported || AccountAgentRules.name(input.name) != input.name ||
            retainedAccountAgent(workspace) != input) return null
        return accountWorkspaceRequest(workspace, mutation = true) { client, confirm ->
            val bot = try { client.createAccountAgent(input, confirm) } catch (error: APIError.Status) {
                if (permitsAccountWorkspace(workspace) && definiteCreationRejection(error)) accountIntents.finishAgent(workspace,input)
                throw error
            }
            bot.takeIf { AccountAgentRules.validCreatedAgent(it, input, workspace.agents.bots + _state.value.bots) }
        }?.also { bot ->
            if (permitsAccountWorkspace(workspace)) {
                accountIntents.finishAgent(workspace,input)
                _state.update { it.apply(Frame.Bot(bot)) }
            }
        }
    }

    fun permitsAgentBatch(workspace: AccountAgentWorkspace, chiefId: String): Boolean {
        if (!permitsAccountWorkspace(workspace) || !workspace.agents.agentCreationSupported) return false
        val state = _state.value
        return !state.planOnly && state.bots.singleOrNull {
            it.hidden != true && it.chiefOfStaff == true && it.section.isNullOrBlank()
        }?.id == chiefId
    }

    suspend fun createAccountAgentBatch(
        workspace: AccountAgentWorkspace, chiefId: String, command: AgentBatchCommand,
        request: java.util.UUID, presented: () -> Boolean,
    ): Boolean {
        fun current() = presented() && permitsAgentBatch(workspace, chiefId)
        if (!current()) return false
        return accountWorkspaceRequest(workspace, mutation = true) { origin, confirm ->
            if (!current()) return@accountWorkspaceRequest null
            origin.createAccountAgentBatch(workspace, command, request) {
                confirm()
                check(current())
            }
        } == true
    }

    fun refreshAccountAgents(workspace: AccountAgentWorkspace) {
        val origin = mobileClient(workspace.scope.connectionId) ?: return
        scope.launch { if (permitsAccountWorkspace(workspace)) refresh(origin) }
    }

    suspend fun createAccountGroup(workspace: AccountAgentWorkspace, input: AccountCreateGroup): AccountGroup? {
        if (!workspace.durableGroupTurnState || !workspace.agents.groupConversationSupported || !AccountAgentRules.members(input.memberIds) ||
            input.responderId !in input.memberIds || retainedAccountGroup(workspace) != input) return null
        return accountWorkspaceRequest(workspace, mutation = true) { client, confirm ->
            val group = try { client.createAccountGroup(input, confirm) } catch (error: APIError.Status) {
                if (permitsAccountWorkspace(workspace) && definiteCreationRejection(error)) accountIntents.finishGroup(workspace,input)
                throw error
            }
            group.takeIf { it.supported && it.durableGroupTurnState && it.name == input.name &&
                it.memberIds == input.memberIds && it.defaultResponder.botId == input.responderId }
        }?.also { if (permitsAccountWorkspace(workspace)) accountIntents.finishGroup(workspace,input) }
    }

    suspend fun loadAccountGroup(workspace: AccountAgentWorkspace, group: AccountGroup, before: String? = null): AccountGroupPage? {
        if (!workspace.durableGroupTurnState || !group.supported || !group.durableGroupTurnState) return null
        val page = accountWorkspaceRequest(workspace) { client, confirm ->
            val latest = client.accountGroupPage(group.id, before, confirm = confirm)
            if (before != null || !latest.matches(group)) latest
            else latest.resolvingReceipt(retainedAccountGroupChat(workspace, group)?.attempt) { id ->
                client.accountGroupPage(group.id, around = id, confirm = confirm)
            }
        } ?: return null
        if (!permitsAccountWorkspace(workspace)) return null
        if (!page.matches(group)) {
            if (page.group.supported && page.group.id == group.id && page.group.threadId != group.threadId)
                accountIntents.clearRotatedThread(workspace,group.id,group.threadId)
            return null
        }
        return page
    }

    suspend fun captureAccountGroupConsent(workspace: AccountAgentWorkspace, group: AccountGroup): AccountGroupConsentCapture? {
        if (!workspace.durableGroupTurnState || !workspace.agents.groupStateSupported ||
            !group.durableGroupTurnState || !group.supported) return null
        val choice = mobileSharing.choice.value?.takeIf { it.connectionId == workspace.scope.connectionId } ?: return null
        val state = accountWorkspaceRequest(workspace) { client, confirm -> client.accountGroupConsent(group.id, confirm) } ?: return null
        return AccountGroupConsentCapture(workspace,group,state,choice).takeIf {
            permitsAccountWorkspace(workspace) && it.matches(workspace,group,mobileSharing.choice.value)
        }
    }

    fun changeGeneralSharingForGroup(workspace: AccountAgentWorkspace, group: AccountGroup,
                                     captured: AccountGroupConsentCapture,
                                     enabled: Boolean): AccountGroupConsentCapture? {
        if (!workspace.agents.groupStateSupported || !permitsAccountWorkspace(workspace) ||
            !captured.matches(workspace,group,mobileSharing.choice.value) || !captured.claimDecision()) return null
        if (!mobileSharing.set(captured.sharingChoice,enabled)) return null
        val choice = mobileSharing.choice.value ?: return null
        return AccountGroupConsentCapture(workspace,group,captured.state,choice).takeIf {
            permitsAccountWorkspace(workspace) && it.matches(workspace,group,mobileSharing.choice.value)
        }
    }

    suspend fun decideAccountGroupConsent(workspace: AccountAgentWorkspace, group: AccountGroup,
                                     captured: AccountGroupConsentCapture,
                                          accepted: Boolean): AccountGroupConsentDecision {
        if (!workspace.agents.groupStateSupported || !permitsAccountWorkspace(workspace) ||
            (accepted && !captured.generalSharingAllowed) ||
            !captured.matches(workspace,group,mobileSharing.choice.value) || !captured.claimDecision())
            return AccountGroupConsentDecision.Unavailable
        val decision = accountWorkspaceRequest(workspace, mutation = true) { client, confirm ->
            if (!captured.matches(workspace,group,mobileSharing.choice.value)) return@accountWorkspaceRequest null
            try {
                val state = client.decideAccountGroupConsent(group.id, captured.state, accepted) {
                    confirm()
                    check(captured.matches(workspace,group,mobileSharing.choice.value))
                }
                val valid = state.matches(workspace.account, group.id) && state.revision != captured.state.revision &&
                    state.accepted == accepted && (!accepted || state.grantId != captured.state.grantId)
                if (valid) AccountGroupConsentDecision.Applied(AccountGroupConsentCapture(workspace,group,state,captured.sharingChoice))
                else null
            } catch (error: APIError.Status) {
                if (error.code != 409) throw error
                val fresh = client.accountGroupConsent(group.id, confirm).takeIf { it.matches(workspace.account, group.id) }
                AccountGroupConsentDecision.Changed(fresh)
            }
        } ?: return AccountGroupConsentDecision.Unavailable
        if (!permitsAccountWorkspace(workspace) || !captured.matches(workspace,group,mobileSharing.choice.value))
            return AccountGroupConsentDecision.Unavailable
        // Group consent never changes ordinary AI sharing. The separately
        // disclosed local privacy switch is the only way to enable that gate.
        return decision
    }

    suspend fun sendAccountGroup(workspace: AccountAgentWorkspace, group: AccountGroup, input: AccountGroupSend,
                                 consent: AccountGroupConsentCapture): Boolean {
        val grant = consent.state.grant(workspace.account, group.id) ?: return false
        if (!workspace.agents.groupStateSupported || !consent.canDispatch() ||
            !consent.sharingChoice.allowed || !consent.matches(workspace,group,mobileSharing.choice.value)) return false
        if (!workspace.durableGroupTurnState || !group.supported || !group.durableGroupTurnState || input.groupId != group.id || input.threadId != group.threadId ||
            input.responderId !in group.memberIds || !AccountAgentRules.text(input.text) ||
            retainedAccountGroupChat(workspace,group)?.sendCandidate != input) return false
        return accountWorkspaceRequest(workspace, mutation = true) { client, confirm ->
            if (!mobileSharing.permits(client.connection) ||
                !consent.matches(workspace,group,mobileSharing.choice.value)) return@accountWorkspaceRequest null
            val latest = client.accountGroupPage(group.id, confirm = confirm)
            if (!latest.matches(group)) return@accountWorkspaceRequest null
            val current = latest.resolvingReceipt(retainedAccountGroupChat(workspace, group)?.attempt) { id ->
                client.accountGroupPage(group.id, around = id, confirm = confirm)
            }
            if (input.responderId !in current.group.memberIds ||
                !permitsAccountWorkspace(workspace) || !mobileSharing.permits(client.connection) ||
                !consent.matches(workspace,group,mobileSharing.choice.value)) return@accountWorkspaceRequest null
            if (input.admitted(current)) return@accountWorkspaceRequest accountIntents.markDispatch(workspace,group,input)
            if (current.group.busy || !workspace.matches(client.mobileHistoryScope(confirm)) ||
                !permitsAccountWorkspace(workspace) || !mobileSharing.permits(client.connection) ||
                !consent.matches(workspace,group,mobileSharing.choice.value)) return@accountWorkspaceRequest null
            try {
                client.sendAccountGroup(input,grant) {
                    confirm()
                    check(mobileSharing.permits(client.connection) &&
                        consent.matches(workspace,group,mobileSharing.choice.value) && consent.claimDecision() &&
                        accountIntents.markDispatch(workspace,group,input))
                }
            } catch (error: CompanionClient.UnadmittedSend) {
                if (permitsAccountWorkspace(workspace) && error.matches(input.sendId, input.threadId))
                    accountIntents.rejectSend(workspace,group,input)
                throw error
            }
        } == true
    }

    suspend fun interruptAccountGroup(workspace: AccountAgentWorkspace, group: AccountGroup, input: AccountGroupSend): Boolean =
        accountWorkspaceRequest(workspace, mutation = true) { client, confirm ->
            if (!workspace.durableGroupTurnState || retainedAccountGroupChat(workspace,group)?.attempt != input) return@accountWorkspaceRequest null
            val current = client.accountGroupPage(group.id, confirm = confirm)
            if (!current.matches(group) || !input.canStop(current) || !permitsAccountWorkspace(workspace) ||
                !workspace.matches(client.mobileHistoryScope(confirm)) || !permitsAccountWorkspace(workspace)) return@accountWorkspaceRequest null
            client.interruptAccountGroup(input) {
                confirm()
                check(retainedAccountGroupChat(workspace,group)?.attempt == input)
            }
        } == true

    suspend fun zaloConnection(epoch: Long, action: ZaloRequest): ZaloConnection? {
        val origin = mobileClient(_connection.value?.id ?: return null) ?: return null
        return requestCurrent(origin, quietly = true) {
            it.zaloConnection(action) { checkReportClient(origin, epoch) }
        }
    }

    suspend fun workspaceReview(
        connectionId: String,
        change: WorkspaceReview? = null,
        onDenied: () -> Unit = {},
    ): WorkspaceReview? {
        val origin = client?.takeIf { it.connection.id == connectionId } ?: return null
        return requestCurrent<WorkspaceReview?>(origin, quietly = true, apply = { if (it == null) onDenied() }) {
            try {
                it.workspaceReview(change)
            } catch (error: APIError.Status) {
                if (error.code != 403) throw error
                null
            }
        }
    }

    suspend fun engineQuota(connectionId: String, refresh: Boolean): EngineQuota? {
        val origin = client?.takeIf { it.connection.id == connectionId } ?: return null
        val current = origin.connection
        if (current.isMobileAccount) return usageRead(origin) { it.engineQuota(true, refresh) }
        if (current.pairedWithServer && current.serverScopes?.contains("admin") != true) return null
        return requestCurrent(origin, quietly = true) { it.engineQuota(false, refresh) }
    }

    suspend fun dailyTokens(connectionId: String, day: String): DailyTokens? {
        val origin = client?.takeIf { it.connection.id == connectionId && !it.connection.isMobileAccount } ?: return null
        return requestCurrent(origin, quietly = true) { it.dailyTokens(day) }
    }

    suspend fun mobileToday(connectionId: String, since: Long): TodaySnapshot? {
        val origin = mobileClient(connectionId) ?: return null
        // A fallback snapshot cannot authorize company access.
        val epoch = clientEpoch.value
        val generation = streamGeneration
        val (stream, boundary) = synchronized(companyReadLock) { activeStreamAttempt to attemptBoundary }
        val attempt = companyReadScope.value
        fun current(writing: Boolean = false) = synchronized(companyReadLock) {
            (!writing || (stream != null && _companyReadScope.value == attempt)) &&
                mobileClient(connectionId) === origin && _clientEpoch.value == epoch &&
                streamGeneration == generation && attemptBoundary === boundary && _status.value != Status.Unauthorized &&
                if (stream == null) activeStreamAttempt == null && _status.value == Status.Live && streamJob?.isActive == true
                else stream.origin === origin && attemptIsCurrentLocked(stream)
        }
        suspend fun confirm(writing: Boolean = false) {
            currentCoroutineContext().ensureActive()
            gate.withLock {
                if (!current(writing)) {
                    throw CancellationException("The account session changed")
                }
            }
        }
        suspend fun <T> scoped(writing: Boolean = false, request: suspend () -> T): T? {
            return try {
                currentCoroutineContext().ensureActive()
                if (!gate.withLock { current(writing) }) return null
                val value = request()
                currentCoroutineContext().ensureActive()
                gate.withLock { value.takeIf { current(writing) } }
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                currentCoroutineContext().ensureActive()
                if ((error as? APIError)?.isUnauthorized == true) gate.withLock {
                    synchronized(companyReadLock) {
                        if (current(writing) && _companyReadScope.value == attempt) markUnauthorized(stream)
                    }
                }
                null
            }
        }
        return scoped {
            val report = origin.mobileToday(since) { confirm() }
            if (!current()) return@scoped null
            val list = origin.mobileReminders { confirm() }
            val company = advertisedCompanyAccount(report.opcAccount, list.account)
                ?.takeIf { attempt != null && companyScopeCurrent(origin, connectionId, epoch, attempt) }
                ?.let { account ->
                    val currentAttempt = requireNotNull(attempt)
                    val key = UUID.nameUUIDFromBytes((currentAttempt + "\u0000" + account).toByteArray(Charsets.UTF_8)).toString()
                    CompanySummary(key, currentAttempt) { readMobileCompanyIndex(origin, connectionId, epoch, currentAttempt, account) }
                }
            TodaySnapshot(report, list, company) { id, title, time, timeZone, updating ->
                scoped(writing = true) {
                    origin.editMobileReminder(list, id, title, time, timeZone, updating, beforeDispatch = { confirm(writing = true) })
                }
            }
        }
    }

    // Visibility alone grants no access.
    private fun companyScopeCurrent(origin: CompanionClient, connectionId: String, epoch: Long, attempt: String): Boolean =
        synchronized(companyReadLock) {
            client === origin && origin.hasAccountExportSession && mobileClient(connectionId) === origin &&
                clientEpoch.value == epoch && companyAttempt == attempt && _companyReadScope.value == attempt &&
                _status.value == Status.Live && _connection.value?.isMobileAccount == true
        }

    // Never accept a late response or stale Unauthorized from a different account, client, generation or live session.
    private suspend fun readMobileCompanyIndex(origin: CompanionClient, connectionId: String, epoch: Long, attempt: String, account: String): CompanyIndex? {
        fun current() = companyScopeCurrent(origin, connectionId, epoch, attempt)
        return try {
            currentCoroutineContext().ensureActive()
            if (!gate.withLock { current() }) return null
            // A detached account cannot authorize a list request after gateway verification.
            val owner = origin.mobileHistoryScope { require(gate.withLock { current() }) }
            if (owner.account != account) return null
            val value = origin.mobileCompanyIndex(owner) { gate.withLock { current() } }
            currentCoroutineContext().ensureActive()
            gate.withLock { value.takeIf { current() } }
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            currentCoroutineContext().ensureActive()
            gate.withLock {
                synchronized(companyReadLock) {
                    if (current() && (error as? APIError)?.isUnauthorized == true) {
                        markUnauthorized(activeStreamAttempt)
                    }
                    Unit
                }
            }
            null
        }
    }

    suspend fun companyWorkspace(
        connectionId: String, attempt: String, expectedScope: String? = null, presented: () -> Boolean,
    ): CompanyWorkspace {
        val origin = checkNotNull(mobileClient(connectionId))
        require(origin.hasCompanySession)
        val epoch = clientEpoch.value
        fun sessionIsCurrent() = !state.value.planOnly && companyScopeCurrent(origin, connectionId, epoch, attempt)
        fun current() = presented() && sessionIsCurrent()
        suspend fun confirmSession() {
            currentCoroutineContext().ensureActive()
            if (!sessionIsCurrent()) throw CancellationException("Company session changed")
        }
        suspend fun confirm() {
            confirmSession()
            if (!presented()) throw CancellationException("Company view closed")
        }
        suspend fun <T> guarded(request: suspend () -> T): T {
            confirm()
            try {
                val result = request()
                confirm()
                return result
            } catch (error: APIError) {
                confirm()
                if (error.isUnauthorized) gate.withLock {
                    synchronized(companyReadLock) {
                        if (current()) markUnauthorized(activeStreamAttempt)
                    }
                }
                throw error
            }
        }
        // The authenticated history scope supplies identity only. The OPC service authorizes every action.
        val owner = guarded { origin.mobileHistoryScope(::confirm) }
        require(validCompanyAccount(owner.account) && owner.historyGeneration in 0..9_007_199_254_740_991L)
        suspend fun checkOwner() {
            val active = origin.mobileHistoryScope(::confirm)
            confirm()
            if (active.account != owner.account || active.historyGeneration != owner.historyGeneration)
                throw CompanyWorkspace.ScopeChanged()
        }
        val key = UUID.nameUUIDFromBytes(listOf(connectionId, epoch.toString(), owner.account, owner.historyGeneration.toString())
            .joinToString("\u0000").toByteArray(Charsets.UTF_8)).toString()
        if (expectedScope != null && expectedScope != key) throw CompanyWorkspace.ScopeChanged()
        val index = guarded { origin.mobileCompanyIndex(owner) { current() }.also { checkOwner() } }
        var record: CompanyRecord? = null
        var registration: CompanyRegistration? = null
        var memory: CompanyMemory? = null
        val operations = Mutex()
        suspend fun <T> operate(commit: (T) -> Unit, block: suspend () -> T): T {
            check(operations.tryLock())
            try {
                return guarded {
                    checkOwner()
                    block().also { checkOwner() }
                }.also(commit)
            } finally {
                operations.unlock()
            }
        }
        return CompanyWorkspace(key, index, perform = { operation ->
            operate({ record = it }) {
                val prior = record
                record = null
                registration = null
                memory = null
                origin.companyOperation(owner, index, prior, operation, ::confirm)
            }
        }, registration = { id, change, beforeSave ->
            operate({ registration = it }) {
                val selected = requireNotNull(record)
                require(index.canManageProfiles && selected.id == id && selected.registrationAvailable)
                if (change != null) {
                    val prior = requireNotNull(registration)
                    require(change.id == id && prior.id == id && change.revision == prior.revision)
                    require(change.registration?.normalized != prior.registration)
                }
                registration = null
                origin.companyRegistration(owner, selected, change, beforeSave, ::confirm)
            }
        }, memory = { id, request ->
            operate({ if (it is CompanyMemory) memory = it }) {
                val selected = requireNotNull(record)
                require(index.canManageProfiles && selected.id == id && selected.registrationAvailable)
                val page = memory
                if (request !is MemoryRequest.Download) memory = null
                // Only a scoped discard may finish after the editor closes.
                origin.companyMemory(owner, selected, page, request, confirmDiscard = ::confirmSession, confirm = ::confirm)
            }
        })
    }

    fun mobileDraftGuard(connectionId: String): (() -> Boolean)? {
        val origin = mobileClient(connectionId) ?: return null
        return { _connection.value?.id == connectionId && origin === mobileClient(connectionId) }
    }

    suspend fun accountAppearance(connectionId: String, epoch: Long,
                                  snapshot: CompanionClient.AccountAppearance? = null,
                                  field: String = "", value: String = ""): CompanionClient.AccountAppearance {
        val origin = checkNotNull(mobileClient(connectionId))
        fun checkCurrent() {
            check(origin === mobileClient(connectionId) && _clientEpoch.value == epoch && _status.value == Status.Live)
        }
        checkCurrent()
        val result = try {
            origin.accountAppearance(snapshot, field, value)
        } catch (error: APIError) {
            currentCoroutineContext().ensureActive()
            if (error.isUnauthorized) gate.withLock {
                if (origin === mobileClient(connectionId) && _clientEpoch.value == epoch)
                    markUnauthorized(activeStreamAttempt)
            }
            throw error
        }
        checkCurrent()
        check(snapshot == null || snapshot.owner == result.owner)
        return result
    }

    private fun mobileClient(connectionId: String): CompanionClient? = client?.takeIf {
        it.connection.id == connectionId && it.connection.serverEnvironmentId?.startsWith("startupbot-mobile:") == true
    }

    suspend fun prepareMobileHistoryErasure(language: String): (suspend () -> Unit)? {
        if (_connection.value?.serverEnvironmentId?.startsWith("startupbot-mobile:") != true) return null
        val origin = client ?: return null
        val snapshot = requestCurrent(origin) { it.mobileHistoryScope() } ?: return null
        return {
            requestCurrent(origin) { it.eraseMobileHistory(snapshot, language) }?.let {
                if (client === origin) accountIntents.clear()
                refresh(origin)
            }
        }
    }

    suspend fun refresh() = refresh(null)

    private suspend fun refresh(origin: CompanionClient?) {
        awaitRestored()
        gate.withLock {
            if (origin != null && client !== origin) return
            if (client == null && _restoreState.value is RestoreState.Pending) {
                restoreLocked()
            }
            if (client == null) return@withLock
            streamJob?.cancel()
            streamJob = null
            reconnectDelaySeconds = 0
            streamGeneration += 1
            val generation = streamGeneration
            val companyRuntime = newCompanyRuntime()
            _status.value = Status.Connecting
            val job = scope.launch {
                try {
                    runStream(generation, companyRuntime, forceSnapshot = true)
                } finally {
                    gate.withLock {
                        if (streamGeneration == generation) {
                            streamJob = null
                        }
                    }
                }
            }
            streamJob = job
        }
        withTimeoutOrNull(10_000) {
            while (_status.value is Status.Connecting && currentCoroutineContext().isActive) {
                delay(120)
            }
        }
    }

    fun watchScreen(ofBotId: String) {
        scope.launch {
            gate.withLock {
                screenWatchers += 1
                if (screenWatchers == 1) restartStreamLocked()
            }
        }
    }

    fun stopWatchingScreen(ofBotId: String) {
        scope.launch {
            gate.withLock {
                screenWatchers = maxOf(0, screenWatchers - 1)
                if (screenWatchers == 0) {
                    _state.update { it.clearScreen(ofBotId) }
                    restartStreamLocked()
                }
            }
        }
    }

    private fun restartStream() {
        scope.launch {
            gate.withLock { restartStreamLocked() }
        }
    }

    private fun restartStreamLocked() {
        if (streamJob == null) return
        streamJob?.cancel()
        streamJob = null
        if (client == null) return
        reconnectDelaySeconds = 0
        streamGeneration += 1
        val generation = streamGeneration
        val companyRuntime = newCompanyRuntime()
        val job = scope.launch {
            try {
                runStream(generation, companyRuntime)
            } finally {
                gate.withLock {
                    if (streamGeneration == generation) {
                        streamJob = null
                    }
                }
            }
        }
        streamJob = job
    }

    fun disconnect() {
        newCompanyRuntime()
        streamJob?.cancel()
        streamJob = null
        _status.compareAndSet(Status.Live, Status.Offline("Disconnected."))
        endpointRefreshJob?.cancel()
        endpointRefreshJob = null
    }

    private val accountSends = MutableStateFlow(0L)

    // A proxy can accept the event stream but hold its greeting. Snapshot reads
    // share the same authenticated client and are scoped to this stream attempt.
    private suspend fun collectUpdates(
        activeClient: CompanionClient,
        since: String?,
        available: suspend () -> Unit,
        consume: suspend (StreamFrame) -> Unit,
    ) = coroutineScope {
        val recovery = if (activeClient.connection.isMobileAccount) launch {
            var interval = 2_000L
            var seen = accountSends.value
            while (isActive) {
                val sent = withTimeoutOrNull(interval) { accountSends.first { it != seen } }
                if (sent != null) seen = sent
                hydrate(null, activeClient)
                currentCoroutineContext().ensureActive()
                if (client !== activeClient) return@launch
                available()
                interval = if (sent != null) 4_000L else minOf(interval * 2, 20_000L)
            }
        } else null
        try {
            eventsFn(activeClient, since, screenWatchers > 0).collect { frame ->
                if (frame.frame is Frame.Hello) recovery?.cancelAndJoin()
                consume(frame)
            }
        } finally {
            recovery?.cancel()
        }
    }

    private suspend fun runStream(generation: Int, companyRuntime: String, forceSnapshot: Boolean = false) = coroutineScope {
        var confirmation: Job? = null
        var fresh = forceSnapshot
        var firstAttempt = true
        while (isActive) {
            val attempt = gate.withLock {
                currentCoroutineContext().ensureActive()
                synchronized(pairedReadLock) {
                    val origin = client
                    if (origin == null || generation != streamGeneration || streamJob?.isActive != true) null
                    else {
                        invalidatePairedReadLocked(endAttempt = true)
                        // An unconfined StateFlow observer can synchronously disconnect during invalidation.
                        if (client !== origin || generation != streamGeneration || streamJob?.isActive != true) null
                        else StreamAttempt(origin, generation, _clientEpoch.value).also {
                            activeStreamAttempt = it
                            if (firstAttempt || !origin.connection.isMobileAccount) _status.value = Status.Connecting
                        }
                    }
                }
            } ?: return@coroutineScope
            currentCoroutineContext().ensureActive()
            val activeClient = attempt.origin
            val account = activeClient.connection.isMobileAccount
            val accountAttempt = if (account) beginCompanyAttempt(companyRuntime, activeClient) else null
            firstAttempt = false
            suspend fun available(fromHello: Boolean) {
                confirmation?.cancelAndJoin()
                confirmation = null
                currentCoroutineContext().ensureActive()
                gate.withLock {
                    currentCoroutineContext().ensureActive()
                    synchronized(pairedReadLock) {
                        fun requireCurrent() {
                            if (!attemptIsCurrentLocked(attempt) || _connection.value?.id != activeClient.connection.id) {
                                throw CancellationException("The originating stream changed")
                            }
                        }
                        requireCurrent()
                        if (fromHello && !account) {
                            invalidatePairedReadLocked()
                            requireCurrent()
                            val next = _pairedReadStreamEpoch.value + 1
                            _pairedReadStreamEpoch.value = next
                            requireCurrent()
                            val proof = PairedReadProof(attempt, next)
                            pairedReadProof = proof
                            _routineRunStreamEpoch.value = UUID.randomUUID().toString()
                            requireCurrent()
                            if (pairedReadProof !== proof) throw CancellationException("The paired read scope was revoked")
                            _pairedReadStreamLive.value = true
                            requireCurrent()
                            if (pairedReadProof !== proof) throw CancellationException("The paired read scope was revoked")
                        } else {
                            // Account snapshot recovery is not proof of a current paired event-stream hello.
                            if (!account) throw CancellationException("Paired stream hello required")
                            invalidatePairedReadLocked()
                            requireCurrent()
                        }
                        if (fromHello) {
                            attempt.workspaceGreeted = true
                            _workspaceLiveEpoch.value++
                            requireCurrent()
                        }
                        attempt.chatReady = true
                        _status.value = Status.Live
                    }
                }
            }
            var receivedHello = false
            var newestSequence: Int? = null
            val replyWatch = if (account) MobileReplyWatch() else null
            var liveSince: kotlin.time.TimeMark? = null
            val failure = try {
                activeClient.connection.serverEnvironmentId?.let { expected ->
                    // Fail closed before sending the bearer if the address serves a new workspace.
                    if (activeClient.environment().environmentId != expected) {
                        confirmation?.cancel()
                        markUnauthorized(attempt)
                        return@coroutineScope
                    }
                }
                val since = if (fresh) null else _state.value.cursor
                collectUpdates(activeClient, since, { available(fromHello = false) }) { frame ->
                    currentCoroutineContext().ensureActive()
                    synchronized(pairedReadLock) {
                        if (!attemptIsCurrentLocked(attempt)) throw CancellationException("The stream was revoked or changed")
                    }
                    if (!account) reconnectDelaySeconds = 0

                    when (val payload = frame.frame) {
                        is Frame.Hello -> {
                            val prior = _state.value.takeIf { receivedHello && replyWatch != null }
                            receivedHello = true
                            newestSequence = payload.cursor.takeIf { it.indexOf(':') > 0 }
                                ?.substringAfter(':')?.toIntOrNull()?.takeIf { it >= 0 }
                            if (!payload.resumed) {
                                hydrate(payload.cursor, activeClient)
                            } else if (since != null) {
                                refreshSteeringCapabilities(activeClient)
                            }
                            fresh = false
                            if (liveSince == null) liveSince = kotlin.time.TimeSource.Monotonic.markNow()
                            available(fromHello = true)
                            if (prior != null && replyWatch != null) {
                                replyWatch.changed(prior, _state.value)?.let { at ->
                                    _mobileReplies.tryEmit(MobileReplySignal(at, attempt.clientEpoch, _workspaceLiveEpoch.value))
                                }
                            }
                            // Offline snapshots confer no company access.
                            currentCoroutineContext().ensureActive()
                            if (account && activeClient.hasAccountExportSession) markCompanyGreeted(companyRuntime, accountAttempt, activeClient)
                            promoteWorkingRoute()
                            refreshConnectionMetadata(activeClient)
                        }
                        else -> {
                            _state.update { it.apply(frame) }
                            val previous = newestSequence
                            val live = previous != null && frame.seq != null && frame.seq > previous
                            if (live) newestSequence = frame.seq
                            if (payload is Frame.Notify) {
                                notificationSink.deliver(payload.notification, frame.seq, activeClient.connection.id,
                                    activeClient.connection.name, live = live)
                            }
                            notificationSink.setBadge(_state.value.unreadCount)
                            _state.update { it.advance(frame.seq) }
                        }
                    }
                }
                if (!receivedHello) throw MissingStreamHelloException()
                null
            } catch (error: Throwable) {
                if (!currentCoroutineContext().isActive || error is kotlinx.coroutines.CancellationException) {
                    return@coroutineScope
                }
                val apiError = error as? APIError
                if (apiError?.isUnauthorized == true) {
                    confirmation?.cancel()
                    markUnauthorized(attempt)
                    return@coroutineScope
                }
                error
            } finally {
                // A cancelled/older attempt cannot erase the proof of a replacement stream.
                synchronized(pairedReadLock) {
                    if (activeStreamAttempt === attempt) invalidatePairedReadLocked(endAttempt = true)
                }
                endCompanyAttempt(companyRuntime, accountAttempt)
            }

            currentCoroutineContext().ensureActive()
            // A revoked transport cannot authenticate itself again.
            if (synchronized(pairedReadLock) { attempt.revoked }) return@coroutineScope
            if (account && _status.value == Status.Live) {
                if (confirmation == null) confirmation = launch {
                    delay(4_000)
                    gate.withLock {
                        currentCoroutineContext().ensureActive()
                        if (client === activeClient && streamGeneration == generation) {
                            _status.compareAndSet(Status.Live, Status.Offline("Lost the connection."))
                        }
                    }
                }
            } else if (!account || _status.value !is Status.Offline) {
                val message = failure?.let { failureMessage(it) } ?: "Lost the connection."
                currentCoroutineContext().ensureActive()
                synchronized(pairedReadLock) {
                    if (streamGeneration == generation && streamJob?.isActive == true) _status.value = Status.Offline(message)
                }
            }
            if (account && (liveSince?.elapsedNow()?.inWholeSeconds ?: 0) >= 15) {
                reconnectDelaySeconds = 0
                continue
            }
            reconnectDelaySeconds = if (reconnectDelaySeconds == 0L) 1L else minOf(reconnectDelaySeconds * 2, 15L)
            delay(reconnectDelaySeconds * 1_000)
        }
    }

    private suspend fun hydrate(cursor: String?, activeClient: CompanionClient) {
        val fleet = hydrateFn(activeClient, 50)
        val preview = gate.withLock {
            currentCoroutineContext().ensureActive()
            if (client !== activeClient) throw CancellationException("The originating computer changed")
            if (_state.value.cursor == null && activeClient.connection.serverEnvironmentId?.startsWith("startupbot-mobile:") != true) {
                fleet.loadingWork().also { _loadingWork.value = it }
            } else null
        }
        try {
            installFleet(fleet, cursor, activeClient)
        } finally {
            if (preview != null) _loadingWork.compareAndSet(preview, emptyList())
        }
    }

    private suspend fun installFleet(fleet: Fleet, cursor: String?, activeClient: CompanionClient) {
        val waiting = mutableMapOf<String, ThreadPage>()
        val owners = fleet.bots.map { it.threadId to it.tasks.orEmpty() } + fleet.groups.map { it.threadId to it.tasks.orEmpty() }
        for ((selected, tasks) in owners) for (task in tasks) {
            if (task.threadId != selected && task.activity == "waiting-on-you" && task.threadId !in waiting) {
                currentCoroutineContext().ensureActive()
                waiting[task.threadId] = activeClient.messages(task.threadId, limit = 50)
            }
        }
        currentCoroutineContext().ensureActive()
        gate.withLock {
            currentCoroutineContext().ensureActive()
            if (client !== activeClient) throw CancellationException("The originating computer changed")
            val mobile = activeClient.connection.serverEnvironmentId?.startsWith("startupbot-mobile:") == true
            _state.update { current ->
                if (cursor == null && current.planOnly == fleet.planOnly && current.bots == fleet.bots &&
                    current.rooms == fleet.groups && current.sectionOrder == fleet.sections && current.streaming.isEmpty()) return@update current
                val snapshot = current.hydrate(fleet, waiting)
                val next = if (mobile) snapshot.retainAccountPages(current) else snapshot
                if (cursor != null) next.resetCursor(cursor, replayMobileText = mobile)
                else next.copy(streaming = emptyMap())
            }
            notificationSink.setBadge(_state.value.unreadCount)
        }
        if (cursor == null && _status.value == Status.Live) return
        refreshSteeringCapabilities(activeClient)
    }

    private fun refreshSteeringCapabilities(activeClient: CompanionClient) {
        val read = Any()
        val (source, owner) = synchronized(pairedReadLock) {
            val attempt = activeStreamAttempt ?: return
            if (attempt.origin !== activeClient || !attemptIsCurrentLocked(attempt)) return
            attempt.latestSteeringRead = read
            attempt to (streamJob ?: return)
        }
        fun currentReadLocked() = attemptIsCurrentLocked(source) && source.latestSteeringRead === read
        scope.launch(owner) {
            if (!synchronized(pairedReadLock) { currentReadLocked() }) return@launch
            val snapshot = try {
                instancesFn(activeClient)
            } catch (error: CancellationException) {
                throw error
            } catch (_: Exception) {
                emptyList()
            }
            val ids = snapshot.filter { it.capabilities?.queueing == true }.map { it.instanceId }.toSet()
            val recipients = snapshot.confirmedRecipients()
            currentCoroutineContext().ensureActive()
            synchronized(pairedReadLock) {
                if (currentReadLocked()) {
                    _steeringInstanceIds.value = ids
                    _providerRecipients.value = recipients
                }
            }
        }
    }

    private suspend fun failureMessage(error: Throwable): String {
        val moved = gate.withLock { advanceRouteLocked(error) }
            ?: return error.message?.takeIf { it.isNotBlank() } ?: "Could not reach the computer."
        ConnectionAdvice.gatewayStatus(error)?.let { status ->
            return ConnectionAdvice.message(status, moved.failedAddress, moved.next)
        }
        val failure = ConnectionAdvice.classify(error)
        return if (failure == ConnectionFailure.OTHER) {
            error.message?.takeIf { it.isNotBlank() }
                ?: ConnectionAdvice.message(failure, moved.failedAddress, moved.failedPort, moved.next)
        } else {
            ConnectionAdvice.message(failure, moved.failedAddress, moved.failedPort, moved.next)
        }
    }

    private fun advanceRouteLocked(error: Throwable): RouteMove? {
        val connection = _connection.value ?: return null
        val failed = rotation.currentEndpoint
            ?: connection.activeEndpoint
            ?: CompanionEndpoint.direct(connection.host, connection.port, priority = 10_000)
        var next: String? = null
        val candidate = rotation.advanceEndpoint(error)
        val activeToken = token
        if (candidate != null && activeToken != null) {
            client = clientFactory(connection.dialing(candidate), activeToken)
            next = candidate.displayAddress
        }
        return RouteMove(
            failedAddress = failed?.displayAddress ?: connection.host,
            failedPort = failed?.port ?: connection.port,
            next = next,
        )
    }

    private data class RouteMove(
        val failedAddress: String,
        val failedPort: Int,
        val next: String?,
    )

    private suspend fun promoteWorkingRoute() = gate.withLock {
        val winner = rotation.currentEndpoint ?: return@withLock
        val updated = _connection.value ?: return@withLock
        if (updated.activeEndpoint?.url == winner.url) return@withLock
        val promoted = updated.promoting(winner)
        persistActiveConnectionLocked(promoted)
    }

    /**
     * Learn routes the computer enabled after this phone paired. The snapshot is authenticated
     * with the device token already in hand and carries no account or pairing credential, so an
     * already-paired phone can discover hosted HTTPS without another QR code.
     *
     * Failure is deliberately non-fatal: an older sidecar answers 404 and a transient refresh
     * error must not tear down a healthy event stream.
     *
     * The live route is not swapped underneath the stream either, and that is worth being exact
     * about: the replacement order takes effect **on the next launch and on the next route
     * change** — not on every reconnect. [runStream] re-reads `client` each lap but nothing here
     * rebuilds it, so a stream that simply ends and reopens comes back on the same authority it
     * was already using. That is deliberate. The live route is at the head of the walk precisely
     * because the advertised head just failed; re-preferring it after every clean reconnect would
     * pay that failure's timeout again and again, and would move a working session onto another
     * authority for no reason. A route change — a real failure that advances the walk — reads the
     * refreshed list, and a launch reads the persisted order, which is where the new policy lands.
     *
     * And it is the computer's order that lands there. This request is how the desktop restates
     * its transport policy, so nothing local may quietly outrank it; if it could, the refresh
     * would be decorative.
     */
    private fun refreshConnectionMetadata(source: CompanionClient) {
        if (source.connection.pairedWithServer) return
        val connectionId = _connection.value?.id ?: return
        val workingEndpoint = rotation.currentEndpoint ?: source.connection.activeEndpoint
        endpointRefreshJob?.cancel()
        endpointRefreshJob = scope.launch {
            try {
                val metadata = metadataFn(source)
                gate.withLock {
                    val current = _connection.value ?: return@withLock
                    if (current.id != connectionId) return@withLock
                    if (client?.connection?.baseUrl != source.connection.baseUrl) return@withLock
                    val updated = current.reconciling(metadata)
                    persistActiveConnectionLocked(updated)
                    rotation = CandidateRotation(liveRoutes(updated, workingEndpoint))
                }
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                return@launch
            }
        }
    }

    private fun liveRoutes(
        connection: Connection,
        winner: CompanionEndpoint?,
    ): List<CompanionEndpoint> {
        val routes = connection.orderedEndpoints
        return if (winner == null) routes else listOf(winner) + routes.filterNot { it.url == winner.url }
    }

    private fun addressChange(text: String): Pair<Connection, CompanionEndpoint>? {
        val current = _connection.value ?: return null
        val parsed = Connection.parse(text) ?: return null
        val endpoint = parsed.activeEndpoint
            ?: CompanionEndpoint.direct(parsed.host, parsed.port, priority = 0)
            ?: return null
        if (current.isMobileAccount && (current.baseUrl == null || current.baseUrl != endpoint.baseUrl)) return null
        return current to endpoint
    }

    private suspend fun applyAddressChange(change: Pair<Connection, CompanionEndpoint>): Boolean = gate.withLock {
        val (current, endpoint) = change
        if (_connection.value !== current) return@withLock false
        val updated = if (current.isMobileAccount) current else current.resettingRoutePolicy(endpoint)
        synchronized(pairedReadLock) { invalidatePairedReadLocked(endAttempt = true) }
        persistActiveConnectionLocked(updated)
        rotation = CandidateRotation(liveRoutes(updated, if (current.isMobileAccount) current.activeEndpoint else endpoint))
        token?.let { client = clientFactory(updated, it) }
        restartStreamLocked()
        true
    }

    fun updateAddress(text: String): Boolean {
        val change = addressChange(text) ?: return false
        scope.launch { applyAddressChange(change) }
        return true
    }

    suspend fun updateAddressAndAwait(text: String): Boolean {
        return applyAddressChange(addressChange(text) ?: return false)
    }

    suspend fun send(text: String, to: Chat): Boolean = send(text, emptyList(), to)

    private fun record(receipt: SendReceipt, text: String, fallbackThreadId: String, botQueueRevision: Long?) {
        val queued = receipt as? SendReceipt.Queued ?: return
        val threadId = queued.threadId.ifEmpty { fallbackThreadId }
        _state.update { it.rememberQueued(QueuedSend(queued.queueId, text), threadId, botQueueRevision) }
    }

    suspend fun cancelQueued(send: QueuedSend, chat: Chat): Boolean {
        val activeClient = client ?: return false
        val destination = when (chat) {
            is Chat.BotChat -> MessageDestination.Bot(chat.bot.id, chat.threadId)
            is Chat.RoomChat -> MessageDestination.Room(chat.room.id, chat.threadId)
        }
        try {
            val cancelled = activeClient.cancelQueued(send.queueId, destination)
            if (client !== activeClient) return false
            _state.update { it.forgetQueued(send.queueId, chat.threadId) }
            return cancelled
        } catch (error: CancellationException) {
            throw error
        } catch (error: APIError) {
            if (client !== activeClient) return false
            if (error.isUnauthorized) markUnauthorized()
            _actionError.value = error.message
            return false
        }
    }

    suspend fun updateClaude(instanceId: String): ClaudeUpdateResult {
        val activeClient = client ?: return ClaudeUpdateResult.Failed("This computer is offline.")
        return try {
            ClaudeUpdateResult.Updated(activeClient.updateClaude(instanceId))
        } catch (error: CancellationException) {
            throw error
        } catch (error: APIError) {
            if (error.isUnauthorized) markUnauthorized()
            ClaudeUpdateResult.Failed(error.message ?: "Claude Code could not be updated.")
        }
    }

    private data class AttachmentDraftKey(
        val connectionId: String,
        val destination: MessageDestination,
        val text: String,
        val attachmentIds: List<String>,
    )

    class HomeDispatch internal constructor(internal val current: () -> Boolean)

    fun captureHomeDispatch(presented: () -> Boolean): HomeDispatch? {
        val attempt = synchronized(pairedReadLock) { activeStreamAttempt } ?: return null
        val greeting = _workspaceLiveEpoch.value
        val choice = mobileSharing.choice.value
        fun current(): Boolean = presented() && synchronized(pairedReadLock) {
            attempt.chatReady && attemptIsCurrentLocked(attempt) &&
                _status.value == Status.Live && _restoreState.value == RestoreState.Ready &&
                attempt.origin.connection.id == _connection.value?.id &&
                greeting == _workspaceLiveEpoch.value && mobileSharing.choice.value === choice &&
                mobileSharing.permits(attempt.origin.connection)
        }
        return if (current()) HomeDispatch(::current) else null
    }

    suspend fun send(
        text: String, attachments: List<PendingMessageAttachment>, to: Chat,
        originConnectionId: String? = _connection.value?.id, home: HomeDispatch? = null,
        composerApproval: MobileChatSharing.Choice? = null,
    ): Boolean {
        if (to.shopReadOnly) return false
        val activeClient = client ?: run {
            _actionError.value = "This computer is offline."
            return false
        }
        val connectionId = _connection.value?.id
        if (originConnectionId == null || connectionId != originConnectionId || activeClient.connection.id != originConnectionId) return false
        if (activeClient.connection.isMobileAccount && attachments.isNotEmpty()) return false
        if (activeClient.connection.isMobileAccount && (to as? Chat.BotChat)?.bot?.chiefOfStaff == true &&
            AgentBatchCommand.attempted(text)) return false
        fun approved() = composerApproval == null || mobileSharing.permitsStep(connectionId, composerApproval)
        if (!approved() || !mobileSharing.permits(activeClient.connection) || home?.current?.invoke() == false) return false
        val confirm: (suspend () -> Unit)? = if (home == null && composerApproval == null) null else {
            {
                currentCoroutineContext().ensureActive()
                if (client !== activeClient || home?.current?.invoke() == false || !approved()) {
                    throw CancellationException("The Home destination or sharing authority changed")
                }
            }
        }
        var reservation: Pair<AttachmentDraftKey, PendingChatSends.Send>? = null
        var dispatched = false
        _actionError.value = null
        return try {
            AttachmentPolicy.validate(attachments)
            val mobileMessage = if (activeClient.connection.isMobileAccount) {
                AccountAgentRules.trimText(text)
            } else null
            if ((mobileMessage ?: text).isBlank() && attachments.isEmpty()) {
                _actionError.value = "Write a message or attach a file first."
                return false
            }
            if (mobileMessage != null && !AccountAgentRules.text(mobileMessage)) {
                _actionError.value = MOBILE_MESSAGE_TOO_LONG
                return false
            }
            val destination = when (to) {
                is Chat.BotChat -> MessageDestination.Bot(to.bot.id, to.bot.threadId)
                is Chat.RoomChat -> MessageDestination.Room(to.room.id, to.room.threadId)
            }
            val key = AttachmentDraftKey(originConnectionId, destination, text, attachments.map { it.id })
            val selected = (to as? Chat.BotChat)?.bot?.tasks?.singleOrNull { it.threadId == to.threadId }?.modelSelection
            val result = gate.withLock {
                if (client !== activeClient || _connection.value?.id != originConnectionId) return false
                if (!approved() || !mobileSharing.permits(activeClient.connection) || home?.current?.invoke() == false) return false
                pendingChatSends.reserve(key, selected)
            }
            val pending = when (result) {
                PendingChatSends.Full -> {
                    _actionError.value = UNCONFIRMED_SEND_LIMIT
                    return false
                }
                PendingChatSends.ModelChanged -> {
                    _actionError.value = UNCONFIRMED_SEND_MODEL_CHANGED
                    return false
                }
                is PendingChatSends.Send -> result
            }
            reservation = key to pending
            if (attachments.any { it.kind == PendingMessageAttachment.Kind.IMAGE }) {
                val capable = try {
                    activeClient.imageCapableInstanceIds()
                } catch (error: APIError.Status) {
                    if (error.code != 404) throw error
                    _actionError.value = "Update StartupBot on this computer before sending images."
                    return false
                }
                if (!imageSupported(to, capable)) {
                    _actionError.value = imageCompatibilityMessage(to)
                    return false
                }
            }
            val uploaded = attachments.map { attachment ->
                currentCoroutineContext().ensureActive()
                if (client !== activeClient) throw CancellationException("The originating computer changed")
                if (!mobileSharing.permits(activeClient.connection)) return false
                val mime = AttachmentPolicy.normalizedMime(attachment.mime)
                when (attachment.kind) {
                    PendingMessageAttachment.Kind.IMAGE -> SharedAttachmentReference(
                        path = activeClient.uploadImage(attachment.data, mime, attachment.id, confirm),
                        kind = SharedAttachmentKind.IMAGE,
                        displayName = attachment.name,
                    )
                    PendingMessageAttachment.Kind.FILE -> {
                        val file = activeClient.uploadFile(attachment.data, attachment.name, mime, attachment.id, confirm)
                        SharedAttachmentReference(file.path, SharedAttachmentKind.FILE, file.name)
                    }
                }
            }
            val message = mobileMessage ?: SharedMessageComposer.compose(
                instruction = text,
                text = emptyList(),
                urls = emptyList(),
                attachments = uploaded,
            )
            if (client !== activeClient || !mobileSharing.permits(activeClient.connection)) return false
            val queueRevision = if (to is Chat.BotChat) _state.value.botQueueRevision else null
            if (activeClient.connection.isMobileAccount) accountSends.update { it + 1 }
            val hintRevision = questionConsent?.profile?.revision
            val memoryScope=phoneTwinScope
            val references=if (memoryScope!=null && activeClient.connection.isMobileAccount && to is Chat.BotChat && attachments.isEmpty() &&
                ChatMemory.allowed(message)) {
                deviceReferences(memoryScope.owner,to.bot.chiefOfStaff==true,message)
            } else emptyList()
            currentCoroutineContext().ensureActive()
            if (memoryScope!=phoneTwinScope || activeClient!==client || !mobileSharing.permits(activeClient.connection)) return false
            val verifyReferences: (suspend () -> Unit)? = if (references.isEmpty() || memoryScope == null || to !is Chat.BotChat) confirm else {
                {
                    if (memoryScope != phoneTwinScope || activeClient !== client || !mobileSharing.permits(activeClient.connection) ||
                        deviceReferences(memoryScope.owner, to.bot.chiefOfStaff == true, message) != references) {
                        throw CancellationException("Local sources changed")
                    }
                    currentCoroutineContext().ensureActive()
                    confirm?.invoke()
                    if (memoryScope != phoneTwinScope || activeClient !== client || !mobileSharing.permits(activeClient.connection)) {
                        throw CancellationException("Sharing permission changed")
                    }
                }
            }
            val beforeDispatch: (suspend () -> Unit)? = if (verifyReferences != null || activeClient.connection.pairedWithServer) {
                {
                    verifyReferences?.invoke()
                    currentCoroutineContext().ensureActive()
                    if (activeClient !== client || !mobileSharing.permits(activeClient.connection)) {
                        throw CancellationException("Sharing permission changed")
                    }
                    dispatched = true
                }
            } else {
                dispatched = true
                null
            }
            val receipt = try {
                activeClient.send(message, destination, pending.id, beforeDispatch, references, pending.model)
            } catch (error: CompanionClient.PairedSendRefusal) {
                if (mobileMessage == null && client === activeClient) dispatched = false
                throw error
            } catch (error: CompanionClient.UnadmittedSend) {
                if (mobileMessage != null && destination is MessageDestination.Bot &&
                    error.matches(pending.id, destination.threadId)) dispatched = false
                throw error
            }
            currentCoroutineContext().ensureActive()
            if (home != null || activeClient.connection.isMobileAccount) {
                val reportedThread = when (receipt) {
                    is SendReceipt.Sent -> receipt.threadId
                    is SendReceipt.Queued -> receipt.threadId
                }
                if ((reportedThread != null || activeClient.connection.isMobileAccount) && reportedThread != to.threadId) return false
            }
            if (client !== activeClient) return false
            gate.withLock {
                if (client !== activeClient) false else {
                    val consent = questionConsent
                    if (activeClient.connection.isMobileAccount && to is Chat.BotChat && attachments.isEmpty() &&
                        consent != null && consent.profile.revision == hintRevision && consent.epoch == clientEpoch.value && consent.profile.settings.questions) {
                        runCatching { consent.match(text.trim()) }.getOrNull()?.let { code ->
                            scope.launch {
                                if (client === activeClient && questionConsent === consent) {
                                    try { activeClient.recordQuestion(code, consent.profile) }
                                    catch (cancel: CancellationException) { throw cancel }
                                    catch (_: Exception) { /* Suggestions cannot block chat. */ }
                                }
                            }
                        }
                    }
                    record(receipt, text.trim().ifEmpty { message }, to.threadId, queueRevision)
                    pendingChatSends.acknowledge(key, pending)
                    if (activeClient.connection.isMobileAccount) accountSends.update { it + 1 }
                    _actionError.value = null
                    true
                }
            }
        } catch (error: CancellationException) {
            throw error
        } catch (error: APIError) {
            if (error === APIError.BadUrl) dispatched = false
            if (client !== activeClient) return false
            if (error.isUnauthorized) {
                gate.withLock {
                    if (client === activeClient) {
                        markUnauthorized()
                    }
                }
            }
            _actionError.value = error.message
            false
        } catch (error: Throwable) {
            if (client !== activeClient) return false
            _actionError.value = error.message
            false
        } finally {
            reservation?.let { (key, pending) -> pendingChatSends.finish(key, pending, dispatched) }
        }
    }

    private fun imageSupported(chat: Chat, capableInstances: Set<String>): Boolean = when (chat) {
        is Chat.BotChat -> chat.bot.modelSelection.instanceId in capableInstances
        is Chat.RoomChat -> chat.room.memberIds.isNotEmpty() && chat.room.memberIds.all { id ->
            val bot = _state.value.bot(id) ?: return@all false
            bot.modelSelection.instanceId in capableInstances
        }
    }

    private fun imageCompatibilityMessage(chat: Chat): String = when (chat) {
        is Chat.BotChat ->
            "${chat.bot.name}'s current model doesn't support images. Choose another model or remove the image."
        is Chat.RoomChat ->
            "Every bot that may answer in this channel must use a model that supports images."
    }

    fun nativeFileReviewScope(target: NativeFileReviewTarget): NativeFileReviewScope? = synchronized(pairedReadLock) {
        val current = _connection.value ?: return@synchronized null
        if (!pairedScopeMatchesLocked(current.id) || current.pairedWithServer || token.isNullOrBlank() ||
            _state.value.botForThread(target.threadId)?.id != target.botId ||
            _state.value.visibleTranscript(target.threadId).none { it.id == target.messageId && it.kind == Message.Kind.TEXT && it.role == Message.Role.BOT }) return@synchronized null
        NativeFileReviewScope(target, current.id, clientEpoch.value, pairedReadStreamEpoch.value)
    }

    fun nativeFileReviewIsCurrent(scope: NativeFileReviewScope): Boolean = nativeFileReviewScope(scope.target) == scope

    private fun fileReviewSessionMatchesLocked(origin: CompanionClient, scope: NativeFileReviewScope): Boolean =
        client === origin && pairedScopeMatchesLocked(scope.connectionId, scope.clientEpoch, scope.streamEpoch)

    suspend fun loadNativeFileReview(scope: NativeFileReviewScope): NativeFileReviewSnapshot? {
        val origin = client ?: return null
        return try {
            acceptCurrent(origin) { check(nativeFileReviewIsCurrent(scope)) }
            val result = origin.downloadFileForReview(scope.target)
            acceptCurrent(origin) { result.takeIf { nativeFileReviewIsCurrent(scope) } }
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            gate.withLock {
                currentCoroutineContext().ensureActive()
                if ((error as? APIError)?.isUnauthorized == true) revokePairedReadScopeIfCurrent { fileReviewSessionMatchesLocked(origin, scope) }
            }
            null
        }
    }

    fun nativeFileReviewAttempts(review: NativeFileReviewSend, scope: NativeFileReviewScope): Int = synchronized(pairedReadLock) {
        if (scope.target != review.target || !nativeFileReviewIsCurrent(scope)) return@synchronized 2
        nativeReviewAttempts.value[review.payloadDigest]?.count ?: if (nativeReviewAttempts.value.size >= 16) 2 else 0
    }

    suspend fun sendNativeFileReview(review: NativeFileReviewSend, scope: NativeFileReviewScope): Boolean {
        val origin = client ?: return false
        if (scope.target != review.target) return false
        val digest = review.payloadDigest
        var reserved: String? = null
        return try {
            val (exact, queueRevision) = acceptCurrent(origin) {
                synchronized(pairedReadLock) {
                    check(nativeFileReviewIsCurrent(scope) && mobileSharing.permits(origin.connection))
                    val previous = nativeReviewAttempts.value[digest]
                    check((previous?.count ?: 0) < 2 && previous?.inFlight != true && (previous != null || nativeReviewAttempts.value.size < 16))
                    val exact = checkNotNull(review.reusingSendId(previous?.id ?: review.sendId))
                    reserved = exact.sendId
                    nativeReviewAttempts.update { it + (digest to NativeReviewAttempt(exact.sendId, (previous?.count ?: 0) + 1, true)) }
                    exact to _state.value.botQueueRevision
                }
            }
            if (!nativeFileReviewIsCurrent(scope)) return false
            val receipt = origin.sendFileReview(exact)
            acceptCurrent(origin) {
                synchronized(pairedReadLock) {
                    if (!nativeFileReviewIsCurrent(scope) || !mobileSharing.permits(origin.connection)) false
                    else {
                        nativeReviewAttempts.update { it - digest }
                        if (!nativeFileReviewIsCurrent(scope)) false
                        else { record(receipt, "", scope.target.threadId, queueRevision); true }
                    }
                }
            }
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            gate.withLock {
                currentCoroutineContext().ensureActive()
                if ((error as? APIError)?.isUnauthorized == true) revokePairedReadScopeIfCurrent { fileReviewSessionMatchesLocked(origin, scope) }
            }
            false
        } finally {
            withContext(kotlinx.coroutines.NonCancellable) {
                gate.withLock {
                    synchronized(pairedReadLock) {
                        val entry = nativeReviewAttempts.value[digest]
                        if (fileReviewSessionMatchesLocked(origin, scope) && entry != null && entry.id == reserved) {
                            nativeReviewAttempts.update { it + (digest to entry.copy(inFlight = false)) }
                        }
                    }
                }
            }
        }
    }

    suspend fun downloadFile(
        threadId: String,
        messageId: String,
        path: String,
        reportError: Boolean = true,
        cacheResult: Boolean = false,
    ): DownloadedFile? {
        val activeClient = client ?: run {
            if (reportError) _actionError.value = "This computer is offline."
            return null
        }
        val connectionId = _connection.value?.id
        if (reportError) _actionError.value = null
        return try {
            val id = connectionId ?: throw APIError.Transport("This computer is offline.")
            val download = attachmentDownloads.getOrLoad(
                AttachmentDownloadKey(id, threadId, messageId, path),
                retainResult = cacheResult,
            ) {
                activeClient.downloadFile(threadId, messageId, path)
            }
            afterAttachmentDownload()
            currentCoroutineContext().ensureActive()
            gate.withLock { if (client === activeClient) download else null }
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            gate.withLock {
                if (client === activeClient) {
                    if ((error as? APIError)?.isUnauthorized == true) markUnauthorized()
                    if (reportError) _actionError.value = error.message
                }
            }
            null
        }
    }

    suspend fun <T> withShareClient(connectionId: String, action: suspend (CompanionClient) -> T): T {
        val first = client ?: throw IllegalStateException("Connect to the selected computer before sharing.")
        if (_connection.value?.id != connectionId) {
            throw IllegalStateException("The selected computer changed. Choose the destination again.")
        }
        val retry = try {
            acceptCurrent(first) { check(mobileSharing.permits(first.connection)) { "Allow AI sharing in Privacy first." } }
            val result = action(first)
            return acceptCurrent(first) { result }
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            gate.withLock {
                if (client !== first) throw error
                if ((error as? APIError)?.isUnauthorized == true) markUnauthorized()
                advanceRouteLocked(error)
                client?.takeIf { it !== first } ?: throw error
            }
        }
        acceptCurrent(retry) { check(mobileSharing.permits(retry.connection)) { "Allow AI sharing in Privacy first." } }
        val result = action(retry)
        return acceptCurrent(retry) { result }
    }

    /**
     * One share/upload against a saved computer without moving the live stream.
     *
     * The active pairing keeps its HTTPS ratchet via [withShareClient]. A share
     * aimed at another saved computer walks only that computer's credential-
     * approved routes and must not mark this session unauthorized: a 401 there
     * is about that pairing, not the one currently on screen.
     */
    suspend fun <T> withPairedShareClient(
        connectionId: String,
        action: suspend (CompanionClient) -> T,
    ): T = withGuardedShareClient(connectionId) { candidate, _ -> action(candidate) }

    suspend fun <T> withGuardedShareClient(
        connectionId: String,
        action: suspend (CompanionClient, suspend () -> Unit) -> T,
    ): T {
        awaitRestored()
        val approval = mobileSharing.choice.value
        if (_connection.value?.id == connectionId) {
            return withShareClient(connectionId) { candidate ->
                action(candidate) {
                    currentCoroutineContext().ensureActive()
                    gate.withLock {
                        check(client === candidate && _connection.value?.id == connectionId &&
                            mobileSharing.permitsStep(connectionId, approval) && mobileSharing.permits(candidate.connection)) {
                            "The selected computer or sharing permission changed."
                        }
                    }
                }
            }
        }
        val saved = registry.connection(connectionId)
            ?: throw APIError.Transport("This saved connection is no longer available on this phone. Remove it and pair again.")
        val pairedToken = when (val stored = tokenStore.read(connectionId)) {
            is TokenStore.ReadResult.Found -> stored.token
            is TokenStore.ReadResult.Unavailable -> throw APIError.Transport(
                if (stored.locked) {
                    "Unlock this phone, then try sharing again."
                } else {
                    stored.message
                },
            )
            TokenStore.ReadResult.Missing -> throw APIError.Transport(
                "This saved connection is no longer available on this phone. Remove it and pair again.",
            )
        }
        val endpoints = saved.automaticEndpoints
        if (endpoints.isEmpty()) {
            throw APIError.Transport(
                "Couldn't reach ${saved.name}. Keep StartupBot open and Phone access on, then try again.",
            )
        }
        var lastError: Throwable? = null
        for (endpoint in endpoints) {
            check(mobileSharing.permitsSaved(saved, pairedToken)) { "Allow AI sharing in Privacy first." }
            val candidate = clientFactory(saved.dialing(endpoint), pairedToken)
            try {
                return action(candidate) {
                    currentCoroutineContext().ensureActive()
                    gate.withLock {
                        val stored = tokenStore.read(connectionId) as? TokenStore.ReadResult.Found
                        check(_connection.value?.id != connectionId && registry.connection(connectionId) == saved &&
                            stored?.token == pairedToken && mobileSharing.choice.value === approval &&
                            mobileSharing.permitsSaved(saved, pairedToken)) {
                            "The saved computer or sharing permission changed."
                        }
                    }
                }
            } catch (error: CancellationException) {
                throw error
            } catch (error: Throwable) {
                lastError = error
                if (!canRetryShareOnAnotherRoute(error)) throw error
            }
        }
        throw lastError ?: APIError.Transport(
            "Couldn't reach ${saved.name}. Keep StartupBot open and Phone access on, then try again.",
        )
    }

    private fun canRetryShareOnAnotherRoute(error: Throwable): Boolean {
        val api = generateSequence(error) { it.cause }.filterIsInstance<APIError>().firstOrNull()
        return if (api != null) {
            ConnectionAdvice.shouldRetryPairingOnAnotherRoute(api)
        } else {
            ConnectionAdvice.shouldTryAnotherHost(error)
        }
    }

    suspend fun answer(
        chat: Chat,
        card: OptionCard,
        choice: String,
        rememberingPermission: Boolean = true,
    ) = answerWithPermission(chat, card, choice, rememberingPermission && card.shouldRememberPermission(choice))

    suspend fun grantAndAnswer(chat: Chat.BotChat, card: OptionCard, choice: String) =
        answerWithPermission(chat, card, choice, true)

    private suspend fun answerWithPermission(chat: Chat, card: OptionCard, choice: String, remember: Boolean) {
        val requestId = card.requestId ?: return
        val behavior = OptionCard.responseBehavior(choice, card.isPermission)
        perform { activeClient ->
            if (behavior == "answer" && !mobileSharing.permits(activeClient.connection)) return@perform
            if (remember && chat is Chat.BotChat && card.isPermission && behavior == "allow") {
                card.allowKey?.let { activeClient.alwaysAllow(chat.bot.id, it, chat.bot.threadId) }
                currentCoroutineContext().ensureActive()
                if (client !== activeClient) return@perform
            }
            if (client !== activeClient) return@perform
            activeClient.respond(
                threadId = chat.threadId,
                requestId = requestId,
                behavior = behavior,
                message = choice.takeIf { behavior == "answer" },
                reviewedSha256 = card.skillRequest?.reviewedSha256.takeIf { behavior == "allow" },
            )
        }
    }

    suspend fun answer(
        threadId: String,
        requestId: String,
        choice: String,
        isPermission: Boolean,
        reviewedSha256: String? = null,
    ) {
        perform {
            val behavior = OptionCard.responseBehavior(choice, isPermission)
            if (behavior == "answer" && !mobileSharing.permits(it.connection)) return@perform
            it.respond(
                threadId = threadId,
                requestId = requestId,
                behavior = behavior,
                message = choice.takeIf { behavior == "answer" },
                reviewedSha256 = reviewedSha256.takeIf { behavior == "allow" },
            )
        }
    }

    suspend fun alwaysAllow(bot: Bot, card: OptionCard) {
        val key = card.allowKey ?: return
        perform { it.alwaysAllow(bot.id, key, bot.threadId) }
    }

    suspend fun answerQuestion(threadId: String, card: OptionCard, answer: String): Boolean {
        val activeClient = client ?: return false
        val requestId = card.requestId ?: return false
        if (!card.isPending || card.isPermission || card.questionRequest?.version != 1 || answer.isBlank() || answer.length > 100_000) return false
        val current = gate.withLock {
            if (client !== activeClient) false else { _actionError.value = null; true }
        }
        if (!current || !mobileSharing.permits(activeClient.connection)) return false
        return try {
            activeClient.respond(threadId = threadId, requestId = requestId, behavior = "answer", message = answer)
            currentCoroutineContext().ensureActive()
            gate.withLock { client === activeClient }
        } catch (error: CancellationException) {
            throw error
        } catch (error: Throwable) {
            gate.withLock {
                if (client === activeClient) {
                    if ((error as? APIError)?.isUnauthorized == true) markUnauthorized()
                    _actionError.value = error.message
                }
            }
            false
        }
    }

    suspend fun createBot(language: String = java.util.Locale.getDefault().toLanguageTag(), councilAdvisor: Boolean = false): Bot? = requestCurrent(streamEpoch = if (councilAdvisor) pairedReadStreamEpoch.value else null, apply = { bot ->
        _state.update { it.apply(Frame.Bot(bot)) }
    }) { it.createBot(language, councilAdvisor) }

    suspend fun addAdvisors(current: Room, advisors: List<Bot>, tasks: Map<String, String>): Room? = requestCurrent(streamEpoch = pairedReadStreamEpoch.value, apply = { room ->
        _state.update { it.apply(Frame.Room(room)) }
    }) { it.addAdvisors(current, advisors, tasks) }

    suspend fun createRoom(name: String?, memberIds: List<String>): Room? = requestCurrent(apply = { room ->
        _state.update { it.apply(Frame.Room(room)) }
    }) { it.createRoom(name, memberIds) }

    suspend fun assignSection(name: String, botIds: List<String>): List<Bot>? = requestCurrent(apply = { bots ->
        _state.update { state -> bots.fold(state) { current, bot -> current.apply(Frame.Bot(bot)) } }
    }) { it.assignSection(name, botIds) }

    suspend fun steerQueued(queueId: String, bot: Bot, epoch: Long, queuedNotice: String) {
        if (epoch != clientEpoch.value || connection.value?.isMobileAccount != false ||
            state.value.pendingQueued[bot.threadId].orEmpty().none { it.queueId == queueId }) return
        perform {
            if (!it.steerQueued(queueId, bot.id, bot.threadId) && epoch == clientEpoch.value) {
                actionError = queuedNotice
            }
        }
    }

    suspend fun interrupt(bot: Bot, observedTurn: String? = null) {
        val turn = bot.tasks?.firstOrNull { it.threadId == bot.threadId }?.mobileTurnId ?: observedTurn
        if (turn == null && (state.value.liveTurns.containsKey(bot.threadId) || !state.value.pendingQueued[bot.threadId].isNullOrEmpty())) return
        perform { it.interrupt(bot.id, bot.threadId, turn) }
    }

    suspend fun cloudDesktop(forBot: Bot): URI {
        val activeClient = client ?: throw APIError.Transport("This computer is offline.")
        if (!activeClient.connection.canAdministerComputer || activeClient.connection.id != connection.value?.id) {
            throw APIError.BadUrl
        }
        return try {
            val result = activeClient.cloudDesktop(forBot.id).url
            acceptCurrent(activeClient) { result }
        } catch (error: APIError) {
            if (error.isUnauthorized) {
                gate.withLock {
                    // Only the live computer's 401 may mark this session revoked.
                    if (client === activeClient) {
                        markUnauthorized()
                    }
                }
            }
            throw error
        }
    }

    suspend fun markRead(
        chat: Chat, visibleTail: String? = null, connectionId: String? = _connection.value?.id,
        epoch: Long = clientEpoch.value, streamEpoch: Long = pairedReadStreamEpoch.value,
        stillVisible: () -> Boolean = { true },
    ): Boolean {
        val origin = client ?: return false
        if (origin.connection.id != connectionId || epoch != clientEpoch.value) return false
        if (visibleTail != null && !origin.connection.isMobileAccount) {
            return pairedInventoryRead(connectionId, epoch, streamEpoch, {
                stillVisible() && _state.value.hasUnreadTail(chat, visibleTail)
            }) { paired, confirm ->
                when (chat) {
                    is Chat.BotChat -> paired.markBotRead(chat.id, chat.threadId, visibleTail, confirm)
                    is Chat.RoomChat -> paired.markRoomRead(chat.id, chat.threadId, visibleTail, confirm)
                }
                true
            } == true
        }
        return requestCurrent(origin, quietly = true) {
            when (chat) {
                is Chat.BotChat -> {
                    if (it.connection.isMobileAccount && !_state.value.hasReadBoundary(chat)) return@requestCurrent false
                    it.markBotRead(chat.id, chat.threadId, if (it.connection.isMobileAccount) chat.readBoundary else null)
                }
                is Chat.RoomChat -> it.markRoomRead(chat.id, chat.threadId, visibleTail)
            }
            true
        } == true
    }

    suspend fun loadThread(threadId: String) {
        val revision = _state.value.clearRevisions[threadId]
        requestCurrent(apply = { page -> _state.update { if (it.clearRevisions[threadId] == revision) it.merge(page, threadId) else it } }) {
            it.messages(threadId, limit = 50)
        }
    }

    suspend fun loadThreadIfNeeded(threadId: String) {
        if (!_state.value.hasLoadedPage(threadId)) loadThread(threadId)
    }

    suspend fun loadOlder(threadId: String) {
        val origin = client ?: return
        val oldest = _state.value.transcript(threadId).firstOrNull() ?: return
        val revision = _state.value.clearRevisions[threadId]
        requestCurrent(origin, apply = { page -> _state.update { if (it.clearRevisions[threadId] == revision) it.prepend(page, threadId) else it } }) {
            it.messages(threadId, before = oldest.id, limit = 50)
        }
    }

    suspend fun image(threadId: String, messageId: String): ByteArray? =
        requestCurrent(quietly = true) { it.image(threadId, messageId) }

    private fun pageReviewIsCurrent(source: PageReviewSource): Boolean {
        if (_connection.value?.pairedWithServer != false ||
            !isCurrentPairedReadScope(source.connectionId, source.epoch, source.stream)) return false
        val state = _state.value
        val bot = state.bots.singleOrNull { it.threadId == source.thread } ?: return false
        val row = state.visibleTranscript(source.thread).singleOrNull { it.id == source.message } ?: return false
        return bot.id == source.botId && (row.from?.botId == null || row.from.botId == bot.id) &&
            row.role == Message.Role.BOT && row.kind == Message.Kind.APP && row.publishedPage == null &&
            row.app == source.hint && source.hint.doc != null
    }

    private suspend fun <T : Any> withLocalPageReview(
        source: PageReviewSource, operation: suspend (CompanionClient) -> T,
    ): T? {
        val origin = client ?: return null
        return try {
            if (!acceptCurrent(origin) { pageReviewIsCurrent(source) }) return null
            val value = operation(origin)
            currentCoroutineContext().ensureActive()
            gate.withLock { value.takeIf { origin === client && pageReviewIsCurrent(source) } }
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (error: Exception) {
            currentCoroutineContext().ensureActive()
            if (error is APIError && error.isUnauthorized) gate.withLock {
                // A page revision change does not make an authentication failure obsolete.
                revokePairedReadScopeIfCurrent {
                    origin === client && pairedScopeMatchesLocked(source.connectionId, source.epoch, source.stream)
                }
            }
            null
        }
    }

    suspend fun pageReviewCandidate(source: PageReviewSource, replacingExpired: String? = null): PageReviewCandidate? {
        fun current() = replacingExpired == null || synchronized(pairedReadLock) {
            reviewRequests.canRenew(source, replacingExpired)
        }
        if (!current()) return null
        return withLocalPageReview(source) { it.pageReviewCandidate(source.thread, source.message, source.publishing) }
            ?.takeIf { it.doc == source.hint.doc && it.rev == source.hint.rev && current() }
    }

    fun performPageReview(source: PageReviewSource, action: PageReviewAction) {
        scope.launch {
            val attempt = synchronized(pairedReadLock) {
                if (pageReviewIsCurrent(source)) reviewRequests.begin(source, action) else null
            } ?: return@launch
            var result: MobilePageReviewReceipt? = null
            try {
                result = withLocalPageReview(source) { origin ->
                    when (action) {
                        is PageReviewAction.Check -> origin.pageReviewReceipt(UUID.fromString(action.id), source.publishing)
                        is PageReviewAction.Submit -> origin.requestPageReview(
                            source.thread, source.message, attempt.requestId, action.page.doc, action.page.rev,
                            action.visibility, action.page.manifest, source.publishing,
                        )
                    }
                }
            } finally {
                synchronized(pairedReadLock) {
                    reviewRequests.finish(source, attempt, result.takeIf { pageReviewIsCurrent(source) })
                }
            }
        }
    }

    suspend fun search(query: String): List<SearchHit> {
        val trimmed = query.trim()
        if (trimmed.length < 2) return emptyList()
        val activeClient = client ?: return emptyList()
        return try {
            val hits = activeClient.search(trimmed)
            gate.withLock { if (client === activeClient) hits else emptyList() }
        } catch (error: Throwable) {
            if (error is CancellationException) throw error
            if (client !== activeClient) return emptyList()
            _actionError.value = error.message
            emptyList()
        }
    }

    suspend fun open(hit: SearchHit, stillCurrent: () -> Boolean = { true }): Chat? {
        val activeClient = client ?: return null
        val context = currentCoroutineContext()
        context.ensureActive()
        if (!stillCurrent()) return null
        val request = Any()
        val epoch = _workspaceLiveEpoch.value
        val revision = _state.value.clearRevisions[hit.threadId]
        openingSearchHit.set(request)
        fun current() = context.isActive && openingSearchHit.get() === request && client === activeClient &&
            _workspaceLiveEpoch.value == epoch && _state.value.clearRevisions[hit.threadId] == revision && stillCurrent()
        return try {
            val target = when {
                hit.botId != null && hit.groupId == null -> ChatTarget.Bot(hit.botId, hit.threadId)
                hit.groupId != null && hit.botId == null -> ChatTarget.Room(hit.groupId, hit.threadId)
                else -> return null
            }
            if (_state.value.chat(target) == null && !refreshNavigationState(activeClient)) return null
            if (!current()) return null
            if (_state.value.chat(target) == null) throw APIError.Status(404, THREAD_GONE_MESSAGE)
            if (!_state.value.allowsSearchTarget(hit)) return null
            if (target is ChatTarget.Bot && !hit.onActivePath) {
                val leaf = activeClient.setActiveBranch(target.botId, hit.messageId, hit.threadId)
                gate.withLock {
                    if (!current()) return null
                    _state.update { it.apply(Frame.Thread(hit.threadId, leaf)) }
                }
            }
            connectSearchHistory(hit, activeClient, ::current)
            gate.withLock {
                val snapshot = _state.value
                if (!snapshot.allowsSearchTarget(hit) || !current()) null
                else snapshot.chat(target)?.also { _focusedMessageId.value = hit.messageId }
            }
        } catch (error: Throwable) {
            if (!current()) return null
            if (error is CancellationException) throw error
            _actionError.value = error.message
            null
        } finally {
            openingSearchHit.compareAndSet(request, null)
        }
    }

    private suspend fun connectSearchHistory(hit: SearchHit, activeClient: CompanionClient, current: () -> Boolean) {
        val landing = SearchLanding(hit.threadId, hit.messageId)
        val revision = _state.value.clearRevisions[hit.threadId]
        fun mergeSearchPage(page: ThreadPage, leafAtRequest: String?) {
            _state.update {
                if (it.clearRevisions[hit.threadId] != revision) throw CancellationException("The conversation was cleared")
                landing.merge(page, it, leafAtRequest)
            }
        }
        if (hit.botId == null && hit.groupId != null) {
            val target = ChatTarget.Room(hit.groupId, hit.threadId)
            val previousLeaf = landing.leaf(_state.value)
            val latest = activeClient.messages(hit.threadId)
            currentCoroutineContext().ensureActive()
            gate.withLock {
                if (!current()) return
                _state.update {
                    if (it.clearRevisions[hit.threadId] != revision || it.chat(target) == null || latest.messages.isEmpty())
                        throw APIError.Status(404, THREAD_GONE_MESSAGE)
                    landing.mergeSnapshot(latest, it, previousLeaf)
                }
            }
        }
        val initialLeaf = gate.withLock {
            if (!current()) return
            if (landing.isRendered(_state.value)) return
            landing.leaf(_state.value)
        }
        if (!activeClient.connection.isMobileAccount || initialLeaf == null) {
            val page = activeClient.messagesAround(hit.threadId, hit.messageId)
            currentCoroutineContext().ensureActive()
            gate.withLock {
                if (!current()) return
                mergeSearchPage(page, initialLeaf)
            }
        }
        while (true) {
            val cursor = gate.withLock {
                if (!current()) return
                landing.next(_state.value)
            } ?: return
            val leafAtRequest = gate.withLock { landing.leaf(_state.value) }
            val page = when (cursor) {
                SearchHistoryCursor.Latest -> activeClient.messages(hit.threadId, limit = 200)
                is SearchHistoryCursor.Around -> activeClient.messagesAround(hit.threadId, cursor.messageId, limit = 200)
            }
            currentCoroutineContext().ensureActive()
            gate.withLock {
                if (!current()) return
                mergeSearchPage(page, leafAtRequest)
            }
        }
    }

    suspend fun openNotification(target: NotificationTarget): Chat? {
        awaitRestored()
        return notificationGate.withLock {
            val activeClient = client
            if (activeClient == null) {
                _actionError.value = "Pair this phone with your computer to open that task."
                return@withLock null
            }

            if (target.connectionId != activeClient.connection.id) {
                _actionError.value = "Select the computer that sent this notification before opening it."
                return@withLock null
            }
            try {
                _state.value.roomOwningTask(target.threadId)?.let { room ->
                    return@withLock openRoomNotification(activeClient, room, target.threadId)
                }

                if (_state.value.bot(target.botId)?.forTask(target.threadId) == null) {
                    if (!refreshNavigationState(activeClient)) return@withLock null
                    _state.value.roomOwningTask(target.threadId)?.let { room ->
                        return@withLock openRoomNotification(activeClient, room, target.threadId)
                    }
                }

                val selected = _state.value.bot(target.botId)
                    ?: throw APIError.Status(404, "That agent no longer exists.")
                Chat.BotChat(selected.forTask(target.threadId)
                    ?: throw APIError.Status(404, THREAD_GONE_MESSAGE))
            } catch (error: Throwable) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                if (client !== activeClient) return@withLock null
                _actionError.value = error.message
                null
            }
        }
    }

    private suspend fun refreshNavigationState(activeClient: CompanionClient): Boolean {
        val before = _state.value
        val fleet = hydrateFn(activeClient, 50)
        currentCoroutineContext().ensureActive()
        return gate.withLock {
            if (client !== activeClient) return@withLock false
            _state.update { current ->
                if (current !== before) current else current.copy(bots = fleet.bots, rooms = fleet.groups)
            }
            notificationSink.setBadge(_state.value.unreadCount)
            true
        }
    }

    private suspend fun openRoomNotification(
        activeClient: CompanionClient,
        room: Room,
        threadId: String,
    ): Chat.RoomChat {
        if (room.threadId == threadId) return Chat.RoomChat(room)
        val switched = activeClient.switchRoomTask(room.id, threadId)
        currentCoroutineContext().ensureActive()
        if (client !== activeClient) throw CancellationException("The active computer changed.")
        _state.update { it.apply(Frame.Room(switched)) }
        return Chat.RoomChat(_state.value.rooms.firstOrNull { it.id == room.id } ?: switched)
    }

    fun consumeFocus(messageId: String) {
        if (_focusedMessageId.value == messageId) _focusedMessageId.value = null
    }

    suspend fun openThread(ref: ThreadRef): Bot? {
        currentCoroutineContext().ensureActive()
        val activeClient = client
        if (activeClient == null) {
            _actionError.value = "Pair this phone with your computer to open that thread."
            return null
        }
        _actionError.value = null
        return try {
            if (_state.value.bot(ref.botId)?.forTask(ref.threadId) == null) {
                if (!refreshNavigationState(activeClient)) return null
            }
            val selected = _state.value.bot(ref.botId)
                ?: throw APIError.Status(404, "That agent no longer exists.")
            selected.forTask(ref.threadId) ?: throw APIError.Status(404, THREAD_GONE_MESSAGE)
        } catch (error: Throwable) {
            if (error is kotlinx.coroutines.CancellationException) throw error
            currentCoroutineContext().ensureActive()
            if (client !== activeClient) return null
            _actionError.value = error.message
            null
        }
    }

    internal suspend fun <T> mutateTask(offline: T, mutation: suspend (CompanionClient) -> T): T =
        requestCurrent(request = mutation) ?: offline

    suspend fun createTask(forBot: Bot, title: String?): Bot? = mutateTask(null) { client ->
        client.createTask(forBot.id, title).also { updated ->
            acceptCurrent(client) { _state.update { it.apply(Frame.Bot(updated)) } }
        }
    }

    suspend fun switchTask(task: BotTask, forBot: Bot): Bot? {
        if (task.threadId == forBot.threadId) return forBot
        return mutateTask(null) { client ->
            val revision = _state.value.clearRevisions[task.threadId]
            client.switchTask(forBot.id, task.threadId).also { updated ->
                acceptCurrent(client) {
                    _state.update {
                        if (it.clearRevisions[task.threadId] != revision) throw CancellationException("The conversation was cleared")
                        it.apply(Frame.Bot(updated))
                    }
                }
            }
        }
    }

    suspend fun moveThreadFolder(task: BotTask, botId: String, projectId: String?, expected: ThreadFolderMoveScope): Boolean {
        val active = _connection.value ?: return false
        val origin = client ?: return false
        val expectedId = expected.connectionId ?: return false
        if (active.isMobileAccount || !isCurrentPairedReadScope(expectedId, expected.epoch, expected.streamEpoch)) return false
        val bot = _state.value.bots.firstOrNull { it.id == botId } ?: return false
        if (!ThreadFolderMovePolicy.accepts(bot, task, projectId)) return false
        val scopeIsCurrent = { client === origin && isCurrentPairedReadScope(expectedId, expected.epoch, expected.streamEpoch) }
        return try {
            val allowed = acceptCurrent(origin) {
                val latest = _state.value.bots.firstOrNull { row -> row.id == botId }
                scopeIsCurrent() && latest != null && ThreadFolderMovePolicy.accepts(latest, task, projectId)
            }
            if (!allowed || !scopeIsCurrent()) return false
            val committed = origin.moveTaskFolder(botId, task.threadId, projectId) {
                acceptCurrent(origin) {
                    val latest = _state.value.bots.firstOrNull { it.id == botId }
                    if (!scopeIsCurrent() || latest == null || !ThreadFolderMovePolicy.accepts(latest, task, projectId)) throw CancellationException("The originating folder scope changed")
                }
            }
            acceptCurrent(origin) {
                val latest = _state.value.bots.singleOrNull { it.id == botId }
                committed && scopeIsCurrent() && latest != null &&
                    (ThreadFolderMovePolicy.confirms(latest, task.threadId, projectId) ||
                        ThreadFolderMovePolicy.accepts(latest, task, projectId))
            }
        } catch (error: CancellationException) {
            currentCoroutineContext().ensureActive()
            false
        } catch (error: Exception) {
            gate.withLock {
                if (scopeIsCurrent()) {
                    currentCoroutineContext().ensureActive()
                    if ((error as? APIError)?.isUnauthorized == true) revokePairedReadScopeIfCurrent(scopeIsCurrent)
                    else _actionError.value = error.message
                }
            }
            currentCoroutineContext().ensureActive()
            false
        }
    }

    suspend fun renameTask(task: BotTask, forBot: Bot, title: String): Boolean = mutateTask(false) { client ->
        client.renameTask(forBot.id, task.threadId, title)
        refresh(client)
        true
    }

    suspend fun pinTask(task: BotTask, chat: Chat, pinned: Boolean): Boolean = mutateTask(false) { client ->
        when (chat) {
            is Chat.BotChat -> client.setTaskPinned(chat.bot.id, task.threadId, pinned)
            is Chat.RoomChat -> client.setRoomTaskPinned(chat.room.id, task.threadId, pinned, task.title)
        }
        refresh(client)
        true
    }

    suspend fun archiveTask(task: BotTask, forBot: Bot, archivedAt: Double?): Boolean = mutateTask(false) { client ->
        client.setTaskArchived(forBot.id, task.threadId, archivedAt)
        refresh(client)
        true
    }

    suspend fun deleteTask(task: BotTask, forBot: Bot): Bot? = mutateTask(null) { client ->
        client.deleteTask(forBot.id, task.threadId).also { updated ->
            acceptCurrent(client) { _state.update { it.apply(Frame.Bot(updated)) } }
        }
    }

    suspend fun snoozeTask(task: BotTask, forBot: Bot, snoozedUntil: Long?): Boolean = mutateTask(false) { client ->
        client.snoozeTask(forBot.id, task.threadId, snoozedUntil)
        refresh(client)
        true
    }

    suspend fun createTask(forRoom: Room, title: String?): Room? = mutateTask(null) { client ->
        client.createRoomTask(forRoom.id, title).also { updated ->
            acceptCurrent(client) { _state.update { it.apply(Frame.Room(updated)) } }
        }
    }

    suspend fun switchTask(task: BotTask, forRoom: Room): Room? {
        if (task.threadId == forRoom.threadId) return forRoom
        return mutateTask(null) { client ->
            client.switchRoomTask(forRoom.id, task.threadId).also { updated ->
                acceptCurrent(client) { _state.update { it.apply(Frame.Room(updated)) } }
            }
        }
    }

    suspend fun renameTask(task: BotTask, forRoom: Room, title: String): Boolean = mutateTask(false) { client ->
        client.renameRoomTask(forRoom.id, task.threadId, title)
        refresh(client)
        true
    }

    suspend fun deleteTask(task: BotTask, forRoom: Room): Room? = mutateTask(null) { client ->
        client.deleteRoomTask(forRoom.id, task.threadId).also { updated ->
            acceptCurrent(client) { _state.update { it.apply(Frame.Room(updated)) } }
        }
    }

    suspend fun updateProfile(patch: BotProfilePatch, forBot: Bot): Bot? = requestCurrent(apply = { bot ->
        _state.update { it.apply(Frame.Bot(bot)) }
    }) { it.updateProfile(forBot.id, patch) }

    suspend fun modelInstances(): List<Instance> = requestCurrent { it.instances() } ?: emptyList()

    suspend fun updateModel(selection: ModelSelection, forBot: Bot, botDefault: Boolean = false): Bot? = requestCurrent(streamEpoch = pairedReadStreamEpoch.value, apply = { bot ->
        _state.update { it.apply(Frame.Bot(bot)) }
    }) { it.updateModel(forBot.id, selection, forBot.threadId, botDefault) }?.let {
        if (botDefault) it else it.forTask(forBot.threadId)
    }

    suspend fun uploadAvatar(data: ByteArray, mime: String, forBot: Bot, crop: AvatarCrop): Bot? = requestCurrent(apply = { bot ->
        _state.update { it.apply(Frame.Bot(bot)) }
    }) { origin ->
        val avatarUrl = origin.uploadAvatar(data, mime)
        acceptCurrent(origin) { Unit }
        origin.updateProfile(forBot.id, BotProfilePatch(
            avatarUrl = BotProfilePatch.AvatarURL.Set(avatarUrl), avatarCrop = crop,
        ))
    }

    suspend fun generateAvatar(prompt: String, forBot: Bot): Bot? = requestCurrent(apply = { bot ->
        _state.update { it.apply(Frame.Bot(bot)) }
    }) { it.generateAvatar(forBot.id, prompt) }

    fun avatarCacheKey(bot: Bot): String? = synchronized(pairedReadLock) {
        val owner = _connection.value ?: return@synchronized null
        val path = bot.avatarUrl ?: return@synchronized null
        if (_status.value != Status.Live || _restoreState.value != RestoreState.Ready ||
            client?.connection?.id != owner.id || _state.value.bot(bot.id)?.avatarUrl != path) return@synchronized null
        listOf(owner.id, _clientEpoch.value.toString(), bot.id, bot.avatarCrop?.name.orEmpty(), path)
            .joinToString("") { "${it.length}:$it" }
    }

    suspend fun avatarData(forBot: Bot): ByteArray? {
        val origin = client ?: return null
        val identity = avatarCacheKey(forBot) ?: return null
        val path = forBot.avatarUrl ?: return null
        return requestCurrent(origin, quietly = true) {
            it.avatar(path) {
                acceptCurrent(origin) {
                    if (avatarCacheKey(forBot) != identity) throw CancellationException("Avatar scope changed")
                }
            }
        }?.takeIf { avatarCacheKey(forBot) == identity }
    }

    suspend fun voiceOptions(): List<Voice> = requestCurrent { it.voices() } ?: emptyList()

    suspend fun previewVoice(voiceId: String, forBot: Bot): ByteArray? =
        requestCurrent { it.previewVoice("Hello, I'm ${forBot.name}.", voiceId) }

    private suspend fun <T> approvedCallSpeech(request: suspend (CompanionClient) -> T): T {
        val origin = client ?: throw APIError.Transport("This computer is offline.")
        val choice = mobileSharing.choice.value
        fun requireApproval() {
            if (!mobileSharing.permitsStep(origin.connection.id, choice) || !mobileSharing.permits(origin.connection)) {
                throw CancellationException("AI sharing unavailable")
            }
        }
        acceptCurrent(origin) { requireApproval() }
        val result = request(origin)
        return acceptCurrent(origin) {
            requireApproval()
            result
        }
    }

    suspend fun prepareSpeech(text: String, voiceId: String?): PreparedSpeech =
        approvedCallSpeech { it.prepareSpeech(text, voiceId) }

    suspend fun speak(text: String, voiceId: String?): ByteArray =
        approvedCallSpeech { it.speak(text, voiceId) }

    suspend fun updateVoiceKey(key: String): String? {
        val activeClient = client ?: return "This computer is offline."
        return try {
            activeClient.updateVoiceKey(key)
            acceptCurrent(activeClient) { null }
        } catch (error: CancellationException) {
            throw error
        } catch (error: Throwable) {
            error.message ?: "Couldn't save the key."
        }
    }

    suspend fun updateVoiceProvider(provider: String): String? {
        val activeClient = client ?: return "This computer is offline."
        return try {
            activeClient.updateVoiceProvider(provider)
            acceptCurrent(activeClient) { null }
        } catch (error: CancellationException) {
            throw error
        } catch (error: Throwable) {
            error.message ?: "Couldn't change the voice engine."
        }
    }

    suspend fun aiTwin(): AiTwinStatus? = requestCurrent(quietly = true) { it.aiTwin() }

    suspend fun askAiTwin(profile: AiTwinProfile, question: String, action: AiTwinAction, provider: AiTwinProvider?): AiTwinAnswer? =
        requestCurrent(quietly = true) { it.askAiTwin(profile, question, action, provider) }

    suspend fun configStatus(): ConfigStatus? = requestCurrent(quietly = true) { it.config() }

    suspend fun switchVoiceProvider(provider: VoiceProvider): ConfigStatus? =
        requestCurrent { it.updateVoiceProvider(provider) }

    suspend fun dashboardSavedApps(
        connectionId: String? = _connection.value?.id,
        epoch: Long = clientEpoch.value,
        streamEpoch: Long = pairedReadStreamEpoch.value,
    ): DashboardSavedApps? = pairedInventoryRead(connectionId, epoch, streamEpoch, ::mayReadAppsDashboard) { origin, confirm -> origin.dashboardSavedApps(confirm) }

    suspend fun dashboardPublishedSites(
        connectionId: String? = _connection.value?.id,
        epoch: Long = clientEpoch.value,
        streamEpoch: Long = pairedReadStreamEpoch.value,
    ): DashboardPublishedSites? = pairedInventoryRead(connectionId, epoch, streamEpoch, ::mayReadAppsDashboard) { origin, confirm -> origin.dashboardPublishedSites(confirm) }

    suspend fun workspaceSharedFiles(botId: String, connectionId: String? = _connection.value?.id,
                                     epoch: Long = clientEpoch.value, streamEpoch: Long = pairedReadStreamEpoch.value): WorkspaceSharedFiles? =
        pairedInventoryRead(connectionId, epoch, streamEpoch, { connection ->
            mayReadWorkspaceInventory(connection) && _state.value.bots.any { it.id == botId && it.hidden != true }
        }) { origin, confirm -> origin.workspaceSharedFiles(botId, confirm) }

    suspend fun workspaceTeamFiles(folder: String, connectionId: String? = _connection.value?.id,
                                   epoch: Long = clientEpoch.value, streamEpoch: Long = pairedReadStreamEpoch.value): WorkspaceTeamFiles? =
        pairedInventoryRead(connectionId, epoch, streamEpoch, ::mayReadTeamFileInventory) { origin, confirm -> origin.workspaceTeamFiles(folder, confirm) }

    fun nativeDataScope(botId: String): NativeDataScope? {
        val connection = _connection.value ?: return null
        if (!mayReadNativeData(connection) || !hasActivePairedReadSession || !NativeDataPolicy.botId(botId) || _state.value.bot(botId)?.let { it.hidden != true } != true) return null
        return NativeDataScope(connection.id, clientEpoch.value, pairedReadStreamEpoch.value, botId)
    }

    fun nativeDataIsCurrent(scope: NativeDataScope): Boolean = nativeDataScope(scope.botId) == scope

    suspend fun nativeDataSummary(scope: NativeDataScope): NativeDataSummary? = pairedInventoryRead(scope.connectionId, scope.clientEpoch, scope.streamEpoch,
        { mayReadNativeData(it) && nativeDataIsCurrent(scope) }) { client, confirm -> client.nativeDataSummary(scope.botId, confirm) }

    suspend fun nativeDataPreview(scope: NativeDataScope, selected: NativeDataTable): NativeDataPreview? = pairedInventoryRead(scope.connectionId, scope.clientEpoch, scope.streamEpoch,
        { mayReadNativeData(it) && nativeDataIsCurrent(scope) }) { client, confirm -> client.nativeDataPreview(scope.botId, selected, confirm) }

    // Explicit rendered scope and caller-specific authority: a stale effect must not recapture a replacement host.
    private suspend fun <T> pairedInventoryRead(
        connectionId: String?, epoch: Long, streamEpoch: Long, allows: (Connection?) -> Boolean,
        onFailure: ((Exception) -> Unit)? = null,
        request: suspend (CompanionClient, suspend () -> Unit) -> T,
    ): T? {
        val origin = client ?: return null
        if (connectionId == null || origin.connection.id != connectionId) return null
        fun sameSession() = client === origin && isCurrentPairedReadScope(connectionId, epoch, streamEpoch)
        fun current() = sameSession() && allows(_connection.value)
        if (!allows(origin.connection) || !current()) return null
        return try {
            if (!acceptCurrent(origin) { current() }) return null
            val result = request(origin) {
                acceptCurrent(origin) { if (!current()) throw CancellationException("The originating paired stream changed") }
            }
            currentCoroutineContext().ensureActive()
            gate.withLock { result.takeIf { current() } }
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            gate.withLock {
                currentCoroutineContext().ensureActive()
                if ((error as? APIError)?.isUnauthorized == true) revokePairedReadScopeIfCurrent { sameSession() }
                else if (current()) onFailure?.invoke(error)
            }
            currentCoroutineContext().ensureActive()
            null
        }
    }

    suspend fun loadConnectorCatalog(scope: WorkspaceResourceScope? = workspaceResourceScope): ConnectorCatalog? =
        scope?.let { workspaceResourceRequest(it) { origin, confirm -> origin.connectorCatalog(confirm) } }

    suspend fun loadAllConnectorStatuses(scope: WorkspaceResourceScope? = workspaceResourceScope): ConnectorStatuses? =
        scope?.let { workspaceResourceRequest(it) { origin, confirm -> origin.allConnectorStatuses(confirm) } }

    private val connectorMutation = Mutex()

    private suspend fun <T> changeConnector(
        scope: WorkspaceResourceScope, stillPresented: () -> Boolean,
        operation: suspend (CompanionClient, suspend () -> Unit) -> T,
    ): T? {
        // A second UI must not enqueue a destructive confirmation behind another mutation.
        if (!connectorMutation.tryLock()) return null
        try {
            return pairedInventoryRead(scope.connectionId, scope.clientEpoch, scope.liveEpoch, { connection ->
                connection != null && !connection.isMobileAccount && stillPresented() &&
                    (!connection.pairedWithServer || connection.serverScopes?.contains("admin") == true) &&
                    allowsWorkspaceResources(scope)
            }, onFailure = { error ->
                if (error is APIError.BadUrl) _actionError.value = error.message
            }, request = operation)
        } finally {
            connectorMutation.unlock()
        }
    }

    suspend fun authorizeConnector(
        slug: String, alias: String?, scope: WorkspaceResourceScope? = workspaceResourceScope,
        stillPresented: () -> Boolean = { true },
    ): URI? {
        scope ?: return null
        return changeConnector(scope, stillPresented) { origin, confirm -> origin.authorizeConnector(slug, alias, confirm) }
    }

    suspend fun disconnectConnectorAccount(
        card: ConnectorCard, account: ConnectorAccount, scope: WorkspaceResourceScope,
        stillPresented: () -> Boolean,
    ): Boolean = changeConnector(scope, stillPresented) { origin, confirm ->
        origin.disconnectConnectorAccount(card, account, confirm)
    } == true

    private fun checkReportClient(origin: CompanionClient, epoch: Long) {
        synchronized(pairedReadLock) {
            if (client !== origin || clientEpoch.value != epoch) throw CancellationException("Report session changed")
        }
    }

    suspend fun reportOffers(botId: String, epoch: Long): List<BusinessReportOffer> =
        requestCurrent(quietly = true) { origin ->
            if (clientEpoch.value != epoch) emptyList()
            else origin.reportOffers(botId) { checkReportClient(origin, epoch) }
        } ?: emptyList()

    suspend fun saveReport(draft: BusinessReportDraft, epoch: Long): Boolean = requestCurrent(quietly = true) { origin ->
        if (clientEpoch.value != epoch) false
        else origin.saveReport(draft) { checkReportClient(origin, epoch) }.let { report -> report.botId == draft.botId && !report.enabled }
    } == true

    suspend fun loadRoutines(): RoutinesResponse = requestCurrent { it.routines() } ?: RoutinesResponse(emptyList(), emptyList())

    suspend fun botMemoryUsage(botId: String, connectionId: String? = _connection.value?.id,
                               epoch: Long = clientEpoch.value, streamEpoch: Long = pairedReadStreamEpoch.value): BotMemoryUsage? =
        pairedInventoryRead(connectionId, epoch, streamEpoch, { connection ->
            mayReadBotMemoryUsage(connection) && _state.value.bots.any { it.id == botId && it.hidden != true }
        }) { origin, confirm -> origin.botMemoryUsage(botId, confirm) }

    fun installedSkillsScope(botId: String): InstalledSkillsScope? = synchronized(pairedReadLock) {
        val current = _connection.value ?: return@synchronized null
        val selected = _state.value.bot(botId) ?: return@synchronized null
        if (!pairedScopeMatchesLocked(current.id) || current.pairedWithServer || token.isNullOrBlank() ||
            token?.startsWith("sb_mobile_") == true || selected.hidden == true) return@synchronized null
        InstalledSkillsScope(botId, current.id, clientEpoch.value, pairedReadStreamEpoch.value)
    }

    fun installedSkillsIsCurrent(scope: InstalledSkillsScope): Boolean = installedSkillsScope(scope.botId) == scope

    suspend fun loadInstalledSkills(scope: InstalledSkillsScope): InstalledSkillsSummary? {
        val origin = client ?: return null
        return try {
            acceptCurrent(origin) { check(installedSkillsIsCurrent(scope)) }
            val summary = origin.installedSkills(scope.botId)
            acceptCurrent(origin) { summary.takeIf { installedSkillsIsCurrent(scope) } }
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            gate.withLock {
                currentCoroutineContext().ensureActive()
                if ((error as? APIError)?.isUnauthorized == true) revokePairedReadScopeIfCurrent {
                    client === origin && pairedScopeMatchesLocked(scope.connectionId, scope.clientEpoch, scope.streamEpoch)
                }
            }
            null
        }
    }

    val workspaceResourceScope: WorkspaceResourceScope?
        get() = synchronized(pairedReadLock) {
            val bound = _connection.value ?: return@synchronized null
            if (_restoreState.value != RestoreState.Ready || !pairedScopeMatchesLocked(bound.id) ||
                (bound.pairedWithServer && bound.serverScopes?.contains("admin") != true)) return@synchronized null
            WorkspaceResourceScope(bound.id, _clientEpoch.value, _pairedReadStreamEpoch.value)
        }

    fun allowsWorkspaceResources(scope: WorkspaceResourceScope, botId: String? = null): Boolean =
        scope.permits(workspaceResourceScope, botId, state.value.bots.filter { it.hidden != true }.map { it.id }.toSet())

    private suspend fun <T> workspaceResourceRequest(
        scope: WorkspaceResourceScope, botId: String? = null,
        operation: suspend (CompanionClient, suspend () -> Unit) -> T,
    ): T? = pairedInventoryRead(scope.connectionId, scope.clientEpoch, scope.liveEpoch, { connection ->
        connection != null && !connection.isMobileAccount &&
            (!connection.pairedWithServer || connection.serverScopes?.contains("admin") == true) &&
            allowsWorkspaceResources(scope, botId)
    }, request = operation)

    suspend fun loadWorkspaceSkills(botId: String, scope: WorkspaceResourceScope): WorkspaceSkills? =
        workspaceResourceRequest(scope, botId) { origin, confirm -> origin.workspaceSkills(botId, confirm) }

    suspend fun loadWorkspaceMemoryCapacity(botId: String, scope: WorkspaceResourceScope): WorkspaceMemoryCapacity? =
        workspaceResourceRequest(scope, botId) { origin, confirm -> origin.workspaceMemoryCapacity(botId, confirm) }

    suspend fun loadWorkspaceVaultIndex(scope: WorkspaceResourceScope): WorkspaceVaultIndex? =
        workspaceResourceRequest(scope) { origin, confirm -> origin.workspaceVaultIndex(confirm) }

    suspend fun loadOverview(botId: String): BotOverview? = requestCurrent { it.overview(botId) }

    suspend fun loadRoutineRunAvailability(): RoutineRunAvailability? = requestCurrent { origin ->
        coroutineScope {
            val config = async { origin.config() }
            val instances = async { origin.instances() }
            RoutineRunAvailability(config.await(), instances.await())
        }
    }

    suspend fun saveRoutine(input: RoutineInput, id: String?): Routine? = requestCurrent {
        if (id == null) it.createRoutine(input) else it.updateRoutine(id, input)
    }

    suspend fun setRoutineEnabled(routine: Routine, enabled: Boolean): Routine? =
        requestCurrent { it.setRoutineEnabled(routine.id, enabled) }

    suspend fun runRoutine(routine: Routine): RoutineRun? = requestCurrent { it.runRoutine(routine.id) }

    fun providerDiagnosticScope(): RoutineRunScope? = routineRunScope()?.takeIf {
        connection.value?.canReadProviderDiagnostics == true
    }

    suspend fun loadProviderDiagnostics(diagnosticScope: RoutineRunScope): ProviderDiagnostics? {
        val origin = client ?: return null
        if (providerDiagnosticScope() != diagnosticScope || origin.connection.id != diagnosticScope.connectionId) return null
        return requestScopedHostOperation(origin, diagnosticScope, { providerDiagnosticScope() }, quietly = true) {
            acceptCurrent(origin) {
                if (providerDiagnosticScope() != diagnosticScope) throw CancellationException("The originating diagnostics stream changed")
            }
            val result = origin.providerDiagnostics {
                acceptCurrent(origin) {
                    if (providerDiagnosticScope() != diagnosticScope) throw CancellationException("The originating diagnostics stream changed")
                }
            }
            acceptCurrent(origin) {
                if (providerDiagnosticScope() != diagnosticScope) throw CancellationException("The originating diagnostics stream changed")
                result
            }
        }
    }

    suspend fun loadRoutineCalendar(range: RoutineCalendarRange, calendarScope: RoutineRunScope): RoutineCalendarSnapshot? {
        val origin = client ?: return null
        if (routineRunScope() != calendarScope || origin.connection.id != calendarScope.connectionId) return null
        return requestScopedHostOperation(origin, calendarScope, { routineRunScope() }, quietly = true) {
            origin.routineCalendar(range) {
                acceptCurrent(origin) {
                    if (routineRunScope() != calendarScope) throw CancellationException("The originating calendar stream changed")
                }
            }
        }
    }

    suspend fun changeRoutineRun(run: RoutineRun, action: RoutineRunAction, receiptScope: RoutineRunScope): RoutineRun? {
        val origin = client ?: return null
        if (routineRunScope() != receiptScope || origin.connection.id != receiptScope.connectionId || !action.permits(run)) return null
        return requestScopedHostOperation(origin, receiptScope, { routineRunScope() }) {
            acceptCurrent(origin) {
                if (routineRunScope() != receiptScope) throw CancellationException("The originating receipt stream changed")
            }
            val visible = origin.routines {
                acceptCurrent(origin) { if (routineRunScope() != receiptScope) throw CancellationException("The originating receipt stream changed") }
            }.runs
            acceptCurrent(origin) {
                if (routineRunScope() != receiptScope) throw CancellationException("The originating receipt stream changed")
            }
            val current = visible.firstOrNull { it.sameReceipt(run) && action.permits(it) }
                ?: throw APIError.Transport("Could not confirm this action. Refresh and check the source before trying again.")
            val changed = origin.changeRoutineRun(current.id, action) {
                acceptCurrent(origin) {
                    if (routineRunScope() != receiptScope) throw CancellationException("The originating receipt stream changed")
                }
            }
            acceptCurrent(origin) {
                if (routineRunScope() != receiptScope) throw CancellationException("The originating receipt stream changed")
            }
            if (!current.sameReceipt(changed) || !action.acknowledged(changed)) throw APIError.Transport(
                "Could not confirm this action. Refresh and check the source before trying again.",
            )
            changed
        }
    }

    /** Unlike ordinary reads, an error from the same client after a fresh greeting must not change the new live session. */
    private suspend fun <T> requestScopedHostOperation(
        origin: CompanionClient, expected: RoutineRunScope, currentScope: () -> RoutineRunScope?, quietly: Boolean = false,
        request: suspend () -> T,
    ): T? {
        return try {
            acceptCurrent(origin) {
                if (currentScope() != expected) throw CancellationException("The originating host stream changed")
            }
            val result = request()
            acceptCurrent(origin) {
                if (currentScope() != expected) throw CancellationException("The originating host stream changed")
                result
            }
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            currentCoroutineContext().ensureActive()
            gate.withLock {
                currentCoroutineContext().ensureActive()
                if (client === origin && currentScope() == expected) {
                    if ((error as? APIError)?.isUnauthorized == true) {
                        revokePairedReadScopeIfCurrent { client === origin && currentScope() == expected }
                    } else if (!quietly) _actionError.value = error.message
                }
            }
            currentCoroutineContext().ensureActive()
            null
        }
    }

    suspend fun deleteRoutine(routine: Routine): Boolean = requestCurrent { it.deleteRoutine(routine.id); true } ?: false

    suspend fun react(to: Message, inThreadId: String, emoji: String) {
        requestCurrent(apply = { message -> _state.update { it.apply(Frame.MessagePatch(inThreadId, message)) } }) {
            it.toggleReaction(inThreadId, to.id, emoji)
        }
    }

    fun permitsDraftEdit(threadId: String, messageId: String, botId: String, startingWrite: Boolean = true): Boolean {
        val state = _state.value
        if (state.roomOwningTask(threadId) != null) return false
        val bot = state.botForThread(threadId) ?: return false
        val row = state.messages[threadId]?.singleOrNull { it.id == messageId } ?: return false
        val card = row.draftBlock ?: return false
        return bot.id == botId && bot.permitsDraftEdit(_connection.value?.pairedWithServer == false) && row.role == Message.Role.BOT && row.kind == Message.Kind.TEXT &&
            card.botId == botId && (!startingWrite || card.canAdvanceRevision)
    }

    suspend fun saveDraftBlock(threadId: String, messageId: String, botId: String, text: String, scope: DraftBlockRequestScope, baseEditedAt: Double? = null): DraftBlockSaveReceipt? {
        val id = scope.connectionId ?: return null
        val stream = scope.streamEpoch ?: return null
        if (!DraftBlockCardData.accepts(text) || !permitsDraftEdit(threadId, messageId, botId)) return null
        val originClient = client ?: return null
        val receipt = pairedInventoryRead(id, scope.epoch, stream, {
            it?.isMobileAccount == false && permitsDraftEdit(threadId, messageId, botId, startingWrite = false)
        }) { origin, confirm ->
            origin.saveDraftBlock(threadId, messageId, text, baseEditedAt) {
                confirm()
                if (!permitsDraftEdit(threadId, messageId, botId)) throw CancellationException("Draft changed")
            }
        } ?: return null
        return gate.withLock {
            currentCoroutineContext().ensureActive()
            if (client !== originClient || !isCurrentPairedReadScope(id, scope.epoch, stream) ||
                !permitsDraftEdit(threadId, messageId, botId, startingWrite = false)) return@withLock null
            _state.update { it.acceptDraftReceipt(receipt, threadId, messageId) }
            receipt
        }
    }

    suspend fun edit(message: Message, forBot: Bot, text: String) {
        if (client == null) return
        val threadId = forBot.threadId
        val pending = PendingEdit(message.id, text, baseLeafId = _state.value.botForThread(threadId)?.activeLeafId)
        _state.update { it.copy(pendingEdits = it.pendingEdits + (threadId to pending)) }
        try {
            perform { activeClient ->
                val fork = activeClient.edit(forBot.id, message.id, text, threadId, pending.requestId)
                if (fork != null) acceptCurrent(activeClient) {
                    _state.update { it.adoptEdit(fork, threadId, expectedPending = pending) }
                }
            }
        } finally {
            _state.update {
                if (it.pendingEdits[threadId] == pending) it.copy(pendingEdits = it.pendingEdits - threadId) else it
            }
        }
    }

    suspend fun switchVersion(to: Message, forBot: Bot) {
        requestCurrent(apply = { leaf -> _state.update { it.apply(Frame.Thread(forBot.threadId, leaf)) } }) {
            it.setActiveBranch(forBot.id, to.id, forBot.threadId)
        }
    }

    suspend fun export(threadId: String, format: String): ExportedTranscript? {
        val connection = _connection.value ?: return null
        val active = client ?: return null
        if (active.connection.id != connection.id || active.hasAccountExportSession != connection.isMobileAccount) return null
        val exported = if (active.hasAccountExportSession) {
            requestCurrent {
                if (it !== active || !it.hasAccountExportSession) throw CancellationException("Account changed")
                it.export(threadId, format)
            }
        } else {
            pairedInventoryRead(connection.id, _clientEpoch.value, _pairedReadStreamEpoch.value, {
                val snapshot = _state.value
                it?.isMobileAccount == false &&
                    (snapshot.botForThread(threadId) != null || snapshot.roomOwningTask(threadId) != null)
            }, onFailure = { _actionError.value = TRANSCRIPT_SHARE_FAILED }) { origin, confirm ->
                origin.export(threadId, format, confirm)
            }
        } ?: return null
        return ExportedTranscript(exported.data, exported.filename, exported.contentType)
    }

    private suspend fun <T> acceptCurrent(origin: CompanionClient, accept: () -> T): T {
        currentCoroutineContext().ensureActive()
        return gate.withLock {
            if (client !== origin) throw CancellationException("The originating computer changed")
            accept()
        }
    }

    private suspend fun <T> requestCurrent(
        origin: CompanionClient? = client,
        quietly: Boolean = false,
        apply: (T) -> Unit = {},
        streamEpoch: Long? = null,
        request: suspend (CompanionClient) -> T,
    ): T? {
        origin ?: return null
        return try {
            acceptCurrent(origin) { Unit }
            val result = request(origin)
            currentCoroutineContext().ensureActive()
            gate.withLock {
                if (client !== origin || (streamEpoch != null && streamEpoch != pairedReadStreamEpoch.value)) null else result.also(apply)
            }
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            gate.withLock {
                if (client === origin) {
                    if ((error as? APIError)?.isUnauthorized == true) markUnauthorized()
                    if (!quietly) _actionError.value = error.message
                }
            }
            currentCoroutineContext().ensureActive()
            null
        }
    }

    private suspend fun perform(quietly: Boolean = false, body: suspend (CompanionClient) -> Unit) {
        val activeClient = client ?: return
        try {
            body(activeClient)
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            gate.withLock {
                if (client !== activeClient) return@withLock
                if (error is APIError && error.isUnauthorized) {
                    markUnauthorized()
                } else if (!quietly) {
                    _actionError.value = error.message
                }
            }
        }
    }

    companion object {
        const val MOBILE_MESSAGE_TOO_LONG = "This text is too long to share. Send a shorter selection."
        const val UNCONFIRMED_SEND_LIMIT = "20 sends are unconfirmed. Check chat history before retrying."
        const val UNCONFIRMED_SEND_MODEL_CHANGED =
            "The previous send is unconfirmed. Check chat history and select the original model to retry."
        const val TRANSCRIPT_SHARE_FAILED = "Could not prepare the transcript for sharing."
        const val STORAGE_UNAVAILABLE_MESSAGE =
            "This phone couldn't read its saved connection just now."
        const val SPENT_QR_MESSAGE =
            "That pairing code was already used. Start pairing again on your computer and rescan the new QR code."
        const val THREAD_GONE_MESSAGE = "That thread is no longer on your computer."

        // A high-entropy QR credential is distinct from a retryable six-digit pairing code.
        fun isQrCredential(credential: String): Boolean =
            credential.startsWith("omb_pair_") ||
                !(credential.length == 6 && credential.all { it in '0'..'9' })
    }
}

fun CompanionState.hasUnreadTail(chat: Chat, tail: String?): Boolean {
    val thread = chat.threadId
    if (!chat.unread || tail.isNullOrBlank() || !hasLoadedPage(thread) || thread in pendingEdits) return false
    val tasks = when (chat) {
        is Chat.BotChat -> {
            val selected = bot(chat.id)?.forTask(thread) ?: return false
            if (!selected.unread || selected.hidden == true) return false
            selected.tasks
        }
        is Chat.RoomChat -> {
            val selected = rooms.singleOrNull { it.id == chat.id }?.forTask(thread) ?: return false
            if (!selected.unread) return false
            selected.tasks
        }
    }
    if (tasks.orEmpty().any { it.threadId == thread && it.heldUnread != null }) return false
    val leaf = if (thread in activeLeafIds) activeLeafIds[thread] else botForThread(thread)?.activeLeafId
    return (leaf == null || leaf == tail) && visibleTranscript(thread).lastOrNull()?.id == tail
}

class PairingInProgressException : IllegalStateException("Another pairing attempt is already in progress.")

/** Thrown when a burned QR credential is presented again. */
class SpentPairingCredentialException : IllegalStateException(Session.SPENT_QR_MESSAGE)

sealed interface ClaudeUpdateResult {
    data class Updated(val version: String) : ClaudeUpdateResult
    data class Failed(val message: String) : ClaudeUpdateResult
}
