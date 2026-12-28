package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.ui.semantics.Role
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.unit.dp
import androidx.compose.ui.res.painterResource
import com.openmausbot.companion.R
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.openmausbot.companion.core.APIError
import com.openmausbot.companion.core.CompanionClient
import com.openmausbot.companion.core.Session
import java.net.URI
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PersonalUpdates(session: Session, connectionId: String, settings: Boolean = false) {
    val epoch by session.clientEpoch.collectAsState()
    val status by session.status.collectAsState()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val locale = LocalConfiguration.current.locales[0]
    val assets = androidx.compose.ui.platform.LocalContext.current.assets
    val titles = remember(assets) {
        runCatching { assets.open("discovery/titles.json").bufferedReader().use { org.json.JSONObject(it.readText()) } }
            .getOrNull()
    }
    val title = remember(titles, locale) {
        generateSequence(locale.toLanguageTag().lowercase()) { tag ->
            tag.substringBeforeLast('-', "").ifEmpty { null }
        }.firstNotNullOfOrNull { tag -> titles?.optString(tag)?.takeIf { it.isNotBlank() } } ?: "What's new"
    }
    var open by remember(connectionId, epoch) { mutableStateOf(false) }
    if (status == Session.Status.Unauthorized) return
    if (settings) TextButton(onClick = { open = true }) {
        Text(title)
    } else IconButton(onClick = { open = !open }) { Icon(Icons.Filled.MoreVert, contentDescription = title, modifier = Modifier.rotate(90f)) }
    if (!open) return
    DisposableEffect(lifecycle, epoch, connectionId) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_PAUSE) open = false
        }
        lifecycle.addObserver(observer)
        if (lifecycle.currentState != Lifecycle.State.RESUMED) open = false
        onDispose { lifecycle.removeObserver(observer) }
    }
    var changed by remember(connectionId, epoch) { mutableStateOf(false) }
    var saving by remember(connectionId, epoch) { mutableStateOf(false) }
    EditableSheet(busy = saving, edited = changed, onClose = { open = false }) { close ->
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(title, modifier = Modifier.weight(1f).padding(start = 8.dp), style = MaterialTheme.typography.titleMedium)
                SheetCloseButton(onClose = close)
            }
            key(connectionId, epoch, locale) {
                UpdatePanel(session, connectionId, locale.toLanguageTag()) { dirty, locked ->
                    changed = dirty
                    saving = locked
                }
            }
        }
    }
}

internal fun confirmsPreferenceSave(
    submitted: CompanionClient.UpdateSettings?, current: CompanionClient.UpdateSettings,
) = submitted?.copy(enabled = true) == current

internal fun hasPendingPreferences(
    saved: CompanionClient.UpdateSettings, draft: CompanionClient.UpdateSettings, editing: Boolean,
) = editing || draft != saved

@Composable
internal fun UpdateToggle(label: String, checked: Boolean, change: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(checked, role = Role.Switch, onValueChange = change),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, Modifier.weight(1f))
        Switch(checked, onCheckedChange = null)
    }
}

