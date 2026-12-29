package com.openmausbot.companion.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.openmausbot.companion.R
import com.openmausbot.companion.core.*
import java.text.Normalizer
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
    val shopLabel = remember(owner, shop) { owner.shopLabel(shop) }
    val format = remember(vi) { NumberFormat.getNumberInstance(if (vi) Locale.forLanguageTag("vi-VN") else Locale.US) }
    fun money(n: Long) = format.format(n) + " ₫"
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val scope = rememberCoroutineScope()
    val list = rememberLazyListState()
    var data by remember(owner.binding, shop.slot, shop.thread, epoch, focus) { mutableStateOf<ZaloDesk?>(null) }
    fun displayUnit(raw: String, count: Double = 1.0) = if (vi) raw else
        data?.unitNames?.get(raw)?.getOrNull(if (count == 1.0) 0 else 1) ?: raw
    fun qty(n: Double, unit: String?) = format.format(n) + (unit?.let { " " + displayUnit(it, n) } ?: "")
    fun productLine(item: ZaloDesk.Item) = (if (item.count > 0) qty(item.count, item.unit) else "?") + " × " + item.name
    val buyer = remember { Regex("Khách [0-9]+") }
    fun customer(name: String) = if (!vi && buyer.matches(name)) "Customer " + name.removePrefix("Khách ") else name
    var focusTicket by remember(focus, shop.thread, epoch) { mutableStateOf(focus?.takeIf { it.startsWith("YC-") }) }
    var section by remember(focus, shop.thread, epoch) { mutableIntStateOf(if (focusTicket != null) 1 else 0) }
    var item by remember { mutableStateOf(ZaloItemDraft()) }
    var adding by remember { mutableStateOf(false) }
    var query by remember { mutableStateOf("") }
    val needle = remember(query) { zaloSearchKey(query) }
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
    fun paymentLine(order: ZaloDesk.Order): String? {
        if (order.paymentReview || order.paid < 0 || (order.phase != "cancelled" && order.paid > order.total))
            return tr("Cần xác minh thanh toán", "Verify payment")
        if (order.phase == "cancelled") {
            if (order.paid == 0L) return null
            return (if (order.refunded) tr("Đã hoàn ", "Refunded ") else tr("Cần hoàn ", "Refund due ")) + money(order.paid)
        }
        if (order.hold || order.phase !in listOf("quote", "kitchen", "shipping", "done") ||
            order.paid == 0L && order.phase != "done") return null
        return tr("Đã thu ", "Received ") + money(order.paid) + tr(" · Còn ", " · Due ") + money(order.total - order.paid)
    }
    suspend fun load(page: Int? = null, edit: ZaloRequest.Edit? = null) {
        if (busy || !lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) return
        val prior = data
        val draftIds = drafts.filterValues { it.isNotEmpty() }.keys.sorted()
        if (page != null) focusTicket = null
        val action = if (edit == null) ZaloRequest.Desk(
            owner, shop, page ?: prior?.ticketPage ?: 0, if (page == null) prior?.refreshRevision else null,
            draftIds, focusTicket = focusTicket,
        ) else ZaloRequest.Change(owner, prior ?: return, edit, draftIds)
        busy = true
        try {
            val result = session.zaloConnection(epoch, action)
            val next = result?.desk
            when {
                result?.phase == "unchanged" && prior != null -> warning = null
                next?.slot == shop.slot && next.thread == shop.thread -> {
                    confirm = null
                    val kept = next.retainedReplies(prior, drafts)
                    drafts.keys.toList().filterNot { it in kept }.forEach { drafts.remove(it) }
                    data = next
                    warning = null
                    if (edit is ZaloRequest.Add) {
                        item = ZaloItemDraft()
                        adding = false
                        query = ""
                    }
                    if (edit is ZaloRequest.Reply) drafts.remove(edit.ticket.id)
                    // Let the next layout pass use the new page. A synchronous scroll
                    // remeasures the old rows while their reply fields are being replaced.
                    if (page != null) list.requestScrollToItem(0)
                }
                else -> warning = tr("Chưa xác nhận được dữ liệu. Làm mới để kiểm tra.", "Unconfirmed result. Refresh to check.")
            }
        } finally { busy = false }
    }
    LaunchedEffect(owner.binding, shop.slot, shop.thread, epoch, focus, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (isActive) { load(); delay(15_000) }
        }
    }
    BackHandler(onBack = back)
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = back) { Icon(Icons.AutoMirrored.Filled.ArrowBack, tr("Quay lại", "Back")) }
        Text(shopLabel, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
        IconButton(onClick = { scope.launch { load() } }, enabled = !busy) { Icon(Icons.Filled.Refresh, tr("Làm mới", "Refresh")) }
    }
    val view = data
    val histories = remember(view) { view?.customerHistories().orEmpty() }
    val write = view?.active == true && shop.phase == "active" && !busy && warning == null
    LazyColumn(Modifier.fillMaxWidth().imePadding(), state = list, contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item {
            Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                tabs.indices.forEach { i ->
                    val current = section == i
                    FilledTonalButton(
                        onClick = { section = i; query = "" },
                        modifier = Modifier.weight(1f).fillMaxHeight().heightIn(min = 52.dp).semantics { selected = current },
                        colors = if (current) ButtonDefaults.buttonColors() else ButtonDefaults.filledTonalButtonColors(),
                        shape = MaterialTheme.shapes.medium, contentPadding = PaddingValues(horizontal = 2.dp, vertical = 5.dp),
                    ) {
                        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            Icon(painterResource(icons[i]), null, Modifier.size(18.dp))
                            Text(tabs[i], style = MaterialTheme.typography.bodyMedium, textAlign = TextAlign.Center)
                        }
                    }
                }
            }
        }
        warning?.let { item { Text(it, color = MaterialTheme.colorScheme.error) } }
        if (view == null) {
            if (busy) item { CircularProgressIndicator() }
            return@LazyColumn
        }
        if (!view.active) item { Text(tr("Chỉ xem · Cần kết nối lại", "Read only · Reconnect to manage")) }
        if (view.sendLimitReached) item {
            Text(tr("Đã hết lượt gửi. Kiểm tra các tin đang chờ trước khi báo khách.",
                "Sending limit reached. Check queued messages before contacting customers."), color = MaterialTheme.colorScheme.error)
        }
        if (section == 0 || section == 2) item {
            OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth(), singleLine = true,
                label = { Text(if (section == 0) tr("Tìm đơn, khách, hàng", "Orders, customers, items") else tr("Tìm mặt hàng", "Search items")) })
        }
        when (section) {
            0 -> {
                if (view.active) item(key = "printer-settings") {
                    var expanded by remember { mutableStateOf(false) }
                    var guide by remember { mutableStateOf(false) }
                    val modes = listOf("off" to tr("Tắt in trên đơn", "Off"), "manual" to tr("In thủ công", "Manual printing"),
                        "auto" to tr("Tự in khi chốt đơn", "Auto-print confirmed orders"))
                    val active = modes.find { it.first == view.printing }?.second ?: when (view.printBlock) {
                        "permission" -> tr("Đã ghép · Cần quyền quản lý", "Paired · Manager access required")
                        "inactive" -> tr("Đã ghép · Kiểm tra kết nối Zalo", "Paired · Check Zalo connection")
                        "automation" -> tr("Đã ghép · Cần bật nhận đơn", "Paired · Enable order taking")
                        else -> tr("Chưa kết nối", "Not connected")
                    }
                    TextButton(onClick = { expanded = !expanded }) {
                        Icon(painterResource(R.drawable.zalo_printer), null, Modifier.size(20.dp))
                        Spacer(Modifier.width(8.dp))
                        Text(tr("In phiếu", "Print slips") + " · " + active)
                    }
                    if (expanded) {
                        if (view.printing == null && view.printBlock == null) {
                            Text(tr("Hãy kết nối máy in trên máy tính tại quầy để in phiếu từ Zalo.", "Connect a printer on the counter computer to print Zalo orders."))
                        } else if (view.printing != null) modes.forEach { (mode, title) ->
                            TextButton(onClick = {
                                val keepQueue = if (view.printing == "auto" && mode != "auto")
                                    tr(" Các phiếu đã xếp hàng vẫn có thể được in.", " Queued slips may still print.") else ""
                                confirm = (title + " · " + shopLabel + "?" + keepQueue) to ZaloRequest.PrintMode(mode)
                            }, enabled = write && mode != view.printing) {
                                Text(if (view.printing == mode) "✓ " + title else title)
                            }
                        }
                        TextButton(onClick = { guide = !guide }) { Text(tr("Hướng dẫn kết nối máy in", "How to connect a printer")) }
                        if (guide) Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Text(tr("1. Cắm cáp USB hoặc nối máy in và máy tính cùng mạng Wi-Fi. Thêm máy in trong cài đặt máy tính. Cài trình điều khiển của hãng nếu cần và in thử một trang.", "1. Connect by USB or put the printer and computer on the same Wi-Fi network. Add the printer in system settings. Install the manufacturer’s driver if needed and print a test page."))
                            Text(tr("2. Trên máy tính tại quầy, mở StartupBot → Kết nối ứng dụng → Máy in. Đăng nhập cùng tài khoản và chọn đúng cửa hàng Zalo.", "2. On the counter computer, sign in to the same StartupBot account. Open Connect Apps → Printer and choose the correct Zalo shop."))
                            Text(tr("3. Chọn máy và khổ giấy trùng với cài đặt máy tính. Chọn A4 cho máy in văn phòng, 58 hoặc 80 mm cho máy in nhiệt. Bấm In thử.", "3. Choose the printer and match the paper size in system settings. Use A4 for office printers or 58 or 80 mm for receipt printers. Select Test print."))
                            androidx.compose.foundation.Image(
                                painterResource(if (vi) R.drawable.printer_setup_vi else R.drawable.printer_setup_en),
                                tr("Ví dụ chọn máy in Canon, khổ A4 và nút In thử", "Example showing a Canon printer, A4 paper and the Test print button"), Modifier.widthIn(max = 252.dp).fillMaxWidth())
                            Text(tr("4. Khi phiếu in đúng, bấm ghép và chọn chỉ in thủ công hoặc tự in khi khách chốt. Giữ StartupBot mở trên máy tính để nhận lệnh từ điện thoại.", "4. Once the test slip looks right, pair the printer and choose manual printing or automatic printing on confirmation. Keep StartupBot open on the computer to print from your phone."))
                            Text(tr("5. Nếu chọn in thủ công, mở đơn đã chốt và bấm biểu tượng máy in. Nếu chọn tự in, bạn không cần bấm thêm. Nếu chưa ra giấy, kiểm tra tại quầy trước khi in lại. Nếu đã bật tự in ở phần mềm bán hàng, hãy chọn in thủ công ở đây để tránh trùng.", "5. For manual printing, open a confirmed order and tap the printer icon. Automatic printing needs no further action. If no paper comes out, check the counter before reprinting. Choose manual printing here if your sales software already prints automatically."))
                        }
                    }
                }
                val rows = view.orders.filter { o ->
                    needle.isEmpty() || zaloSearchKey(o.id + " " + customer(o.customer) + " " + o.items.joinToString { it.name }).contains(needle)
                }
                if (rows.isEmpty()) item {
                    Text(if (query.isNotEmpty()) tr("Không tìm thấy đơn", "No matching orders")
                        else if (view.automatic) tr("Chưa có đơn hàng", "No orders yet")
                        else tr("Thêm bảng giá để Ken tự nhận đơn.", "Add prices to automate orders."))
                }
                if (rows.isEmpty() && query.isEmpty() && !view.automatic && view.pricing && view.active) item {
                    TextButton(onClick = { adding = true; section = 2 }, enabled = write) {
                        Text(tr("+ Thêm mặt hàng", "+ Add item"))
                    }
                }
                items(rows.sortedByDescending { it.id == focus }, key = { "order-" + it.id }) { order ->
                    if (focus == order.id && order.needsAttention)
                        Text(tr("Cần bạn kiểm tra", "Needs your review"), color = MaterialTheme.colorScheme.error)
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
                    val payment = paymentLine(order)
                    val summary = buildList {
                        add(order.id + " · " + status)
                        order.items.forEach { add(productLine(it)) }
                        if (order.hasPricedItems) {
                            if (order.fee > 0) add(tr("Phí giao ", "Delivery ") + money(order.fee))
                            add(tr("Tổng ", "Total ") + money(order.total))
                        }
                    }.joinToString("\n")
                    Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
                        HorizontalDivider()
                        Text(customer(order.customer), style = MaterialTheme.typography.titleMedium)
                        Text(summary)
                        when (order.customerDelivery) {
                            "pending", "sending" -> Text(tr("Tin cho khách đang chờ gửi", "Message to customer pending"))
                            "unknown" -> Text(tr("Chưa rõ khách đã nhận. Kiểm tra trước khi gửi lại.",
                                "Delivery unconfirmed. Check before resending."))
                        }
                        if (payment != null) {
                            Text(payment, color = if (order.paymentReview) MaterialTheme.colorScheme.error else LocalContentColor.current)
                        }
                        histories[order]?.let { history ->
                            key(view.thread, view.authority, order.customerRef) {
                                CustomerHistoryDetails(history, vi, ::money, ::productLine)
                            }
                        }
                        if (order.canPrint) {
                            if (order.printState == "missed")
                                Text(tr("Phiếu chờ quá lâu, chưa in.", "Queue expired. Not printed."), color = MaterialTheme.colorScheme.error)
                            IconButton(onClick = {
                                val question = tr("In một phiếu tại quầy cho đơn ", "Print one slip at the counter for ") +
                                    order.id + " · " + money(order.total) + "?"
                                confirm = question to ZaloRequest.PrintSlip(order)
                            }, enabled = write) {
                                Icon(painterResource(R.drawable.zalo_printer), tr("In phiếu ", "Print slip ") + order.id)
                            }
                        } else if (order.printState != null && order.printState !in listOf("skipped", "missed")) {
                            Text(when (order.printState) {
                                "queued" -> tr("Đang chờ in", "Queued for printing")
                                "submitted" -> tr("Đã gửi tới máy in", "Sent to printer")
                                "checked" -> tr("Đã kiểm tra phiếu", "Slip checked")
                                else -> tr("Kiểm tra phiếu tại quầy", "Check slip at the counter")
                            })
                        }
                        if (order.pickup) Text(tr("Khách tự lấy", "Pickup")) else order.address?.let { Text(it) }
                        order.instruction?.let { Text(it) }
                        order.proposedAddress?.let { Text(tr("Địa chỉ đề xuất · ", "Proposed address · ") + it) }
                        if (view.active && order.phase == "cancelled" && !order.refunded && !order.paymentReview && order.paid > 0) {
                            val amount = money(order.paid)
                            TextButton(onClick = {
                                val question = order.id + " · " + tr("Bạn đã kiểm tra và hoàn đủ ", "Have you verified the full refund of ") +
                                    amount + tr("? Chỉ ghi sổ, không chuyển tiền.", "? This records the refund only. No money will be sent.")
                                confirm = question to ZaloRequest.Refund(order)
                            }, enabled = write) { Text(tr("Ghi nhận đã hoàn ", "Record refund of ") + amount) }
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
                                    val question = if (order.contactExpired)
                                        tr(". Chỉ cập nhật nội bộ, không báo khách. Tiếp tục?", ". Update records without notifying the customer?")
                                    else tr(". Báo khách?", ". Notify customer?")
                                    TextButton(onClick = { confirm = order.id + " · " + text + question to ZaloRequest.Step(order, step, skip) }, enabled = write) { Text(text) }
                                }
                            }
                        }
                        if (order.canShareSlip) {
                            val instruction = order.confirmationCode?.let { code ->
                                tr("Trả lời “Chốt $code” để xác nhận.", "Reply “Confirm $code” to confirm.")
                            }
                            ZaloShareTools(listOfNotNull(summary, payment, instruction).joinToString("\n"), vi)
                        }
                    }
                }
            }
            1 -> {
                if (focusTicket != null && view.tickets.none { it.id == focusTicket }) {
                    item { Text(tr("Không tìm thấy hội thoại này.", "This conversation is unavailable.")) }
                } else if (view.tickets.isEmpty() && view.messages.isEmpty()) {
                    item { Text(tr("Chưa có tin nhắn", "No messages yet")) }
                }
                items(view.tickets.sortedByDescending { it.id == focusTicket }, key = { "chat-" + it.id }) { ticket ->
                    val suffix = ticket.id.takeLast(6)
                    val duplicate = view.tickets.any { it.id != ticket.id && it.id.endsWith(suffix) }
                    val code = (if (duplicate) ticket.id else suffix).uppercase()
                    val state = when (ticket.state) {
                        "open" -> tr("Mới", "New")
                        "working" -> tr("Đang xử lý", "In progress")
                        "waiting" -> tr("Chờ khách", "Awaiting reply")
                        "closed" -> tr("Đã xong", "Closed")
                        else -> tr("Cần kiểm tra", "Needs review")
                    }
                    val title = tr("Hội thoại ", "Conversation ") + code + " · " + state
                    if (focusTicket == ticket.id && ticket.state == "open")
                        Text(tr("Khách đang chờ", "Customer waiting"), color = MaterialTheme.colorScheme.error)
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        HorizontalDivider()
                        Text(title, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium)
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
                            if (draft.isBlank()) ticket.quickReplies.forEach { suggestion ->
                                TextButton(
                                    onClick = {
                                        if (data === view && drafts[ticket.id].isNullOrBlank()) drafts[ticket.id] = suggestion
                                    },
                                    enabled = write,
                                    modifier = Modifier.semantics { stateDescription = title },
                                ) { Text(suggestion) }
                            }
                            OutlinedTextField(draft, { drafts[ticket.id] = it }, Modifier.fillMaxWidth(), label = { Text(tr("Trả lời khách", "Reply to customer")) })
                            TextButton(onClick = {
                                val prompt = tr("Gửi vào hội thoại ", "Send to conversation ") + code + "?"
                                confirm = prompt to ZaloRequest.Reply(ticket, draft.trim())
                            }, modifier = Modifier.semantics { stateDescription = title },
                                enabled = write && draft.isNotBlank() && draft.trim().length <= 1500) { Text(tr("Gửi", "Send")) }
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
                val rows = view.stock.filter { needle.isEmpty() || zaloSearchKey(it.name).contains(needle) }
                val lines = rows.map {
                    val warning = when {
                        !it.low -> ""
                        it.available <= 0 -> tr("Hết hàng · ", "Out of stock · ")
                        else -> tr("Sắp hết · ", "Low stock · ")
                    }
                    it.name + " · " + money(it.price) + (it.unit?.let { u -> "/" + displayUnit(u) } ?: "") + "\n" +
                        warning + tr("Có thể bán ", "Available ") + qty(it.available, it.unit) + tr(" · Đã giữ ", " · Reserved ") + qty(it.held, it.unit)
                }
                if (lines.isEmpty()) item { Text(tr("Chưa có mặt hàng phù hợp", "No matching items")) }
                items(lines.size) { index ->
                    Row(horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                        if (rows[index].low) Icon(Icons.Filled.Warning, null, Modifier.size(18.dp))
                        Text(lines[index])
                    }
                }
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
            text = if (edit is ZaloRequest.Reply) {
                { Text(edit.text, Modifier.verticalScroll(rememberScrollState())) }
            } else null,
            confirmButton = {
                TextButton(enabled = write, onClick = {
                    if (confirm?.second === edit && !busy && warning == null) {
                        confirm = null
                        scope.launch { if (data === view) load(edit = edit) }
                    }
                }) { Text(tr("Xác nhận", "Confirm")) }
            },
            dismissButton = { TextButton(onClick = { confirm = null }) { Text(tr("Hủy", "Cancel")) } })
    }
}

