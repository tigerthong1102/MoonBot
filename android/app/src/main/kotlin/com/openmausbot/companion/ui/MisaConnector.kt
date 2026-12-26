package com.openmausbot.companion.ui

import android.content.ClipboardManager
import android.view.View
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material3.Button
import androidx.compose.material3.Surface
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.LocalSaveableStateRegistry
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.SecureFlagPolicy
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.openmausbot.companion.R
import com.openmausbot.companion.core.MisaAccountingAccess
import com.openmausbot.companion.core.Session
import java.text.Normalizer
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

private const val MISA_NAME = "MISA AMIS Kế toán"

internal fun matchesMisa(query: String, financeLabel: String): Boolean {
    fun folded(text: String) = Normalizer.normalize(text, Normalizer.Form.NFD).replace(Regex("\\p{M}+"), "")
    val names = folded("$MISA_NAME Accounting API Finance $financeLabel")
    return folded(query).trim().split(Regex("\\s+")).all { names.contains(it, ignoreCase = true) }
}

internal fun pastedMisaCodes(text: String): List<String>? {
    if (text.length > 9216) return null
    val fields = text.trim().split("\r\n", "\n", "\r", "\t").map { it.trim() }
    return fields.takeIf { it.size == 3 && MisaAccountingAccess.validInput(it[0], it[1], it[2]) }
}

@Composable
private fun MisaSetupHelp(empty: Boolean, current: () -> Boolean, onPaste: (List<String>?) -> Unit) {
    val context = LocalContext.current
    val uriHandler = LocalUriHandler.current
    var failed by remember(empty) { mutableStateOf(false) }
    Text(stringResource(R.string.mobile_connect_paste_hint), style = MaterialTheme.typography.bodySmall)
    Row(verticalAlignment = Alignment.CenterVertically) {
        TextButton(enabled = empty, modifier = Modifier.testTag("misa-paste"), onClick = {
            if (!current()) return@TextButton
            val clip = try {
                context.getSystemService(ClipboardManager::class.java)?.primaryClip
            } catch (_: SecurityException) {
                null
            }
            val text = clip?.takeIf { it.itemCount == 1 }?.getItemAt(0)?.text
            val fields = text?.takeIf { it.length <= 9216 }?.let { pastedMisaCodes(it.toString()) }
            failed = fields == null
            if (current()) onPaste(fields)
        }) { Text(stringResource(android.R.string.paste)) }
        TextButton(enabled = empty, onClick = {
            try {
                uriHandler.openUri("https://helpact.misa.vn/kb/lap-chung-tu-hach-toan-tu-du-lieu-ket-noi-voi-cac-ung-dung-khac-qua-api/")
            } catch (_: IllegalArgumentException) {
                // No browser is installed. The manual fields remain available.
            }
        }) { Text(stringResource(R.string.mobile_connect_help)) }
    }
    if (failed) Text(stringResource(R.string.mobile_connect_paste_error), color = MaterialTheme.colorScheme.error)
}

@Composable
internal fun MisaConnectorRow(session: Session, epoch: Long, live: Long) {
    var open by remember(epoch, live) { mutableStateOf(false) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    fun current() = lifecycle.currentState == Lifecycle.State.RESUMED &&
        session.status.value == Session.Status.Live && session.clientEpoch.value == epoch &&
        session.workspaceLiveEpoch.value == live && session.restoreState.value == Session.RestoreState.Ready &&
        session.connection.value != null

    val action = stringResource(R.string.mobile_connect_test)
    Row(
        modifier = Modifier.fillMaxWidth().heightIn(min = 54.dp).testTag("catalog-misa-api")
            .clickable(role = Role.Button, onClickLabel = action) { if (current()) open = true },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(MISA_NAME, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodyMedium)
            Text(action, color = secondaryTint, style = MaterialTheme.typography.bodySmall)
        }
        Icon(Icons.Filled.Add, contentDescription = null, modifier = Modifier.size(24.dp))
    }
    HorizontalDivider()
    if (open) MisaVerificationDialog(::current) { open = false }
}

@Composable
private fun MisaVerificationDialog(current: () -> Boolean, dismiss: () -> Unit) {
    val scope = rememberCoroutineScope()
    var appId by remember { mutableStateOf("") }
    var company by remember { mutableStateOf("") }
    var code by remember { mutableStateOf("") }
    var outcome by remember { mutableStateOf<Boolean?>(null) }
    var operation by remember { mutableStateOf<Job?>(null) }

    fun clearFields() {
        appId = ""
        company = ""
        code = ""
        outcome = null
    }

    fun close() {
        operation?.cancel()
        operation = null
        clearFields()
        dismiss()
    }

    fun verify() {
        if (operation != null || !current() || !MisaAccountingAccess.validInput(appId, company, code)) return
        val id = appId
        val organization = company
        val credential = code
        clearFields()
        val check = scope.launch(start = CoroutineStart.LAZY) {
            val result = try {
                MisaAccountingAccess.verify(id, organization, credential, current)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                false
            }
            if (isActive && current()) {
                outcome = result
                operation = null
            }
        }
        operation = check
        check.start()
    }

    LifecycleResumeEffect(Unit) {
        onPauseOrDispose { close() }
    }
    val idle = operation == null
    Dialog(
        onDismissRequest = ::close,
        properties = DialogProperties(securePolicy = SecureFlagPolicy.SecureOn, usePlatformDefaultWidth = false),
    ) {
        Surface(Modifier.fillMaxSize()) {
            val dialogView = LocalView.current
            DisposableEffect(dialogView) {
                val previous = dialogView.importantForAutofill
                dialogView.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
                onDispose { dialogView.importantForAutofill = previous }
            }
            CompositionLocalProvider(LocalSaveableStateRegistry provides null) {
                val next = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false, imeAction = ImeAction.Next)
                LoginViewport(
                    modifier = Modifier.fillMaxSize().systemBarsPadding(),
                    confirm = {
                        Button(
                            onClick = ::verify,
                            enabled = idle && MisaAccountingAccess.validInput(appId, company, code),
                            modifier = Modifier.fillMaxWidth().testTag("misa-test"),
                        ) { Text(stringResource(R.string.mobile_connect_test)) }
                    },
                ) {
                    Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            Text(MISA_NAME, modifier = Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
                            TextButton(onClick = ::close) {
                                Text(stringResource(if (idle) R.string.ui_close else R.string.ui_cancel))
                            }
                        }
                        if (idle && outcome != true) {
                            MisaSetupHelp(appId.isEmpty() && company.isEmpty() && code.isEmpty(), current) { fields ->
                                outcome = null
                                if (fields != null) {
                                    appId = fields[0]
                                    company = fields[1]
                                    code = fields[2]
                                }
                            }
                        }
                        SignInSecretField(appId, { appId = it; outcome = null },
                            stringResource(R.string.mobile_connect_app_id), idle, next)
                        SignInSecretField(company, { company = it; outcome = null },
                            stringResource(R.string.mobile_connect_company_code), idle, next)
                        SignInSecretField(code, { code = it; outcome = null },
                            stringResource(R.string.mobile_connect_access_code), idle, next.copy(imeAction = ImeAction.Done))
                        Text(stringResource(R.string.mobile_connect_disclosure), style = MaterialTheme.typography.bodySmall)
                        if (!idle) CircularProgressIndicator()
                        outcome?.let { ok ->
                            Text(stringResource(if (ok) R.string.mobile_connect_verified else R.string.mobile_connect_failed),
                                color = if (ok) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.error)
                        }
                    }
                }
            }
        }
    }
}
