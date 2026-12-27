package com.openmausbot.companion.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Share
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.openmausbot.companion.R
import com.openmausbot.companion.core.*
import java.text.NumberFormat
import java.util.Locale
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

@Composable
internal fun ZaloDashboard(
    session: Session, epoch: Long, owner: ZaloConnection, shop: ZaloShopSummary, vi: Boolean, focus: String? = null, back: () -> Unit,
) {
    fun tr(local: String, en: String) = if (vi) local else en
    val format = remember(vi) { NumberFormat.getNumberInstance(if (vi) Locale.forLanguageTag("vi-VN") else Locale.US) }
    fun money(n: Long) = format.format(n) + " ₫"
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val scope = rememberCoroutineScope()
    val list = rememberLazyListState()
    var data by remember { mutableStateOf<ZaloDesk?>(null) }
    fun displayUnit(raw: String, count: Double = 1.0) = if (vi) raw else
        data?.unitNames?.get(raw)?.getOrNull(if (count == 1.0) 0 else 1) ?: raw
    fun qty(n: Double, unit: String?) = format.format(n) + (unit?.let { " " + displayUnit(it, n) } ?: "")
    val buyer = remember { Regex("Khách [0-9]+") }
    fun customer(name: String) = if (!vi && buyer.matches(name)) "Customer " + name.removePrefix("Khách ") else name
    var section by remember { mutableIntStateOf(if (focus?.startsWith("YC-") == true) 1 else 0) }
    var item by remember { mutableStateOf(ZaloItemDraft()) }
    var adding by remember { mutableStateOf(false) }
    var query by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var warning by remember { mutableStateOf<String?>(null) }
    var confirm by remember { mutableStateOf<Pair<String, ZaloRequest.Edit>?>(null) }
    val drafts = remember { mutableStateMapOf<String, String>() }
    val tabs = listOf(tr("Đơn hàng", "Orders"), tr("Tin nhắn", "Messages"), tr("Kho", "Stock"), tr("Sổ ca", "Shift"))
    val icons = listOf(R.drawable.zalo_orders, R.drawable.zalo_messages, R.drawable.zalo_stock, R.drawable.zalo_shift)
    fun message(m: ZaloDesk.Message): String {
        val author = when {
            m.from == "customer" || m.to == "inbound" -> tr("Khách", "Customer")
            m.from == "owner" -> tr("Bạn", "You")
            else -> "Ken"
        }
        return author + " · " + m.text
    }
    suspend fun load(page: Int? = null, edit: ZaloRequest.Edit? = null) {
        if (busy || confirm != null || !lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) return
        val prior = data
        val action = if (edit == null) ZaloRequest.Desk(owner, shop, page ?: prior?.ticketPage ?: 0, if (page == null) prior?.revision else null)
        else ZaloRequest.Change(owner, prior ?: return, edit)
        busy = true
        try {
            val result = session.zaloConnection(epoch, action)
            val next = result?.desk
            when {
                result?.phase == "unchanged" && prior != null -> warning = null
                next?.slot == shop.slot && next.thread == shop.thread -> {
                    data = next
                    warning = null
                    if (edit is ZaloRequest.Add) {
                        item = ZaloItemDraft()
                        adding = false
                        query = ""
                    }
                    if (edit is ZaloRequest.Reply) drafts.remove(edit.ticket.id)
                }
                else -> warning = tr("Chưa xác nhận được dữ liệu. Làm mới để kiểm tra.", "Unconfirmed result. Refresh to check.")
            }
        } finally { busy = false }
    }
    LaunchedEffect(shop.thread, epoch, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (isActive) { load(); delay(15_000) }
        }
    }
    BackHandler(onBack = back)
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = back) { Icon(Icons.AutoMirrored.Filled.ArrowBack, tr("Quay lại", "Back")) }
        Text(shop.name ?: "Zalo", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
        IconButton(onClick = { scope.launch { load() } }, enabled = !busy) { Icon(Icons.Filled.Refresh, tr("Làm mới", "Refresh")) }
    }
    val columns = if (LocalDensity.current.fontScale > 1.35f) 1 else 2
    val view = data
    val write = view?.active == true && shop.phase == "active" && !busy && warning == null
    LazyColumn(Modifier.fillMaxWidth().imePadding(), state = list, contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item {
            tabs.indices.chunked(columns).forEach { row ->
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    row.forEach { i ->
                        val current = section == i
                        FilledTonalButton(
                            onClick = { section = i; query = "" },
                            modifier = Modifier.weight(1f).heightIn(min = 48.dp).semantics { selected = current },
                            colors = if (current) ButtonDefaults.buttonColors() else ButtonDefaults.filledTonalButtonColors(),
                            shape = MaterialTheme.shapes.medium, contentPadding = PaddingValues(8.dp),
                        ) {
                            Icon(painterResource(icons[i]), null, Modifier.size(18.dp))
                            Spacer(Modifier.width(8.dp))
                            Text(tabs[i], style = MaterialTheme.typography.bodyLarge)
                        }
                    }
                }
                Spacer(Modifier.height(8.dp))
            }
        }
        warning?.let { item { Text(it, color = MaterialTheme.colorScheme.error) } }
        if (view == null) {
            if (busy) item { CircularProgressIndicator() }
            return@LazyColumn
        }
        if (!view.active) item { Text(tr("Chỉ xem · Cần kết nối lại", "Read only · Reconnect to manage")) }
        if (section == 0 || section == 2) item {
            OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth(), singleLine = true,
                label = { Text(if (section == 0) tr("Tìm đơn, khách, hàng", "Search orders, customers, items") else tr("Tìm mặt hàng", "Search items")) })
        }
        when (section) {
            0 -> {
                val rows = view.orders.filter { o ->
                    (o.id + " " + customer(o.customer) + " " + o.items.joinToString { it.name }).contains(query, true)
                }
                if (rows.isEmpty()) item {
                    Text(if (view.automatic || query.isNotEmpty()) tr("Chưa có đơn hàng", "No orders yet")
                        else tr("Thêm bảng giá để Ken tự nhận đơn.", "Add prices to automate orders."))
                }
                if (rows.isEmpty() && query.isEmpty() && !view.automatic && view.pricing && view.active) item {
                    TextButton(onClick = { adding = true; section = 2 }, enabled = write) {
                        Text(tr("+ Thêm mặt hàng", "+ Add item"))
                    }
                }
                items(rows.sortedByDescending { it.id == focus }, key = { "order-" + it.id }) { order ->
                    if (focus == order.id) Text(tr("Cần bạn kiểm tra", "Needs your review"), color = MaterialTheme.colorScheme.error)
                    val status = when {
                        order.hold -> tr("Cần kiểm tra", "Needs review")
                        order.phase == "missing" -> tr("Chờ thông tin", "Missing details")
                        order.phase == "quote" -> tr("Chờ khách chốt", "Awaiting confirmation")
                        order.phase == "kitchen" -> tr("Đang chuẩn bị", "Preparing")
                        order.phase == "shipping" && order.pickup -> tr("Chờ khách lấy", "Ready for pickup")
                        order.phase == "shipping" && order.dispatched -> tr("Đang giao", "Out for delivery")
                        order.phase == "shipping" -> tr("Chờ giao", "Ready for delivery")
                        order.phase == "done" -> tr("Hoàn tất", "Completed")
                        order.phase == "cancelled" -> tr("Đã hủy", "Cancelled")
                        else -> tr("Cần kiểm tra", "Needs review")
                    }
                    val receipt = buildList {
                        add(order.id + " · " + status)
                        order.items.forEach { add(qty(it.count, it.unit) + " × " + it.name) }
                        if (order.fee > 0) add(tr("Phí giao ", "Delivery ") + money(order.fee))
                        add(tr("Tổng ", "Total ") + money(order.total))
                    }.joinToString("\n")
                    Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
                        HorizontalDivider()
                        Text(customer(order.customer), style = MaterialTheme.typography.titleMedium)
                        Text(receipt)
                        if (order.pickup) Text(tr("Khách tự lấy", "Pickup")) else order.address?.let { Text(it) }
                        order.instruction?.let { Text(it) }
                        order.proposedAddress?.let { Text(tr("Địa chỉ đề xuất · ", "Proposed address · ") + it) }
                        if (order.paymentReview) Text(tr("Cần xác minh thanh toán", "Verify payment"), color = MaterialTheme.colorScheme.error)
                        if (order.phase == "cancelled" && order.paid > 0) {
                            Text((if (order.refunded) tr("Đã hoàn ", "Refunded ") else tr("Cần hoàn ", "Refund due ")) + money(order.paid))
                        } else if (order.paid > 0 || order.phase == "done") {
                            Text(tr("Đã thu ", "Received ") + money(order.paid) + tr(" · Còn ", " · Due ") + money(order.total - order.paid))
                        }
                        if (view.active && !order.hold && !order.paymentReview && order.phase == "done" && order.total > order.paid) {
                            val amount = money(order.total - order.paid)
                            TextButton(onClick = {
                                val question = order.id + " · " + tr("Bạn đã kiểm tra và nhận đủ ", "Have you verified receipt of ") +
                                    amount + tr("? Chỉ ghi sổ, không chuyển tiền.", "? This records the payment only.")
                                confirm = question to ZaloRequest.Receipt(order)
                            }, enabled = write) { Text(tr("Ghi nhận đã thu ", "Record payment of ") + amount) }
                        }
                        if (view.active && !order.hold && order.phase in listOf("kitchen", "shipping")) {
                            val steps = buildList {
                                if (order.phase == "kitchen") add("ready" to tr("Đã chuẩn bị xong", "Mark as ready"))
                                else {
                                    if (!order.pickup && !order.dispatched) add("dispatch" to tr("Bắt đầu giao", "Start delivery"))
                                    add("delivered" to if (order.pickup) tr("Khách đã lấy", "Picked up") else tr("Đã giao", "Delivered"))
                                }
                            }
                            steps.forEach { (step, label) ->
                                val qr = order.offerQr && step == "delivered"
                                (if (qr) listOf(false, true) else listOf(false)).forEach { skip ->
                                    val text = label + when {
                                        skip -> tr(" · Không gửi QR", " · Without QR")
                                        qr -> tr(" · Gửi QR ", " · Send QR ") + money(order.total - order.paid)
                                        else -> ""
                                    }
                                    TextButton(onClick = { confirm = order.id + " · " + text + tr(". Báo khách?", ". Notify customer?") to ZaloRequest.Step(order, step, skip) }, enabled = write) { Text(text) }
                                }
                            }
                        }
                        ZaloShareTools(receipt, vi)
                    }
                }
            }
            1 -> {
                if (view.tickets.isEmpty() && view.messages.isEmpty()) item { Text(tr("Chưa có tin nhắn", "No messages yet")) }
                items(view.tickets.sortedByDescending { it.id == focus }, key = { "chat-" + it.id }) { ticket ->
                    if (focus == ticket.id) Text(tr("Khách đang chờ", "Customer waiting"), color = MaterialTheme.colorScheme.error)
                    Column {
                        HorizontalDivider()
                        val text = ticket.messages.joinToString("\n") { message(it) }
                        Text(text)
                        ticket.delivery?.let {
                            Text(when (it) {
                                "sent" -> tr("Zalo đã nhận phản hồi", "Reply accepted by Zalo")
                                "cancelled" -> tr("Đã hủy gửi", "Send cancelled")
                                "unknown" -> tr("Cần đối chiếu trước khi gửi tiếp", "Check delivery before replying")
                                "resolved" -> tr("Đã đối chiếu", "Checked")
                                else -> tr("Chờ xác nhận gửi", "Awaiting delivery confirmation")
                            })
                        }
                        if (ticket.canReply) {
                            val draft = drafts[ticket.id].orEmpty()
                            OutlinedTextField(draft, { drafts[ticket.id] = it }, Modifier.fillMaxWidth(), label = { Text(tr("Trả lời khách", "Reply to customer")) })
                            TextButton(onClick = { confirm = tr("Gửi tin trả lời cho khách?", "Send this reply to the customer?") to ZaloRequest.Reply(ticket, draft.trim()) },
                                enabled = write && draft.isNotBlank() && draft.length <= 1500) { Text(tr("Gửi", "Send")) }
                        }
                        if (text.isNotBlank()) ZaloShareTools(text, vi)
                    }
                }
                if (view.ticketPages > 1) item {
                    Row {
                        TextButton({ scope.launch { load(view.ticketPage - 1) } }, enabled = !busy && view.ticketPage > 0) { Text(tr("Trước", "Previous")) }
                        TextButton({ scope.launch { load(view.ticketPage + 1) } }, enabled = !busy && view.ticketPage + 1 < view.ticketPages) { Text(tr("Sau", "Next")) }
                    }
                }
                items(view.messages.reversed()) { m ->
                    val line = listOfNotNull(m.order?.takeUnless { m.text.contains(it) }, message(m)).joinToString(" · ")
                    Column { Text(line); ZaloShareTools(line, vi) }
                }
            }
            2 -> {
                if (view.pricing && view.active && shop.phase == "active") item {
                    TextButton(onClick = { adding = !adding }) { Text(tr("+ Thêm mặt hàng", "+ Add item")) }
                    if (adding) ZaloProductFields(vi, item, write, { item = it }) { edit ->
                        val details = edit.name + " · " + money(edit.price) + " · " + qty(edit.limit, edit.unit.ifEmpty { null })
                        val title = if (view.automatic) tr("Thêm vào bảng giá?", "Add to price list?")
                            else tr("Bật nhận đơn tự động với phí giao 0 ₫?", "Start taking orders automatically with a delivery fee of ₫0?")
                        confirm = "$details\n$title" to edit
                    }
                }
                val rows = view.stock.filter { it.name.contains(query, true) }
                val lines = rows.map {
                    it.name + " · " + money(it.price) + (it.unit?.let { u -> "/" + displayUnit(u) } ?: "") + "\n" +
                        tr("Có thể bán ", "Available ") + qty(it.available, it.unit) + tr(" · Đã giữ ", " · Reserved ") + qty(it.held, it.unit)
                }
                if (lines.isEmpty()) item { Text(tr("Chưa có mặt hàng phù hợp", "No matching items")) }
                items(lines) { Text(it) }
                if (lines.isNotEmpty()) item { ZaloShareTools((listOf(tabs[2]) + lines).joinToString("\n"), vi) }
            }
            3 -> {
                val b = view.totals
                val lines = listOf(
                    tr("Đã thu trên đơn hoàn tất", "Received on completed orders") to money(b.received),
                    tr("Còn phải thu", "Payment due") to money(b.unsettled),
                    tr("Đơn hoàn tất", "Completed orders") to b.finished.toString(),
                    tr("Tổng đơn hoàn tất", "Completed sales") to money(b.gross),
                    tr("Đã nhận trước", "Advances") to money(b.advances),
                    tr("Đang giao cần thu hộ", "Cash on delivery") to money(b.cod),
                    tr("Cần hoàn", "Refunds due") to money(b.refund),
                ).map { (label, amount) -> "$label · $amount" }
                items(lines) { Text(it) }
                item { ZaloShareTools((listOf(tabs[3]) + lines).joinToString("\n"), vi) }
            }
        }
    }
    confirm?.let { (title, edit) ->
        AlertDialog(onDismissRequest = { confirm = null }, title = { Text(title) },
            confirmButton = { TextButton(onClick = { confirm = null; scope.launch { load(edit = edit) } }) { Text(tr("Xác nhận", "Confirm")) } },
            dismissButton = { TextButton(onClick = { confirm = null }) { Text(tr("Hủy", "Cancel")) } })
    }
}

@Composable
private fun ZaloShareTools(text: String, vi: Boolean) {
    val context = LocalContext.current
    val color = MaterialTheme.colorScheme.onSurfaceVariant
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
        IconButton(onClick = {
            context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText("", text))
        }) { Icon(painterResource(R.drawable.zalo_copy), if (vi) "Sao chép" else "Copy", Modifier.size(17.dp), tint = color) }
        IconButton(onClick = {
            val intent = Intent(Intent.ACTION_SEND).apply { type = "text/plain"; putExtra(Intent.EXTRA_TEXT, text) }
            context.startActivity(Intent.createChooser(intent, null))
        }) { Icon(Icons.Filled.Share, if (vi) "Chia sẻ" else "Share", Modifier.size(17.dp), tint = color) }
    }
}
