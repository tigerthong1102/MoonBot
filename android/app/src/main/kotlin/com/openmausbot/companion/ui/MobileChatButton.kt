package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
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
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import com.openmausbot.companion.R
import com.openmausbot.companion.core.CompanionClient
import com.openmausbot.companion.core.Connection
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

internal sealed interface MobileCodeRequestState {
    data object Idle : MobileCodeRequestState
    data object Pending : MobileCodeRequestState
    data class Finished(val handoffAvailable: Boolean) : MobileCodeRequestState
    data object Uncertain : MobileCodeRequestState
}

internal class MobileCodeRequestModel : ViewModel() {
    private val attempts = mutableStateMapOf<String, MobileCodeRequestState>()
    private val requests = mutableMapOf<String, Job>()
    private val generations = mutableMapOf<String, Int>()
    private var generation = 0

    fun state(attemptId: String): MobileCodeRequestState = attempts[attemptId] ?: MobileCodeRequestState.Idle

    fun start(attemptId: String, email: String, requestCode: suspend (String) -> Boolean) {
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
                val handoff = requestCode(email)
                if (generations[attemptId] == current) attempts[attemptId] = MobileCodeRequestState.Finished(handoff)
            } catch (error: CancellationException) {
                if (generations[attemptId] == current) attempts[attemptId] = MobileCodeRequestState.Uncertain
                throw error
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
    dialog: LoginDialogHost = { close, body, confirm, dismiss ->
        AlertDialog(onDismissRequest = close, title = { Text(stringResource(R.string.mobile_standalone_chat)) },
            text = body, confirmButton = confirm, dismissButton = dismiss)
    },
) {
    var showing by rememberSaveable { mutableStateOf(false) }
    var attemptId by rememberSaveable { mutableStateOf(UUID.randomUUID().toString()) }
    val codeRequest: MobileCodeRequestModel = viewModel()
    OutlinedButton(onClick = { showing = true }, modifier = Modifier.fillMaxWidth()) {
        Text(stringResource(R.string.mobile_standalone_chat))
    }
    if (showing) MobileEmailLogin(connection, requestCode, codeRequest, attemptId, dialog) {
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
    requestCode: suspend (String) -> Boolean,
    codeRequest: MobileCodeRequestModel,
    attemptId: String,
    dialog: LoginDialogHost,
    close: () -> Unit,
) {
    val session = LocalCompanion.current.session
    val scope = rememberCoroutineScope()
    val invalidEmailMessage = stringResource(R.string.mobile_invalid_email)
    val codeUncertainMessage = stringResource(R.string.mobile_code_uncertain)
    var email by rememberSaveable { mutableStateOf("") }
    var code by remember { mutableStateOf("") }
    var handoffAvailable by rememberSaveable { mutableStateOf(false) }
    var allowDrafts by remember { mutableStateOf(false) }
    var saveHistory by remember { mutableStateOf(false) }
    var sent by rememberSaveable { mutableStateOf(false) }
    var verifying by remember { mutableStateOf(false) }
    val requestState = codeRequest.state(attemptId)
    val busy = verifying || requestState == MobileCodeRequestState.Pending
    var error by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(requestState) {
        when (val result = requestState) {
            is MobileCodeRequestState.Finished -> if (sent) handoffAvailable = result.handoffAvailable
            MobileCodeRequestState.Uncertain -> if (sent) error = codeUncertainMessage
            else -> Unit
        }
    }

    dialog(close,
        {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                OutlinedTextField(email, { email = it }, enabled = !busy && !sent, singleLine = true,
                    label = { Text("Email") }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email))
                if (sent) {
                    Text(stringResource(R.string.mobile_code_help))
                    if (handoffAvailable) {
                        Row(Modifier.toggleable(value = allowDrafts, onValueChange = { allowDrafts = it }),
                            verticalAlignment = Alignment.CenterVertically) {
                            Checkbox(checked = allowDrafts, onCheckedChange = null)
                            Text(stringResource(R.string.mobile_allow_drafts))
                        }
                    }
                    Row(Modifier.toggleable(value = saveHistory, onValueChange = { saveHistory = it }),
                        verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(checked = saveHistory, onCheckedChange = null)
                        Text(stringResource(R.string.mobile_save_history))
                    }
                    OutlinedTextField(code, { code = it }, enabled = !busy, singleLine = true,
                        label = { Text(stringResource(R.string.mobile_otp)) },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
                    TextButton(enabled = !busy, onClick = { codeRequest.reset(attemptId); sent = false; code = ""; error = null }) {
                        Text(stringResource(R.string.mobile_change_email))
                    }
                }
                error?.let { Text(it) }
            }
        },
        {
            TextButton(enabled = !busy && email.isNotBlank() && (!sent || (code.isNotBlank() && saveHistory)), onClick = click@{
                if (verifying || codeRequest.state(attemptId) == MobileCodeRequestState.Pending || email.isBlank() || (sent && (code.isBlank() || !saveHistory))) return@click
                val signingIn = sent
                if (!signingIn && (email.length > 254 || !EMAIL_PATTERN.matches(email.trim()))) {
                    error = invalidEmailMessage
                    return@click
                }
                error = null
                if (!signingIn) {
                    handoffAvailable = false
                    allowDrafts = false
                    saveHistory = false
                    sent = true
                    codeRequest.start(attemptId, email.trim(), requestCode)
                } else {
                    verifying = true
                    scope.launch {
                        try {
                            session.signInToMobile(connection, email.trim(), code.trim(), allowDrafts)
                            close()
                        } catch (e: CancellationException) { throw e }
                        catch (e: Exception) { error = e.localizedMessage }
                        finally { verifying = false }
                    }
                }
            }) { Text(stringResource(if (sent) R.string.mobile_sign_in else R.string.mobile_send_code)) }
        },
        { TextButton(onClick = close) { Text(stringResource(android.R.string.cancel)) } },
    )
}

private val EMAIL_PATTERN = Regex("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$")
