package com.openmausbot.companion.ui

import android.content.ContentResolver
import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.selection.toggleable
import androidx.compose.ui.Alignment
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.collapse
import androidx.compose.ui.semantics.expand
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import com.openmausbot.companion.R
import com.openmausbot.companion.core.DeviceSource
import com.openmausbot.companion.storage.DeviceMemory
import com.openmausbot.companion.storage.PhoneTwinChat
import com.openmausbot.companion.storage.PhoneTwinSensitiveContent
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.isActive
import org.json.JSONObject
import java.io.ByteArrayOutputStream

internal class MemoryPicker {
    var target by mutableStateOf("twin")
    val draftState = mutableStateOf("")
    var skill by mutableStateOf(false)
    var selected by mutableStateOf<Uri?>(null)
    var outgoing by mutableStateOf<List<DeviceMemory.Item>?>(null)
    var exportFailed by mutableStateOf(false)
    var exportAttempt by mutableIntStateOf(0)
        private set
    fun retryExport() {
        exportFailed = false
        exportAttempt++
    }
    var expanded by mutableStateOf(false)
    var awaiting = false
    // Publish completion together so observers cannot see a cleared destination with stale items.
    fun finishExport() = androidx.compose.runtime.snapshots.Snapshot.withMutableSnapshot {
        selected = null
        outgoing = null
        exportFailed = false
    }
    fun clear() {
        awaiting = false
        finishExport()
        draftState.value = ""
        skill = false
        expanded = false
        target = "twin"
    }
}

@Composable
internal fun rememberMemoryPicker(current: () -> Boolean): Triple<MemoryPicker, () -> Unit, (List<DeviceMemory.Item>) -> Unit> {
    val state = remember { MemoryPicker() }
    fun result(uri: Uri?) {
        if (current() && state.awaiting) state.selected = uri
        state.awaiting = false
        if (uri==null) state.outgoing = null
    }
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument(),::result)
    val export = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/json"),::result)
    return Triple(state, {
        state.outgoing = null
        state.awaiting = true
        pick.launch(arrayOf("text/*","application/json","application/vnd.openxmlformats-officedocument.wordprocessingml.document","application/octet-stream"))
    }, { items ->
        val item=items.first()
        state.outgoing = items
        state.awaiting = true
        export.launch(item.scope+"-"+(if (items.size>1) "memory" else item.id.toString())+".sbmemory.json")
    })
}

private sealed interface Selection {
    data class Source(val source: DeviceSource) : Selection
    data class Bundle(val json: JSONObject) : Selection
}

private fun readSource(resolver: ContentResolver, uri: Uri, scope: String, skill: Boolean): Selection {
    val name = resolver.query(uri,arrayOf(OpenableColumns.DISPLAY_NAME),null,null,null)?.use {
        if (it.moveToFirst()) it.getString(0) else null
    } ?: error("Missing document")
    val bytes = requireNotNull(resolver.openInputStream(uri)).use { input ->
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        while (true) {
            val n = input.read(buffer)
            if (n<0) break
            require(out.size()+n<=PhoneTwinDocument.maxFile)
            out.write(buffer,0,n)
        }
        out.toByteArray()
    }
    val candidate = bytes.firstOrNull { it.toInt() > 32 } == '{'.code.toByte()
    val json = if (candidate || name.endsWith(".json",true))
        runCatching { JSONObject(bytes.decodeToString(throwOnInvalidSequence=true)) }.getOrNull() else null
    require(json?.optInt("version")!=1 || json.optJSONArray("lessons")==null)
    if (name.endsWith(".json",true) || json?.optString("format")?.startsWith("startupbot-memory-")==true) {
        if (json?.opt("format")==DeviceMemory.BUNDLE) return Selection.Bundle(json)
        require(json!=null && json.getString("format")==DeviceSource.FORMAT && json.getString("scope")==scope)
        return Selection.Source(DeviceSource(scope,json.get("name") as String,json.get("kind") as String,json.get("text") as String))
    }
    val text=PhoneTwinDocument.read(bytes,name.substringAfterLast('.').lowercase(),forMemory=true)
    return Selection.Source(DeviceSource(scope,name,if (skill || name.equals("skill.md",true)) "skill" else "document",text))
}

