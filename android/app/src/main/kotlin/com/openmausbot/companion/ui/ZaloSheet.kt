package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.SecureFlagPolicy
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.ZaloConnection
import com.openmausbot.companion.core.ZaloRequest
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ZaloSheet(session: Session, epoch: Long?, vi: Boolean, close: () -> Unit) {
    fun tr(local: String, en: String) = if (vi) local else en
    val scope = rememberCoroutineScope()
    var token by remember { mutableStateOf("") }
    var owner by remember { mutableStateOf<ZaloConnection?>(null) }
    var result by remember { mutableStateOf<ZaloConnection?>(null) }
    var busy by remember { mutableStateOf(false) }
    var issue by remember { mutableStateOf<String?>(null) }
    fun run(action: ZaloRequest) {
        if (busy || epoch == null) return
        token = ""
        busy = true
        issue = null
        result = null
        if (action == ZaloRequest.ListBots) owner = null
        scope.launch {
            try {
                val reply = session.zaloConnection(epoch, action)
                if (reply == null) {
                    if (action is ZaloRequest.Approve) owner = null
                    issue = if (action is ZaloRequest.Verify)
                        tr("Chưa xác minh được bot. Hãy kiểm tra lại mã.", "Couldn’t verify the bot. Check your token.")
                    else tr("Chưa xác nhận được kết quả. Hãy tải lại danh sách bot.", "Unconfirmed. Reload your bots.")
                } else if (action == ZaloRequest.ListBots) owner = reply else result = reply
            } finally { busy = false }
        }
    }
    LaunchedEffect(epoch) {
        token = ""
        result = null
        owner = null
        if (epoch != null) run(ZaloRequest.ListBots)
    }
    ModalBottomSheet(
        onDismissRequest = close,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        properties = ModalBottomSheetProperties(securePolicy = SecureFlagPolicy.SecureOn),
    ) {
        Column(
            Modifier.fillMaxWidth().imePadding().verticalScroll(rememberScrollState()).padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(tr("Kết nối Zalo", "Connect Zalo"), style = MaterialTheme.typography.titleLarge)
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
                    Text((reply.name ?: "Zalo") + " · " + reply.accountId, style = MaterialTheme.typography.titleMedium)
                    Text(user.account.orEmpty())
                    Text(tr("Ken nhận tin khi khách đồng ý và tự nhận đơn sau khi bạn lưu bảng giá.",
                        "Ken responds with customer consent and automates orders after you save prices."))
                    Text(if (reply.providerPlan == true) tr("Dùng gói Zalo của bạn. Zalo có thể tính phí. StartupBot không tự mua thêm lượt.",
                        "Replies use your Zalo plan. Zalo may charge you. StartupBot will not buy additional messages.")
                    else tr("Giới hạn " + reply.limit + " tin trong 24 giờ, dùng hạn mức của bot.",
                        "Up to " + reply.limit + " messages per 24 hours, using your bot’s allowance."))
                    var expanded by remember { mutableStateOf(false) }
                    TextButton(onClick = { expanded = !expanded }) { Text(tr("Điều khoản và quyền riêng tư", "Terms and privacy")) }
                    if (expanded) Text(reply.terms.joinToString("\n\n"))
                    Button(onClick = { run(ZaloRequest.Approve(user, reply)) }, modifier = Modifier.fillMaxWidth()) {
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
                    Button(onClick = { run(ZaloRequest.ListBots) }) { Text(tr("Xem các bot", "View bots")) }
                }
                else -> {
                    user?.accounts?.forEach { shop ->
                        Text((shop.name ?: "Zalo") + " · " + if (shop.phase == "active") tr("Đã kết nối", "Connected")
                            else tr("Cần kiểm tra", "Check connection"))
                    }
                    Text("Zalo Bot API", style = MaterialTheme.typography.titleMedium)
                    ZaloTokenGuide(vi)
                    OutlinedTextField(
                        value = token, onValueChange = { if (it.length <= 289) token = it },
                        singleLine = true, label = { Text(tr("Mã bot", "Bot token")) },
                        enabled = user?.slot != null, visualTransformation = PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false),
                        modifier = Modifier.fillMaxWidth().testTag("zalo-token"),
                    )
                    Text(tr("Chỉ dùng bot bạn được phép quản lý. Giữ kín mã, đừng gửi qua tin nhắn.",
                            "Only connect a bot you’re allowed to manage. Keep the token private and never send it in chat."), style = MaterialTheme.typography.bodyMedium)
                    Button(onClick = { if (user != null) run(ZaloRequest.Verify(user, token.trim(), vi)) },
                        enabled = user?.slot != null && token.isNotBlank(), modifier = Modifier.fillMaxWidth()) {
                        Text(tr("Kiểm tra bot", "Verify bot"))
                    }
                    issue?.let {
                        Text(it)
                        TextButton(onClick = { run(ZaloRequest.ListBots) }) { Text(tr("Tải lại", "Reload")) }
                    }
                }
            }
            TextButton(onClick = close, modifier = Modifier.testTag("zalo-close")) { Text(tr("Đóng", "Close")) }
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
        modifier = Modifier.testTag("zalo-token-guide").semantics { stateDescription = state },
    ) {
        Text(tr("Cách lấy mã bot",
            "How to get your bot token"))
    }
    if (showGuide) {
        Text(tr("1. Trong Zalo, tìm và mở “Zalo Bot Manager”.",
                "1. In Zalo, search for “Zalo Bot Manager” and open the chat."), style = MaterialTheme.typography.bodyMedium)
        Text(tr("2. Chưa có bot? Chọn “Tạo bot” trong menu. Đặt tên bắt đầu bằng “Bot”, ví dụ “Bot Bếp Mai”, rồi bấm “Tạo Bot”.",
                "2. Need a bot? Choose “Create bot” in the menu. Start the name with “Bot”, for example “Bot Mai Kitchen”, then select “Create Bot”."), style = MaterialTheme.typography.bodyMedium)
        Text(tr("3. Tìm tin nhắn Zalo gửi khi tạo bot. Sao chép riêng mã “Bot Token”, gồm cả dấu “:” trong mã.",
                "3. Find the message Zalo sent when you created your bot. Copy just the “Bot Token” value, including the colon in the code."), style = MaterialTheme.typography.bodyMedium)
        Text(tr("4. Dán vào ô “Mã bot” bên dưới và bấm “Kiểm tra bot”. Kiểm tra đúng tên bot rồi đồng ý.",
                "4. Paste it into “Bot token” below and select “Verify bot”. Check the bot name before you agree."), style = MaterialTheme.typography.bodyMedium)
    }
}
