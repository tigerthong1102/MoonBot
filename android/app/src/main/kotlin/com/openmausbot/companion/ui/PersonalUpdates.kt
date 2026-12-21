package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.openmausbot.companion.core.CompanionClient
import com.openmausbot.companion.core.Session
import java.net.URI
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PersonalUpdates(session: Session, connectionId: String) {
    val epoch by session.clientEpoch.collectAsState()
    val status by session.status.collectAsState()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val locale = LocalConfiguration.current.locales[0]
    val title = if (locale.language == "vi") "Có gì mới" else "What’s new"
    var open by remember(connectionId, epoch) { mutableStateOf(false) }
    if (status == Session.Status.Unauthorized) return
    IconButton(onClick = { open = !open }) { Icon(Icons.Filled.MoreVert, contentDescription = title, modifier = Modifier.rotate(90f)) }
    if (!open) return
    DisposableEffect(lifecycle, epoch, connectionId) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_PAUSE) open = false
        }
        lifecycle.addObserver(observer)
        if (lifecycle.currentState != Lifecycle.State.RESUMED) open = false
        onDispose { lifecycle.removeObserver(observer) }
    }
    ModalBottomSheet(onDismissRequest = { open = false }) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(title, modifier = Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                TextButton(onClick = { open = false }) { Text(if (locale.language == "vi") "Đóng" else "Close") }
            }
            key(connectionId, epoch, locale) { UpdatePanel(session, connectionId, locale.toLanguageTag()) }
        }
    }
}