@Composable
private fun CustomerHistoryDetails(
    history: ZaloDesk.CustomerHistory, vi: Boolean, money: (Long) -> String, productLine: (ZaloDesk.Item) -> String,
) {
    fun tr(local: String, en: String) = if (vi) local else en
    var expanded by remember { mutableStateOf(false) }
    val state = if (expanded) tr("Đã mở", "Expanded") else tr("Đã thu gọn", "Collapsed")
    TextButton(onClick = { expanded = !expanded }, modifier = Modifier.semantics { stateDescription = state }) {
        Text(tr("Lịch sử khách", "Customer history") + " · " + history.orders.size)
    }
    if (expanded) {
        Surface(shape = MaterialTheme.shapes.medium, color = MaterialTheme.colorScheme.surfaceVariant) {
            Column(Modifier.fillMaxWidth().padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(tr("Đã xong ", "Completed ") + history.completed + tr(" · Đang xử lý ", " · In progress ") + history.processing)
                if (history.due > 0) Text(tr("Còn thu ", "Due ") + money(history.due))
                if (history.refund > 0) Text(tr("Cần hoàn ", "To refund ") + money(history.refund))
                HorizontalDivider()
                LazyColumn(Modifier.heightIn(max = 192.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    items(history.orders, key = { it.id }) { order ->
                        val details = buildList {
                            add(order.id)
                            if (order.items.isNotEmpty()) add(order.items.joinToString(transform = productLine))
                            if (order.hasPricedItems || order.phase == "cancelled") add(money(order.total))
                            if (order.phase == "cancelled") add(tr("Đã hủy", "Cancelled"))
                        }
                        Text(details.joinToString(" · "), style = MaterialTheme.typography.bodyMedium)
                    }
                }
            }
        }
    }
}

private fun zaloSearchKey(text: String): String =
    Normalizer.normalize(text.lowercase(), Normalizer.Form.NFD).filterNot { it.category == CharCategory.NON_SPACING_MARK }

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
