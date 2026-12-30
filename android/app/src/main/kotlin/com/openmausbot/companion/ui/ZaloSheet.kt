package com.openmausbot.companion.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import com.openmausbot.companion.core.OaProfile
import com.openmausbot.companion.core.ZaloShopSummary
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.SecureFlagPolicy
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.ZaloConnection
import com.openmausbot.companion.core.ZaloRequest
import java.security.MessageDigest
import java.text.Normalizer
import java.util.Locale
import kotlinx.coroutines.Job
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

private val shopWhitespace = Regex("[\\p{Z}\\p{Cc}\\p{Cf}]+")

internal fun ZaloConnection.shopLabel(shop: ZaloShopSummary): String {
    fun title(name: String?): String {
        val clean = shopWhitespace.replace(name.orEmpty(), " ").trim()
        return Normalizer.normalize(clean, Normalizer.Form.NFC)
    }
    val name = title(shop.name)
    val fallback = name.all { it in '0'..'9' }
    val label = if (fallback) "Zalo" else name
    val thread = shop.thread?.takeIf { it.isNotBlank() } ?: return label
    if (!fallback && accounts.none { it.thread != thread && title(it.name).equals(name, ignoreCase = true) }) return label
    val code = MessageDigest.getInstance("SHA-256").digest(thread.toByteArray(Charsets.UTF_8))
        .take(5).joinToString("") { "%02X".format(Locale.ROOT, it) }
    return "$label · $code"
}

@Composable
internal fun ZaloCheckbox(label: String, checked: Boolean, enabled: Boolean = true, onChange: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp)
            .toggleable(value = checked, enabled = enabled, role = Role.Checkbox, onValueChange = onChange),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Checkbox(checked, onCheckedChange = null, enabled = enabled)
        Text(label)
    }
}