@Composable
private fun UpdatePanel(session: Session, id: String, lang: String) {
    val links = LocalUriHandler.current
    fun copy(en: String, vi: String) = if (lang.startsWith("vi")) vi else en
    val scope = rememberCoroutineScope()
    var data by remember { mutableStateOf<CompanionClient.Updates?>(null) }
    var draft by remember { mutableStateOf<CompanionClient.UpdateSettings?>(null) }
    val notificationPermission = LocalCompanion.current.notifications
    val canPrompt = notificationPermission.access.value == NotificationAccess.ASKABLE
    var decided by remember { mutableStateOf(false) }
    var personalizing by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    var site by remember { mutableStateOf("blog") }

    suspend fun run(action: String?) {
        if (busy) return
        busy = true
        failed = false
        try {
            val snapshot = data
            if (snapshot != null && action != null) {
                session.mobileAccountRequest(id) {
                    it.changeUpdates(snapshot, action, if (action == "save") draft else null)
                }
            }
            val result = requireNotNull(session.mobileAccountRequest(id) { it.updates(lang) })
            data = result
            draft = result.settings
            decided = result.settings.follow.isNotEmpty()
            personalizing = false
            if (action == "save" && result.settings.alerts && snapshot?.settings?.alerts != true &&
                android.os.Build.VERSION.SDK_INT >= 33 && canPrompt) {
                notificationPermission.act()
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            failed = true
            data = null
            draft = null
        } finally {
            busy = false
        }
    }
    LaunchedEffect(Unit) { run(null) }
    val result = data
    val selected = draft
    if (busy) { CircularProgressIndicator(); return }
    if (failed) {
        TextButton(onClick = { scope.launch { run(null) } }) { Text(copy("Refresh updates","Tải lại bản tin")) }
        return
    }
    if (result == null || selected == null) return
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        FilterChip(site == "blog", { site = "blog" }, label = { Text("Blog") })
        FilterChip(site == "news", { site = "news" }, label = { Text(copy("News","Tin tức")) })
    }
    val tip = result.tip
    if (site == "blog" && tip != null) {
        var revealed by remember(tip) { mutableStateOf(false) }
        TextButton(onClick = { revealed = !revealed }) { Text(copy("Tip for you", "Mẹo cho bạn")) }
        if (revealed) Text(tip, style = MaterialTheme.typography.bodyMedium)
    }
    for (article in if (site == "news") result.news else result.blog) {
        val url = runCatching { URI(article.href) }.getOrNull() ?: continue
        if (url.scheme != "https" || url.rawAuthority != site + ".startupbot.ai" ||
            url.query != null || url.fragment != null || !url.path.matches(Regex("/[^/]+/" + site + "/[^/]+/?"))) continue
        TextButton(onClick = {
            if (result.settings.enabled && (result.settings.learn || result.settings.measure) && article.topic in result.topics) {
                scope.launch {
                    try {
                        session.mobileAccountRequest(id) { it.changeUpdates(result, "signal", topic = article.topic) }
                    } catch (e: CancellationException) { throw e } catch (_: Exception) { return@launch }
                }
            }
            try { links.openUri(article.href) } catch (_: IllegalArgumentException) { failed = true }
        }) { Text(article.title, modifier = Modifier.fillMaxWidth(), maxLines = 2, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis) }
    }
    HorizontalDivider()
    TextButton(onClick = { personalizing = !personalizing }) { Text(copy("Personalize","Cá nhân hóa")) }
    if (!personalizing) return
    Text(copy("Topics on this account","Chủ đề của tài khoản"), style = MaterialTheme.typography.titleMedium)
    for ((key, label) in result.topics.toSortedMap()) {
        var menu by remember(key) { mutableStateOf(false) }
        val options = listOf(copy("Default","Mặc định"),copy("Follow","Theo dõi"),copy("Hide","Ẩn"))
        val value = when (key) { in selected.follow -> 1; in selected.mute -> 2; else -> 0 }
        Box {
            TextButton(onClick = { menu = true }, modifier = Modifier.fillMaxWidth()) {
                Text(label, modifier = Modifier.weight(1f))
                Text(options[value])
            }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                options.forEachIndexed { idx, text ->
                    DropdownMenuItem(text = { Text(text) }, onClick = {
                        val next = (selected.follow - key) + listOfNotNull(key.takeIf { idx == 1 })
                        draft = selected.copy(
                            alerts = next.isNotEmpty() && (selected.alerts || !decided),
                            follow = next,
                            mute = (selected.mute - key) + listOfNotNull(key.takeIf { idx == 2 }),
                        )
                        menu = false
                    })
                }
            }
        }
    }
    if (selected.follow.isNotEmpty()) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(copy("Notify me about new articles on followed topics while using StartupBot",
                "Báo tôi khi có bài mới về chủ đề đã theo dõi trong lúc dùng StartupBot"), Modifier.weight(1f))
            Switch(selected.alerts, { decided = true; draft = selected.copy(alerts = it) })
        }
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(copy("Learn from article opens and feature use","Học từ bài tôi mở và tính năng tôi dùng"), Modifier.weight(1f))
        Switch(selected.learn, { draft = selected.copy(learn = it) })
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(copy("Include my activity in editorial statistics","Góp hoạt động vào thống kê biên tập"), Modifier.weight(1f))
        Switch(selected.measure, { draft = selected.copy(measure = it) })
    }
    Text(copy("Each option syncs daily topic signals for 30 days. No chats, files or keys. Turning off erases them.",
        "Mỗi lựa chọn đồng bộ tín hiệu chủ đề theo ngày trong 30 ngày. Không dùng nội dung chat, tệp hay khóa. Tắt để xóa."),
        style = MaterialTheme.typography.bodySmall)
    Button(onClick = { scope.launch { run("save") } }) { Text(if (selected.alerts) copy("Save and enable alerts","Lưu và bật thông báo") else copy("Save and sync","Lưu và đồng bộ")) }
    if (result.settings.enabled) {
        TextButton(onClick = { scope.launch { run("clear") } }) { Text(copy("Clear activity","Xóa hoạt động")) }
        TextButton(onClick = { scope.launch { run("disable") } }) { Text(copy("Turn off and erase","Tắt và xóa sở thích")) }
    }
}
