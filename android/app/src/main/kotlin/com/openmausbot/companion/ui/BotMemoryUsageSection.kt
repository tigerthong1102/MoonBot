package com.openmausbot.companion.ui

import android.text.format.Formatter
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.openmausbot.companion.R
import com.openmausbot.companion.core.BotMemoryUsage
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.mayReadBotMemoryUsage
import java.text.NumberFormat
import java.util.UUID

private data class MemoryReadKey(val connectionId:String,val epoch:Long,val stream:Long,val botId:String)
private data class MemoryRead(val key:MemoryReadKey,val id:String)
@Composable internal fun BotMemoryUsageSection(botId:String) {
    val session=LocalCompanion.current.session;val context=LocalContext.current
    val connection by session.connection.collectAsState();val state by session.state.collectAsState();val status by session.status.collectAsState();val epoch by session.clientEpoch.collectAsState();val stream by session.pairedReadStreamEpoch.collectAsState();val streamLive by session.pairedReadStreamLive.collectAsState()
    var foreground by remember { mutableStateOf(false) };var requested by remember(botId,connection?.id,epoch){mutableStateOf<MemoryRead?>(null)};var resolved by remember(botId,connection?.id,epoch){mutableStateOf<MemoryRead?>(null)};var result by remember(botId,connection?.id,epoch){mutableStateOf<BotMemoryUsage?>(null)}
    val eligible=mayReadBotMemoryUsage(connection)&&state.bots.any{it.id==botId&&it.hidden!=true}
    val key=connection?.id?.takeIf{eligible&&foreground&&status==Session.Status.Live&&streamLive&&session.isCurrentPairedReadScope(it,epoch,stream)}?.let{MemoryReadKey(it,epoch,stream,botId)}
    val load=requested?.takeIf{key!=null&&it.key==key}
    fun current(candidate:MemoryReadKey):Boolean=foreground&&session.isCurrentPairedReadScope(candidate.connectionId,candidate.epoch,candidate.stream)&&mayReadBotMemoryUsage(session.connection.value)&&session.state.value.bots.any{it.id==candidate.botId&&it.hidden!=true}
    LifecycleResumeEffect(Unit){foreground=true;onPauseOrDispose{foreground=false}}
    LaunchedEffect(load){resolved=null;result=null;if(load==null){requested=null;return@LaunchedEffect};if(!current(load.key)||requested!=load)return@LaunchedEffect;val response=session.botMemoryUsage(load.key.botId,load.key.connectionId,load.key.epoch,load.key.stream);if(!current(load.key)||requested!=load)return@LaunchedEffect;result=response;resolved=load}
    if(eligible) FormSection(header=stringResource(R.string.bot_memory_usage_title)){
        TextButton(onClick={if(key!=null&&current(key))requested=MemoryRead(key,UUID.randomUUID().toString())},enabled=key!=null){Text(stringResource(if(load==null)R.string.bot_memory_usage_show else R.string.bot_memory_usage_refresh))}
        if(load!=null){val usage=result;when{resolved!=load->CircularProgressIndicator();usage==null->Text(stringResource(R.string.bot_memory_usage_error),color=secondaryTint);else->{
            val numbers=NumberFormat.getIntegerInstance();MemoryCounter(stringResource(R.string.bot_memory_usage_stored_lines),numbers.format(usage.lines));MemoryCounter(stringResource(R.string.bot_memory_usage_loaded_lines),numbers.format(usage.loadedLines));MemoryCounter(stringResource(R.string.bot_memory_usage_line_limit),numbers.format(usage.maxLines));MemoryCounter(stringResource(R.string.bot_memory_usage_stored_size),Formatter.formatFileSize(context,usage.bytes));MemoryCounter(stringResource(R.string.bot_memory_usage_loaded_size),Formatter.formatFileSize(context,usage.loadedBytes));MemoryCounter(stringResource(R.string.bot_memory_usage_size_limit),Formatter.formatFileSize(context,usage.maxBytes));if(usage.truncated)Text(stringResource(R.string.bot_memory_usage_truncated),color=secondaryTint)
        }}}
        Text(stringResource(R.string.bot_memory_usage_read_only),color=secondaryTint)
    }
}
@Composable private fun MemoryCounter(label:String,value:String){Row(modifier=Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.SpaceBetween){Text(label,modifier=Modifier.weight(1f));Text(value)}}