@Composable
internal fun DeviceMemoryExport(store: PhoneTwinChat, state: MemoryPicker, access: () -> Boolean) {
    val items = state.outgoing ?: return
    val uri = state.selected ?: return
    val resolver = LocalContext.current.contentResolver
    LaunchedEffect(store, uri, items, state.exportAttempt) {
        if (state.exportFailed) return@LaunchedEffect
        try {
            check(access())
            val bytes = withContext(Dispatchers.IO) {
                if (items.size == 1) store.memory.export(items.single()) else store.memory.exportBundle(items)
            }
            check(access() && state.outgoing === items && state.selected == uri)
            withContext(Dispatchers.IO) {
                requireNotNull(resolver.openOutputStream(uri, "wt")).use { it.write(bytes) }
            }
            if (state.outgoing === items && state.selected == uri) state.finishExport()
        } catch (failure: Exception) {
            if (state.outgoing === items && state.selected == uri) state.exportFailed = true
            if (failure is kotlinx.coroutines.CancellationException) throw failure
        }
    }
}

@Composable
internal fun DeviceMemoryPanel(store: PhoneTwinChat, picker: Triple<MemoryPicker, () -> Unit, (List<DeviceMemory.Item>) -> Unit>,
                              paused: Boolean, session: com.openmausbot.companion.core.Session?,
                              owner: com.openmausbot.companion.core.PhoneTwinScope, revision: Int,
                              access: () -> Boolean, changed: () -> Unit) {
    val (state,pick,export)=picker
    val context=LocalContext.current
    var count by remember { mutableIntStateOf(10) }
    var rows by remember { mutableStateOf(emptyList<DeviceMemory.Item>()) }
    var draft by state.draftState
    var titles by remember(store,state.target) { mutableStateOf(emptyMap<Long,String>()) }
    var usage by remember { mutableLongStateOf(0L) }
    var preview by remember { mutableStateOf<String?>(null) }
    var deleting by remember { mutableStateOf<DeviceMemory.Item?>(null) }
    var error by remember { mutableIntStateOf(0) }
    fun refresh() {
        rows=store.memory.list(state.target,maxOf(count,DeviceMemory.MAX_COUNT)+1)
        val visible = rows.take(if (state.expanded) count else 0)
        val names = visible.associateWith { store.memory.displayTitle(it) }
        val duplicates = names.values.groupingBy { it }.eachCount()
        titles = visible.associate { row ->
            val name = names.getValue(row)
            row.id to if (name != row.name && duplicates[name] != 1) name+" · "+row.name else name
        }
        usage=store.memory.usage()
    }
    fun act(work: () -> Unit) {
        if (!access()) return
        error=0
        try { work(); refresh() }
        catch (_: PhoneTwinSensitiveContent) { error=R.string.phone_twin_sensitive }
        catch (_: Exception) { error=R.string.device_memory_error }
    }
    fun save(row: DeviceSource) = act {
        store.memory.add(state.target,row)
        state.skill=false
        draft=""
        changed()
    }
    LaunchedEffect(store,state.target,count,state.expanded) { act {} }
    LaunchedEffect(store,state.selected) {
        if (!access()) return@LaunchedEffect
        val uri=state.selected ?: return@LaunchedEffect
        if (state.outgoing != null) return@LaunchedEffect
        val target=state.target
        val skill=state.skill
        try {
            val source=withContext(Dispatchers.IO) { readSource(context.contentResolver,uri,target,skill) }
            if (target==state.target && access()) when (source) {
                is Selection.Source -> save(source.source)
                is Selection.Bundle -> {
                    withContext(Dispatchers.IO) { store.memory.merge(target,source.json) { isActive } }
                    if (access()) act { state.skill=false; changed() }
                }
            }
        } catch (cancel:kotlinx.coroutines.CancellationException) { throw cancel }
        catch (_:PhoneTwinSensitiveContent) { error=R.string.phone_twin_sensitive }
        catch (_:Exception) { error=R.string.device_memory_error }
        finally { if (state.selected==uri) state.selected=null }
    }
    Column(verticalArrangement=Arrangement.spacedBy(8.dp)) {
        TextButton(modifier=Modifier.semantics {
            if (state.expanded) collapse { state.expanded=false; true }
            else expand { state.expanded=true; true }
        },onClick={ state.expanded=!state.expanded }) {
            val label = stringResource(R.string.workspace_resource_memory)
            Text(if (state.expanded || (paused && state.target=="twin")) label else label+" · "+stringResource(R.string.twin_import_choose))
        }
        if (!state.expanded) return@Column
        FlowRow(horizontalArrangement=Arrangement.spacedBy(5.dp)) {
            for ((key,label) in listOf("twin" to "AI Twin","ken" to "Ken CEO","personal" to stringResource(R.string.device_memory_personal))) {
                TextButton(modifier=Modifier.semantics { selected=key==state.target },
                    enabled=state.selected==null && draft.isEmpty(),onClick={
                        if (key!=state.target) {
                            state.target=key
                            rows=emptyList()
                            count=10
                            state.skill=false
                        }
                    }) {
                    Text((if (key==state.target) "✓ " else "")+label)
                }
            }
        }
        Text(stringResource(R.string.device_memory_notice),style=MaterialTheme.typography.bodySmall)
        if (state.target!="twin") Text(stringResource(R.string.device_memory_sharing),style=MaterialTheme.typography.bodySmall)
        Text(android.text.format.Formatter.formatFileSize(context,usage)+" / 2 GB")
        if (error!=0) Text(stringResource(error))
        if (state.exportFailed) {
            Text(stringResource(R.string.device_memory_error))
            Row {
                TextButton(onClick={ if (access()) state.retryExport() }) { Text(stringResource(R.string.phone_twin_retry)) }
                TextButton(onClick={ state.finishExport() }) { Text(stringResource(R.string.twin_profile_cancel)) }
            }
        } else if (state.selected!=null) LinearProgressIndicator()
        if (state.selected==null && !(paused && state.target=="twin")) {
            Row(Modifier.heightIn(min=48.dp).toggleable(value=state.skill,role=Role.Checkbox,onValueChange={ state.skill=it }),
                verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(8.dp)) {
                Checkbox(state.skill,null)
                Text("Skill · SKILL.md")
            }
            TextButton(enabled=draft.isEmpty(),onClick={ if (access()) pick() }) { Text(stringResource(R.string.twin_import_choose)) }
            OutlinedTextField(draft,{ if (it.length<=DeviceSource.MAX_BYTES) draft=it },maxLines=5,label={Text(stringResource(R.string.device_memory_text))})
            if (draft.isNotEmpty()) Row {
                Button(enabled=draft.isNotBlank(),onClick={ save(DeviceSource(state.target,"Note-"+java.text.SimpleDateFormat("yyyy-MM-dd HH.mm.ss",java.util.Locale.ROOT).format(java.util.Date()),
                    if (state.skill) "skill" else "text",draft)) }) { Text(stringResource(R.string.device_memory_save)) }
                TextButton(onClick={ draft=""; state.skill=false }) { Text(stringResource(R.string.twin_profile_cancel)) }
            }
        }
        if (rows.size in 2..DeviceMemory.MAX_COUNT && rows.sumOf { it.bytes } <= DeviceMemory.MAX_EXPORT_TEXT) {
            TextButton(enabled=state.selected==null && draft.isEmpty(),onClick={ if (access()) export(rows) }) {
                Text(stringResource(R.string.device_memory_export)+" "+stringResource(R.string.workspace_resource_memory)+" ("+rows.size+")")
            }
        }
        if (session!=null && state.target=="twin" && !paused && rows.isNotEmpty()) {
            key(revision) { DeviceTwinDraftPanel(session,owner,store,access) }
        }
        for (row in rows.take(count)) {
            val title = titles[row.id] ?: row.name
            val exportLabel = stringResource(R.string.device_memory_export)
            val deleteLabel = stringResource(R.string.device_memory_delete)
            TextButton(onClick={ act { preview=store.memory.read(row).text } }) { Text((if (row.kind=="skill") "Skill · " else "")+title+" · "+android.text.format.Formatter.formatFileSize(context,row.bytes.toLong())) }
            Row {
                TextButton(modifier=Modifier.semantics { contentDescription = "$exportLabel · $title" },
                    enabled=state.selected==null && draft.isEmpty(),onClick={ if (access()) export(listOf(row)) }) { Text(exportLabel) }
                TextButton(modifier=Modifier.semantics { contentDescription = "$deleteLabel · $title" },
                    colors=ButtonDefaults.textButtonColors(contentColor=MaterialTheme.colorScheme.error),onClick={ deleting=row }) { Text(deleteLabel) }
            }
        }
        if (rows.size>count) TextButton(onClick={count+=10}) { Text(stringResource(R.string.device_memory_more)) }
    }
    preview?.let { text -> AlertDialog(onDismissRequest={preview=null},text={Text(text,Modifier.verticalScroll(rememberScrollState()))},
        confirmButton={TextButton(onClick={preview=null}) {Text(stringResource(android.R.string.ok))}}) }
    deleting?.let { row -> AlertDialog(onDismissRequest={deleting=null},text={Text(titles[row.id] ?: row.name)},confirmButton={
        TextButton(onClick={ act {store.memory.forget(row); changed()}; deleting=null }) {Text(stringResource(R.string.device_memory_delete))}
    },dismissButton={TextButton(onClick={deleting=null}) {Text(stringResource(R.string.twin_profile_cancel))}}) }
}
