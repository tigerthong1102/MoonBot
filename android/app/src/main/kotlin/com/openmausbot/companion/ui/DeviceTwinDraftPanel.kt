package com.openmausbot.companion.ui

import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.res.stringResource
import com.openmausbot.companion.R
import com.openmausbot.companion.core.DeviceSource
import com.openmausbot.companion.core.PhoneTwinScope
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.storage.PhoneTwinChat
import java.util.UUID
import kotlinx.coroutines.launch

@Composable
internal fun DeviceTwinDraftPanel(session: Session, owner: PhoneTwinScope, store: PhoneTwinChat, access: () -> Boolean) {
    val work = rememberCoroutineScope()
    var expanded by remember { mutableStateOf(false) }
    var question by remember { mutableStateOf("") }
    var reviewed by remember { mutableStateOf(emptyList<DeviceSource>()) }
    var attempt by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    var reply by remember { mutableStateOf("") }
    var approved by remember { mutableStateOf<String?>(null) }
    TextButton(enabled=!busy,onClick={
        expanded=!expanded
        if (!expanded) { approved=null; reviewed=emptyList(); attempt=null }
    }) { Text(stringResource(R.string.device_online_draft)) }
    if (!expanded) return
    Text(stringResource(R.string.device_draft_notice))
    OutlinedTextField(question,{
        if (it.length<=1000) {
            question=it
            reviewed=emptyList()
            attempt=null
            reply=""
            approved=null
            failed=false
        }
    },enabled=!busy,maxLines=5,label={ Text(stringResource(R.string.device_draft_question)) })
    TextButton(enabled=!busy && question.isNotBlank(),onClick={
        if (access()) {
            approved=runCatching { store.approvedAnswer(question) }.getOrNull()
            reviewed=if (approved!=null) emptyList() else runCatching { store.memory.recall("twin",question,drafting=true) }.getOrDefault(emptyList())
            failed=approved==null && reviewed.isEmpty()
            attempt=if (reviewed.isEmpty()) null else UUID.randomUUID().toString()
            reply=""
        }
    }) { Text(stringResource(R.string.device_draft_review)) }
    if (busy) CircularProgressIndicator()
    if (failed) Text(stringResource(R.string.device_draft_error))
    approved?.let { Text(stringResource(R.string.ai_twin_approved)); Text(it) }
    if (reply.isNotBlank()) Text(reply)
    attempt?.let { id ->
        for (source in reviewed) { Text(source.name); Text(source.text) }
        Button(enabled=!busy,onClick={
            if (!busy && attempt==id && access()) {
                busy=true
                val current=reviewed
                val sample=question
                work.launch {
                    try {
                        reply=session.deviceTwinDraft(owner,id,sample,current) {
                            access() && attempt==id && store.memory.recall("twin",sample,drafting=true)==current
                        }
                    } catch (_: Exception) { failed=true }
                    finally { busy=false; reviewed=emptyList(); attempt=null }
                }
            }
        }) { Text(stringResource(R.string.device_draft_send)) }
    }
}
