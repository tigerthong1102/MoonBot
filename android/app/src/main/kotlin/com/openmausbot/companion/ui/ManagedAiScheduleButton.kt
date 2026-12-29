package com.openmausbot.companion.ui

import com.openmausbot.companion.ProductAnalytics

import android.content.Context
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.openmausbot.companion.R
import com.openmausbot.companion.core.CompanionClient
import com.openmausbot.companion.core.Session
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.math.BigDecimal
import java.security.MessageDigest
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.UUID

private fun usd(micros: Long) = "USD " + BigDecimal.valueOf(micros,6).stripTrailingZeros().toPlainString()
private fun date(at: Long, zone: String) = DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM)
    .withZone(ZoneId.of(zone)).format(Instant.ofEpochMilli(at))
private data class Review(val account: String, val id: String, val key: String, val input: CompanionClient.AiInstruction, val quote: CompanionClient.AiQuote, val fromDraft: Boolean)

@Composable
internal fun ManagedAiScheduleButton(session: Session, connectionId: String) {
    val epoch by session.clientEpoch.collectAsState()
    var open by remember(connectionId,epoch) { mutableStateOf(false) }
    LifecycleResumeEffect(connectionId,epoch) { onPauseOrDispose { open = false } }
    SettingsButton(stringResource(R.string.ai_schedule_title)) { open = true }
    if (open) key(connectionId,epoch) { ManagedAiSheet(session, connectionId) { open = false } }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ManagedAiSheet(session: Session, connectionId: String, close: () -> Unit) {
    androidx.compose.runtime.LaunchedEffect(Unit) { ProductAnalytics.log(ProductAnalytics.Event.Automation) }
    val prefs=LocalContext.current.getSharedPreferences("ai-routine-receipts",Context.MODE_PRIVATE)
    val scope=rememberCoroutineScope()
    val zone=remember { mobileScheduleTimeZone(ZoneId.systemDefault().id) }
    var account by remember { mutableStateOf<String?>(null) }
    var list by remember { mutableStateOf<CompanionClient.AiScheduleList?>(null) }
    var prompt by remember { mutableStateOf("") }
    var time by remember { mutableStateOf("09:00") }
    var runs by remember { mutableStateOf("1") }
    var review by remember { mutableStateOf<Review?>(null) }
    var feedback by remember { mutableIntStateOf(0) }
    var busy by remember { mutableStateOf(false) }
    var refresh by remember { mutableIntStateOf(0) }
    LaunchedEffect(refresh,busy) {
        if (!busy) while (isActive) {
            val loaded=session.mobileAccountRequest(connectionId) {
                val user=it.mobileHistoryScope().account
                user to it.aiSchedules(user)
            }
            if (loaded==null) {
                list=null;review=null;feedback=R.string.ai_schedule_error
            } else {
                if (account!=null && loaded.first!=account) {
                    review=null;prompt="";time="09:00";runs="1";feedback=0
                }
                account=loaded.first;list=loaded.second
            }
            delay(15000)
        }
    }
    fun perform(work: suspend () -> Unit) {
        if (busy) return
        busy=true
        scope.launch { try { work() } finally { busy=false;refresh++ } }
    }
    fun prepare(user: String, input: CompanionClient.AiInstruction, fromDraft: Boolean = false) = perform {
        val endpoint=session.connection.value?.serverEnvironmentId ?: return@perform
        val key=MessageDigest.getInstance("SHA-256").digest((endpoint+"\u0000"+user).toByteArray()).joinToString("") { "%02x".format(it) }
        val pending=prefs.getString(key,null)
        if (pending!=null) {
            val receipt=session.mobileAccountRequest(connectionId){it.aiReceipt(user,pending)}
            if (receipt==null) {feedback=R.string.ai_schedule_error;return@perform}
            if (receipt.schedule!=null) {
                prefs.edit().remove(key).commit();feedback=R.string.ai_schedule_recovered;return@perform
            }
        }
        val q=session.mobileAccountRequest(connectionId){it.aiQuote(user,input)}
        if(q==null) feedback=R.string.ai_schedule_error
        else {feedback=0;review=Review(user,pending?:UUID.randomUUID().toString(),key,input,q,fromDraft)}
    }
    val edited = prompt.isNotBlank() || time != "09:00" || runs != "1"
    EditableSheet(busy, edited, close) { requestClose ->
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp),verticalArrangement=Arrangement.spacedBy(8.dp)) {
            DismissibleSheetTitle(stringResource(R.string.ai_schedule_title), requestClose, enabled = !busy)
            if (feedback!=0) Text(stringResource(feedback))
            TextButton(enabled=!busy,onClick={refresh++}) { Text(stringResource(R.string.ui_refresh)) }
            val user=account
            if (user!=null && list!=null) {
                for (row in list!!.schedules) {
                    Text(row.prompt)
                    Text("${row.time} · ${row.timeZone} · ${row.model} · ${usd(row.cap)}")
                    Text(stringResource(R.string.ai_schedule_remaining,row.remaining))
                    Text(stringResource(R.string.ai_schedule_expiry,date(row.expires,row.timeZone)))
                    val history=list!!.runs.filter { it.routine==row.id }
                    for (run in history) {
                        Text(date(run.due,row.timeZone)+" · "+stringResource(aiRunLabel(run.status)))
                        if (run.status=="completed") run.output?.let { Text(it) }
                    }
                    if (row.active==0 && row.remaining>0) {
                        TextButton(enabled=!busy,onClick={
                            prepare(user,CompanionClient.AiInstruction(row.prompt,row.time,row.timeZone,row.remaining))
                        }) {Text(stringResource(R.string.ai_schedule_review))}
                    }
                    if (row.active==1 &&
                        (row.remaining>0 || history.any { it.status in listOf("planned","reserved") })) {
                        TextButton(enabled=!busy,onClick={perform {
                            feedback=if(session.mobileAccountRequest(connectionId){it.revokeAiSchedule(user,row)}==null) R.string.ai_schedule_error else 0
                        }}) {Text(stringResource(R.string.ai_schedule_revoke))}
                    }
                }
                OutlinedTextField(prompt,{prompt=it.take(2000)},enabled=!busy,label={Text(stringResource(R.string.ai_schedule_prompt))})
                OutlinedTextField(time,{time=it},enabled=!busy,label={Text(stringResource(R.string.today_clock))})
                OutlinedTextField(runs,{runs=it},enabled=!busy,label={Text(stringResource(R.string.ai_schedule_runs))})
                Text(zone)
                Button(enabled=!busy && prompt.isNotBlank() && runs.toIntOrNull() in 1..30 &&
                    time.matches(Regex("(?:[01]\\d|2[0-3]):[0-5]\\d")),onClick={ prepare(user,CompanionClient.AiInstruction(prompt.trim(),time,zone,runs.toInt()), fromDraft = true) }) {Text(stringResource(R.string.ai_schedule_review))}
            }
        }
    }
    review?.let { r ->
        val q=r.quote
        MobileFormDialog(
            title = stringResource(R.string.ai_schedule_review),
            close = { review = null },
            body = {
                Text(stringResource(R.string.ai_schedule_consent))
                Text(r.input.prompt)
                Text("${r.input.time} · ${r.input.timeZone} · ${q.model}")
                Text(stringResource(R.string.ai_schedule_count, r.input.runs))
                Text(stringResource(R.string.ai_schedule_first, date(q.nextAt, r.input.timeZone)))
                Text(stringResource(R.string.ai_schedule_expiry, date(q.expires, r.input.timeZone)))
                Text(stringResource(R.string.ai_schedule_per, usd(q.perRunMicros)))
                Text(stringResource(R.string.ai_schedule_total, usd(q.totalMicros)))
            },
            dismiss = {
                TextButton(onClick = { review = null }) { Text(stringResource(R.string.ui_cancel)) }
            },
            confirm = {
                TextButton(enabled = !busy, onClick = {
                    review = null
                    perform {
                        if (!prefs.edit().putString(r.key, r.id).commit()) {
                            feedback = R.string.ai_schedule_error
                            return@perform
                        }
                        val saved = session.mobileAccountRequest(connectionId) { it.enableAiSchedule(r.account, r.input, r.id, q) }
                        if (saved == null) feedback = R.string.ai_schedule_error
                        else {
                            prefs.edit().remove(r.key).commit()
                            if (r.fromDraft) {
                                prompt = ""
                                time = "09:00"
                                runs = "1"
                            }
                            feedback = 0
                            list = saved
                        }
                    }
                }) { Text(stringResource(R.string.ai_schedule_enable)) }
            },
        )
    }
}

private fun aiRunLabel(state: String) = when(state) {
    "planned" -> R.string.ai_run_planned
    "reserved" -> R.string.ai_run_reserved
    "dispatched" -> R.string.ai_run_dispatched
    "received" -> R.string.ai_run_received
    "skipped" -> R.string.ai_run_skipped
    "completed" -> R.string.ai_run_completed
    "incomplete" -> R.string.ai_run_incomplete
    else -> R.string.ai_run_unconfirmed
}
