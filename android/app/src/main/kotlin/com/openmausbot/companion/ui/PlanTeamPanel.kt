package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Button
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.CompanionClient
import com.openmausbot.companion.core.PlanTeamRequest
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.SavedTeam
import java.text.DateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

private class TeamAccountChanged : Exception()

private fun teamRole(role: String): Int = when (role) {
    "audit" -> R.string.team_audit
    "chief" -> R.string.team_chief
    "salesDesk" -> R.string.team_sales_desk
    "finance" -> R.string.team_finance
    "growth" -> R.string.team_growth
    "operations" -> R.string.team_operations
    "coordinator" -> R.string.team_coordinator
    else -> R.string.team_title
}

internal class PlanTeamDraft {
    val job = mutableStateOf<PlanTeamState?>(null)
    val amendment = mutableStateOf("")
}

@Composable
internal fun PlanTeamPanel(
    session: Session, connectionId: String, plan: CompanionClient.PlanUsage, locale: Locale, isOpen: () -> Boolean,
    model: String, brief: String, sameOwner: (CompanionClient.MobileHistoryScope) -> Boolean, canStart: Boolean, canLoad: Boolean,
    onUsage: (CompanionClient.PlanUsage) -> Unit, draft: PlanTeamDraft, onBusy: (Boolean) -> Unit,
    onChanged: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val sharing by session.mobileSharing.choice.collectAsState()
    val permission = sharing
    fun permitted() = session.mobileSharing.permitsStep(connectionId, permission)
    val guard = remember(session, connectionId) { session.mobileDraftGuard(connectionId) }
    var job by draft.job
    var busy by remember { mutableStateOf(false) }
    var changed by remember { mutableStateOf(false) }
    var checkFailed by remember { mutableStateOf(false) }
    val business = remember(connectionId, plan.period, model) { BusinessSelection() }
    var amendment by draft.amendment
    val taskBrief = if (model.isEmpty()) business.withBrief(brief) else brief

    var save by remember(connectionId, plan.period, model) { mutableStateOf(false) }
    var saved by remember(connectionId, plan.period) { mutableStateOf<List<SavedTeam>?>(null) }
    var owner by remember(connectionId, plan.period) { mutableStateOf<CompanionClient.MobileHistoryScope?>(null) }
    var deleting by remember(connectionId, plan.period) { mutableStateOf<SavedTeam?>(null) }
    var unavailable by remember(connectionId, plan.period) { mutableStateOf(false) }

    fun load(item: SavedTeam? = null, remove: Boolean = false) {
        if (busy || !canLoad || job != null || !isOpen() || guard?.invoke() != true) return
        busy = true
        onBusy(true)
        unavailable = false
        scope.launch {
            try {
                val result = session.mobileAccountRequest(connectionId) { client ->
                    val identity = client.mobileHistoryScope()
                    currentCoroutineContext().ensureActive()
                    if (!isOpen() || guard?.invoke() != true) throw CancellationException()
                    if (!sameOwner(identity) || (item != null && identity != owner)) throw TeamAccountChanged()
                    if (item != null && !remove) {
                        val reply = client.openTeam(identity.account, plan.period, item, identity.historyGeneration)
                        Triple(identity, null, reply)
                    } else {
                        if (item != null) client.deleteTeam(identity.account, plan.period, item, identity.historyGeneration)
                        Triple(identity, client.savedTeams(identity.account, plan.period, identity.historyGeneration), null)
                    }
                } ?: throw IllegalStateException()
                currentCoroutineContext().ensureActive()
                if (!isOpen() || guard?.invoke() != true) return@launch
                owner = result.first
                saved = result.second
                result.third?.let { receipt ->
                    job = restoreTeam(requireNotNull(item), receipt, result.first.account, plan.period, result.first.historyGeneration)
                    amendment = ""
                    onUsage(requireNotNull(receipt.commercial))
                }
            } catch (error: Exception) {
                currentCoroutineContext().ensureActive()
                saved = null
                unavailable = true
                if (error is TeamAccountChanged) onChanged()
            } finally {
                busy = false
                onBusy(false)
            }
        }
    }

    fun run(operation: String) {
        if (operation == "step" && !permitted()) return
        if (busy || !isOpen() || guard?.invoke() != true) return
        val previous = job
        var dispatched: PlanTeamState? = null
        if (operation == "step" && previous != null && !previous.canContinue) return
        val correction = amendment.trim().takeIf { operation == "step" && previous?.canCorrect == true && it.isNotBlank() }
        val task = previous?.task ?: UUID.randomUUID().toString()
        val selected = previous?.model ?: model
        val question = previous?.text ?: taskBrief
        busy = true
        onBusy(true)
        changed = false
        checkFailed = false
        scope.launch {
            try {
                val result = session.mobileAccountRequest(connectionId) { client ->
                    val identity = client.mobileHistoryScope()
                    val account = identity.account
                    currentCoroutineContext().ensureActive()
                    if (!isOpen() || guard?.invoke() != true) throw CancellationException()
                    if (!sameOwner(identity) || (previous != null && (previous.account != account || previous.historyGeneration != identity.historyGeneration)))
                        throw TeamAccountChanged()
                    val active = previous ?: PlanTeamState(task, account, plan.period, identity.historyGeneration, question, selected)
                    val request = if (operation == "step") PlanTeamRequest(
                        account, active.period, task, operation, active.steps, selected.takeUnless { active.adaptive },
                        if (active.steps == 0) question else null, active.continuation, active.adaptive, correction,
                        saveProgress = save && active.adaptive && active.steps == 0,
                    ) else PlanTeamRequest(account, active.period, task, operation, adaptive = active.adaptive)
                    if (operation == "step" && !permitted()) throw CancellationException()
                    dispatched = active
                    if (operation != "status") job = active.copy(uncertain = true)
                    client.planTeam(request, identity.historyGeneration)
                }
                currentCoroutineContext().ensureActive()
                if (!isOpen() || guard?.invoke() != true) return@launch
                if (result == null) throw IllegalStateException()
                val active = dispatched ?: throw IllegalStateException()
                job = active.accept(result, operation, correction)
                if (operation == "step") amendment = ""
                onUsage(requireNotNull(result.commercial))
            } catch (error: TeamAccountChanged) {
                job = null
                changed = true
                amendment = ""
                business.reset()
                onChanged()
            } catch (error: CancellationException) {
                currentCoroutineContext().ensureActive()
                checkFailed = job != null
                changed = job == null
            } catch (_: Exception) {
                checkFailed = job != null
                changed = job == null
            } finally {
                busy = false
                onBusy(false)
            }
        }
    }

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(stringResource(R.string.team_title), style = MaterialTheme.typography.titleMedium)
        val adaptive = job?.adaptive ?: model.isEmpty()
        Text(stringResource(if (adaptive) R.string.team_auto_note else R.string.team_note))
        val active = job
        if (active == null) {
            if (changed) Text(stringResource(R.string.team_changed))
            if (adaptive && plan.active) {
                TextButton(onClick = { load() }, enabled = canLoad && !busy) { Text(stringResource(R.string.ken_saved)) }
                if (unavailable) Text(stringResource(R.string.ken_unavailable))
                saved?.let { rows ->
                    if (rows.isEmpty()) Text(stringResource(R.string.ken_empty))
                    rows.forEach { item ->
                        val format = DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT, locale)
                        TextButton(onClick = { load(item) }, enabled = canLoad && !busy) {
                            Text(item.preview?.let { "$it\n" }.orEmpty() + item.task.take(8) + " · " + usageAmount(item.cost, locale) + " · " +
                                stringResource(R.string.ken_expires) + " " + format.format(Date(item.expires)))
                        }
                        TextButton(onClick = { deleting = item }, enabled = canLoad && !busy) {
                            Text(stringResource(R.string.ui_delete_14, item.task.take(8)))
                        }
                    }
                }
                deleting?.let { item ->
                    AlertDialog(onDismissRequest = { deleting = null }, title = { Text(stringResource(R.string.ken_forget)) },
                        confirmButton = { TextButton(onClick = { deleting = null; load(item, true) }) { Text(stringResource(R.string.ui_delete_9)) } },
                        dismissButton = { TextButton(onClick = { deleting = null }) { Text(stringResource(R.string.ui_cancel)) } })
                }
            }
            if (plan.active && plan.availableNow > 0) {
                if (adaptive) FilterChip(selected = save, enabled = !busy, onClick = { save = !save }, label = { Text(stringResource(R.string.ken_remember)) })
                if (adaptive) BusinessPicker(business, !busy)
                Button(
                    onClick = { run("step") },
                    enabled = permitted() && !busy && canStart && (if (adaptive) plan.models.isNotEmpty() else model in plan.models) && taskBrief.isNotBlank() && taskBrief.toByteArray().size <= 6000 && plan.pending == 0L,
                ) { Text(stringResource(if (adaptive) R.string.team_auto else R.string.team_start) + " · ≤ " + usageAmount(if (adaptive) 200000L else 50000L, locale)) }
            }
        } else {
            Text(stringResource(R.string.team_progress) + " · " + active.steps + " / " + active.total)
            Text(stringResource(R.string.team_cost) + " " + usageAmount(active.cost, locale) + " · " +
                stringResource(R.string.team_pending) + " " + usageAmount(active.pending, locale))
            if (adaptive) {
                var expanded by remember(active.task) { mutableStateOf(false) }
                TextButton(onClick = { expanded = !expanded }) {
                    Text(stringResource(R.string.ui_message) + if (expanded) " −" else " +")
                }
                if (expanded) SelectionContainer {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(active.text, style = MaterialTheme.typography.bodyLarge)
                        active.corrections.forEach { Text(it, style = MaterialTheme.typography.bodyLarge) }
                    }
                }
            }
            for (index in active.replies.indices.reversed()) {
                KenReport(active, index, stringResource(teamRole(active.replies[index].first)), locale)
            }
            if (checkFailed) Text(stringResource(R.string.usage_failed))
            if (active.uncertain) Text(stringResource(R.string.team_uncertain))
            if (active.done) Text(stringResource(if (active.stopped) R.string.team_stopped else R.string.team_completed))
            if (active.canContinue && plan.active && plan.availableNow > 0 && plan.pending == 0L && (if (adaptive) plan.models.isNotEmpty() else active.model in plan.models)) {
                if (active.canCorrect) {
                    OutlinedTextField(value = amendment, onValueChange = { amendment = it }, enabled = !busy,
                        label = { Text(stringResource(R.string.ken_correction)) },
                        supportingText = { Text("${amendment.trim().toByteArray().size}/600") },
                        isError = amendment.trim().toByteArray().size > 600)
                }
                Button(onClick = { run("step") }, enabled = permitted() && !busy && amendment.trim().toByteArray().size <= 600) { Text(stringResource(R.string.team_next)) }
            }
            if (!active.done || active.pending > 0L) {
                TextButton(onClick = { run("status") }, enabled = !busy) { Text(stringResource(R.string.team_check)) }
            }
            if (!active.done) {
                TextButton(onClick = { run("stop") }, enabled = !busy) { Text(stringResource(R.string.team_stop)) }
            }
            TextButton(onClick = { job = null; changed = false; checkFailed = false; saved = null; save = false; business.reset(); amendment = "" }, enabled = !busy) {
                Text(stringResource(R.string.team_clear))
            }
        }
        if (busy) CircularProgressIndicator()
    }
}
