package com.openmausbot.companion.ui

import android.annotation.TargetApi
import android.content.ActivityNotFoundException
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.openmausbot.companion.R
import com.openmausbot.companion.pdf.PdfPagePreview
import com.openmausbot.companion.pdf.PdfPreviewClient

@TargetApi(26)
@Composable
internal fun rememberPdfImport(
    guard: () -> (() -> Boolean)?,
    append: (String, Int) -> Unit,
    onPicked: (android.net.Uri?) -> Unit = {},
): () -> Unit {
    val context = LocalContext.current.applicationContext
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val currentAppend by rememberUpdatedState(append)
    var picker by remember { mutableStateOf<(() -> Boolean)?>(null) }
    var client by remember { mutableStateOf<PdfPreviewClient?>(null) }
    var valid by remember { mutableStateOf<(() -> Boolean)?>(null) }
    var preview by remember { mutableStateOf<PdfPagePreview?>(null) }
    var zoom by remember { mutableIntStateOf(1) }
    var tile by remember { mutableIntStateOf(0) }
    var problem by remember { mutableIntStateOf(0) }
    fun clear() {
        if (client != null) onPicked(null)
        client?.close()
        client = null
        preview = null
        zoom = 1
        tile = 0
        valid = null
        problem = 0
    }
    DisposableEffect(lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) clear()
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer); picker = null; clear() }
    }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        val captured = picker
        picker = null
        if (uri != null && captured?.invoke() == true) {
            clear()
            onPicked(uri)
            valid = captured
            lateinit var work: PdfPreviewClient
            work = PdfPreviewClient(context,uri) { result ->
                if (work === client && captured()) {
                    preview = result
                    if (result == null) problem = R.string.pdf_failed
                } else work.close()
            }
            client = work
            work.start()
        } else onPicked(null)
    }
    if (client != null || problem != 0) {
        val page = preview
        AlertDialog(onDismissRequest = ::clear, title = { Text(stringResource(R.string.pdf_preview)) },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (problem != 0) Text(stringResource(problem))
                    if (page != null) {
                        Text(stringResource(R.string.pdf_page,page.index + 1,page.count))
                        Image(page.image.asImageBitmap(),stringResource(R.string.pdf_image),Modifier.fillMaxWidth().heightIn(max=260.dp))
                        fun move(index: Int, scale: Int = 1, sector: Int = 0) {
                                if (valid?.invoke()!=true) { clear(); return }
                                preview=null
                                zoom=scale
                                tile=sector
                                client?.page(index,scale,sector % scale,sector / scale)
                        }
                        Row {
                            TextButton(onClick={move(page.index,if (zoom==4) 1 else zoom*2)}) {
                                Text(stringResource(R.string.pdf_zoom,if (zoom==4) 1 else zoom*2))
                            }
                            if (zoom>1) {
                                val previousRegion = stringResource(R.string.pdf_previous_region)
                                val nextRegion = stringResource(R.string.pdf_next_region)
                                TextButton(enabled=tile>0,onClick={move(page.index,zoom,tile-1)},
                                    modifier=Modifier.semantics { contentDescription=previousRegion }) { Text("◀") }
                                Text(stringResource(R.string.pdf_tile,tile+1,zoom*zoom))
                                TextButton(enabled=tile+1<zoom*zoom,onClick={move(page.index,zoom,tile+1)},
                                    modifier=Modifier.semantics { contentDescription=nextRegion }) { Text("▶") }
                            }
                        }
                        if (page.count > 1) Row {
                            TextButton(enabled=page.index>0,onClick={move(page.index-1)}) { Text(stringResource(R.string.pdf_previous)) }
                            TextButton(enabled=page.index+1<page.count,onClick={move(page.index+1)}) { Text(stringResource(R.string.pdf_next)) }
                        }
                        Text(stringResource(R.string.pdf_text_scope))
                        Text(if (page.text == null) stringResource(R.string.pdf_bad_text)
                            else page.text.ifBlank { stringResource(R.string.pdf_no_text) })
                        if (page.clipped) Text(stringResource(R.string.pdf_clipped))
                    } else if (problem==0) CircularProgressIndicator()
                }
            },
            confirmButton = {
                if (page != null && !page.text.isNullOrBlank()) TextButton(onClick={
                    if (valid?.invoke()!=true) { clear(); return@TextButton }
                    try { currentAppend(page.text, page.index + 1);clear() }
                    catch (_: MobileTextImport.Rejected) { problem=R.string.mobile_import_text_limit }
                }) { Text(stringResource(R.string.pdf_add)) }
            },
            dismissButton = { TextButton(onClick=::clear) { Text(stringResource(android.R.string.cancel)) } })
    }
    return {
        if (picker==null && client==null) {
            picker = guard()
            if (picker != null) {
                try { launcher.launch(arrayOf("application/pdf")) }
                catch (_: ActivityNotFoundException) { picker=null;onPicked(null);problem=R.string.pdf_failed }
            } else onPicked(null)
        }
    }
}
