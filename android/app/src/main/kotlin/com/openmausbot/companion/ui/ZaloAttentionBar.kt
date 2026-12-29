package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.SecureFlagPolicy
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.openmausbot.companion.core.*
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.channels.SendChannel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

internal val LocalZaloLinks = staticCompositionLocalOf<SendChannel<String>?> { null }

private class Target(val owner: ZaloConnection, val shop: ZaloShopSummary, val id: String)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ZaloAttentionBar(session: Session, epoch: Long, links: ReceiveChannel<String>) {
    val vi = LocalConfiguration.current.locales[0].language == "vi"
    fun tr(local: String, en: String) = if (vi) local else en
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val scope = rememberCoroutineScope()
    var binding by remember { mutableStateOf<String?>(null) }
    var notice by remember { mutableStateOf<ZaloAttention?>(null) }
    var target by remember { mutableStateOf<Target?>(null) }
    var opening by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(epoch, lifecycle, target, links) {
        if (target != null) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (isActive && session.clientEpoch.value == epoch) {
                links.tryReceive()
                val result = session.zaloConnection(epoch, ZaloRequest.Attention(binding))
                if (!isActive || session.clientEpoch.value != epoch) break
                if (result?.phase != "attention" || result.binding == null || (binding != null && binding != result.binding)) {
                    binding = null
                    notice = null
                    delay(60_000)
                    continue
                }
                binding = result.binding
                if (notice?.id != result.attention?.id) failed = false
                notice = result.attention
                if (result.connected) delay(20_000L)
                else withTimeoutOrNull(300_000L) {
                    links.receiveAsFlow().first { it == result.binding }
                }
            }
        }
    }
    target?.let { selected ->
        ModalBottomSheet(
            onDismissRequest = { target = null },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            properties = ModalBottomSheetProperties(securePolicy = SecureFlagPolicy.SecureOn),
        ) {
            ZaloDashboard(session, epoch, selected.owner, selected.shop, vi, selected.id) { target = null }
        }
    }
    val event = notice ?: return
    val current = binding ?: return
    val body = when (event.topic ?: event.kind) {
        "answerReview" -> tr("Đã dừng gửi tin. Cần đối chiếu câu trả lời tự động.", "Sending paused. Check an unconfirmed auto-reply.")
        "sendLimit" -> tr("Hết lượt gửi. Kiểm tra đơn đang chờ báo khách.", "Sending limit reached. Check the order awaiting a reply.")
        "parking" -> tr("Khách hỏi chỗ đậu xe. Bạn xác nhận giúp Ken.", "Please confirm where the customer can park.")
        "price" -> tr("Khách cần báo giá. Bạn xác nhận giá giúp Ken.", "Please confirm a price for the customer.")
        "booking" -> tr("Khách muốn đặt lịch. Bạn kiểm tra giờ trống.", "Check availability for a booking request.")
        "support" -> tr("Khách cần hỗ trợ. Bạn xem và trả lời.", "Please review a support request.")
        "payment" -> tr("Bạn kiểm tra giao dịch của khách.", "Check the customer's payment.")
        "refund" -> tr("Bạn kiểm tra khoản cần hoàn.", "Review a pending refund.")
        "order" -> tr("Đơn hàng cần bạn kiểm tra.", "Review a customer order.")
        else -> tr("Khách đang chờ bạn trả lời.", "A customer needs your help.")
    }
    TextButton(modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp), enabled = !opening, onClick = {
        opening = true
        scope.launch {
            try {
                val owner = session.zaloConnection(epoch, ZaloRequest.ListBots)
                if (!isActive || session.clientEpoch.value != epoch) return@launch
                val shop = owner?.accounts?.singleOrNull { it.thread == event.thread }
                failed = owner?.binding != current || shop == null
                if (owner != null && !failed && shop != null) target = Target(owner, shop, event.id)
            } finally { opening = false }
        }
    }) {
        Column(Modifier.weight(1f)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Ken · Zalo", color = MaterialTheme.colorScheme.onSurface, style = MaterialTheme.typography.titleSmall)
                UnreadCount(event.count)
            }
            Text(body, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
            if (failed) Text(tr("Chưa mở được. Chạm để thử lại.", "Couldn’t open. Tap to retry."))
        }
    }
}