@Composable
internal fun ZaloSheet(session: Session, epoch: Long?, vi: Boolean, close: () -> Unit) {
    key(session, epoch) { ZaloForm(session, epoch, vi, close) }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ZaloForm(session: Session, epoch: Long?, vi: Boolean, close: () -> Unit) {
    val links = LocalZaloLinks.current
    fun tr(local: String, en: String) = if (vi) local else en
    val scope = rememberCoroutineScope()
    var token by remember { mutableStateOf("") }
    var oa by remember { mutableStateOf(false) }
    var adding by remember { mutableStateOf(false) }
    var selected by remember { mutableStateOf<ZaloShopSummary?>(null) }
    var owner by remember { mutableStateOf<ZaloConnection?>(null) }
    var result by remember { mutableStateOf<ZaloConnection?>(null) }
    var busy by remember { mutableStateOf(false) }
    var issue by remember { mutableStateOf<String?>(null) }
    var needsStatus by remember { mutableStateOf(false) }
    var initial by remember { mutableStateOf<Job?>(null) }
    val unavailable = tr("Không thể kết nối Zalo. Hãy kiểm tra kết nối mạng rồi thử lại.",
        "Couldn’t connect to Zalo. Check your internet connection and try again.")
    LaunchedEffect(epoch) {
        if (epoch != null) {
            initial = launch {
                val shops = session.zaloConnection(epoch, ZaloRequest.ListBots)
                if (isActive) owner = shops
            }
        }
    }
    fun submit(block: suspend (Long) -> Unit) {
        if (busy || epoch == null) return
        initial?.cancel()
        token = ""
        busy = true
        issue = null
        scope.launch {
            try { block(epoch) } finally { busy = false }
        }
    }
    fun viewBots() = submit { current ->
        val shops = session.zaloConnection(current, ZaloRequest.ListBots)
        if (shops == null) issue = unavailable else {
            owner = shops
            adding = false
            needsStatus = false
            result = null
        }
    }
    suspend fun openActive(current: Long, user: ZaloConnection) {
        val active = result?.takeIf { it.phase == "active" } ?: return
        val refreshed = session.zaloConnection(current, ZaloRequest.ListBots) ?: return
        if (refreshed.binding != user.binding || active.thread == null) return
        val match = refreshed.accounts.firstOrNull {
            it.slot == active.slot && it.thread == active.thread && it.phase == "active"
        } ?: return
        if (session.clientEpoch.value != current || !kotlin.coroutines.coroutineContext.isActive) return
        refreshed.binding?.let { links?.trySend(it) }
        owner = refreshed
        adding = false
        result = null
        selected = match
    }
    fun verify(input: String) = submit { current ->
        val user = owner?.takeIf { it.slot != null && it.binding != null }
            ?: session.zaloConnection(current, ZaloRequest.ListBots)
        if (user?.slot == null || user.binding == null) {
            issue = unavailable
            return@submit
        }
        result = session.zaloConnection(current, ZaloRequest.Verify(user, input, vi))
        owner = if (result != null) user else null
        if (result == null) issue = tr("Không thể kết nối Zalo. Hãy kiểm tra mã Bot rồi thử lại.", "Couldn’t connect to Zalo. Check your bot token and try again.")
        openActive(current, user)
    }
    fun approve(user: ZaloConnection, bot: ZaloConnection, dailyLimit: Int?) = submit { current ->
        result = session.zaloConnection(current, ZaloRequest.Approve(user, bot, dailyLimit))
        if (result == null) {
            owner = null
            needsStatus = true
            issue = tr("Chưa xác nhận được kết nối. Hãy kiểm tra trạng thái trước khi thử lại.",
                "Connection unconfirmed. Check the status before trying again.")
        }
        openActive(current, user)
    }
    ModalBottomSheet(
        onDismissRequest = close,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        properties = ModalBottomSheetProperties(securePolicy = SecureFlagPolicy.SecureOn),
    ) {
        val shop = selected
        val account = owner
        if (shop != null && epoch != null && account != null) {
            ZaloDashboard(session, epoch, account, shop, vi) { selected = null; viewBots() }
            return@ModalBottomSheet
        }
        Column(
            Modifier.fillMaxWidth().imePadding().verticalScroll(rememberScrollState()).padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            DismissibleSheetTitle(tr("Kết nối Zalo", "Connect Zalo"), close, closeModifier = Modifier.testTag("zalo-close"))
            val user = owner
            val reply = result
            when {
                epoch == null -> {
                    Text(tr("Kiểm tra kết nối mạng và đăng nhập vào StartupBot trên điện thoại.",
                        "Check your internet connection and sign in to StartupBot on this phone."))
                    ZaloTokenGuide(vi)
                }
                busy -> CircularProgressIndicator()
                reply?.phase == "candidate" && user != null -> {
                    Text(reply.name ?: "Zalo", style = MaterialTheme.typography.titleMedium)
                    user.account?.takeIf { it.isNotBlank() }?.let { Text("StartupBot · " + it, style = MaterialTheme.typography.bodyMedium) }
                    Text(tr("Ken nhận tin khi khách đồng ý và tự nhận đơn sau khi bạn lưu bảng giá.",
                        "Ken responds with customer consent and automates orders after you save prices."))
                    var usePlan by remember(reply.id) { mutableStateOf(false) }
                    var dailyLimit by remember(reply.id) { mutableStateOf(reply.limit?.toString().orEmpty()) }
                    val plan = reply.providerPlan == true && (!reply.allowPlan || usePlan)
                    val maximum = reply.maxLimit
                    val custom = maximum != null && !plan
                    val cap = dailyLimit.toIntOrNull()
                    val valid = !custom || cap != null && cap in 1..(maximum ?: 0)
                    if (reply.allowPlan) ZaloCheckbox(
                        tr("Dùng gói Zalo, không giới hạn thêm", "Use my Zalo plan without an extra cap"), usePlan
                    ) { usePlan = it }
                    if (plan) Text(tr("StartupBot không giới hạn số tin gửi. Zalo có thể tính phí. StartupBot không tự mua thêm lượt.",
                        "StartupBot won’t cap sends. Zalo fees may apply. StartupBot won’t buy extra messages."))
                    else if (maximum != null) {
                        OutlinedTextField(dailyLimit, { dailyLimit = it }, singleLine = true, isError = !valid,
                            modifier = Modifier.fillMaxWidth().testTag("zalo-daily-limit"),
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                            label = { Text(tr("Số tin tối đa trong 24 giờ", "Maximum messages per 24 hours")) })
                        Text(tr("Chọn từ 1 đến $maximum tin mỗi 24 giờ. Zalo có thể tính phí.",
                            "Choose 1 to $maximum messages per 24 hours. Zalo fees may apply."))
                    } else Text(tr("Giới hạn ${reply.limit} tin trong 24 giờ. Zalo có thể tính phí.",
                        "Up to ${reply.limit} messages per 24 hours. Zalo fees may apply."))
                    var expanded by remember { mutableStateOf(false) }
                    TextButton(onClick = { expanded = !expanded }) { Text(tr("Chi tiết và điều khoản", "Details and terms")) }
                    if (expanded) {
                        Text(tr("ID Bot trên Zalo", "Zalo bot ID") + " · " + reply.accountId)
                        Text(tr("Điều khoản và quyền riêng tư", "Terms and privacy"))
                        Text(reply.terms.joinToString("\n\n"))
                    }
                    Button(onClick = { approve(user, reply, if (custom) cap else null) }, enabled = valid, modifier = Modifier.fillMaxWidth()) {
                        Text(tr("Đồng ý kết nối", "Agree and connect"))
                    }
                    TextButton(onClick = { result = null }) { Text(tr("Đổi bot", "Choose another bot")) }
                }
                reply != null -> {
                    Text(if (reply.phase == "active") tr("Đã kết nối. Thêm bảng giá để Ken tự nhận đơn.",
                        "Connected. Add prices to automate orders.")
                    else if (reply.phase == "managed") tr("Bot đang nhận tin ở nơi khác. Hãy ngắt kết nối cũ trước. StartupBot chưa thay đổi gì.",
                        "This bot is connected elsewhere. Disconnect it there first. StartupBot left it unchanged.")
                    else tr("Chưa xác nhận được đường nhận tin.", "Message delivery is unconfirmed."))
                    Button(onClick = { viewBots() }) { Text(tr("Bảng điều hành", "Dashboard")) }
                }
                needsStatus -> {
                    Button(onClick = { viewBots() }) { Text(tr("Kiểm tra trạng thái", "Check status")) }
                }
                else -> {
                    user?.accounts?.forEach { item ->
                        TextButton(
                            onClick = { token = ""; selected = item },
                            enabled = item.thread != null && item.phase in listOf("active", "paused", "repair", "disconnecting"),
                            modifier = Modifier.testTag("zalo-dashboard-" + item.slot),
                        ) {
                            Text(user.shopLabel(item) + " · " + if (item.phase == "active") tr("Đã kết nối", "Connected")
                                else if (item.phase == "paused") tr("Đã tạm dừng", "Paused")
                                else tr("Cần kiểm tra", "Check connection"))
                        }
                    }
                    if (!user?.accounts.isNullOrEmpty() && !adding && !oa) {
                        TextButton(onClick = { adding = true }) { Text(tr("＋ Kết nối thêm Zalo", "＋ Connect another Zalo bot")) }
                    } else {
                        val methods = listOf(tr("Mã Bot (Token)", "Bot token"), tr("API Zalo OA", "Zalo OA API"))
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            methods.forEachIndexed { i, title ->
                                val active = oa == (i == 1)
                                FilterChip(
                                    selected = active,
                                    onClick = {
                                        if (!active) {
                                            oa = i == 1
                                            adding = true
                                            token = ""
                                            issue = null
                                        }
                                    },
                                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = if (active) 0.15f else 0.07f)),
                                    label = { Text(title, style = MaterialTheme.typography.bodyLarge) },
                                    modifier = Modifier.weight(1f).heightIn(min = 48.dp).testTag("zalo-method-$i"),
                                )
                            }
                        }
                        if (oa) {
                            ZaloOA(session, epoch, user, vi)
                        } else {
                            OutlinedTextField(
                                value = token, onValueChange = { token = it; issue = null; adding = true },
                                singleLine = true, textStyle = MaterialTheme.typography.bodyLarge,
                                label = { Text(tr("Mã Bot (Token)", "Bot token")) },
                                visualTransformation = PasswordVisualTransformation(),
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false),
                                modifier = Modifier.fillMaxWidth().testTag("zalo-token"),
                            )
                            Button(onClick = { verify(token.trim()) },
                                enabled = token.isNotBlank(), modifier = Modifier.fillMaxWidth().testTag("zalo-verify")) {
                                Text(tr("Kết nối Zalo", "Connect Zalo"))
                            }
                            ZaloTokenGuide(vi)
                            Text(tr("Giữ kín mã, đừng chia sẻ với ai.",
                                    "Keep your token private. Never share it with anyone."), style = MaterialTheme.typography.bodyMedium)
                        }
                    }          }
            }
            if (!busy) issue?.let { Text(it, modifier = Modifier.testTag("zalo-error")) }
        }
    }
}

