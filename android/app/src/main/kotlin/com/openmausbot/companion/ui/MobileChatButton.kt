package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Button
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import com.openmausbot.companion.R
import com.openmausbot.companion.core.CompanionClient
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.MobileAuthError
import com.openmausbot.companion.core.NativeAccountLogin
import com.openmausbot.companion.core.MobileAuthFailure
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

internal sealed interface MobileCodeRequestState {
    data object Idle : MobileCodeRequestState
    data object Legacy : MobileCodeRequestState
    data object Pending : MobileCodeRequestState
    class Approval(val device: CompanionClient.MobileDevice) : MobileCodeRequestState
    data class Finished(val handoffAvailable: Boolean) : MobileCodeRequestState
    data class Failed(val reason: MobileAuthFailure) : MobileCodeRequestState
    data object Uncertain : MobileCodeRequestState
}

internal class MobileCodeRequestModel : ViewModel() {
    private val attempts = mutableStateMapOf<String, MobileCodeRequestState>()
    private val requests = mutableMapOf<String, Job>()
    private val generations = mutableMapOf<String, Int>()
    private var generation = 0

    fun state(attemptId: String): MobileCodeRequestState = attempts[attemptId] ?: MobileCodeRequestState.Idle

    fun start(attemptId: String, email: String, requestCode: suspend (String) -> Boolean) =
        launchAttempt(attemptId) { MobileCodeRequestState.Finished(requestCode(email)) }

    // Probe the configured gateway without sending the address. Only older
    // gateways lacking the issuer route may receive a private code request.
    fun startEmail(attemptId: String, email: String, issuer: suspend () -> String,
        request: suspend (String) -> CompanionClient.MobileDevice) = launchAttempt(attemptId) {
        try {
            issuer()
        } catch (error: MobileAuthError) {
            if (error.code == 401 || error.code == 404) return@launchAttempt MobileCodeRequestState.Legacy
            throw error
        }
        MobileCodeRequestState.Approval(request(email))
    }

    fun startDevice(attemptId: String, email: String, request: suspend (String) -> CompanionClient.MobileDevice) =
        launchAttempt(attemptId) { MobileCodeRequestState.Approval(request(email)) }

    fun deviceFailure(attemptId: String, error: Exception): Int {
        if (error !is MobileAuthError) return R.string.mobile_auth_unavailable
        if (error.code == 401 || error.code == 410) {
            reset(attemptId)
            return R.string.mobile_device_expired
        }
        return if (error.reason == MobileAuthFailure.RATE_LIMITED) R.string.mobile_auth_rate_limited else R.string.mobile_auth_unavailable
    }

    private fun launchAttempt(attemptId: String, work: suspend () -> MobileCodeRequestState) {
        if (state(attemptId) == MobileCodeRequestState.Pending) return
        if (!attempts.containsKey(attemptId) && attempts.size >= 8) {
            val completed = attempts.entries.firstOrNull { it.value != MobileCodeRequestState.Pending }?.key
            reset(completed ?: attempts.keys.first())
        }
        val current = ++generation
        generations[attemptId] = current
        attempts[attemptId] = MobileCodeRequestState.Pending
        val request = viewModelScope.launch(start = CoroutineStart.LAZY) {
            try {
                val result = work()
                if (generations[attemptId] == current) attempts[attemptId] = result
            } catch (error: CancellationException) {
                if (generations[attemptId] == current) attempts[attemptId] = MobileCodeRequestState.Uncertain
                throw error
            } catch (error: MobileAuthError) {
                if (generations[attemptId] == current) attempts[attemptId] = MobileCodeRequestState.Failed(error.reason)
            } catch (_: Exception) {
                if (generations[attemptId] == current) attempts[attemptId] = MobileCodeRequestState.Uncertain
            } finally {
                if (generations[attemptId] == current) requests.remove(attemptId)
            }
        }
        requests[attemptId] = request
        request.start()
    }

    fun reset(attemptId: String) {
        generations.remove(attemptId)
        requests.remove(attemptId)?.cancel()
        attempts.remove(attemptId)
    }
}

