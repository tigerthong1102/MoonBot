package com.openmausbot.companion.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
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
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private class ZaloAnswerDraft(saved: ZaloDesk.Answers) {
    val expanded = mutableStateOf(false)
    val text = mutableStateOf(saved.text)
    val automatic = mutableStateOf(saved.automatic)
    val rejected = mutableStateOf(false)
}

@Composable
private fun ZaloAnswersEditor(
    saved: ZaloDesk.Answers, draft: ZaloAnswerDraft, vi: Boolean, editable: Boolean, canSave: Boolean, save: (String, Boolean) -> Unit,
) {
    fun tr(v: String, en: String) = if (vi) v else en
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var expanded by draft.expanded
    var text by draft.text
    var auto by draft.automatic
    var rejected by draft.rejected
    var invalid by remember { mutableStateOf(false) }
    var choices by remember { mutableStateOf<List<String>>(emptyList()) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle) {
        val observer = androidx.lifecycle.LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) choices = emptyList()
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    val file = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        scope.launch {
            val loaded = withContext(Dispatchers.IO) {
                runCatching {
                    context.contentResolver.openInputStream(uri)?.bufferedReader(Charsets.UTF_8)?.use { reader ->
                        val data = CharArray(1048577)
                        var n = 0
                        while (n < data.size) {
                            val count = reader.read(data, n, data.size - n)
                            if (count <= 0) break
                            n += count
                        }
                        require(n <= 1048576)
                        val json = org.json.JSONObject(String(data, 0, n).removePrefix("\uFEFF"))
                        require(json.get("version") == 1 && (json.get("name") as String).isNotBlank())
                        val lessons = json.getJSONArray("lessons")
                        require(lessons.length() in 1..1000)
                        (0 until lessons.length()).mapNotNull { i ->
                            val item = lessons.getJSONObject(i)
                            val q = (item.get("question") as String).trim()
                            val a = (item.get("answer") as String).trim()
                            if (q.length !in 1..250 || a.length !in 1..750 || '|' in q || '=' in q ||
                                (q + a).any { it.isISOControl() || it == '\uFFFD' }) null else "$q = $a"
                        }
                    }
                }.getOrNull()
            }
            if (lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) {
                choices = loaded.orEmpty()
                invalid = choices.isEmpty()
            }
        }
    }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        TextButton(onClick = { expanded = !expanded }) { Text(tr("Câu trả lời công khai", "Public answers")) }
        if (expanded) {
            Text(tr("Chọn tệp startupbot-twin.json đã xuất từ AI Twin. Chỉ câu bạn chọn và lưu mới được dùng cho Bot này. Bản công khai giữ nguyên khi bạn sửa hoặc xóa bài học gốc.",
                "Choose startupbot-twin.json exported from AI Twin. Only answers you select and save are shared with this bot. Changing or deleting the original lesson does not update this public copy."))
            TextButton({ file.launch(arrayOf("application/json")) }, enabled = editable) { Text(tr("Chọn từ AI Twin", "Choose from AI Twin")) }
            if (choices.isNotEmpty()) {
                Column(Modifier.heightIn(max = 240.dp).verticalScroll(rememberScrollState())) {
                    choices.forEach { line ->
                        TextButton(onClick = {
                            val next = (if (text.isEmpty()) "" else text + "\n") + line
                            invalid = next.length > 6000
                            if (!invalid) { text = next; rejected = false }
                        }, enabled = editable && line !in text.lines()) { Text("+ $line") }
                    }
                }
                TextButton({ choices = emptyList() }) { Text(tr("Đóng danh sách", "Close list")) }
            }
            OutlinedTextField(text, { text = it; invalid = false; rejected = false }, Modifier.fillMaxWidth(),
                enabled = editable, minLines = 3, maxLines = 8, isError = rejected || text.length > 6000,
                placeholder = { Text(tr("Câu hỏi = câu trả lời công khai", "Question = public answer")) })
            if (rejected) Text(tr("Chưa lưu. Mỗi dòng cần một câu hỏi riêng theo mẫu “Câu hỏi = Câu trả lời”. Chỉ dùng thông tin cố định, không ghi giá, thanh toán hay thao tác đơn.",
                "Not saved. Use a unique question = answer on each line. Include only fixed facts, leaving out prices, payments and order actions."),
                Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = MaterialTheme.colorScheme.error)
            if (invalid || text.length > 6000) Text(tr("Kiểm tra tệp bài học AI Twin và giới hạn 6.000 ký tự cho các câu đã chọn.",
                "Check the AI Twin lessons file and the 6,000-character selection limit."), color = MaterialTheme.colorScheme.error)
            if (!saved.draftOnly) ZaloCheckbox(tr("Tự trả lời khi khớp", "Auto-reply on a match"), auto, enabled = editable) {
                auto = it
            }
            Text(if (auto) tr("Chỉ tự trả lời thông tin cố định như giờ mở cửa, địa chỉ hoặc liên hệ. Câu khác cần bạn duyệt.",
                "Auto-replies are for fixed facts such as hours, location or contact details. Review other replies yourself.")
                else tr("Ken chỉ gợi ý để bạn duyệt.", "Ken only suggests replies for review."))
            Button(onClick = { save(text, auto) }, enabled = canSave && !rejected && text.length <= 6000 &&
                (text != saved.text || auto != saved.automatic)) { Text(tr("Lưu cho Bot này", "Save for this bot")) }
        }
    }
}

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
    var disconnected by remember(owner.binding, shop.slot, shop.thread, epoch) { mutableStateOf(false) }
    var checkingDisconnect by remember(owner.binding, shop.slot, shop.thread, epoch) { mutableStateOf(false) }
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
    var writing by remember { mutableStateOf(false) }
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
        if (order.phase !in listOf("quote", "kitchen", "shipping", "done") ||
            order.paid == 0L && order.phase != "done") return null
        return tr("Đã thu ", "Received ") + money(order.paid) + tr(" · Còn ", " · Due ") + money(order.total - order.paid)
    }
    val view = data
    val phase = view?.phase ?: shop.phase
    val answers = view?.answers?.takeIf { view.active && phase == "active" }
    // Drafts survive lazy row disposal but must never be saved in an Android instance-state bundle.
    val answerDraft = remember(owner.binding, shop.slot, shop.thread, epoch, view?.authority,
        answers?.text, answers?.automatic, answers?.draftOnly) { answers?.let(::ZaloAnswerDraft) }
    suspend fun load(page: Int? = null, edit: ZaloRequest.Edit? = null) {
        if (busy || disconnected || confirm != null || !lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) return
        val prior = data
        val draftIds = drafts.filterValues { it.isNotEmpty() }.keys.sorted()
        if (page != null) focusTicket = null
        val action = if (edit == null) ZaloRequest.Desk(
            owner, shop, page ?: prior?.ticketPage ?: 0, if (page == null) prior?.refreshRevision else null,
            draftIds, focusTicket = focusTicket,
        ) else ZaloRequest.Change(owner, prior ?: return, edit, draftIds)
        busy = true
        writing = edit != null
        try {
            if (edit == ZaloRequest.Control.DISCONNECT) {
                checkingDisconnect = true
                drafts.clear()
                data = null
                query = ""
                item = ZaloItemDraft()
                adding = false
            } else if (checkingDisconnect) {
                // A lost response must only trigger reads, even if this slot has been reused.
                val shops = session.zaloConnection(epoch, ZaloRequest.ListBots)
                if (shops?.phase != "overview" || shops.binding != owner.binding) {
                    warning = tr("Chưa xác nhận được dữ liệu. Làm mới để kiểm tra.", "Unconfirmed result. Refresh to check.")
                    return
                }
                if (shops.accounts.none { it.slot == shop.slot && it.thread == shop.thread }) {
                    disconnected = true
                    warning = null
                    return
                }
            }
            val result = session.zaloConnection(epoch, action)
            if (edit == null && confirm != null) return
            val next = result?.desk
            when {
                edit is ZaloRequest.Answers && result?.phase == "invalid_answers" && answerDraft != null ->
                    answerDraft.rejected.value = true
                edit == ZaloRequest.Control.DISCONNECT && result?.phase == "disconnected" &&
                    result.slot == shop.slot && result.thread == shop.thread -> {
                    warning = null
                    disconnected = true
                }
                result?.phase == "unchanged" && prior != null -> warning = null
                next?.slot == shop.slot && next.thread == shop.thread -> {
                    checkingDisconnect = false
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
        } finally { writing = false; busy = false }
    }
    DisposableEffect(lifecycle) {
        val observer = androidx.lifecycle.LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) confirm = null
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    LaunchedEffect(owner.binding, shop.slot, shop.thread, epoch, focus, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (isActive && !disconnected) { load(); delay(15_000) }
        }
    }
    BackHandler(onBack = back)
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = back) { Icon(Icons.AutoMirrored.Filled.ArrowBack, tr("Quay lại", "Back")) }
        Text(shopLabel, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
        IconButton(onClick = { scope.launch { load() } }, enabled = !busy && !disconnected) { Icon(Icons.Filled.Refresh, tr("Làm mới", "Refresh")) }
    }
    val histories = remember(view) { view?.customerHistories().orEmpty() }
    val write = view?.active == true && phase == "active" && !busy && warning == null
    val paused = view?.active == false && phase == "paused"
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
            if (disconnected) item { Text(tr("Đã ngắt kết nối. Sổ kinh doanh vẫn được lưu.", "Disconnected. Business records have been kept.")) }
            else if (busy) item { CircularProgressIndicator() }
            return@LazyColumn
        }
        if (!view.active) item {
            Text(if (paused) tr("Đã tạm dừng", "Paused")
                else if (phase == "disconnecting") tr("Chưa xác nhận ngắt kết nối. Kiểm tra trong Sổ ca.", "Disconnection unconfirmed. Check Shift.")
                else tr("Chỉ xem · Cần kết nối lại", "Read only · Reconnect to manage"))
        }
        if (view.answerReview) item {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(tr("Chưa rõ khách đã nhận câu trả lời tự động. Cửa hàng đang tạm dừng gửi tin. Đừng gửi lại.", "Auto-reply delivery is unconfirmed. Sending is paused for this shop. Don’t resend."), color = MaterialTheme.colorScheme.error)
                Text(tr("1. Trên StartupBot bản web, mở Zalo và chọn cửa hàng này.", "1. In StartupBot on the web, open Zalo and select this shop."))
                Text(tr("2. Mở “Đối chiếu tin chưa rõ kết quả” nếu có. So sánh nội dung và giờ gửi với hội thoại Zalo.", "2. Open “Review uncertain receipts” if shown. Compare the reply and time with the Zalo chat."))
                Text(tr("3. Nếu khách đã nhận, chọn “Đã kiểm tra, bên nhận có tin”. Nếu muốn bỏ tin này, chọn “Dừng câu trả lời này”.", "3. If the reply arrived, choose “I verified the message arrived”. To discard it, choose “Stop this reply”."))
            }
        }
        if (view.sendingPaused && !view.answerReview) item {
            Text(tr("Cửa hàng tạm dừng gửi vì có tin chưa rõ kết quả. Đừng gửi lại. Trên StartupBot bản web, mở Zalo, chọn cửa hàng này rồi chọn “Đối chiếu tin chưa rõ kết quả”.",
                "Sending is paused because a message is unconfirmed. Don’t resend. In StartupBot on the web, open Zalo, select this shop and choose “Review uncertain receipts”."),
                Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = MaterialTheme.colorScheme.error)
        }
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
                        order.writtenOff -> tr("Đã hủy · Đã ghi giảm kho", "Cancelled · Stock written off")
                        order.deliveryFailed && order.hold -> tr("Giao không thành công", "Delivery failed")
                        order.hold -> tr("Cần kiểm tra", "Needs review")
                        order.phase == "missing" -> tr("Chờ thông tin", "Missing details")
                        order.phase == "quote" -> tr("Chờ khách chốt", "Awaiting confirmation")
                        order.phase == "kitchen" -> tr("Đang chuẩn bị", "Preparing")
                        order.phase == "shipping" && order.pickup -> tr("Chờ khách lấy", "Ready for pickup")
                        order.deliveryFailed -> tr("Chờ giao lại", "Awaiting redelivery")
                        order.phase == "shipping" && order.dispatched && order.driverDelivery == null -> tr("Đang giao", "Out for delivery")
                        order.phase == "shipping" -> tr("Chờ giao", "Awaiting delivery")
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
                        order.driverDelivery?.let { state ->
                            val notice = when (state) {
                                "unknown" -> tr("Chưa rõ tài xế đã nhận tin. Hãy gọi xác nhận.", "Driver message unconfirmed. Call to check.")
                                "cancelled" -> tr("Tin cho tài xế đã bị hủy. Hãy gọi xác nhận.", "Driver message cancelled. Call to check.")
                                else -> tr("Tin cho tài xế đang chờ gửi. Hãy gọi xác nhận.", "Message to driver pending. Call to check.")
                            }
                            Text(notice, color = MaterialTheme.colorScheme.error)
                        }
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
                        if (order.printState == "missed") {
                            Text(tr("Phiếu hết hạn chờ, chưa gửi tới máy in.", "Queue expired. Not sent to the printer."), color = MaterialTheme.colorScheme.error)
                        } else if (order.printState == "skipped" && order.phase != "cancelled") {
                            Text(tr("Phiếu chưa gửi tới máy in tại quầy.", "Slip not sent to the counter printer."), color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        if (order.canPrint) {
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
                        if (view.active && order.phase == "shipping" && !order.pickup && (!order.dispatched || order.deliveryFailed)) {
                            val notify = if (order.contactExpired) tr(" Chỉ ghi sổ.", " Records only.") else
                                tr(" Ken sẽ báo khách và tài xế đã kết nối.", " Ken will notify the customer and any connected driver.")
                            if (order.canRetryDelivery) TextButton(onClick = {
                                confirm = (order.id + tr(" · Đã xác nhận với khách và tài xế? Ken sẽ gửi lại địa chỉ và số tiền cần thu cho tài xế đã kết nối.",
                                    " · Checked with the customer and driver? Ken will send the address and amount due to the connected driver.")) to ZaloRequest.Step(order, "resume", false)
                            }, enabled = write) { Text(tr("Đã kiểm tra, giao lại", "Verified, retry delivery")) }
                            TextButton(onClick = {
                                val question = if (order.deliveryFailed) tr("Bạn đã nhận lại hàng còn bán được và tài xế chưa thu thêm tiền? Hủy đơn sẽ trả hàng về kho.",
                                    "All goods returned in sellable condition and no additional payment collected? Cancelling will release the stock.")
                                else tr("Tài xế chưa đi giao và chưa thu thêm tiền? Hủy đơn sẽ trả hàng về kho.",
                                    "Has the driver confirmed no dispatch or extra collection? Cancelling will release the stock.")
                                confirm = (order.id + " · " + question + notify) to ZaloRequest.Step(order, "cancel", false)
                            }, enabled = write) { Text(if (order.deliveryFailed) tr("Nhận lại hàng và hủy đơn", "Restock and cancel") else tr("Hủy trước khi giao", "Cancel before dispatch")) }
                            if (order.canWriteOff) TextButton(onClick = {
                                val question = tr("Toàn bộ hàng hỏng hoặc mất và tài xế chưa thu thêm tiền? Hủy đơn sẽ ghi giảm kho. Không tự hoàn tiền.",
                                    "All items lost or unsellable and no additional payment collected? Cancel and write off stock. No automatic refund.")
                                confirm = (order.id + " · " + question + notify) to ZaloRequest.Step(order, "writeOff", false)
                            }, enabled = write) { Text(tr("Hàng hỏng hoặc mất", "Damaged or lost goods")) }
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
                if (paused && !view.answers?.text.isNullOrEmpty()) item {
                    TextButton(enabled = !busy && warning == null, onClick = {
                        confirm = tr("Xóa toàn bộ câu trả lời của Bot này?", "Clear this bot’s saved answers?") to
                            ZaloRequest.Answers("", false, view.authority)
                    }) { Text(tr("Xóa câu trả lời công khai", "Clear public answers")) }
                }
                if (answers != null && answerDraft != null) {
                    item(key = "answers-" + view.thread + "-" + view.authority) {
                        val hasDraft = drafts.values.any { it.isNotEmpty() }
                        if (hasDraft) Text(tr("Gửi hoặc xóa bản nháp trước khi lưu câu trả lời công khai.", "Send or clear reply drafts before saving public answers."))
                        ZaloAnswersEditor(answers, answerDraft, vi, editable = !writing, canSave = write && !hasDraft) { text, auto ->
                            val message = when {
                                text.isBlank() -> tr("Xóa toàn bộ câu trả lời của Bot này?", "Clear this bot’s saved answers?")
                                auto -> tr("Cho phép Ken dùng các câu vừa xem để tự trả lời khách?", "Allow Ken to auto-reply using the reviewed answers?")
                                else -> tr("Chỉ lưu để gợi ý khi bạn trả lời?", "Save for suggestions only?")
                            }
                            confirm = message to ZaloRequest.Answers(text, auto, view.authority)
                        }
                    }
                }
                if (focusTicket?.startsWith("YC-held-") == true) {
                    if (!view.answerReview) item { Text(tr("Không còn câu trả lời tự động cần đối chiếu.", "No auto-replies need review.")) }
                } else if (focusTicket != null && view.tickets.none { it.id == focusTicket }) {
                    item { Text(tr("Không tìm thấy hội thoại này.", "This conversation is unavailable.")) }
                } else if (!view.answerReview && view.tickets.isEmpty() && view.messages.isEmpty()) {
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
                        ticket.check?.let {
                            Text(tr("Ken · Cần đối chiếu", "Ken · Verify details"), style = MaterialTheme.typography.titleMedium)
                            Text(tr(it.vi, it.en))
                        }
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
                        if (ticket.canReply || (ticket.draftOnly && drafts.containsKey(ticket.id))) {
                            val draft = drafts[ticket.id].orEmpty()
                            if (draft.isBlank() && ticket.quickReplies.isNotEmpty())
                                Text(tr("Chạm để điền nháp. Kiểm tra rồi bấm Gửi.", "Tap to draft. Review before sending."))
                            if (draft.isBlank()) ticket.quickReplies.forEach { suggestion ->
                                TextButton(
                                    onClick = {
                                        if (data === view && drafts[ticket.id].isNullOrBlank()) drafts[ticket.id] = suggestion
                                    },
                                    enabled = write,
                                    modifier = Modifier.semantics { stateDescription = title },
                                ) { Text(suggestion) }
                            }
                            val excess = draft.trim().length - 1500
                            OutlinedTextField(draft, { drafts[ticket.id] = it }, Modifier.fillMaxWidth(), enabled = !writing,
                                maxLines = 8, isError = excess > 0,
                                label = { Text(tr("Trả lời khách", "Reply to customer")) })
                            if (excess > 0) Text(tr("Vượt $excess ký tự. Tối đa 1.500 ký tự.",
                                "$excess ${if (excess == 1) "character" else "characters"} over the 1,500 limit."),
                                color = MaterialTheme.colorScheme.error)
                            TextButton(onClick = {
                                val prompt = tr("Gửi vào hội thoại ", "Send to conversation ") + code + "?"
                                confirm = prompt to ZaloRequest.Reply(ticket, draft.trim())
                            }, modifier = Modifier.semantics { stateDescription = title },
                                enabled = ticket.canReply && write && draft.isNotBlank() && excess <= 0) { Text(tr("Gửi", "Send")) }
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
                if (view.pricing && view.active && phase == "active") item {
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
                for (control in ZaloRequest.Control.entries) {
                    if (!control.allowed(view)) continue
                    item(key = "control-" + control.action) {
                        val (label, question) = when (control) {
                            ZaloRequest.Control.PAUSE -> tr("Tạm dừng Bot", "Pause bot") to tr(
                                "Dừng nhận tin và hủy tin chờ? Tin đang chuyển vẫn có thể tới khách.",
                                "Pause incoming messages and cancel queued replies? Messages in transit may still arrive.")
                            ZaloRequest.Control.RECONNECT -> tr("Kiểm tra và bật lại Bot", "Verify and resume bot") to tr(
                                "Kiểm tra kết nối và nhận lại tin mới theo cài đặt của Bot? Zalo có thể tính phí.",
                                "Verify the connection and resume new messages with this bot’s settings? Zalo fees may apply.")
                            ZaloRequest.Control.DISCONNECT -> tr("Ngắt kết nối Bot", "Disconnect bot") to tr(
                                "Ngừng nhận tin, xóa lịch sử trò chuyện và liên hệ? Sổ kinh doanh và công nợ vẫn được lưu.",
                                "Stop receiving messages and delete chats and contacts? Business records and balances will be kept.")
                        }
                        TextButton(enabled = !busy && warning == null, onClick = {
                            confirm = "$shopLabel\n$question" to control
                        }) { Text(label, color = if (control == ZaloRequest.Control.DISCONNECT) MaterialTheme.colorScheme.error else LocalContentColor.current) }
                    }
                }
            }
        }
    }
    confirm?.let { (title, edit) ->
        val clearing = paused && edit is ZaloRequest.Answers && edit.text.isEmpty() && !edit.automatic
        val managing = edit is ZaloRequest.Control && view != null && edit.allowed(view)
        AlertDialog(onDismissRequest = { confirm = null }, title = { Text(title) },
            text = if (edit is ZaloRequest.Reply) {
                { Text(edit.text, Modifier.verticalScroll(rememberScrollState())) }
            } else null,
            confirmButton = {
                TextButton(enabled = (if (edit is ZaloRequest.Control) managing else write || clearing) && !busy && warning == null, onClick = {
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