@Composable
private fun ZaloTokenGuide(vi: Boolean) {
    fun tr(local: String, en: String) = if (vi) local else en
    var showGuide by remember { mutableStateOf(false) }
    val focus = LocalFocusManager.current
    val state = if (showGuide) tr("Đã mở", "Expanded") else tr("Đã thu gọn", "Collapsed")
    TextButton(
        onClick = { focus.clearFocus(); showGuide = !showGuide },
        colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.onSurfaceVariant),
        modifier = Modifier.testTag("zalo-token-guide").semantics { stateDescription = state },
    ) {
        Text(tr("Hướng dẫn lấy mã Bot",
            "How to get your bot token"))
    }
    if (showGuide) {
        Text(tr("1. Trong Zalo, tìm và mở “Zalo Bot Manager”.",
                "1. In Zalo, search for “Zalo Bot Manager” and open the chat."), style = MaterialTheme.typography.bodyMedium)
        Text(tr("2. Chưa có bot? Chọn “Tạo bot” trong menu. Đặt tên bắt đầu bằng “Bot”, ví dụ “Bot Bếp Mai”, rồi bấm “Tạo Bot”.",
                "2. Need a bot? Choose “Create bot” in the menu. Start the name with “Bot”, for example “Bot Mai Kitchen”, then select “Create Bot”."), style = MaterialTheme.typography.bodyMedium)
        Text(tr("3. Tìm tin nhắn Zalo gửi khi tạo bot. Sao chép riêng mã “Bot Token”, gồm cả dấu “:” trong mã.",
                "3. Find the message Zalo sent when you created your bot. Copy just the “Bot Token” value, including the colon in the code."), style = MaterialTheme.typography.bodyMedium)
        Text(tr("4. Dán vào ô “Mã Bot (Token)” và bấm “Kết nối Zalo”. Kiểm tra đúng tên bot rồi đồng ý.",
                "4. Paste it into “Bot token” and select “Connect Zalo”. Check the bot name before you agree."), style = MaterialTheme.typography.bodyMedium)
    }
}