@Composable
private fun UpdatePanel(session: Session, id: String, lang: String, onChange: (Boolean, Boolean) -> Unit) {
    val links = LocalUriHandler.current
    fun copy(en: String, vi: String) = if (lang.startsWith("vi")) vi else en
    val scope = rememberCoroutineScope()
    val context = androidx.compose.ui.platform.LocalContext.current
    var data by remember { mutableStateOf<CompanionClient.Updates?>(null) }
    var draft by remember { mutableStateOf<CompanionClient.UpdateSettings?>(null) }
    var submitted by remember { mutableStateOf<CompanionClient.UpdateSettings?>(null) }
    val notificationPermission = LocalCompanion.current.notifications
    val canPrompt = notificationPermission.access.value == NotificationAccess.ASKABLE
    var decided by remember { mutableStateOf(false) }
    var personalizing by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }

    suspend fun run(action: String?) {
        if (busy) return
        val epoch = session.clientEpoch.value
        val recovering = failed && draft != data?.settings && action == null
        busy = true
        failed = false
        try {
            val snapshot = data
            if (snapshot != null && action != null) {
                session.questionConsent = null
                submitted = if (action == "save") draft else null
                requireNotNull(session.mobileAccountRequest(id) {
                    try { Result.success(it.changeUpdates(snapshot, action, if (action == "save") draft else null)) }
                    catch (error: APIError.Transport) { Result.failure(error.cause ?: error) }
                }).getOrThrow()
            }
            val result = requireNotNull(session.mobileAccountRequest(id) {
                try { Result.success(it.updates(lang)) }
                catch (error: APIError.Transport) { Result.failure(error.cause ?: error) }
            }).getOrThrow()
            if (session.clientEpoch.value != epoch) return
            session.questionConsent = if (result.settings.enabled && result.settings.questions) {
                val profile = CompanionClient.UpdateProfile(result.owner, result.revision, result.settings)
                Session.QuestionConsent(epoch, profile, QuestionHints.load(context.assets)::match)
            } else null
            val sameOwner = snapshot?.owner == result.owner
            val confirmed = sameOwner && confirmsPreferenceSave(submitted, result.settings)
            submitted = null
            data = result
            if (recovering && sameOwner && !confirmsPreferenceSave(draft, result.settings)) {
                personalizing = true
                return
            }
            draft = result.settings
            decided = result.settings.follow.isNotEmpty()
            personalizing = false
            if (confirmed && result.settings.alerts && snapshot?.settings?.alerts != true &&
                android.os.Build.VERSION.SDK_INT >= 33 && canPrompt) {
                notificationPermission.act()
            }
        } catch (e: CancellationException) {
            throw e
        } catch (error: Exception) {
            failed = true
            val offline = error is java.net.SocketTimeoutException || error is java.net.UnknownHostException ||
                error is java.net.ConnectException
            if (!offline || (action != null && action != "save") || epoch != session.clientEpoch.value) {
                data = null
                draft = null
                submitted = null
            } else if (draft != data?.settings) {
                personalizing = true
            }
        } finally {
            busy = false
        }
    }
    LaunchedEffect(Unit) { run(null) }
    val result = data
    val selected = draft
    val dirty = selected != null && result != null && selected != result.settings
    SideEffect { onChange(dirty, busy && dirty) }
    if (busy) { CircularProgressIndicator(); return }
    if (failed && dirty) Text(androidx.compose.ui.res.stringResource(R.string.ui_try_again), color = MaterialTheme.colorScheme.error)
    if (failed && !dirty) {
        TextButton(onClick = { scope.launch { run(null) } }) { Text(copy("Refresh updates","Tải lại bản tin")) }
        TextButton(onClick = {
            try { links.openUri("https://news.startupbot.ai/" + copy("", "vi/")) }
            catch (_: IllegalArgumentException) { failed = true }
        }) { Text("news.startupbot.ai") }
    }
    if (result == null || selected == null) return
    val editing = hasPendingPreferences(result.settings, selected, personalizing)
    if (!editing && !failed) {
        TextButton(onClick = { scope.launch { run(null) } }) { Text(copy("Refresh updates", "Tải lại bản tin")) }
    }
    val tip = result.tip.takeUnless { dirty }
    if (tip != null) {
        var revealed by remember(tip) { mutableStateOf(false) }
        TextButton(onClick = { revealed = !revealed }) { Text(copy("Tip for you", "Mẹo cho bạn")) }
        if (revealed) {
            Text(tip, style = MaterialTheme.typography.bodyMedium)
            if (result.settings.questions) TextButton(onClick = {
                context.getSystemService(android.content.ClipboardManager::class.java)
                    ?.setPrimaryClip(android.content.ClipData.newPlainText("AI Twin", tip))
            }) { Text(copy("Copy tip for AI Twin", "Sao chép gợi ý cho AI Twin")) }
        }
    }
    if (!dirty) Column {
        var firstStory = true
        for (article in result.headlines) {
            val url = runCatching { URI(article.href) }.getOrNull() ?: continue
            val site = when (url.rawAuthority) {
                "blog.startupbot.ai" -> "blog"
                "news.startupbot.ai" -> "news"
                else -> continue
            }
            if (url.scheme != "https" || (result.edition != null && !url.path.startsWith("/" + result.edition + "/")) ||
                url.query != null || url.fragment != null || !url.path.matches(Regex("/[^/]+/" + site + "/[^/]+/?"))) continue
            if (!firstStory) HorizontalDivider(Modifier.padding(horizontal = 8.dp))
            firstStory = false
            Row(verticalAlignment = Alignment.CenterVertically) {
                UpdateHeadline(
                    title = article.title,
                    pinnedLabel = if (article.pinned) copy("Pinned", "Đã ghim") else null,
                    modifier = Modifier.weight(1f),
                ) {
                    if (!failed && result.settings.enabled && (result.settings.learn || result.settings.measure) && article.topic in result.topics) {
                        scope.launch {
                            try {
                                session.mobileAccountRequest(id) {
                                    it.changeUpdates(result, "signal", topic = article.topic)
                                    if (result.settings.measure && article.guide != null)
                                        it.changeUpdates(result, "guide", guide = article.guide, language = lang)
                                }
                            } catch (e: CancellationException) { throw e } catch (_: Exception) { return@launch }
                        }
                    }
                    try { links.openUri(article.href) } catch (_: IllegalArgumentException) { failed = true }
                }
                if (result.settings.enabled && article.topic in result.topics) {
                    var more by remember(article.href) { mutableStateOf(false) }
                    Box {
                        IconButton(onClick = { more = true }) {
                            Icon(Icons.Filled.MoreVert, contentDescription = copy("Why this article?","Vì sao tôi thấy bài này?"))
                        }
                        DropdownMenu(expanded = more, onDismissRequest = { more = false }) {
                            val reason = when(article.reason) {
                                "activity" -> copy("Recent activity","Hoạt động gần đây")
                                "follow" -> copy("Following","Đang theo dõi")
                                "explore" -> copy("Discover","Khám phá")
                                else -> copy("Recent","Mới đăng")
                            }
                            Text(reason + " · " + result.topics[article.topic], modifier=Modifier.padding(12.dp))
                            listOf(copy("More like this","Xem thêm"),copy("Less like this","Xem ít hơn"),copy("Hide topic","Ẩn chủ đề")).forEachIndexed { index, label ->
                                DropdownMenuItem(text={ Text(label) },onClick={
                                    val key=article.topic
                                    val next=(selected.follow-key)+listOfNotNull(key.takeIf{index==0})
                                    draft=selected.copy(follow=next,less=(selected.less-key)+listOfNotNull(key.takeIf{index==1}),
                                        mute=(selected.mute-key)+listOfNotNull(key.takeIf{index==2}),alerts=selected.alerts && next.isNotEmpty())
                                    more=false
                                    if (editing) personalizing = true else scope.launch { run("save") }
                                })
                            }
                        }
                    }
                }
            }
        }
        if (firstStory) Text(copy("No articles to show.", "Chưa có bài viết để hiển thị."))
    }
    HorizontalDivider()
    if (!dirty) TextButton(onClick = { personalizing = !personalizing }) { Text(copy("Personalize","Cá nhân hóa")) }
    if (!personalizing) return
    Text(copy("Topics on this account","Chủ đề của tài khoản"), style = MaterialTheme.typography.titleMedium)
    for ((key, label) in result.topics.toSortedMap()) {
        var menu by remember(key) { mutableStateOf(false) }
        val options = listOf(copy("Default","Mặc định"),copy("Follow","Theo dõi"),copy("Hide","Ẩn"),copy("Less","Xem ít hơn"))
        val value = when (key) { in selected.follow -> 1; in selected.mute -> 2; in selected.less -> 3; else -> 0 }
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
                            less = (selected.less - key) + listOfNotNull(key.takeIf { idx == 3 }),
                            mute = (selected.mute - key) + listOfNotNull(key.takeIf { idx == 2 }),
                        )
                        menu = false
                    })
                }
            }
        }
    }
    if (selected.follow.isNotEmpty()) {
        UpdateToggle(copy("Notify me about new articles on followed topics while using StartupBot",
                "Báo tôi khi có bài mới về chủ đề đã theo dõi trong lúc dùng StartupBot"), selected.alerts) { decided = true; draft = selected.copy(alerts = it) }
    }
    UpdateToggle(copy("Match short questions on this device. Sync only topic counts for 30 days. Turn off to erase.",
            "Nhận diện chủ đề câu hỏi ngắn trên thiết bị này. Chỉ đồng bộ số lần theo chủ đề trong 30 ngày. Tắt để xóa."), selected.questions) { draft = selected.copy(questions = it) }
    UpdateToggle(copy("Learn from article opens and feature use","Học từ bài tôi mở và tính năng tôi dùng"), selected.learn) { draft = selected.copy(learn = it) }
    UpdateToggle(copy("Include my region, guides and feature usage in group statistics","Góp dữ liệu khu vực, hướng dẫn và tính năng tôi dùng vào thống kê tổng hợp"), selected.measure) { draft = selected.copy(measure = it) }
    Text(copy("Each option syncs daily topic signals for 30 days. No chat text, files or keys are synced for suggestions. Turning off erases them.",
        "Mỗi lựa chọn đồng bộ tín hiệu chủ đề theo ngày trong 30 ngày. Không đồng bộ nội dung chat, tệp hay khóa cho gợi ý. Tắt để xóa."),
        style = MaterialTheme.typography.bodySmall)
    if (failed && dirty) {
        Button(onClick = { scope.launch { run(null) } }) { Text(copy("Refresh updates", "Tải lại bản tin")) }
    } else Button(onClick = { scope.launch { run("save") } }) { Text(if (selected.alerts) copy("Save and enable alerts","Lưu và bật thông báo") else copy("Save and sync","Lưu và đồng bộ")) }
    if (!dirty && result.settings.enabled) {
        TextButton(onClick = { scope.launch { run("clear") } }) { Text(copy("Clear activity","Xóa hoạt động")) }
        TextButton(onClick = { scope.launch { run("disable") } }) { Text(copy("Turn off and erase","Tắt và xóa sở thích")) }
    }
}

@Composable
internal fun UpdateHeadline(title: String, pinnedLabel: String?, modifier: Modifier = Modifier, onClick: () -> Unit) {
    TextButton(
        modifier = modifier.heightIn(min = 48.dp),
        contentPadding = PaddingValues(8.dp),
        onClick = onClick,
    ) {
        Text(
            title,
            modifier = Modifier.weight(1f),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurface,
            fontWeight = if (pinnedLabel != null) FontWeight.SemiBold else FontWeight.Normal,
            maxLines = when {
                LocalDensity.current.fontScale >= 1.3f -> Int.MAX_VALUE
                pinnedLabel != null -> 3
                else -> 2
            },
            overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
        )
        if (pinnedLabel != null) {
            Spacer(Modifier.width(8.dp))
            Icon(painterResource(R.drawable.ic_pinned_update), contentDescription = pinnedLabel,
                modifier = Modifier.size(16.dp), tint = MaterialTheme.colorScheme.primary)
        }
    }
}
