package com.openmausbot.companion.ui

import android.graphics.BitmapFactory
import android.util.Base64
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.openmausbot.companion.R
import com.openmausbot.companion.core.AccountTranscript
import com.openmausbot.companion.core.Session
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AccountTranscriptButton(session: Session, connectionId: String) {
    val epoch by session.clientEpoch.collectAsState()
    var open by remember(connectionId, epoch) { mutableStateOf(false) }
    SettingsButton(stringResource(R.string.switch_web_chats), icon = R.drawable.ic_web_history) {
        val current = session.connection.value
        if (current?.id == connectionId && current.isMobileAccount && session.clientEpoch.value == epoch &&
            !session.state.value.planOnly && session.status.value != Session.Status.Unauthorized) open = true
    }
    if (!open) return
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle) {
        val observer = LifecycleEventObserver { _, e -> if (e == Lifecycle.Event.ON_PAUSE) open = false }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    var thread by remember { mutableStateOf<String?>(null) }
    var threadTitle by remember { mutableStateOf("") }
    var before by remember(thread) { mutableStateOf<String?>(null) }
    var retry by remember { mutableIntStateOf(0) }
    var page by remember(thread, before) { mutableStateOf<AccountTranscript?>(null) }
    var failed by remember(thread, before) { mutableStateOf(false) }
    LaunchedEffect(thread, before, retry) {
        failed = false
        do {
            val response = session.mobileAccountRequest(connectionId) { it.accountTranscript(thread, before) }
            page = response
            failed = response == null
            if (failed || before != null) break
            delay(15_000)
        } while (true)
    }
    ModalBottomSheet(onDismissRequest = { open = false }) {
        if (thread != null) {
            val uri = androidx.compose.ui.platform.LocalUriHandler.current
            androidx.compose.foundation.layout.Row {
                HeaderBackButton(onBack = { if (before == null) thread = null else before = null })
                thread?.takeIf { page?.messages != null && runCatching { java.util.UUID.fromString(it).toString() }.getOrNull() == it }?.let { id ->
                    TextButton(onClick = {
                        runCatching { uri.openUri("https://app.startupbot.ai/#conversation=$id") }.onFailure { failed = true }
                    }) { Text(stringResource(R.string.ui_continue) + " ↗") }
                }
            }
            val currentTitle = page?.title ?: threadTitle
            if (page?.messages != null && currentTitle.isNotBlank()) {
                Text(currentTitle, Modifier.padding(horizontal = 20.dp), style = MaterialTheme.typography.titleMedium,
                    maxLines = 2, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
            }
        } else {
            DismissibleSheetTitle(stringResource(R.string.ui_messages), { open = false }, modifier = Modifier.padding(horizontal = 20.dp))
        }
        key(thread, before) {
            LazyColumn(modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp).navigationBarsPadding(),
                verticalArrangement = Arrangement.spacedBy(12.dp)) {
                val data = page
                if (failed) item { TextButton(onClick = { retry++ }) { Text(stringResource(R.string.ui_try_again)) } }
                else if (data == null) item { CircularProgressIndicator() }
                else {
                    if (data.threads.isNullOrEmpty() && data.messages.isNullOrEmpty()) item { Text(stringResource(R.string.ui_desktop_empty)) }
                    items(data.threads.orEmpty(), key = { it.id }) { row ->
                        SettingsButton(row.title, trailing = {
                            if (row.updated > 0L) Text(deviceClock(row.updated), color = secondaryTint)
                        }) {
                            threadTitle = row.title
                            thread = row.id
                        }
                    }
                    if (data.before != null) item {
                        TextButton(onClick = { before = data.before }) { Text(stringResource(R.string.ui_load_earlier_messages)) }
                    }
                    items(data.messages.orEmpty(), key = { it.id }) { line ->
                        Column(Modifier.fillMaxWidth(), horizontalAlignment = if (line.role == "user")
                            androidx.compose.ui.Alignment.End else androidx.compose.ui.Alignment.Start) {
                            val sender = line.name ?: if (line.role == "user") stringResource(R.string.account_group_you) else null
                            Text(listOfNotNull(sender, java.text.DateFormat.getDateTimeInstance().format(java.util.Date(line.at))).joinToString(" · "),
                                style = MaterialTheme.typography.labelSmall)
                            Text(line.text)
                            for (photo in line.photos) key(photo) {
                                val picture by produceState<android.graphics.Bitmap?>(null, photo) {
                                    val jpeg = session.mobileAccountRequest(connectionId) { it.accountTranscript(photo = photo) }?.jpeg
                                    if (jpeg != null && jpeg.length <= 1450000) value = withContext(Dispatchers.Default) {
                                        val bytes = try { Base64.decode(jpeg, Base64.DEFAULT) } catch (_: IllegalArgumentException) { return@withContext null }
                                        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                                        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
                                        if (bounds.outWidth !in 1..4096 || bounds.outHeight !in 1..4096) null
                                        else BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
                                    }
                                }
                                picture?.let { Image(it.asImageBitmap(), null, Modifier.fillMaxWidth()) }
                            }
                        }
                    }
                }
            }
        }
    }
}