@Composable
internal fun mobileChatOrigin() = personalInboxOrigin(stringResource(R.string.startupbot_mobile_origin))

@Composable
internal fun MobileChatButton(hasHomeDraft: () -> Boolean = { false }) {
    val origin = mobileChatOrigin() ?: return
    val connection = remember(origin) { Connection.parse(origin.toString()) } ?: return
    MobileChatEntry(connection, hasHomeDraft = hasHomeDraft)
}

@Composable
internal fun MobileChatEntry(
    connection: Connection,
    requestCode: (suspend (String) -> Boolean)? = null,
    requestDevice: suspend (String) -> CompanionClient.MobileDevice = { CompanionClient(connection, null).startMobileDevice(it) },
    hasHomeDraft: () -> Boolean = { false },
    dialog: LoginDialogHost = { close, body, confirm, dismiss ->
        MobileFormDialog(stringResource(R.string.ui_startupbot), close, body, confirm, dismiss, pinLogin = true)
    },
) {
    var showing by rememberSaveable { mutableStateOf(false) }
    var attemptId by rememberSaveable { mutableStateOf(UUID.randomUUID().toString()) }
    val codeRequest: MobileCodeRequestModel = viewModel()
    var confirmSignIn by remember(connection) { mutableStateOf(false) }
    if (confirmSignIn) DiscardEditsDialog(onCancel = { confirmSignIn = false }, onDiscard = {
        confirmSignIn = false
        showing = true
    })
    if (!showing) OutlinedButton(onClick = {
        if (hasHomeDraft()) confirmSignIn = true else showing = true
    }, modifier = Modifier.fillMaxWidth()) {
        Text(stringResource(R.string.mobile_device_login), textAlign = TextAlign.Center)
    }
    if (showing) MobileEmailLogin(connection, requestCode, requestDevice, codeRequest, attemptId, dialog) {
        codeRequest.reset(attemptId)
        showing = false
        attemptId = UUID.randomUUID().toString()
    }
}

internal typealias LoginDialogHost = @Composable (
    close: () -> Unit,
    body: @Composable () -> Unit,
    confirm: @Composable () -> Unit,
    dismiss: @Composable () -> Unit,
) -> Unit

