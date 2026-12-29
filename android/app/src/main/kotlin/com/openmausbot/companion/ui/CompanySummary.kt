package com.openmausbot.companion.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import com.openmausbot.companion.R
import com.openmausbot.companion.core.CompanyIndex
import com.openmausbot.companion.core.Session
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

internal fun companyEntryAllowed(mobile: Boolean, planOnly: Boolean, status: Session.Status, attempt: String?) =
    mobile && !planOnly && status == Session.Status.Live && !attempt.isNullOrBlank()

internal sealed interface CompanyAccess {
    class Granted(val scopeKey: String, val read: suspend () -> CompanyIndex?) : CompanyAccess
    data object NotEnabled : CompanyAccess
    data object Failed : CompanyAccess
}

@Composable
internal fun CompanyEntry(session: Session, presented: () -> Boolean) {
    val connection = session.connection.collectAsState().value ?: return
    val epoch = session.clientEpoch.collectAsState().value
    val attempt = session.companyReadScope.collectAsState().value
    val status by session.status.collectAsState()
    val state by session.state.collectAsState()
    if (!companyEntryAllowed(connection.isMobileAccount, state.planOnly, status, attempt)) return
    val active by rememberUpdatedState(presented)
    fun current() = active() && session.clientEpoch.value == epoch && session.companyReadScope.value == attempt &&
        session.connection.value?.let { it.id == connection.id && it.isMobileAccount } == true &&
        session.status.value == Session.Status.Live && !session.state.value.planOnly
    key(session, connection.id, epoch, attempt) {
        CompanySummaryPanel(::current) {
            val zone = ZoneId.systemDefault()
            val since = LocalDate.now(zone).atStartOfDay(zone).toInstant().toEpochMilli()
            val today = session.mobileToday(connection.id, since)
            val summary = today?.company
            when {
                today == null -> CompanyAccess.Failed
                summary == null && today.report.opcAccount == null -> CompanyAccess.NotEnabled
                summary == null -> CompanyAccess.Failed
                summary.greetedAttempt != attempt -> CompanyAccess.Failed
                else -> CompanyAccess.Granted(summary.scopeKey, summary.read)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun CompanySummaryPanel(current: () -> Boolean, authorize: suspend () -> CompanyAccess) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val dictation = LocalCompanion.current.dictation
    val focus = LocalFocusManager.current
    val phase by lifecycle.currentStateAsState()
    var open by remember { mutableStateOf(false) }
    var scopeKey by remember { mutableStateOf<String?>(null) }
    var index by remember { mutableStateOf<CompanyIndex?>(null) }
    var loading by remember { mutableStateOf(true) }
    var notEnabled by remember { mutableStateOf(false) }
    var ticket by remember { mutableIntStateOf(0) }
    var query by remember { mutableStateOf("") }
    fun clear() {
        ticket++
        open = false
        scopeKey = null
        index = null
        loading = true
        notEnabled = false
        query = ""
    }
    // Company records are not retained while hidden, on a different account, or when the app is backgrounded.
    DisposableEffect(lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_PAUSE || event == Lifecycle.Event.ON_STOP) clear()
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    val resumed = phase == Lifecycle.State.RESUMED
    val ink = MaterialTheme.colorScheme.primary
    Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp)
        .clip(MaterialTheme.shapes.medium).background(MaterialTheme.colorScheme.surfaceVariant)
        .testTag("my-company").clickable(enabled = resumed && !open, role = Role.Button) {
            if (!open && lifecycle.currentState == Lifecycle.State.RESUMED && current()) {
                dictation.stop()
                focus.clearFocus()
                ticket++
                open = true
            }
        }.heightIn(min = 48.dp).padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Canvas(Modifier.size(22.dp)) {
            val u = size.minDimension / 24f
            drawRect(ink, Offset(5*u, 3*u), Size(14*u, 18*u), style = Stroke(1.8f*u))
            for (y in listOf(6, 11)) for (x in listOf(8, 13)) drawRect(ink, Offset(x*u, y*u), Size(3*u, 2.5f*u))
            drawRect(ink, Offset(10*u, 16*u), Size(4*u, 5*u))
            drawLine(ink, Offset(2*u, 21*u), Offset(22*u, 21*u), 1.8f*u)
        }
        Text(stringResource(R.string.company_index_title), Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null)
    }
    if (!open) return
    if (!resumed || !current()) {
        LaunchedEffect(Unit) { clear() }
        return
    }
    val request = ticket
    fun visible() = open && request == ticket && lifecycle.currentState == Lifecycle.State.RESUMED && current()
    LaunchedEffect(open, request, lifecycle) {
        if (!visible()) return@LaunchedEffect
        loading = true
        index = null
        val response = try {
            val access = authorize()
            currentCoroutineContext().ensureActive()
            if (!visible()) return@LaunchedEffect
            when (access) {
                CompanyAccess.NotEnabled -> {
                    notEnabled = true
                    query = ""
                    null
                }
                CompanyAccess.Failed -> null
                is CompanyAccess.Granted -> {
                    if (scopeKey != null && scopeKey != access.scopeKey) {
                        clear()
                        return@LaunchedEffect
                    }
                    scopeKey = access.scopeKey
                    access.read()
                }
            }
        } catch (cancelled: CancellationException) {
            currentCoroutineContext().ensureActive()
            null
        }
        currentCoroutineContext().ensureActive()
        if (visible()) {
            index = response
            loading = false
        }
    }
    ModalBottomSheet(onDismissRequest = ::clear, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().testTag("companySummary").imePadding().padding(horizontal = 20.dp)) {
            DismissibleSheetTitle(stringResource(R.string.company_index_title), ::clear)
            val sheetFocus = LocalFocusManager.current
            val page = index
            val companies = page?.companies.orEmpty()
            val labels = remember(companies) { NewGroupRules.companyLabels(companies) }
            val matches = remember(companies, query) {
                companies.filter { NewGroupRules.matchesLabel(labels.getValue(it.id), query) }
            }
            LazyColumn(Modifier.fillMaxWidth().weight(1f, fill = false).testTag("company-list"),
                contentPadding = PaddingValues(vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (page != null && (companies.size > 1 || query.isNotEmpty())) item(key = "search") {
                    OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth(),
                        label = { Text(stringResource(R.string.ui_search) + " · " + stringResource(R.string.company_index_title)) },
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                        keyboardActions = KeyboardActions(onSearch = { sheetFocus.clearFocus() }),
                        singleLine = true)
                }
                if (notEnabled) item {
                    Text(stringResource(R.string.company_index_not_enabled))
                } else item(key = "refresh") {
                    TextButton(enabled = !loading, onClick = {
                        if (!loading && visible()) {
                            sheetFocus.clearFocus()
                            ticket++
                        }
                    }) { Text(stringResource(R.string.company_index_refresh)) }
                }
                item(key = "note") { Text(stringResource(R.string.company_index_note), style = MaterialTheme.typography.bodySmall) }
                if (loading) item { CircularProgressIndicator() }
                if (!loading && !notEnabled && page == null) item { Text(stringResource(R.string.company_index_unavailable)) }
                if (page?.reviewOnly == true) item {
                    Text(stringResource(R.string.company_index_review_only), style = MaterialTheme.typography.bodySmall)
                }
                if (page != null && matches.isEmpty()) item {
                    Text(stringResource(if (companies.isEmpty()) R.string.company_index_empty else R.string.ui_nothing_matches))
                }
                items(matches, key = { "company-" + it.id }) { company ->
                    Text(labels.getValue(company.id), Modifier.padding(vertical = 6.dp))
                }
            }
        }
    }
}
