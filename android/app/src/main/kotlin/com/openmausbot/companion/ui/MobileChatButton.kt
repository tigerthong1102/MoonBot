package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.material3.Checkbox
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.selection.toggleable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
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
import com.openmausbot.companion.core.MobileAuthFailure
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

internal sealed interface MobileCodeRequestState {
    data object Idle : MobileCodeRequestState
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
internal fun MobileChatButton() {
    val origin = mobileChatOrigin() ?: return
    val connection = remember(origin) { Connection.parse(origin.toString()) } ?: return
    MobileChatEntry(connection)
}

@Composable
internal fun MobileChatEntry(
    connection: Connection,
    requestCode: suspend (String) -> Boolean = { CompanionClient(connection, null).requestMobileCode(it).desktopHandoff },
    requestDevice: suspend (String) -> CompanionClient.MobileDevice = { CompanionClient(connection, null).startMobileDevice(it) },
    dialog: LoginDialogHost = { close, body, confirm, dismiss ->
        MobileFormDialog(stringResource(R.string.mobile_standalone_chat), close, body, confirm, dismiss)
    },
) {
    var showing by rememberSaveable { mutableStateOf(false) }
    var attemptId by rememberSaveable { mutableStateOf(UUID.randomUUID().toString()) }
    val codeRequest: MobileCodeRequestModel = viewModel()
    OutlinedButton(onClick = { showing = true }, modifier = Modifier.fillMaxWidth()) {
        Text(stringResource(R.string.mobile_standalone_chat), textAlign = TextAlign.Center)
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
private fun LoginConsent(checked: Boolean, label: String, change: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp)
            .toggleable(value = checked, role = Role.Checkbox, onValueChange = change),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Checkbox(checked = checked, onCheckedChange = null)
        Text(label, modifier = Modifier.weight(1f))
    }
}

@Composable
internal fun MobileEmailLogin(
    connection: Connection,
    requestCode: suspend (String) -> Boolean,
    requestDevice: suspend (String) -> CompanionClient.MobileDevice,
    codeRequest: MobileCodeRequestModel,
    attemptId: String,
    dialog: LoginDialogHost,
    close: () -> Unit,
) {
    val session = LocalCompanion.current.session
    val scope = rememberCoroutineScope()
    val invalidEmailMessage = stringResource(R.string.mobile_invalid_email)
    val context = LocalContext.current
    var email by rememberSaveable { mutableStateOf("") }
    var code by remember { mutableStateOf("") }
    var handoffAvailable by rememberSaveable { mutableStateOf(false) }
    var allowDrafts by remember { mutableStateOf(false) }
    val browser = LocalUriHandler.current
    var sent by rememberSaveable { mutableStateOf(false) }
    var recoveryEmails by rememberSaveable { mutableStateOf(arrayListOf<String>()) }

    fun rememberRecovery(address: String, handoff: Boolean) {
        recoveryEmails = MobileCodeRecovery.remember(recoveryEmails, address, handoff)
    }
    var verifying by remember { mutableStateOf(false) }
    val requestState = codeRequest.state(attemptId)
    val device = (requestState as? MobileCodeRequestState.Approval)?.device
    val busy = verifying || requestState == MobileCodeRequestState.Pending
    var error by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(requestState) {
        when (val result = requestState) {
            is MobileCodeRequestState.Finished -> if (sent) {
                handoffAvailable = result.handoffAvailable
                rememberRecovery(email, handoffAvailable)
            }
            is MobileCodeRequestState.Failed -> {
                if (sent) {
                    if (result.reason == MobileAuthFailure.RATE_LIMITED) sent = false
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
    dialog(close,
        {
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                val inputStyle = MaterialTheme.typography.bodyLarge.copy(textDirection = TextDirection.Ltr)
                OutlinedTextField(email, { email = it }, enabled = !busy && !sent && device == null, singleLine = true,
                    modifier = Modifier.fillMaxWidth(), textStyle = inputStyle,
                    label = { Text(stringResource(R.string.mobile_email)) }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email))
                val existingHandoff = MobileCodeRecovery.handoff(recoveryEmails, email)
                if (!sent && device == null) {
                    val edition = stringResource(R.string.startupbot_privacy_edition)
                    TextButton(modifier = actionSize, enabled = !busy, onClick = {
                        try { browser.openUri("https://startupbot.ai/$edition/terms/") }
                        catch (_: Exception) { error = context.getString(R.string.mobile_browser_unavailable) }
                    }) { Text(stringResource(R.string.startupbot_account_terms), textAlign = TextAlign.Center) }
                    TextButton(modifier = actionSize, enabled = !busy && email.isNotBlank(), onClick = {
                        if (email.length > 254 || !EMAIL_PATTERN.matches(email.trim())) {
                            error = invalidEmailMessage
                        } else {
                            error = null
                            allowDrafts = false
                            codeRequest.startDevice(attemptId, email.trim(), requestDevice)
                        }
                    }) { Text(stringResource(R.string.mobile_device_login), textAlign = TextAlign.Center) }
                    Text(stringResource(R.string.mobile_legacy_code))
                }
                if (!sent && device == null && existingHandoff != null) {
                    TextButton(modifier = actionSize, enabled = !busy, onClick = {
                        sent = true
                        handoffAvailable = existingHandoff
                        allowDrafts = false
                        error = null
                    }) {
                        Text(stringResource(R.string.mobile_use_existing_code), textAlign = TextAlign.Center)
                    }
                }
                if (sent || device != null) {
                    if (sent) Text(stringResource(R.string.mobile_code_help))
                    if (device?.desktopHandoff ?: handoffAvailable) {
                        LoginConsent(allowDrafts, stringResource(R.string.mobile_allow_drafts)) { allowDrafts = it }
                    }
                    Text(
                        stringResource(R.string.mobile_save_history),
                        modifier = Modifier.fillMaxWidth(),
                        style = MaterialTheme.typography.bodySmall,
                    )
                    val grant = device
                    if (grant != null) {
                        Text(stringResource(R.string.mobile_device_match))
                        Text(grant.code, style = inputStyle, fontFamily = FontFamily.Monospace)
                        TextButton(modifier = actionSize, enabled = !busy, onClick = {
                            try { browser.openUri(grant.browserURL()) }
                            catch (_: Exception) { error = context.getString(R.string.mobile_browser_unavailable) }
                        }) { Text(stringResource(R.string.mobile_device_open), textAlign = TextAlign.Center) }
                    } else {
                        OutlinedTextField(code, { code = it }, enabled = !busy, singleLine = true,
                            modifier = Modifier.fillMaxWidth(), textStyle = inputStyle,
                            label = { Text(stringResource(R.string.mobile_otp)) },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
                    }
                    TextButton(modifier = actionSize, enabled = !busy, onClick = { codeRequest.reset(attemptId); sent = false; code = ""; error = null }) {
                        Text(stringResource(R.string.mobile_change_email), textAlign = TextAlign.Center)
                    }
                }
                error?.let { Text(it) }
            }
        },
        {
            val grant = device
            val signingIn = sent || grant != null
            val canSubmit = !signingIn || grant != null || code.isNotBlank()
            val submit: (Boolean) -> Unit = click@{ allowAI ->
                if (verifying || codeRequest.state(attemptId) == MobileCodeRequestState.Pending || email.isBlank() || !canSubmit) return@click
                if (!signingIn && (email.length > 254 || !EMAIL_PATTERN.matches(email.trim()))) {
                    error = invalidEmailMessage
                    return@click
                }
                error = null
                if (!signingIn) {
                    if (MobileCodeRecovery.handoff(recoveryEmails, email) == null) rememberRecovery(email, false)
                    handoffAvailable = false
                    allowDrafts = false
                    sent = true
                    codeRequest.start(attemptId, email.trim(), requestCode)
                } else {
                    verifying = true
                    scope.launch {
                        try {
                            if (grant == null) {
                                session.signInToMobile(connection, email.trim(), code.trim(), allowDrafts, aiSharing = allowAI)
                                close()
                            } else if (session.finishMobileDevice(connection, email.trim(), grant, allowDrafts, aiSharing = allowAI)) {
                                close()
                            } else {
                                error = context.getString(R.string.mobile_device_pending)
                            }
                        } catch (e: CancellationException) { throw e }
                        catch (e: Exception) {
                            error = context.getString(when {
                                grant != null -> codeRequest.deviceFailure(attemptId, e)
                                e is MobileAuthError -> e.reason.loginMessage()
                                else -> R.string.mobile_auth_unavailable
                            })
                        }
                        finally { verifying = false }
                    }
                }
            }
            val enabled = !busy && email.isNotBlank() && canSubmit
            if (signingIn) {
                Text(stringResource(R.string.startupbot_chat_disclosure), style = MaterialTheme.typography.bodySmall)
                androidx.compose.material3.Button(modifier = actionSize, enabled = enabled, onClick = { submit(true) }) {
                    Text(stringResource(R.string.startupbot_sign_in_with_ai), textAlign = TextAlign.Center)
                }
                TextButton(modifier = actionSize, enabled = enabled, onClick = { submit(false) }) {
                    Text(stringResource(R.string.startupbot_sign_in_without_ai), textAlign = TextAlign.Center)
                }
            } else {
                TextButton(modifier = actionSize, enabled = enabled, onClick = { submit(false) }) {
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

    fun remember(entries: List<String>, address: String, handoff: Boolean): ArrayList<String> {
        val normalized = key(address)
        val pairs = entries.chunked(2).filter { it.size == 2 && it[0] != normalized }.takeLast(15)
        return ArrayList(pairs.flatten() + listOf(normalized, if (handoff) "1" else "0"))
    }
}

private val EMAIL_PATTERN = Regex("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$")

private fun MobileAuthFailure.loginMessage(): Int = when (this) {
    MobileAuthFailure.RATE_LIMITED -> R.string.mobile_auth_rate_limited
    MobileAuthFailure.UNAVAILABLE -> R.string.mobile_auth_unavailable
    MobileAuthFailure.UNVERIFIED_CODE -> R.string.mobile_auth_unverified_code
    MobileAuthFailure.SEND_UNCONFIRMED -> R.string.mobile_code_uncertain
    MobileAuthFailure.SIGN_IN_FAILED -> R.string.mobile_auth_failed
}
