import CompanionCore
import CryptoKit
import SwiftUI
import UIKit

func zaloPaperLabel(name: String?, thread: String) -> String {
    let title = (name ?? "").components(separatedBy: .controlCharacters)
        .joined(separator: " ").trimmingCharacters(in: .whitespacesAndNewlines)
    let code = SHA256.hash(data: Data(thread.utf8)).prefix(5).map { String(format: "%02X", $0) }.joined()
    return title.isEmpty ? code : String(title.prefix(48)) + " · " + code
}

func zaloShopLabel(name: String?, thread: String?, choices: [(String?, String?)]) -> String {
    func title(_ value: String?) -> String {
        (value ?? "").components(separatedBy: .controlCharacters)
            .joined(separator: " ").split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }
    let clean = title(name)
    let fallback = clean.utf8.allSatisfy { (48...57).contains($0) }
    let label = fallback ? "Zalo" : clean
    guard let thread, !thread.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return label }
    guard fallback || choices.contains(where: {
        $0.1 != thread && title($0.0).caseInsensitiveCompare(clean) == .orderedSame
    }) else { return label }
    return label + " · " + zaloPaperLabel(name: nil, thread: thread)
}

extension ZaloConnection {
    func shopLabel(_ shop: Shop) -> String {
        zaloShopLabel(name: shop.name, thread: shop.thread, choices: (accounts ?? []).map { ($0.name, $0.thread) })
    }
}

struct ZaloDashboard: View {
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var scene
    let revision: UUID
    let owner: ZaloConnection
    let shop: ZaloConnection.Shop
    var focus: String? = nil
    var air: AirPrintSession? = nil
    @State private var localPrinter = AirPrintSession()
    @State private var airPrintResult: (order: ZaloConnection.Order, outcome: AirPrintOutcome)?
    @State private var reviewingPrinter = false
    @State private var printPreview: (order: ZaloConnection.Order, authority: Int)?
    @State private var item = ZaloNewProduct()
    @State private var adding = false
    @State private var desk: ZaloConnection.Desk?
    @State private var section = 0
    @State private var query = ""
    @State private var changedPage = false
    @State private var busy = false
    @State private var warning: String?
    @State private var change: ZaloConnection.Change?
    @State private var asked = false
    @State private var drafts: [String: String] = [:]
    private var draftIds: [String] { drafts.compactMap { $0.value.isEmpty ? nil : $0.key }.sorted() }
    @State private var sending: Task<Void, Never>?
    private var vi: Bool { AppLanguage.currentLocale.language.languageCode?.identifier == "vi" }
    private func tr(_ a: String, _ b: String) -> String { vi ? a : b }
    private var locale: Locale { Locale(identifier: vi ? "vi_VN" : "en_US") }
    private func money(_ amount: Int) -> String { amount.formatted(.number.locale(locale)) + " ₫" }
    private func qty(_ count: Double) -> String { count.formatted(.number.locale(locale)) }
    private var tabs: [String] { vi ? ["Đơn hàng", "Tin nhắn", "Kho", "Sổ ca"] : ["Orders", "Messages", "Stock", "Shift"] }

    @Environment(\.dynamicTypeSize) private var size
    private var symbols: [String] { ["doc.text", "bubble.left.and.bubble.right", "shippingbox", "book.closed"] }

