package com.openmausbot.companion.ui

import android.view.View
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material3.AlertDialog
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
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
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

internal fun matchesMisa(query: String): Boolean {
    val words = Normalizer.normalize(query, Normalizer.Form.NFD).replace(Regex("\\p{M}+"), "")
    return words.trim().split(Regex("\\s+")).all { "MISA AMIS Ke toan Accounting API".contains(it, ignoreCase = true) }
}

@Composable
internal fun MisaConnectorRow(session: Session, epoch: Long, live: Long) {
    var open by remember(epoch, live) { mutableStateOf(false) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    fun current() = lifecycle.currentState == Lifecycle.State.RESUMED &&
        session.status.value == Session.Status.Live && session.clientEpoch.value == epoch &&
        session.workspaceLiveEpoch.value == live && session.restoreState.value == Session.RestoreState.Ready &&
        session.connection.value != null

    Text("API", color = secondaryTint, fontWeight = FontWeight.SemiBold,
        style = MaterialTheme.typography.labelMedium, modifier = Modifier.semantics { heading() })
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
    AlertDialog(
        onDismissRequest = ::close,
        properties = DialogProperties(securePolicy = SecureFlagPolicy.SecureOn),
        title = { Text(MISA_NAME) },
        text = {
            val dialogView = LocalView.current
            DisposableEffect(dialogView) {
                val previous = dialogView.importantForAutofill
                dialogView.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
                onDispose { dialogView.importantForAutofill = previous }
            }
            CompositionLocalProvider(LocalSaveableStateRegistry provides null) {
                val next = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false, imeAction = ImeAction.Next)
                Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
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
        },
        confirmButton = {
            TextButton(onClick = ::verify, enabled = idle && MisaAccountingAccess.validInput(appId, company, code),
                modifier = Modifier.testTag("misa-test")) { Text(stringResource(R.string.mobile_connect_test)) }
        },
        dismissButton = {
            TextButton(onClick = ::close) { Text(stringResource(if (idle) R.string.ui_close else R.string.ui_cancel)) }
        },
    )
}
