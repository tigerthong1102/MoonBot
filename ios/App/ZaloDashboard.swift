import CompanionCore
import CryptoKit
import SwiftUI
import UIKit
import UniformTypeIdentifiers

private struct ZaloAnswersEditor: View {
    struct Draft {
        var text: String? { didSet { rejected = false } }
        var automatic: Bool?
        var rejected = false
    }
    let saved: ZaloConnection.Answers
    let vi, busy: Bool
    @Binding var draft: Draft
    let save: (String, Bool) -> Void
    private struct Bundle: Decodable {
        struct Lesson: Decodable { let question, answer: String }
        let version: Int
        let name: String
        let lessons: [Lesson]
    }
    @State private var options: [String] = []
    @State private var selecting = false
    @State private var invalid = false
    private func tr(_ vn: String, _ en: String) -> String { vi ? vn : en }
    private var text: String { draft.text ?? saved.text }
    private var enabled: Bool { draft.automatic ?? saved.automatic }
    var body: some View {
        DisclosureGroup {
            Text(tr("Chọn tệp startupbot-twin.json đã xuất từ AI Twin. Chỉ câu bạn chọn và lưu mới được dùng cho Bot này. Bản công khai giữ nguyên khi bạn sửa hoặc xóa bài học gốc.",
                    "Choose startupbot-twin.json exported from AI Twin. Only answers you select and save are shared with this bot. Changing or deleting the original lesson does not update this public copy."))
                .foregroundStyle(.secondary)
            Button(tr("Chọn từ AI Twin", "Choose from AI Twin"), systemImage: "doc.badge.plus") { selecting = true }
                .buttonStyle(.borderless).frame(minHeight: 44)
            if !options.isEmpty {
                ForEach(options.indices, id: \.self) { i in
                    Button {
                        let next = (text.isEmpty ? "" : text + "\n") + options[i]
                        if next.utf16.count <= 6000 { draft.text = next; invalid = false }
                        else { invalid = true }
                    } label: {
                        Label(options[i], systemImage: "plus.circle").multilineTextAlignment(.leading)
                    }.buttonStyle(.borderless).disabled(text.components(separatedBy: "\n").contains(options[i]))
                }
                Button(tr("Đóng danh sách", "Close list")) { options = [] }.buttonStyle(.borderless)
            }
            TextField(tr("Câu hỏi = câu trả lời công khai", "Question = public answer"),
                      text: Binding(get: { text }, set: { draft.text = $0; invalid = false }), axis: .vertical)
                .lineLimit(3...8).accessibilityIdentifier("zalo-answers")
            if invalid || text.utf16.count > 6000 {
                Text(tr("Kiểm tra tệp bài học AI Twin và giới hạn 6.000 ký tự cho các câu đã chọn.", "Check the AI Twin lessons file and the 6,000-character selection limit."))
                    .foregroundStyle(.red)
            }
            if draft.rejected {
                Text(tr("Chưa lưu. Mỗi dòng cần một câu hỏi riêng theo mẫu “Câu hỏi = Câu trả lời”. Chỉ dùng thông tin cố định, không ghi giá, thanh toán hay thao tác đơn.",
                        "Not saved. Use a unique question = answer on each line. Include only fixed facts, leaving out prices, payments and order actions."))
                    .foregroundStyle(.red)
                    .accessibilityIdentifier("zalo-answers-rejected")
            }
            if saved.draftOnly != true {
                Toggle(tr("Tự trả lời khi khớp", "Auto-reply on a match"), isOn: Binding(get: { enabled }, set: { draft.automatic = $0 }))
            }
            Text(enabled
                ? tr("Chỉ tự trả lời thông tin cố định như giờ mở cửa, địa chỉ hoặc liên hệ. Câu khác cần bạn duyệt.", "Auto-replies are for fixed facts such as hours, location or contact details. Review other replies yourself.")
                : tr("Ken chỉ gợi ý để bạn duyệt.", "Ken only suggests replies for review."))
                .foregroundStyle(.secondary)
            Button(tr("Lưu cho Bot này", "Save for this bot")) { save(text, enabled) }
                .buttonStyle(.borderless).frame(minHeight: 44)
                .disabled(busy || draft.rejected || text.utf16.count > 6000 || (text == saved.text && enabled == saved.automatic))
        } label: {
            Label(tr("Câu trả lời công khai", "Public answers"), systemImage: "book")
        }
        .onDisappear { options = [] }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didEnterBackgroundNotification)) { _ in options = [] }
        .fileImporter(isPresented: $selecting, allowedContentTypes: [.json]) { result in
            guard case let .success(url) = result else { return }
            let access = url.startAccessingSecurityScopedResource()
            defer { if access { url.stopAccessingSecurityScopedResource() } }
            do {
                let file = try FileHandle(forReadingFrom: url)
                defer { try? file.close() }
                options = []
                guard let data = try file.read(upToCount: 1048577), data.count <= 1048576 else { invalid = true; return }
                let bundle = try JSONDecoder().decode(Bundle.self, from: data)
                guard bundle.version == 1, !bundle.name.isEmpty, bundle.lessons.count <= 1000 else { invalid = true; return }
                options = bundle.lessons.compactMap { lesson in
                    let question = lesson.question.trimmingCharacters(in: .whitespacesAndNewlines)
                    let answer = lesson.answer.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !question.isEmpty, !answer.isEmpty, question.utf16.count <= 250, answer.utf16.count <= 750,
                          question.rangeOfCharacter(from: CharacterSet(charactersIn: "|=")) == nil,
                          (question + answer).rangeOfCharacter(from: .controlCharacters) == nil else { return nil }
                    return question + " = " + answer
                }
                invalid = options.isEmpty
            } catch { invalid = true }
        }
    }
}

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
    @State private var disconnected = false
    @State private var checkingDisconnect = false
    private var currentPhase: String { desk?.phase ?? shop.phase }
    @State private var section = 0
    @State private var query = ""
    @State private var changedPage = false
    @State private var busy = false
    @State private var writing = false
    @State private var warning: String?
    @State private var change: ZaloConnection.Change?
    @State private var asked = false
    @State private var drafts: [String: String] = [:]
    @State private var answerDraft = ZaloAnswersEditor.Draft()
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
    private func sharing(_ text: String) -> some View { ZaloShareTools(text: text, vi: vi) }

    var body: some View {
        List {
            if disconnected { Text(tr("Đã ngắt kết nối. Sổ kinh doanh vẫn được lưu.", "Disconnected. Business records have been kept.")) }
            if let warning { Text(verbatim: warning).foregroundStyle(.secondary) }
            if let desk {
                if !desk.active {
                    Text(currentPhase == "paused" ? tr("Đã tạm dừng", "Paused") :
                        currentPhase == "disconnecting" ? tr("Chưa xác nhận ngắt kết nối. Kiểm tra trong Sổ ca.", "Disconnection unconfirmed. Check Shift.") :
                        tr("Chỉ xem · Cần kết nối lại", "Read only · Reconnect to manage"))
                }
                if desk.answerReview == true {
                    ZaloAnswerReview(vi: vi)
                } else if desk.sendingPaused == true {
                    Label(tr("Cửa hàng tạm dừng gửi vì có tin chưa rõ kết quả. Đừng gửi lại. Trên StartupBot bản web, mở Zalo, chọn cửa hàng này rồi chọn “Đối chiếu tin chưa rõ kết quả”.",
                             "Sending is paused because a message is unconfirmed. Don’t resend. In StartupBot on the web, open Zalo, select this shop and choose “Review uncertain receipts”."),
                          systemImage: "exclamationmark.bubble")
                        .foregroundStyle(.red)
                        .accessibilityIdentifier("zalo-sending-paused")
                }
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
                case 3:
                    balances(desk.totals)
                    if desk.canManage == true {
                        Section(tr("Kết nối Zalo", "Zalo connection")) {
                            ForEach([ZaloConnection.Control.pause, .reconnect, .disconnect], id: \.rawValue) { control in
                                if control.allowed(in: desk) {
                                    Button(controlLabel(control), role: control == .disconnect ? .destructive : nil) {
                                        change = .control(control)
                                        asked = true
                                    }.disabled(busy || warning != nil)
                                    .accessibilityIdentifier("zalo-" + control.rawValue)
                                }
                            }
                        }
                    }
                default: orders(desk)
                }
            } else if warning == nil && !disconnected {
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
                    .accessibilityLabel(tr("Làm mới", "Refresh")).disabled(busy || disconnected)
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
            while !Task.isCancelled && !disconnected {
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
                    .disabled(mode == option || busy || warning != nil || currentPhase != "active")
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
            .disabled(busy || warning != nil || currentPhase != "active")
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

    private func controlLabel(_ control: ZaloConnection.Control) -> String {
        switch control {
        case .pause: tr("Tạm dừng Bot", "Pause bot")
        case .reconnect: tr("Kiểm tra và bật lại Bot", "Verify and resume bot")
        case .disconnect: tr("Ngắt kết nối Bot", "Disconnect bot")
        }
    }

    private var confirmationTitle: String {
        switch change {
        case let .control(control): controlLabel(control)
        case .printSlip, .printMode: tr("In phiếu", "Print slips")
        case .receipt: tr("Ghi nhận tiền đã thu", "Record payment")
        case .refund: tr("Đối chiếu tiền hoàn", "Check refund")
        case .step: tr("Cập nhật đơn hàng", "Update order")
        case .product: tr("Thêm mặt hàng", "Add item")
        case .answers: tr("Câu trả lời công khai", "Public answers")
        case .reply: tr("Trả lời khách", "Reply to customer")
        case nil: ""
        }
    }

    private func matches(_ text: String) -> Bool { query.isEmpty || text.range(of: query, options: [.caseInsensitive, .diacriticInsensitive]) != nil }
    private func status(_ o: ZaloConnection.Order) -> String {
        if o.writtenOff == true { return tr("Đã hủy · Đã ghi giảm kho", "Cancelled · Stock written off") }
        if o.hold && o.deliveryFailed == true { return tr("Giao không thành công", "Delivery failed") }
        if o.hold { return tr("Cần kiểm tra", "Needs review") }
        switch o.phase {
        case "missing": return tr("Chờ thông tin", "Missing details")
        case "quote": return tr("Chờ khách chốt", "Awaiting confirmation")
        case "kitchen": return tr("Đang chuẩn bị", "Preparing")
        case "shipping":
            if o.pickup { return tr("Chờ khách lấy", "Ready for pickup") }
            if o.deliveryFailed == true { return tr("Chờ giao lại", "Awaiting redelivery") }
            return o.dispatched && o.driverDelivery == nil ? tr("Đang giao", "Out for delivery") : tr("Chờ giao", "Awaiting delivery")
        case "done": return tr("Hoàn tất", "Completed")
        case "cancelled": return tr("Đã hủy", "Cancelled")
        default: return tr("Cần kiểm tra", "Needs review")
        }
    }

    private var prompt: String {
        switch change {
        case let .control(control):
            let name = owner.shopLabel(shop) + "\n"
            switch control {
            case .pause: return name + tr("Dừng nhận tin và hủy tin chờ? Tin đang chuyển vẫn có thể tới khách.",
                                          "Pause incoming messages and cancel queued replies? Messages in transit may still arrive.")
            case .reconnect: return name + tr("Kiểm tra kết nối và nhận lại tin mới theo cài đặt của Bot? Zalo có thể tính phí.",
                                               "Verify the connection and resume new messages with this bot’s settings? Zalo fees may apply.")
            case .disconnect: return name + tr("Ngừng nhận tin, xóa lịch sử trò chuyện và liên hệ? Sổ kinh doanh và công nợ vẫn được lưu.",
                                                "Stop receiving messages and delete chats and contacts? Business records and balances will be kept.")
            }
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
            if step == "resume" {
                return o.id + tr(" · Đã xác nhận với khách và tài xế? Ken sẽ gửi lại địa chỉ và số tiền cần thu cho tài xế đã kết nối.",
                                 " · Checked with the customer and driver? Ken will send the address and amount due to the connected driver.")
            }
            if step == "cancel" || step == "writeOff" {
                let notify = o.contactExpired == true ? tr(" Chỉ ghi sổ.", " Records only.") :
                    tr(" Ken sẽ báo khách và tài xế đã kết nối.", " Ken will notify the customer and any connected driver.")
                if step == "writeOff" {
                    return o.id + tr(" · Toàn bộ hàng hỏng hoặc mất và tài xế chưa thu thêm tiền? Hủy đơn sẽ ghi giảm kho. Không tự hoàn tiền.",
                                     " · All items lost or unsellable and no additional payment collected? Cancel and write off stock. No automatic refund.") + notify
                }
                if o.deliveryFailed == true {
                    return o.id + tr(" · Bạn đã nhận lại hàng còn bán được và tài xế chưa thu thêm tiền? Hủy đơn sẽ trả hàng về kho.",
                                     " · All goods returned in sellable condition and no additional payment collected? Cancelling will release the stock.") + notify
                }
                return o.id + tr(" · Tài xế chưa đi giao và chưa thu thêm tiền? Hủy đơn sẽ trả hàng về kho.",
                                 " · Has the driver confirmed no dispatch or extra collection? Cancelling will release the stock.") + notify
            }
            let action = step == "ready" ? tr("Đã chuẩn bị xong", "Ready") : step == "dispatch" ?
                tr("Bắt đầu giao", "Start delivery") : o.pickup ? tr("Khách đã lấy", "Picked up") : tr("Đã giao", "Delivered")
            if o.contactExpired == true {
                return o.id + " · " + action + tr(". Chỉ cập nhật nội bộ, không báo khách. Tiếp tục?", ". Update records without notifying the customer?")
            }
            let qr = step == "delivered" && o.offerQr && !skipQr ? tr(" kèm QR ", " with QR for ") + money(o.total - o.paid) : ""
            return o.id + " · " + action + tr(". Báo khách", ". Notify the customer") + qr + "?"
        case let .answers(text, automatic, _):
            return text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                ? tr("Xóa toàn bộ câu trả lời của Bot này?", "Clear this bot’s saved answers?")
                : automatic ? tr("Cho phép Ken dùng các câu vừa xem để tự trả lời khách?", "Allow Ken to auto-reply using the reviewed answers?")
                : tr("Chỉ lưu để gợi ý khi bạn trả lời?", "Save for suggestions only?")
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
        guard ["quote", "kitchen", "shipping", "done"].contains(order.phase),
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
        if let code = order.confirmationCode { lines.append(tr("Trả lời “Chốt \(code)” để xác nhận.", "Reply “Confirm \(code)” to confirm.")) }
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
                    if let state = o.driverDelivery {
                        let notice = state == "unknown" ? tr("Chưa rõ tài xế đã nhận tin. Hãy gọi xác nhận.", "Driver message unconfirmed. Call to check.") :
                            state == "cancelled" ? tr("Tin cho tài xế đã bị hủy. Hãy gọi xác nhận.", "Driver message cancelled. Call to check.") :
                            tr("Tin cho tài xế đang chờ gửi. Hãy gọi xác nhận.", "Message to driver pending. Call to check.")
                        Label(notice, systemImage: "exclamationmark.triangle").foregroundStyle(.red)
                    }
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
                if data.active && currentPhase == "active" && o.phase == "shipping" && !o.pickup && (!o.dispatched || o.deliveryFailed == true) {
                    if o.canRetryDelivery == true {
                        Button(tr("Đã kiểm tra, giao lại", "Verified, retry delivery"), systemImage: "truck.box") {
                            change = .step(o, "resume"); asked = true
                        }.disabled(busy || warning != nil).accessibilityIdentifier("zalo-retry-" + o.id)
                    }
                    let label = o.deliveryFailed == true ? tr("Nhận lại hàng và hủy đơn", "Restock and cancel") : tr("Hủy trước khi giao", "Cancel before dispatch")
                    Button(label, systemImage: "xmark.circle", role: .destructive) {
                        change = .step(o, "cancel")
                        asked = true
                    }.disabled(busy || warning != nil).accessibilityIdentifier("zalo-cancel-" + o.id)
                    if o.canWriteOff == true {
                        Button(tr("Hàng hỏng hoặc mất", "Damaged or lost goods"), systemImage: "shippingbox", role: .destructive) {
                            change = .step(o, "writeOff"); asked = true
                        }.disabled(busy || warning != nil).accessibilityIdentifier("zalo-loss-" + o.id)
                    }
                }
                if data.active && currentPhase == "active" && !o.hold && ["kitchen", "shipping"].contains(o.phase) {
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
                if data.active && currentPhase == "active" && o.phase == "done" && !o.hold &&
                    o.paymentReview != true && o.total > o.paid {
                    Button {
                        change = .receipt(o)
                        asked = true
                    } label: {
                        Label(tr("Ghi nhận đã thu ", "Record payment of ") + money(o.total - o.paid), systemImage: "banknote")
                    }
                    .disabled(busy || warning != nil).accessibilityIdentifier("zalo-receipt-" + o.id)
                }
                if data.active && currentPhase == "active" && o.phase == "cancelled" &&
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
        if !data.active, currentPhase == "paused", data.answers?.text.isEmpty == false {
            Button(role: .destructive) {
                change = .answers("", false, data.authority)
                asked = true
            } label: {
                Label(tr("Xóa câu trả lời công khai", "Clear public answers"), systemImage: "trash")
            }.disabled(busy || warning != nil)
        }
        if let answers = data.answers, data.active, currentPhase == "active" {
            if !draftIds.isEmpty {
                Text(tr("Gửi hoặc xóa bản nháp trước khi lưu câu trả lời công khai.", "Send or clear reply drafts before saving public answers."))
                    .foregroundStyle(.secondary)
            }
            ZaloAnswersEditor(saved: answers, vi: vi, busy: busy || warning != nil || !draftIds.isEmpty, draft: $answerDraft) { text, automatic in
                change = .answers(text, automatic, data.authority)
                asked = true
            }
            .id(data.thread + "-" + String(data.authority))
            .disabled(writing)
        }
        if focus?.hasPrefix("YC-held-") == true && !changedPage {
            if data.answerReview != true { Text(tr("Không còn câu trả lời tự động cần đối chiếu.", "No auto-replies need review.")) }
        } else if let focus, focus.hasPrefix("YC-"), !changedPage, !data.tickets.contains(where: { $0.id == focus }) {
            Text(tr("Hội thoại này không còn khả dụng.", "This conversation is no longer available."))
        } else if data.answerReview != true && data.tickets.isEmpty && data.messages.isEmpty { Text(tr("Chưa có tin nhắn", "No messages yet")) }
        ForEach(focused(data.tickets)) { ticket in
            Section {
                Text(verbatim: ticketTitle(ticket)).font(CompanionType.content.weight(.semibold))
                    .accessibilityAddTraits(.isHeader)
                if ticket.id == focus && ticket.state == "open" {
                    Label(tr("Khách đang chờ", "Customer waiting"), systemImage: "bell.badge").foregroundStyle(.red)
                }
                if let check = ticket.check {
                    Label(tr("Ken · Cần đối chiếu", "Ken · Verify details"), systemImage: "checklist")
                        .font(CompanionType.content.weight(.semibold))
                    Text(verbatim: tr(check.vi, check.en))
                }
                ForEach(ticket.messages.indices, id: \.self) { i in
                    let msg = ticket.messages[i]
                    Text(verbatim: messageLine(msg)).textSelection(.enabled)
                }
                if let delivery = ticket.delivery {
                    Text(verbatim: deliveryLabel(delivery)).foregroundStyle(.secondary)
                }
                if data.active && currentPhase == "active" && (ticket.canReply || (ticket.draftOnly == true && drafts[ticket.id] != nil)) {
                    if ticket.canReply, (drafts[ticket.id] ?? "").isEmpty, let options = ticket.suggestions, !options.isEmpty {
                        Text(tr("Chạm để soạn nháp, chưa gửi", "Tap to draft without sending")).font(CompanionType.detail).foregroundStyle(.secondary)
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
                            .accessibilityHint(tr("Điền vào bản nháp, chưa gửi.", "Fills the draft without sending."))
                        }
                    }
                    TextField(tr("Trả lời khách", "Reply to customer"), text: Binding(
                        get: { drafts[ticket.id] ?? "" }, set: { drafts[ticket.id] = $0 }
                    ), axis: .vertical).lineLimit(1...8).disabled(writing)
                    let text = drafts[ticket.id, default: ""].trimmingCharacters(in: .whitespacesAndNewlines)
                    let excess = text.utf16.count - 1500
                    if excess > 0 {
                        Text(verbatim: tr("Vượt \(excess) ký tự. Tối đa 1.500 ký tự.",
                                          "\(excess) \(excess == 1 ? "character" : "characters") over the 1,500 limit."))
                            .foregroundStyle(.red)
                    }
                    Button(tr("Gửi", "Send"), systemImage: "paperplane") { change = .reply(ticket, text); asked = true }
                        .accessibilityValue(Text(verbatim: ticketTitle(ticket)))
                        .disabled(!ticket.canReply || busy || warning != nil || text.isEmpty || excess > 0)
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
        if data.active && data.pricing == true && currentPhase == "active" {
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
        guard !asked, change == nil, !disconnected else { return }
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
        if case .change = request { writing = true }
        defer { writing = false; busy = false }
        do {
            let client = try session.reviewClient(revision)
            if case .change(_, _, .control(.disconnect), _) = request {
                checkingDisconnect = true
                endPreview()
                airPrintResult = nil
                drafts.removeAll()
                answerDraft = .init()
                desk = nil
                query = ""
                item = ZaloNewProduct()
                adding = false
            } else if checkingDisconnect {
                // A lost response must only trigger reads, even if this slot has been reused.
                let list = try await client.zaloConnection(.list)
                try Task.checkCancellation()
                _ = try session.reviewClient(revision)
                guard list.phase == "overview", list.binding == owner.binding, let accounts = list.accounts else { throw APIError.badURL }
                if !accounts.contains(where: { $0.slot == shop.slot && $0.thread == shop.thread }) {
                    disconnected = true
                    warning = nil
                    return
                }
            }
            let result = try await client.zaloConnection(request)
            try Task.checkCancellation()
            _ = try session.reviewClient(revision)
            if case .desk = request, asked || change != nil { return }
            if case .change(_, _, .answers, _) = request, result.phase == "invalid_answers" {
                answerDraft.rejected = true
                return
            }
            if case .change(_, _, .control(.disconnect), _) = request, result.phase == "disconnected",
               result.slot == shop.slot, result.thread == shop.thread {
                warning = nil
                disconnected = true
                return
            }
            if result.phase == "unchanged", desk != nil, beforePrinting == nil { warning = nil; return }
            guard let next = result.desk, next.slot == shop.slot, next.thread == shop.thread else { throw APIError.badURL }
            checkingDisconnect = false
            asked = false
            change = nil
            drafts = next.retainedReplies(from: desk, drafts: drafts)
            if !next.canRetainAnswerDraft(from: desk) { answerDraft = .init() }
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