@Composable
internal fun MobileEmailLogin(
    connection: Connection,
    requestCode: (suspend (String) -> Boolean)?,
    requestDevice: suspend (String) -> CompanionClient.MobileDevice,
    codeRequest: MobileCodeRequestModel,
    attemptId: String,
    dialog: LoginDialogHost,
    onConnect: (() -> Unit)? = null,
    welcomeFooter: (@Composable () -> Unit)? = null,
    close: () -> Unit,
) {
    val session = LocalCompanion.current.session
    val scope = rememberCoroutineScope()
    val invalidEmailMessage = stringResource(R.string.mobile_invalid_email)
    val context = LocalContext.current
    var email by rememberSaveable { mutableStateOf("") }
    var invitationCode by rememberSaveable(email) { mutableStateOf("") }
    val editions = remember { Invitation.load(context) }
    val invitation = Invitation.resolve(editions, LocalResources.current.configuration.locales[0].toLanguageTag())
    val referral = NativeAccountLogin.invitationCode(invitationCode)
    val validReferral = referral.isEmpty() || invitation.link(referral).isNotEmpty()
    var code by remember { mutableStateOf("") }
    var handoffAvailable by rememberSaveable { mutableStateOf(false) }
    val browser = LocalUriHandler.current
    var choosing by rememberSaveable { mutableStateOf(false) }
    var sent by rememberSaveable { mutableStateOf(false) }
    var recoveryEmails by rememberSaveable { mutableStateOf(arrayListOf<String>()) }

    fun rememberRecovery(address: String, handoff: Boolean) {
        recoveryEmails = MobileCodeRecovery.remember(recoveryEmails, address, handoff)
    }
    var verifying by remember { mutableStateOf(false) }
    val requestState = codeRequest.state(attemptId)
    val device = (requestState as? MobileCodeRequestState.Approval)?.device
    var passwordMode by rememberSaveable { mutableStateOf(false) }
    val account = remember(device, passwordMode) { AccountPasswordForm() }
    var preparedProof by remember(account) { mutableStateOf<PreparedAccountProof?>(null) }
    var proofFailed by remember(account) { mutableStateOf(false) }
    var proofAttempt by remember(account) { mutableStateOf(0) }
    var nativeSent by rememberSaveable(device) { mutableStateOf(false) }
    val signingIn = sent || ((nativeSent || passwordMode) && device != null)
    val busy = verifying || requestState == MobileCodeRequestState.Pending
    var error by remember { mutableStateOf<String?>(null) }

    fun privateCode(request: suspend (String) -> Boolean) {
        if (MobileCodeRecovery.handoff(recoveryEmails, email) == null) rememberRecovery(email, false)
        handoffAvailable = false
        sent = true
        codeRequest.start(attemptId, email.trim(), request)
    }

    LaunchedEffect(requestState) {
        when (val result = requestState) {
            MobileCodeRequestState.Legacy -> privateCode {
                CompanionClient(connection, null).requestMobileCode(it).desktopHandoff
            }
            is MobileCodeRequestState.Finished -> if (sent) {
                handoffAvailable = result.handoffAvailable
                rememberRecovery(email, handoffAvailable)
            }
            is MobileCodeRequestState.Failed -> {
                if (sent && (result.reason == MobileAuthFailure.BROWSER_REQUIRED || result.reason == MobileAuthFailure.CODE_DENIED)) {
                    sent = false
                    code = ""
                    handoffAvailable = false
                    recoveryEmails = MobileCodeRecovery.forget(recoveryEmails, email)
                    if (result.reason == MobileAuthFailure.BROWSER_REQUIRED) {
                        // Private email codes and public accounts use different endpoints.
                        passwordMode = false
                        codeRequest.startDevice(attemptId, email.trim(), requestDevice)
                        return@LaunchedEffect
                    }
                    choosing = false
                    error = context.getString(R.string.mobile_auth_unavailable)
                } else if (sent) {
                    if (result.reason == MobileAuthFailure.RATE_LIMITED) { sent = false; choosing = false }
                    else rememberRecovery(email, false)
                    error = context.getString(result.reason.loginMessage())
                } else {
                    error = context.getString(if (result.reason == MobileAuthFailure.RATE_LIMITED)
                        R.string.mobile_auth_rate_limited else R.string.mobile_auth_unavailable)
                }
                codeRequest.reset(attemptId)
            }
            MobileCodeRequestState.Uncertain -> if (sent) {
                rememberRecovery(email, false)
                error = context.getString(R.string.mobile_code_uncertain)
            } else {
                error = context.getString(R.string.mobile_auth_unavailable)
                codeRequest.reset(attemptId)
            }
            else -> Unit
        }
    }

    val actionSize = Modifier.fillMaxWidth().heightIn(min = 48.dp)
    @Composable
    fun accountTerms() {
        val edition = stringResource(R.string.startupbot_privacy_edition)
        TextButton(modifier = actionSize, enabled = !busy, onClick = {
            try { browser.openUri("https://startupbot.ai/$edition/terms/") }
            catch (_: Exception) { error = context.getString(R.string.mobile_browser_unavailable) }
        }) { Text(stringResource(R.string.startupbot_account_terms), textAlign = TextAlign.Center,
            color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall) }
    }

    dialog(close,
        {
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                val inputStyle = MaterialTheme.typography.bodyLarge.copy(textDirection = TextDirection.Ltr)
                if (!choosing && !sent && device == null) {
                    val emailFocus = remember { FocusRequester() }
                    val invalid = error == invalidEmailMessage
                    if (onConnect != null) Text(stringResource(R.string.ui_login_signup_email), style = MaterialTheme.typography.bodyMedium)
                    OutlinedTextField(email, { email = it; error = null }, enabled = !busy, singleLine = true,
                        modifier = Modifier.fillMaxWidth().focusRequester(emailFocus), textStyle = inputStyle,
                        isError = invalid,
                        supportingText = if (invalid) ({ Text(invalidEmailMessage, Modifier.semantics { liveRegion = LiveRegionMode.Polite }) }) else null,
                        shape = loginFieldShape,
                        label = { Text(stringResource(if (onConnect == null) R.string.mobile_email else R.string.ui_login_your_email)) },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email))
                    Button(modifier = Modifier.fillMaxWidth().heightIn(min = CompanionSpacing.primaryControl), enabled = !busy && email.isNotBlank(), onClick = {
                        if (email.length > 254 || !EMAIL_PATTERN.matches(email.trim())) {
                            error = invalidEmailMessage
                        } else {
                            error = null
                            choosing = true
                        }
                    }, colors = androidx.compose.material3.ButtonDefaults.buttonColors(
                        containerColor = MaterialTheme.colorScheme.onSurface, contentColor = MaterialTheme.colorScheme.surface,
                        disabledContainerColor = MaterialTheme.colorScheme.surfaceContainerHighest,
                        disabledContentColor = MaterialTheme.colorScheme.onSurfaceVariant)) {
                        Text(stringResource(R.string.mobile_device_login), textAlign = TextAlign.Center,
                            fontSize = CompanionType.title, fontWeight = FontWeight.Bold)
                    }
                    if (onConnect != null) ProviderChoices(onConnect) { emailFocus.requestFocus() }
                    accountTerms()
                    if (welcomeFooter != null) {
                        Box(Modifier.fillMaxWidth(), contentAlignment = androidx.compose.ui.Alignment.Center) { welcomeFooter() }
                    }
                } else {
                    Text(email.trim())
                    if (!sent && device == null) {
                        fun start(password: Boolean) {
                            if (busy || codeRequest.state(attemptId) == MobileCodeRequestState.Pending) return
                            passwordMode = password
                            error = null
                            when {
                                password -> codeRequest.startDevice(attemptId, email.trim(), requestDevice)
                                requestCode != null -> privateCode(requestCode)
                                else -> codeRequest.startEmail(attemptId, email.trim(),
                                    { CompanionClient(connection, null).mobileSecurityURL() }, requestDevice)
                            }
                        }
                        Button(modifier = actionSize, enabled = !busy, onClick = { start(false) }) {
                            Text(stringResource(R.string.mobile_otp), textAlign = TextAlign.Center)
                        }
                        OutlinedButton(modifier = actionSize, enabled = !busy, onClick = { start(true) }) {
                            Text(stringResource(R.string.mobile_native_password), textAlign = TextAlign.Center)
                        }
                    }
                    TextButton(modifier = actionSize, enabled = !busy, onClick = {
                        codeRequest.reset(attemptId)
                        choosing = false
                        passwordMode = false
                        sent = false
                        code = ""
                        error = null
                    }) { Text(stringResource(R.string.mobile_change_email), textAlign = TextAlign.Center) }
                }
                val existingHandoff = MobileCodeRecovery.handoff(recoveryEmails, email)
                if (!sent && device == null && existingHandoff != null) {
                    TextButton(modifier = actionSize, enabled = !busy, onClick = {
                        sent = true
                        handoffAvailable = existingHandoff
                        error = null
                    }) {
                        Text(stringResource(R.string.mobile_use_existing_code), textAlign = TextAlign.Center)
                    }
                }
                if (device != null && !nativeSent && !passwordMode) {
                    OutlinedTextField(invitationCode, { invitationCode = it; error = null },
                        isError = !validReferral,
                        label = { Text(invitation["refLabel"], style = MaterialTheme.typography.bodySmall) },
                        colors = androidx.compose.material3.OutlinedTextFieldDefaults.colors(
                            unfocusedBorderColor = MaterialTheme.colorScheme.outlineVariant,
                            unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerLow,
                            unfocusedTextColor = MaterialTheme.colorScheme.onSurfaceVariant),
                        enabled = !busy, singleLine = true, modifier = Modifier.fillMaxWidth(),
                        keyboardOptions = KeyboardOptions(autoCorrectEnabled = false,
                            capitalization = androidx.compose.ui.text.input.KeyboardCapitalization.Characters))
                    if (!validReferral) {
                        Text("A–Z · 0–9  (10)  /  a–f · 0–9  (24)", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                    } else if (referral.isNotEmpty()) {
                        Text(invitation["refNotice"], style = MaterialTheme.typography.bodySmall)
                    }
                }
                if (device != null && (!nativeSent || passwordMode) && account.confirmation == null && !busy) {
                    LaunchedEffect(account, proofAttempt) {
                        try {
                            val started = android.os.SystemClock.elapsedRealtime()
                            preparedProof = PreparedAccountProof(account.proof(), started)
                        } catch (e: CancellationException) {
                            throw e
                        } catch (_: NativeAccountLogin.Failure) {
                            proofFailed = true
                        }
                    }
                    if (proofFailed) {
                        TextButton(onClick = { proofFailed = false; proofAttempt++ }) {
                            Text(stringResource(R.string.mobile_native_retry))
                        }
                    }
                }
                account.pending?.let { result ->
                    androidx.compose.material3.CircularProgressIndicator()
                    androidx.compose.runtime.key(result) { HumanCheck(result) }
                }
                if (signingIn) {
                    if (account.confirmation == null) {
                        val label = when {
                            account.needsFactor -> R.string.mobile_native_factor
                            passwordMode -> R.string.mobile_native_password
                            else -> R.string.mobile_otp
                        }
                        val value = when {
                            account.needsFactor -> account.factor
                            passwordMode -> account.password
                            else -> code
                        }
                        SignInSecretField(value, {
                            if (account.needsFactor) account.factor = it
                            else if (passwordMode) account.password = it
                            else code = buildString {
                                for (character in it) {
                                    append(character.digitToIntOrNull()?.digitToChar() ?: character)
                                }
                            }
                            error = null
                        }, enabled = !busy, label = stringResource(label),
                            options = KeyboardOptions(keyboardType =
                                if (!account.needsFactor && !passwordMode) KeyboardType.NumberPassword else KeyboardType.Password))
                    }
                }
                error?.takeUnless { !choosing && !sent && device == null && it == invalidEmailMessage }?.let {
                    Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = MaterialTheme.colorScheme.error)
                }
            }
        },
        {
            val grant = device
            val canSubmit = when {
                account.confirmation != null -> true
                grant != null && (!signingIn || passwordMode) && preparedProof == null -> false
                grant != null && !signingIn -> validReferral
                passwordMode && account.password.length !in 1..128 -> false
                account.needsFactor -> account.factor.isNotBlank()
                passwordMode -> true
                else -> code.trim().let { it.length == 8 && it.all { digit -> digit in '0'..'9' } }
            }
            val enabled = !busy && canSubmit
            // Only Privacy can enable account AI sharing. Sign-in never grants it.
            fun submit() {
                if (verifying || !enabled || (!signingIn && grant == null)) return
                val prepared = preparedProof
                preparedProof = null
                proofAttempt++
                verifying = true
                error = null
                scope.launch {
                    try {
                        if (grant == null) {
                            session.signInToMobile(connection, email.trim(), code.trim(), handoffAvailable, aiSharing = false)
                            close()
                        } else {
                            val login = NativeAccountLogin()
                            val proof = prepared?.resolve(android.os.SystemClock.elapsedRealtime()) { account.proof() }
                            if (!signingIn) {
                                val delivery = login.send(email.trim(), grant, checkNotNull(proof), referral)
                                if (delivery == NativeAccountLogin.Delivery.UNCONFIRMED) {
                                    error = context.getString(R.string.mobile_code_uncertain)
                                }
                                nativeSent = true
                                return@launch
                            }
                            if (account.confirmation == null) {
                                val next = login.confirm(email.trim(), grant, code.trim(), account.password, account.factor.trim(),
                                    if (passwordMode) checkNotNull(proof) else null, referral)
                                if (next == NativeAccountLogin.Challenge.AUTHENTICATOR) {
                                    account.needsFactor = true
                                    return@launch
                                }
                                account.confirmation = next
                                if (next == NativeAccountLogin.Challenge.APPROVED) {
                                    account.password = ""
                                    account.factor = ""
                                    code = ""
                                }
                            }
                            // A transient poll error leaves this step active for the next Sign in.
                            val outcome = account.confirmation ?: return@launch
                            val signedIn = outcome.exchange {
                                session.finishMobileDevice(connection, email.trim(), grant, grant.desktopHandoff, aiSharing = false)
                            }
                            if (!signedIn) {
                                account.confirmation = null
                                throw NativeAccountLogin.Failure(NativeAccountLogin.Reason.UNAVAILABLE)
                            }
                            close()
                        }
                    } catch (e: CancellationException) { throw e }
                    catch (e: Exception) {
                        error = context.getString(when {
                            grant != null -> {
                                if ((e as? NativeAccountLogin.Failure)?.reason == NativeAccountLogin.Reason.EXPIRED) {
                                    codeRequest.reset(attemptId)
                                }
                                if (e is MobileAuthError) codeRequest.deviceFailure(attemptId, e) else account.failure(e)
                            }
                            e is MobileAuthError -> e.reason.loginMessage()
                            else -> R.string.mobile_auth_unavailable
                        })
                    } finally { verifying = false }
                }
            }
            if (signingIn) {
                accountTerms()
                Button(modifier = Modifier.fillMaxWidth().heightIn(min = CompanionSpacing.primaryControl),
                    enabled = enabled, onClick = { submit() }) {
                    Text(
                        stringResource(R.string.mobile_sign_in),
                        fontWeight = if (enabled) FontWeight.Bold else FontWeight.Medium,
                        textAlign = TextAlign.Center,
                    )
                }
            } else if (grant != null) {
                Button(modifier = actionSize, enabled = enabled, onClick = { submit() }) {
                    Text(stringResource(R.string.mobile_send_code), textAlign = TextAlign.Center)
                }
            }
        },
        { TextButton(modifier = actionSize, onClick = close) { Text(stringResource(android.R.string.cancel), textAlign = TextAlign.Center) } },
    )
}