    private var sections: some View {
        HStack(spacing: CompanionSpacing.tight) {
            ForEach(tabs.indices, id: \.self) { index in
                let current = index == section
                Button {
                    section = index
                } label: {
                    VStack(spacing: 3) {
                        Image(systemName: symbols[index])
                            .font(.system(size: 18)).frame(height: 21).accessibilityHidden(true)
                        Text(verbatim: tabs[index])
                            .font(.subheadline.weight(current ? .semibold : .regular))
                            .lineLimit(size.isAccessibilitySize ? nil : 1)
                            .minimumScaleFactor(0.75)
                            .padding(.horizontal, 5)
                            .multilineTextAlignment(.center)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.vertical, 5)
                    .frame(maxWidth: .infinity, minHeight: 52, maxHeight: .infinity)
                    .foregroundStyle(current ? Color(uiColor: .systemBackground) : Color.primary)
                    .background(current ? Color.primary : Color(uiColor: .tertiarySystemFill), in: RoundedRectangle(cornerRadius: 12))
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(current ? .isSelected : [])
                .accessibilityIdentifier("zalo-section-\(index)")
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.vertical, 5)
        .listRowInsets(EdgeInsets(top: 4, leading: 9, bottom: 0, trailing: 9))
    }

    private func displayUnit(_ raw: String, count: Double = 1) -> String {
        guard !vi, let names = desk?.unitNames?[raw], names.count == 2 else { return raw }
        return names[count == 1 ? 0 : 1]
    }
    private func customer(_ name: String) -> String {
        guard !vi, name.range(of: #"^Khách [0-9]+\z"#, options: .regularExpression) != nil else { return name }
        return "Customer " + name.dropFirst("Khách ".count)
    }
    private func quantity(_ value: Double, _ unit: String?) -> String {
        [qty(value), unit.map { displayUnit($0, count: value) }].compactMap { $0 }.joined(separator: " ")
    }
    private func itemLine(_ item: ZaloConnection.Item) -> String {
        (item.count > 0 ? quantity(item.count, item.unit) : "?") + " × " + item.name
    }
    private func stockLine(_ row: ZaloConnection.Stock) -> String {
        let counts = tr("Có thể bán ", "Available ") + quantity(row.available, row.unit) +
            tr(" · Đã giữ ", " · Reserved ") + quantity(row.held, row.unit)
        guard row.low else { return counts }
        let warning = row.available <= 0 ? tr("Hết hàng", "Out of stock") : tr("Sắp hết", "Low stock")
        return warning + " · " + counts
    }
    private func prices(_ row: ZaloConnection.Stock) -> String {
        money(row.price) + (row.unit.map { "/" + displayUnit($0) } ?? "")
    }
    private func messageLine(_ msg: ZaloConnection.Message) -> String {
        let author = msg.from == "customer" || msg.to == "inbound" ? tr("Khách", "Customer") :
            msg.from == "owner" ? tr("Bạn", "You") : "Ken"
        return author + " · " + msg.text
    }
    private func sharing(_ text: String) -> some View {
        ZaloShareTools(text: text, vi: vi)
    }

    var body: some View {
        List {
            if let warning { Text(verbatim: warning).foregroundStyle(.secondary) }
            if let desk {
                if !desk.active { Text(tr("Chỉ xem · Cần kết nối lại", "Read only · Reconnect to manage")) }
                if desk.sendLimitReached == true {
                    Label(tr("Đã hết lượt gửi. Kiểm tra các tin đang chờ trước khi báo khách.", "Sending limit reached. Check queued messages before contacting customers."), systemImage: "exclamationmark.bubble")
                        .foregroundStyle(.red)
                }
                Section {
                    sections
                    if section == 0 || section == 2 {
                        HStack {
                            Image(systemName: "magnifyingglass").foregroundStyle(.secondary).accessibilityHidden(true)
                            TextField(section == 2 ? tr("Tìm mặt hàng", "Search items") :
                                tr("Tìm đơn, khách, hàng", "Orders, customers, items"), text: $query)
                                .autocorrectionDisabled()
                                .accessibilityLabel(section == 2 ? tr("Tìm mặt hàng", "Search items") :
                                    tr("Tìm đơn, khách, hàng", "Search orders, customers, items"))
                        }

                    }
                }
                if section == 0 && desk.active { printSettings(desk) }
                switch section {
                case 1: inbox(desk)
                case 2: stock(desk)
                case 3: balances(desk.totals)
                default: orders(desk)
                }
            } else if warning == nil {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .id(section)
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle(Text(verbatim: owner.shopLabel(shop)))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                Text(verbatim: owner.shopLabel(shop))
                    .font(.headline).lineLimit(1).truncationMode(.head).accessibilityAddTraits(.isHeader)
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button { requestRefresh(desk?.ticketPage ?? 0) } label: { Image(systemName: "arrow.clockwise") }
                    .accessibilityLabel(tr("Làm mới", "Refresh")).disabled(busy)
            }
        }
        .onAppear { if focus?.hasPrefix("YC-") == true { section = 1 } }
        .onChange(of: section) { _, _ in query = "" }
        .onChange(of: scene) { _, phase in
            if phase == .background { asked = false; change = nil; endPreview() }
        }
        .refreshable { await refresh(desk?.ticketPage ?? 0) }
        .sheet(isPresented: $reviewingPrinter, onDismiss: {
            if session.clientRevision == revision { sending = Task { await refresh() } }
        }) {
            if session.clientRevision == revision, let url = ConnectorDirectory.retailURL(for: "printer") {
                CloudDesktopBrowser(url: url).ignoresSafeArea()
            }
        }
        .task(id: scene) {
            guard scene == .active else { return }
            while !Task.isCancelled {
                await refresh()
                do { try await Task.sleep(for: .seconds(15)) } catch { return }
            }
        }
        .onDisappear { endPreview() }
        .onDisappear { sending?.cancel(); drafts.removeAll(); change = nil; asked = false }
        // Recent iOS versions can hide the cancel action in a popover.
        .alert(confirmationTitle, isPresented: $asked) {
            Button(tr("Xác nhận", "Confirm")) {
                if let change, let desk, !busy, warning == nil {
                    self.change = nil
                    sending = Task { await load(.change(owner: owner, desk: desk, change: change, draftIds: draftIds)) }
                }
            }.disabled(busy || warning != nil)
            Button(tr("Hủy", "Cancel"), role: .cancel) { change = nil }
        } message: {
            Text(verbatim: prompt)
        }
    }

    private func printModeLabel(_ mode: String) -> String {
        switch mode {
        case "auto": tr("Tự in khi chốt đơn", "Auto-print confirmed orders")
        case "manual": tr("In thủ công", "Manual printing")
        default: tr("Tắt in trên đơn", "Off")
        }
    }

    private func printAvailability(_ data: ZaloConnection.Desk) -> String {
        if let mode = data.printing { return printModeLabel(mode) }
        switch data.printBlock {
        case "permission": return tr("Đã ghép · Cần quyền quản lý", "Paired · Manager access required")
        case "inactive": return tr("Đã ghép · Kiểm tra kết nối Zalo", "Paired · Check Zalo connection")
        case "automation": return tr("Đã ghép · Cần bật nhận đơn", "Paired · Enable order taking")
        default: return tr("Chưa kết nối", "Not connected")
        }
    }

    private func printSettings(_ data: ZaloConnection.Desk) -> some View {
        DisclosureGroup {
            if let mode = data.printing {
                ForEach(["off", "manual", "auto"], id: \.self) { option in
                    Button {
                        change = .printMode(option)
                        asked = true
                    } label: {
                        HStack {
                            Text(verbatim: printModeLabel(option))
                            Spacer()
                            if mode == option { Image(systemName: "checkmark") }
                        }.frame(minHeight: 44)
                    }
                    .buttonStyle(.borderless)
                    .disabled(mode == option || busy || warning != nil || shop.phase != "active")
                }
            } else if data.printBlock == nil {
                Text(verbatim: tr("Để in trực tiếp, mở đơn đã chốt và chọn AirPrint. Để tự in, ghép máy in tại quầy.", "For direct printing, open a confirmed order and select AirPrint. For automatic printing, pair a counter printer."))
            }
            DisclosureGroup(tr("Hướng dẫn kết nối máy in", "How to connect a printer")) {
                VStack(alignment: .leading, spacing: 10) {
                    Text(verbatim: tr("1. Cắm cáp USB hoặc nối máy in và máy tính cùng mạng Wi-Fi. Thêm máy in trong cài đặt máy tính. Cài trình điều khiển của hãng nếu cần và in thử một trang.", "1. Connect by USB or put the printer and computer on the same Wi-Fi network. Add the printer in system settings. Install the manufacturer’s driver if needed and print a test page."))
                    Text(verbatim: tr("2. Trên máy tính tại quầy, mở StartupBot → Kết nối ứng dụng → Máy in. Đăng nhập cùng tài khoản và chọn đúng cửa hàng Zalo.", "2. On the counter computer, sign in to the same StartupBot account. Open Connect Apps → Printer and choose the correct Zalo shop."))
                    Text(verbatim: tr("3. Chọn máy và khổ giấy trùng với cài đặt máy tính. Chọn A4 cho máy in văn phòng, 58 hoặc 80 mm cho máy in nhiệt. Bấm In thử.", "3. Choose the printer and match the paper size in system settings. Use A4 for office printers or 58 or 80 mm for receipt printers. Select Test print."))
                    Image(vi ? "printer-setup-vi" : "printer-setup-en")
                        .resizable().scaledToFit().frame(maxWidth: 252)
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                        .accessibilityLabel(tr("Ví dụ chọn máy in Canon, khổ A4 và nút In thử", "Example showing a Canon printer, A4 paper and the Test print button"))
                    Text(verbatim: tr("4. Khi phiếu in đúng, bấm ghép và chọn chỉ in thủ công hoặc tự in khi khách chốt. Giữ StartupBot mở trên máy tính để nhận lệnh từ điện thoại.", "4. Once the test slip looks right, pair the printer and choose manual printing or automatic printing on confirmation. Keep StartupBot open on the computer to print from your phone."))
                    Text(verbatim: tr("5. Nếu chọn in thủ công, mở đơn đã chốt và bấm biểu tượng máy in. Nếu chọn tự in, bạn không cần bấm thêm. Nếu chưa ra giấy, kiểm tra tại quầy trước khi in lại. Nếu đã bật tự in ở phần mềm bán hàng, hãy chọn in thủ công ở đây để tránh trùng.", "5. For manual printing, open a confirmed order and tap the printer icon. Automatic printing needs no further action. If no paper comes out, check the counter before reprinting. Choose manual printing here if your sales software already prints automatically."))
                }.padding(.vertical, 8)
            }
        } label: {
            Label(tr("In phiếu", "Print slips"), systemImage: "printer")
            Spacer()
            Text(verbatim: printAvailability(data))
                .foregroundStyle(.secondary)
        }.accessibilityIdentifier("zalo-print-settings")
    }

    @ViewBuilder private func printAction(_ o: ZaloConnection.Order) -> some View {
        if o.printState == "missed" {
            Text(verbatim: tr("Phiếu hết hạn chờ, chưa gửi tới máy in.", "Queue expired. Not sent to the printer.")).foregroundStyle(.secondary)
        } else if o.printState == "skipped" && o.phase != "cancelled" {
            Text(verbatim: tr("Phiếu chưa gửi tới máy in tại quầy.", "Slip not sent to the counter printer.")).foregroundStyle(.secondary)
        }
        if o.canPrint == true {
            Button {
                change = .printSlip(o)
                asked = true
            } label: {
                Image(systemName: "printer").frame(width: 44, height: 44)
            }
            .buttonStyle(.borderless)
            .disabled(busy || warning != nil || shop.phase != "active")
            .accessibilityLabel(tr("In tại quầy · ", "Print at counter · ") + o.id)
            .accessibilityIdentifier("zalo-print-" + o.id)
        } else if let state = o.printState, !o.unsentToCounter {
            let label = switch state {
            case "submitted": tr("Đã gửi tới máy in", "Sent to printer")
            case "queued": tr("Đang chờ in", "Queued for printing")
            case "checked": tr("Đã kiểm tra phiếu", "Slip checked")
            default: tr("Kiểm tra phiếu tại quầy", "Check slip at the counter")
            }
            if ["unknown", "changed", "claimed"].contains(state) {
                Button { reviewingPrinter = true } label: {
                    Label(label, systemImage: "exclamationmark.triangle").frame(minHeight: 44)
                }
                .buttonStyle(.borderless)
                .disabled(busy)
                .accessibilityIdentifier("zalo-check-print-" + o.id)
            } else {
                Text(verbatim: label).foregroundStyle(.secondary)
            }
        }
    }

    private var confirmationTitle: String {
        switch change {
        case .printSlip, .printMode: tr("In phiếu", "Print slips")
        case .receipt: tr("Ghi nhận tiền đã thu", "Record payment")
        case .refund: tr("Đối chiếu tiền hoàn", "Check refund")
        case .step: tr("Cập nhật đơn hàng", "Update order")
        case .product: tr("Thêm mặt hàng", "Add item")
        case .reply: tr("Trả lời khách", "Reply to customer")
        case nil: ""
        }
    }

    private func matches(_ text: String) -> Bool {
        query.isEmpty || text.range(of: query, options: [.caseInsensitive, .diacriticInsensitive]) != nil
    }

    private func status(_ o: ZaloConnection.Order) -> String {
        if o.hold { return tr("Cần kiểm tra", "Needs review") }
        switch o.phase {
        case "missing": return tr("Chờ thông tin", "Missing details")
        case "quote": return tr("Chờ khách chốt", "Awaiting confirmation")
        case "kitchen": return tr("Đang chuẩn bị", "Preparing")
        case "shipping":
            if o.pickup { return tr("Chờ khách lấy", "Ready for pickup") }
            return o.dispatched ? tr("Đang giao", "Out for delivery") : tr("Chờ giao", "Ready for delivery")
        case "done": return tr("Hoàn tất", "Completed")
        case "cancelled": return tr("Đã hủy", "Cancelled")
        default: return tr("Cần kiểm tra", "Needs review")
        }
    }

    private var prompt: String {
        switch change {
        case let .printSlip(order):
            return tr("In một phiếu tại quầy cho đơn ", "Print one slip at the counter for ") + order.id + " · " + money(order.total) + "?"
        case let .printMode(mode):
            let keepQueue = desk?.printing == "auto" && mode != "auto"
                ? tr(" Các phiếu đã xếp hàng vẫn có thể được in.", " Queued slips may still print.") : ""
            return printModeLabel(mode) + " · " + owner.shopLabel(shop) + "?" + keepQueue
        case let .refund(o):
            return o.id + " · " + tr("Bạn đã kiểm tra và hoàn đủ ", "Have you verified the full refund of ") +
                money(o.paid) + tr("? Chỉ ghi sổ, không chuyển tiền.", "? This records the refund only. No money will be sent.")
        case let .receipt(o):
            return o.id + " · " + tr("Bạn đã kiểm tra và nhận đủ ", "Have you verified receipt of ") +
                money(o.total - o.paid) + tr("? Chỉ ghi sổ, không chuyển tiền.", "? This records the payment only.")
        case let .step(o, step, skipQr):
            let action = step == "ready" ? tr("Đã chuẩn bị xong", "Ready") : step == "dispatch" ?
                tr("Bắt đầu giao", "Start delivery") : o.pickup ? tr("Khách đã lấy", "Picked up") : tr("Đã giao", "Delivered")
            if o.contactExpired == true {
                return o.id + " · " + action + tr(". Chỉ cập nhật nội bộ, không báo khách. Tiếp tục?", ". Update records without notifying the customer?")
            }
            let qr = step == "delivered" && o.offerQr && !skipQr ? tr(" kèm QR ", " with QR for ") + money(o.total - o.paid) : ""
            return o.id + " · " + action + tr(". Báo khách", ". Notify the customer") + qr + "?"
        case let .product(name, price, limit, unit):
            let detail = name + " · " + money(price) + " · " + quantity(limit, unit.isEmpty ? nil : unit)
            return detail + "\n" + (desk?.automatic == true
                ? tr("Thêm vào bảng giá?", "Add to price list?")
                : tr("Bật nhận đơn tự động với phí giao 0 ₫?", "Start taking orders automatically with a delivery fee of ₫0?"))
        case let .reply(ticket, text):
            return tr("Gửi vào hội thoại ", "Send to conversation ") + ticketCode(ticket) + "?\n\n" + text
        case nil: return ""
        }
    }

    private func ticketCode(_ ticket: ZaloConnection.Ticket) -> String {
        let code = String(ticket.id.suffix(6))
        let duplicate = desk?.tickets.contains { $0.id != ticket.id && $0.id.hasSuffix(code) } == true
        return duplicate ? ticket.id.uppercased() : code.uppercased()
    }

    private func ticketTitle(_ ticket: ZaloConnection.Ticket) -> String {
        let state = switch ticket.state {
        case "open": tr("Mới", "New")
        case "working": tr("Đang xử lý", "In progress")
        case "waiting": tr("Chờ khách", "Awaiting reply")
        case "closed": tr("Đã xong", "Closed")
        default: tr("Cần kiểm tra", "Needs review")
        }
        return tr("Hội thoại ", "Conversation ") + ticketCode(ticket) + " · " + state
    }

    private func paymentLine(_ order: ZaloConnection.Order) -> String? {
        if order.paymentReview == true || order.paid < 0 || (order.phase != "cancelled" && order.paid > order.total) {
            return tr("Cần xác minh thanh toán", "Verify payment")
        }
        if order.phase == "cancelled" {
            guard order.paid > 0 else { return nil }
            return (order.refunded == true ? tr("Đã hoàn ", "Refunded ") : tr("Cần hoàn ", "Refund due ")) + money(order.paid)
        }
        guard !order.hold, ["quote", "kitchen", "shipping", "done"].contains(order.phase),
              order.paid > 0 || order.phase == "done" else { return nil }
        return tr("Đã thu ", "Received ") + money(order.paid) + tr(" · Còn ", " · Due ") + money(order.total - order.paid)
    }

    private func paperSlip(_ order: ZaloConnection.Order, thread: String) -> String {
        let payment = tr("Đã thu ", "Received ") + money(order.paid) +
            tr(" · Còn thu ", " · Due ") + money(max(0, order.total - order.paid))
        var lines = [zaloPaperLabel(name: shop.name, thread: thread),
                     tr("BẢN CHO KHÁCH", "CUSTOMER COPY"), receiptText(order, payment: payment)]
        lines.append(order.pickup ? tr("Khách tự lấy", "Pickup") : tr("Giao hàng", "Delivery"))
        if let note = order.instruction, !note.isEmpty { lines.append(tr("Ghi chú · ", "Notes · ") + note) }
        return lines.joined(separator: "\n")
    }
    private func receiptText(_ order: ZaloConnection.Order, payment: String?) -> String {
        var lines = [order.id + " · " + status(order)]
        lines.append(contentsOf: order.items.map(itemLine))
        if order.fee > 0 { lines.append(tr("Phí giao ", "Delivery ") + money(order.fee)) }
        lines.append(tr("Tổng ", "Total ") + money(order.total))
        if let payment { lines.append(payment) }
        if let code = order.confirmationCode {
            lines.append(tr("Trả lời “Chốt \(code)” để xác nhận.", "Reply “Confirm \(code)” to confirm."))
        }
        return lines.joined(separator: "\n")
    }

    private func focused<T: Identifiable>(_ rows: [T]) -> [T] where T.ID == String {
        guard let focus, let index = rows.firstIndex(where: { $0.id == focus }), index > 0 else { return rows }
        var copy = rows
        copy.insert(copy.remove(at: index), at: 0)
        return copy
    }

    @ViewBuilder private func orders(_ data: ZaloConnection.Desk) -> some View {
        let histories = Dictionary(grouping: data.orders.filter {
            $0.contactExpired != true && $0.customerRef?.range(of: #"^DH[0-9]{3,12}\z"#, options: .regularExpression) != nil
        }, by: { $0.customerRef ?? "" })
        let rows = data.orders.filter { matches([$0.id, customer($0.customer)].joined(separator: " ") + " " + $0.items.map(\.name).joined(separator: " ")) }
        if rows.isEmpty {
            Text(verbatim: !query.isEmpty ? tr("Không tìm thấy đơn", "No matching orders") : data.automatic
                ? tr("Chưa có đơn hàng", "No orders yet")
                : tr("Thêm bảng giá để Ken tự nhận đơn.", "Add prices to automate orders."))
        }
        if rows.isEmpty && query.isEmpty && !data.automatic && data.active && data.pricing == true {
            Button(tr("Thêm mặt hàng", "Add item"), systemImage: "plus") { adding = true; section = 2 }
        }
        ForEach(focused(rows)) { o in
            let payment = paymentLine(o)
            Section {
                if o.id == focus && o.needsAttention {
                    Label(tr("Cần bạn kiểm tra", "Needs your review"), systemImage: "bell.badge").foregroundStyle(.red)
                }
                VStack(alignment: .leading, spacing: 8) {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 13) {
                            Text(verbatim: o.id + " · " + customer(o.customer)).fixedSize()
                            Spacer(minLength: 0)
                            if o.hasPricedItems { Text(verbatim: money(o.total)).monospacedDigit().fixedSize() }
                        }
                        VStack(alignment: .leading) {
                            Text(verbatim: o.id + " · " + customer(o.customer))
                            if o.hasPricedItems { Text(verbatim: money(o.total)) }
                        }
                    }.font(CompanionType.content.weight(.semibold))
                    Text(verbatim: status(o)).foregroundStyle(.secondary)
                    if let delivery = o.customerDelivery, delivery != "cancelled" {
                        Label(delivery == "unknown" ? tr("Chưa rõ khách đã nhận. Kiểm tra trước khi gửi lại.", "Delivery unconfirmed. Check before resending.") :
                            tr("Tin cho khách đang chờ gửi", "Message to customer pending"), systemImage: "clock")
                            .foregroundStyle(.secondary)
                    }
                    ForEach(o.items.indices, id: \.self) { i in
                        let item = o.items[i]
                        Text(verbatim: itemLine(item))
                    }
                    if o.pickup { Text(verbatim: tr("Khách tự lấy", "Pickup")) }
                    else if let address = o.address, !address.isEmpty { Text(verbatim: address) }
                    if let address = o.proposedAddress { Text(verbatim: tr("Địa chỉ đề xuất · ", "Proposed address · ") + address) }
                    if let payment { Text(verbatim: payment).monospacedDigit() }
                    if o.hasPricedItems && o.fee > 0 { Text(verbatim: tr("Phí giao ", "Delivery ") + money(o.fee)) }
                    if let note = o.instruction, !note.isEmpty { Text(verbatim: note) }
                }.textSelection(.enabled)
                if o.contactExpired != true, let ref = o.customerRef, let related = histories[ref] {
                    ZaloBuyerHistory(orders: related, vi: vi)
                }
                printAction(o)
                if data.active && shop.phase == "active" && !o.hold && ["kitchen", "shipping"].contains(o.phase) {
                    if o.phase == "shipping" && !o.pickup && !o.dispatched {
                        Button(tr("Bắt đầu giao", "Start delivery"), systemImage: "truck.box") {
                            change = .step(o, "dispatch")
                            asked = true
                        }.disabled(busy || warning != nil).accessibilityIdentifier("zalo-dispatch-" + o.id)
                    }
                    let step = o.phase == "kitchen" ? "ready" : "delivered"
                    let label = o.phase == "kitchen" ? tr("Đã chuẩn bị xong", "Mark as ready") :
                        o.pickup ? tr("Khách đã lấy", "Picked up") : tr("Đã giao", "Delivered")
                    let qr = o.offerQr && step == "delivered"
                    Button(label + (qr ? tr(" · Gửi QR ", " · Send QR ") + money(o.total - o.paid) : ""), systemImage: qr ? "qrcode" : "checkmark.circle") {
                        change = .step(o, step)
                        asked = true
                    }
                    .disabled(busy || warning != nil).accessibilityIdentifier("zalo-step-" + o.id)
                    if qr {
                        Button(label + tr(" · Không gửi QR", " · Without QR")) {
                            change = .step(o, step, skipQr: true)
                            asked = true
                        }.disabled(busy || warning != nil)
                    }
                }
                if data.active && shop.phase == "active" && o.phase == "done" && !o.hold &&
                    o.paymentReview != true && o.total > o.paid {
                    Button {
                        change = .receipt(o)
                        asked = true
                    } label: {
                        Label(tr("Ghi nhận đã thu ", "Record payment of ") + money(o.total - o.paid), systemImage: "banknote")
                    }
                    .disabled(busy || warning != nil).accessibilityIdentifier("zalo-receipt-" + o.id)
                }
                if data.active && shop.phase == "active" && o.phase == "cancelled" &&
                    o.paymentReview == false && o.refunded == false && o.paid > 0 {
                    Button {
                        change = .refund(o)
                        asked = true
                    } label: {
                        Label(tr("Ghi nhận đã hoàn ", "Record refund of ") + money(o.paid), systemImage: "arrow.uturn.backward")
                    }
                    .disabled(busy || warning != nil).accessibilityIdentifier("zalo-refund-" + o.id)
                }
                if o.canShareSlip {
                    sharing(receiptText(o, payment: payment))
                    if data.allowsAirPrint(o, authority: data.authority) {
                        Button {
                            sending = Task {
                                await load(.desk(owner: owner, shop: shop, page: data.ticketPage, known: nil,
                                                 draftIds: draftIds, focusTicket: focus), beforePrinting: (o, data.authority))
                            }
                        } label: {
                            Label(tr("AirPrint · Bản cho khách", "AirPrint · Customer copy"), systemImage: "printer")
                                .frame(minHeight: 44)
                        }
                        .buttonStyle(.borderless)
                        .disabled(busy || printPreview != nil || warning != nil)
                        .accessibilityIdentifier("zalo-airprint-" + o.id)
                        .accessibilityLabel(tr("AirPrint · Bản cho khách · ", "AirPrint · Customer copy · ") + o.id)
                        if let result = airPrintResult, result.order == o {
                            Text(verbatim: result.outcome == .submitted
                                ? tr("Đã gửi bản cho khách qua AirPrint.", "Customer copy sent to AirPrint.")
                                : tr("Kiểm tra máy in trước khi thử lại.", "Check the printer before retrying."))
                                .foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder private func inbox(_ data: ZaloConnection.Desk) -> some View {
        if let focus, focus.hasPrefix("YC-"), !changedPage, !data.tickets.contains(where: { $0.id == focus }) {
            Text(tr("Hội thoại này không còn khả dụng.", "This conversation is no longer available."))
        } else if data.tickets.isEmpty && data.messages.isEmpty { Text(tr("Chưa có tin nhắn", "No messages yet")) }
        ForEach(focused(data.tickets)) { ticket in
            Section {
                Text(verbatim: ticketTitle(ticket)).font(CompanionType.content.weight(.semibold))
                    .accessibilityAddTraits(.isHeader)
                if ticket.id == focus && ticket.state == "open" {
                    Label(tr("Khách đang chờ", "Customer waiting"), systemImage: "bell.badge").foregroundStyle(.red)
                }
                ForEach(ticket.messages.indices, id: \.self) { i in
                    let msg = ticket.messages[i]
                    Text(verbatim: messageLine(msg)).textSelection(.enabled)
                }
                if let delivery = ticket.delivery {
                    Text(verbatim: deliveryLabel(delivery)).foregroundStyle(.secondary)
                }
                if data.active && shop.phase == "active" && ticket.canReply {
                    if (drafts[ticket.id] ?? "").isEmpty, let options = ticket.suggestions, !options.isEmpty {
                        Text(tr("Ken gợi ý", "Ken suggests")).font(CompanionType.detail).foregroundStyle(.secondary)
                        ForEach(options.prefix(3), id: \.self) { draft in
                            Button {
                                guard drafts[ticket.id, default: ""].isEmpty else { return }
                                drafts[ticket.id] = draft
                            } label: {
                                Text(verbatim: draft).multilineTextAlignment(.leading)
                                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                            }
                            .buttonStyle(.borderless).disabled(busy || warning != nil)
                            .accessibilityIdentifier("zalo-draft-" + ticket.id)
                        }
                    }
                    TextField(tr("Trả lời khách", "Reply to customer"), text: Binding(
                        get: { drafts[ticket.id] ?? "" }, set: { drafts[ticket.id] = $0 }
                    ), axis: .vertical)
                    let text = drafts[ticket.id, default: ""].trimmingCharacters(in: .whitespacesAndNewlines)
                    Button(tr("Gửi", "Send"), systemImage: "paperplane") { change = .reply(ticket, text); asked = true }
                        .accessibilityValue(Text(verbatim: ticketTitle(ticket)))
                        .disabled(busy || warning != nil || text.isEmpty || text.utf16.count > 1500)
                }
                if !ticket.messages.isEmpty { sharing(ticket.messages.map(messageLine).joined(separator: "\n")) }
            }
        }
        if data.ticketPages > 1 {
            HStack {
                Button(tr("Trước", "Previous")) { changedPage = true; requestRefresh(data.ticketPage - 1) }.disabled(data.ticketPage == 0)
                Spacer()
                Text("\(data.ticketPage + 1)/\(data.ticketPages)")
                Spacer()
                Button(tr("Sau", "Next")) { changedPage = true; requestRefresh(data.ticketPage + 1) }.disabled(data.ticketPage + 1 >= data.ticketPages)
            }.buttonStyle(.borderless).disabled(busy)
        }
        if !data.messages.isEmpty {
            Section(tr("Tin theo đơn", "Order messages")) {
                ForEach(data.messages.indices.reversed(), id: \.self) { i in
                    let msg = data.messages[i]
                    let line = [msg.order.flatMap { msg.text.contains($0) ? nil : $0 }, messageLine(msg)].compactMap { $0 }.joined(separator: " · ")
                    VStack(alignment: .leading) {
                        Text(verbatim: line).textSelection(.enabled)
                        sharing(line)
                    }
                }
            }
        }
    }

    private func deliveryLabel(_ value: String) -> String {
        switch value {
        case "sent": return tr("Zalo đã nhận phản hồi", "Reply accepted by Zalo")
        case "cancelled": return tr("Đã hủy gửi", "Send cancelled")
        case "resolved": return tr("Đã đối chiếu", "Checked")
        case "unknown": return tr("Cần đối chiếu trước khi gửi tiếp", "Check delivery before replying")
        default: return tr("Chờ xác nhận gửi", "Awaiting delivery confirmation")
        }
    }

    @ViewBuilder private func stock(_ data: ZaloConnection.Desk) -> some View {
        if data.active && data.pricing == true && shop.phase == "active" {
            DisclosureGroup(isExpanded: $adding) {
                ZaloProductFields(item: $item, vi: vi) { draft in change = draft; asked = true }
                    .disabled(busy || warning != nil)
            } label: {
                Label(tr("Thêm mặt hàng", "Add item"), systemImage: "plus")
            }
        }
        let rows = data.stock.filter { matches($0.name) }
        if rows.isEmpty { Text(tr("Chưa có mặt hàng phù hợp", "No matching items")) }
        ForEach(rows.indices, id: \.self) { i in
            let row = rows[i]
            VStack(alignment: .leading, spacing: 8) {
                LabeledContent {
                    Text(verbatim: prices(row)).foregroundStyle(.primary).monospacedDigit()
                } label: { Text(verbatim: row.name) }
                HStack(alignment: .firstTextBaseline, spacing: 5) {
                    if row.low { Image(systemName: "exclamationmark.triangle").accessibilityHidden(true) }
                    Text(verbatim: stockLine(row)).monospacedDigit()
                }.foregroundStyle(.primary)
            }
        }
        if !rows.isEmpty {
            sharing(([tr("Kho", "Stock")] + rows.map { $0.name + " · " + prices($0) + "\n" + stockLine($0) }).joined(separator: "\n"))
        }
    }

    private func balances(_ b: ZaloConnection.Totals) -> some View {
        let lines = [
            (tr("Đã thu trên đơn hoàn tất", "Received on completed orders"), money(b.received)),
            (tr("Còn phải thu", "Payment due"), money(b.unsettled)),
            (tr("Đơn hoàn tất", "Completed orders"), String(b.finished)),
            (tr("Tổng đơn hoàn tất", "Completed sales"), money(b.gross)),
            (tr("Đã nhận trước", "Advances"), money(b.advances ?? 0)),
            (tr("Đang giao cần thu hộ", "Cash on delivery"), money(b.cod ?? 0)),
            (tr("Cần hoàn", "Refunds due"), money(b.refund ?? 0))
        ]
        return Section(tr("Sổ ca", "Current shift")) {
            ForEach(lines.indices, id: \.self) { i in
                LabeledContent {
                    Text(verbatim: lines[i].1).foregroundStyle(.primary).monospacedDigit()
                } label: { Text(verbatim: lines[i].0) }
                .font(CompanionType.content.weight(i < 2 ? .semibold : .regular))
            }
            sharing(([tr("Sổ ca", "Current shift")] + lines.map { $0.0 + " · " + $0.1 }).joined(separator: "\n"))
        }
    }

    private func requestRefresh(_ page: Int? = nil) {
        guard !busy else { return }
        sending = Task { await refresh(page) }
    }

    private func refresh(_ page: Int? = nil) async {
        guard !asked, change == nil else { return }
        await load(.desk(owner: owner, shop: shop, page: page ?? desk?.ticketPage ?? 0,
                         known: page == nil && desk?.sendLimitReached != true ? desk?.revision : nil, draftIds: draftIds,
                         focusTicket: changedPage ? nil : focus))
    }

    private func endPreview() {
        printPreview = nil
        (air ?? localPrinter).dismiss()
    }

    private func load(_ request: ZaloConnection.Request,
                      beforePrinting: (order: ZaloConnection.Order, authority: Int)? = nil) async {
        guard !busy, scene == .active, revision == session.clientRevision else { return }
        busy = true
        defer { busy = false }
        do {
            let client = try session.reviewClient(revision)
            let result = try await client.zaloConnection(request)
            try Task.checkCancellation()
            _ = try session.reviewClient(revision)
            if case .desk = request, asked || change != nil { return }
            if result.phase == "unchanged", desk != nil, beforePrinting == nil { warning = nil; return }
            guard let next = result.desk, next.slot == shop.slot, next.thread == shop.thread else { throw APIError.badURL }
            asked = false
            change = nil
            drafts = next.retainedReplies(from: desk, drafts: drafts)
            if case .change(_, _, .reply(let ticket, _), _) = request { drafts[ticket.id] = nil }
            if case .change(_, _, .product, _) = request { item = ZaloNewProduct(); adding = false; query = "" }
            desk = next
            warning = nil
            if let preview = beforePrinting ?? printPreview {
                guard scene == .active, next.allowsAirPrint(preview.order, authority: preview.authority) else {
                    endPreview()
                    warning = tr("Đơn hoặc chế độ in đã thay đổi. Kiểm tra lại trước khi in.",
                                 "The order or print settings changed. Review before printing.")
                    return
                }
                if beforePrinting != nil {
                    printPreview = preview
                    (air ?? localPrinter).printSlip(paperSlip(preview.order, thread: next.thread), order: preview.order.id) {
                        printPreview = nil
                        if $0 != .cancelled { airPrintResult = (preview.order, $0) }
                    }
                }
            }
        } catch {
            if printPreview != nil { endPreview() }
            guard !Task.isCancelled, revision == session.clientRevision else { return }
            if case .change = request {
                warning = tr("Chưa xác nhận được kết quả. Kiểm tra lại trước khi tiếp tục.", "Result unconfirmed. Check the latest status before continuing.")
            } else {
                warning = tr("Chưa cập nhật được. Kéo xuống để thử lại.", "Couldn’t update. Pull down to try again.")
            }
        }
    }
}

private struct ZaloShareTools: View {
    let text: String
    let vi: Bool
    @State private var copied = false
    var body: some View {
        HStack(spacing: 8) {
            Spacer(minLength: 0)
            if copied { Text(vi ? "Đã sao chép" : "Copied").font(CompanionType.detail).foregroundStyle(.secondary) }
            Button {
                UIPasteboard.general.setItems([["public.utf8-plain-text": text]], options: [.localOnly: true])
                copied = true
            } label: {
                Image(systemName: copied ? "checkmark" : "doc.on.doc").frame(width: 48, height: 48).contentShape(Rectangle())
            }.accessibilityLabel(vi ? "Sao chép" : "Copy")
            ShareLink(item: text) {
                Image(systemName: "square.and.arrow.up").frame(width: 48, height: 48).contentShape(Rectangle())
            }.accessibilityLabel(vi ? "Chia sẻ" : "Share")
        }
        .buttonStyle(.borderless)
        .font(.system(size: 17)).foregroundStyle(.secondary).tint(.secondary)
        .onChange(of: text) { _, _ in copied = false }
        .task(id: copied) {
            guard copied else { return }
            do { try await Task.sleep(for: .seconds(2)); copied = false } catch {}
        }
    }
}