@Composable
private fun ZaloOA(session: Session, epoch: Long, owner: ZaloConnection?, vi: Boolean) {
    fun tr(local: String, en: String) = if (vi) local else en
    val scope = rememberCoroutineScope()
    var id by remember { mutableStateOf("") }
    var token by remember { mutableStateOf("") }
    var adding by remember { mutableStateOf(false) }
    var guide by remember { mutableStateOf(false) }
    var profiles by remember { mutableStateOf(emptyList<OaProfile>()) }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf<String?>(null) }
    var remove by remember { mutableStateOf<OaProfile?>(null) }
    var version by remember { mutableIntStateOf(0) }
    LaunchedEffect(owner) {
        if (owner != null && version == 0) {
            val result = session.zaloConnection(epoch, ZaloRequest.OA(owner, "oaList"))
            if (isActive && version == 0 && result?.phase == "oa") {
                profiles = result.profiles
                adding = id.isNotEmpty() || token.isNotEmpty()
            }
        }
    }
    fun submit(action: String, profile: OaProfile? = null) {
        if (busy) return
        val access = if (action == "oaConnect") token.trim() else null
        val account = profile?.oaId ?: id.trim()
        token = ""
        busy = true
        version++
        message = null
        scope.launch {
            try {
                val user = owner ?: session.zaloConnection(epoch, ZaloRequest.ListBots)
                val result = user?.let {
                    session.zaloConnection(epoch, ZaloRequest.OA(it, action, account,
                        profiles.firstOrNull { row -> row.oaId == account }?.version, access))
                }
                if (result?.phase == "oa") {
                    profiles = result.profiles
                    id = ""
                    token = ""
                    adding = false
                    guide = false
                    message = if (action == "oaDisconnect") tr("Đã ngắt kết nối", "Disconnected") else tr("Đã xác minh hồ sơ", "Profile verified")
                } else message = tr("Chưa kết nối được. Kiểm tra OA ID, mã truy cập và quyền đọc hồ sơ.", "Couldn’t connect. Check the OA ID, access token and profile permissions.")
            } finally { busy = false }
        }
    }
    profiles.forEach { row ->
        Text(row.name + " · " + row.oaId)
        Row {
            TextButton(onClick = { submit("oaRefresh", row) }, enabled = !busy) { Text(tr("Làm mới", "Refresh")) }
            TextButton(onClick = { remove = row }, enabled = !busy) { Text(tr("Ngắt kết nối", "Disconnect")) }
        }
    }
    remove?.let { row ->
        AlertDialog(onDismissRequest = { remove = null }, title = { Text(tr("Xóa kết nối OA đã lưu trong StartupBot?", "Remove this saved OA connection from StartupBot?")) },
            confirmButton = { TextButton(onClick = { remove = null; submit("oaDisconnect", row) }) { Text(tr("Ngắt kết nối", "Disconnect")) } },
            dismissButton = { TextButton(onClick = { remove = null }) { Text(tr("Hủy", "Cancel")) } })
    }
    if (profiles.isNotEmpty()) {
        TextButton(onClick = {
            adding = !adding
            id = ""
            token = ""
            message = null
        }, enabled = !busy, modifier = Modifier.testTag("zalo-oa-add")) {
            Text(if (adding) tr("Hủy", "Cancel") else tr("Thêm OA hoặc đổi mã", "Add an OA or update a token"))
        }
    }
    if (profiles.isEmpty() || adding) {
        OutlinedTextField(id, { id = it; message = null }, label = { Text("OA ID") }, singleLine = true, enabled = !busy,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
            modifier = Modifier.fillMaxWidth().testTag("zalo-oa-id"))
        OutlinedTextField(token, { token = it; message = null }, label = { Text(tr("Mã truy cập OA", "OA access token")) }, singleLine = true, enabled = !busy,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false),
            visualTransformation = PasswordVisualTransformation(), modifier = Modifier.fillMaxWidth().testTag("zalo-oa-token"))
    }
    Text(tr("Chỉ đọc hồ sơ OA. Mã được lưu mã hóa. Chưa nhận hoặc gửi tin nhắn OA.", "Read-only OA profile. Your token is stored encrypted. OA messaging is unavailable."), style = MaterialTheme.typography.bodyMedium)
    if (profiles.isEmpty() || adding) {
        Button(onClick = { submit("oaConnect") }, enabled = !busy && id.isNotBlank() && token.isNotBlank(),
            modifier = Modifier.fillMaxWidth().testTag("zalo-oa-connect")) { Text(tr("Kết nối API Zalo OA", "Connect Zalo OA API")) }
    }
    message?.let { Text(it) }
    TextButton(onClick = { guide = !guide }, colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.onSurfaceVariant)) {
        Text(tr("Hướng dẫn lấy API Zalo OA", "How to get Zalo OA API access"))
    }
    if (guide) {
        Text(tr("1. Vào oa.zalo.me, chọn tài khoản doanh nghiệp bạn quản lý. Sao chép OA ID trong thông tin tài khoản.", "1. Open oa.zalo.me and select the business account you manage. Copy the OA ID from its profile."), style = MaterialTheme.typography.bodyMedium)
        Text(tr("2. Vào developers.zalo.me, chọn ứng dụng đã được cấp quyền quản lý OA. Nếu chưa có, tạo ứng dụng và nhờ quản trị viên OA cấp quyền.", "2. Open developers.zalo.me and select the app authorized to manage your OA. If needed, create an app and ask the OA administrator to grant access."), style = MaterialTheme.typography.bodyMedium)
        Text(tr("3. Trong công cụ API Explorer, chọn ứng dụng và OA, rồi cấp quyền. Sao chép mã truy cập OA (Access Token). Nếu doanh nghiệp đã tích hợp API, hãy lấy mã từ người quản lý ứng dụng.", "3. In API Explorer, select your app and OA and grant access. Copy the OA Access Token. For an existing integration, get the token from your app administrator."), style = MaterialTheme.typography.bodyMedium)
        Text(tr("4. Nhập OA ID, dán mã truy cập và chọn “Kết nối API Zalo OA”. Khi mã hết hạn, dùng mã mới. Giữ kín mã, đừng chia sẻ với ai.", "4. Enter the OA ID, paste the access token and select “Connect Zalo OA API”. Replace expired tokens. Keep your token private."), style = MaterialTheme.typography.bodyMedium)
    }
}