@Composable
internal fun MobileSecurityButton(connection: Connection) {
    val origin = mobileChatOrigin() ?: return
    val gateway = remember(origin) { Connection.parse(origin.toString()) } ?: return
    if (gateway.activeEndpoint?.url != connection.activeEndpoint?.url) return
    val browser = LocalUriHandler.current
    val scope = rememberCoroutineScope()
    var opening by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    TextButton(enabled = !opening, onClick = {
        opening = true
        failed = false
        scope.launch {
            try { browser.openUri(CompanionClient(gateway, null).mobileSecurityURL()) }
            catch (e: CancellationException) { throw e }
            catch (_: Exception) { failed = true }
            finally { opening = false }
        }
    }) { Text(stringResource(R.string.mobile_account_security)) }
    if (failed) Text(stringResource(R.string.mobile_auth_unavailable))
}

internal object MobileCodeRecovery {
    private fun key(address: String) = address.trim().lowercase(java.util.Locale.ROOT)

    fun handoff(entries: List<String>, address: String): Boolean? = entries.chunked(2)
        .firstOrNull { it.size == 2 && it[0] == key(address) }?.get(1)?.let { it == "1" }

    fun forget(entries: List<String>, address: String): ArrayList<String> {
        val normalized = key(address)
        return ArrayList(entries.chunked(2).filter { it.size == 2 && it[0] != normalized }.flatten())
    }

    fun remember(entries: List<String>, address: String, handoff: Boolean): ArrayList<String> =
        ArrayList(forget(entries, address).takeLast(30) + listOf(key(address), if (handoff) "1" else "0"))
}

private val EMAIL_PATTERN = Regex("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$")

private fun MobileAuthFailure.loginMessage(): Int = when (this) {
    MobileAuthFailure.RATE_LIMITED -> R.string.mobile_auth_rate_limited
    MobileAuthFailure.BROWSER_REQUIRED, MobileAuthFailure.CODE_DENIED, MobileAuthFailure.UNAVAILABLE -> R.string.mobile_auth_unavailable
    MobileAuthFailure.UNVERIFIED_CODE -> R.string.mobile_auth_unverified_code
    MobileAuthFailure.SEND_UNCONFIRMED -> R.string.mobile_code_uncertain
    MobileAuthFailure.SIGN_IN_FAILED -> R.string.mobile_auth_failed
}
