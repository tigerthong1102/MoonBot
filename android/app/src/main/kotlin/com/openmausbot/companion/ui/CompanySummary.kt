package com.openmausbot.companion.ui

import androidx.compose.ui.Alignment
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import com.openmausbot.companion.R
import com.openmausbot.companion.core.CompanyIndex
import com.openmausbot.companion.core.Session
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

@Composable
internal fun CompanySummaryPanel(summary: Session.CompanySummary, lifecycle: Lifecycle, enabled: Boolean) {
    var open by remember { mutableStateOf(false) }
    var index by remember { mutableStateOf<CompanyIndex?>(null) }
    var failed by remember { mutableStateOf(false) }
    var loading by remember { mutableStateOf(false) }
    var ticket by remember { mutableIntStateOf(0) }
    fun clear() {
        ticket++
        open = false
        index = null
        failed = false
        loading = false
    }
    // Company records are not retained while hidden, on a different account, or when the app is backgrounded.
    DisposableEffect(lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_PAUSE || event == Lifecycle.Event.ON_STOP) clear()
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    val request = ticket
    LaunchedEffect(open, request, lifecycle) {
        if (!open || lifecycle.currentState != Lifecycle.State.RESUMED) return@LaunchedEffect
        index = null
        failed = false
        loading = true
        val result = summary.read()
        currentCoroutineContext().ensureActive()
        if (open && request == ticket && lifecycle.currentState == Lifecycle.State.RESUMED) {
            index = result
            failed = result == null
            loading = false
        }
    }
    Column(Modifier.fillMaxWidth().testTag("companySummary").padding(vertical = 8.dp)) {
        if (!open) {
            TextButton(enabled = enabled, onClick = { if (enabled && lifecycle.currentState == Lifecycle.State.RESUMED) { ticket++; open = true } }) {
                Text(stringResource(R.string.company_index_title))
            }
        } else {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.company_index_title), Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                IconButton(onClick = ::clear) {
                    Icon(Icons.Filled.KeyboardArrowUp, contentDescription = stringResource(R.string.ui_hide) + " " +
                        stringResource(R.string.company_index_title))
                }
            }
            Text(stringResource(R.string.company_index_note), style = MaterialTheme.typography.bodySmall)
            if (loading) CircularProgressIndicator()
            if (failed) Text(stringResource(R.string.company_index_unavailable))
            index?.let { value ->
                if (value.reviewOnly) Text(stringResource(R.string.company_index_review_only), style = MaterialTheme.typography.bodySmall)
                if (value.companies.isEmpty()) Text(stringResource(R.string.company_index_empty))
                value.companies.forEach { company ->
                    // Plain text only, not a clickable link and no ID/account information in the UI.
                    Text(company.name, Modifier.padding(vertical = 6.dp))
                }
            }
            TextButton(enabled = enabled && !loading, onClick = { if (!loading && enabled) ticket++ }) { Text(stringResource(R.string.company_index_refresh)) }
        }
    }
}
