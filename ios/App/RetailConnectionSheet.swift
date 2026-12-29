import CompanionCore
import SwiftUI

extension RetailConnection.Source {
    func counterLabel(in sources: [RetailConnection.Source]) -> String {
        zaloShopLabel(name: name, thread: thread, choices: sources.map { ($0.name, $0.thread) })
    }
}

@MainActor
func retailTransferReceipt(send: () async throws -> RetailConnection,
                           recover: () async -> Void) async throws -> (remote: String, changed: Bool) {
    do {
        let response = try await send()
        guard response.result == "submitted" || response.result == "changed",
              let id = response.remote, id.range(of: #"^[1-9][0-9]{0,18}\z"#, options: .regularExpression) != nil
        else { throw APIError.badURL }
        return (id, response.result == "changed")
    } catch RetailRequest.TransferError.previewRequired {
        throw RetailRequest.TransferError.previewRequired
    } catch {
        if !Task.isCancelled { await recover() }
        throw error
    }
}

struct RetailConnectionSheet: View {
    let kind: String
    let title: String
    let revision: UUID
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scene
    @State private var identity: RetailConnection?
    @State private var inventory: RetailConnection?
    @State private var catalog: RetailConnection?
    @State private var counter: RetailConnection?
    @State private var proof: RetailConnection?
    @State private var owner: ZaloConnection?
    @State private var provider = ""
    @State private var thread = ""
    @State private var order = ""
    @State private var branch = 0
    @State private var store = ""
    @State private var key = ""
    @State private var secret = ""
    @State private var busy = false
    @State private var uncertain = false
    @State private var removing = false
    @State private var reviewingTransfers = false
    @State private var generation = 0
    @State private var notice: String?
    @State private var problem: String?
    @State private var operation: Task<Void, Never>?
    @State private var setup: Setup?
    @State private var air = AirPrintSession()
    private enum Field: Hashable { case store, identifier, secret }
    @FocusState private var focused: Field?
    @State private var editing: Field = .identifier
    @State private var hiddenAt: ContinuousClock.Instant?
    @State private var clearCredentials: Task<Void, Never>?

    private struct Setup: Identifiable, Hashable { let id: String }
    private var vi: Bool { AppLanguage.currentLocale.language.languageCode?.identifier == "vi" }
    private func tr(_ a: String, _ b: String) -> String { vi ? a : b }
    private var pos: Bool { kind == "pos" }
    private var links: [RetailConnection.Link] { inventory?.links ?? [] }
    private var link: RetailConnection.Link? { links.first { $0.provider == provider } }
    private var sources: [RetailConnection.Source] { (inventory?.sources ?? []).filter { $0.inboxOnly != true } }
    private var source: RetailConnection.Source? { sources.first { $0.thread == thread } }
    private func sourceLabel(_ item: RetailConnection.Source) -> String {
        item.counterLabel(in: inventory?.sources ?? [])
    }
    private func brand(_ id: String) -> String { id == "kiotviet" ? "KiotViet Retail" : "Sapo Web" }
    private func money(_ n: Int) -> String { n.formatted(.number.locale(Locale(identifier: vi ? "vi_VN" : "en_US"))) + " ₫" }

    var body: some View {
        Group {
            Form {
                if busy && inventory == nil && kind != "printer" {
                    ProgressView(tr("Đang tải kết nối…", "Loading connections…"))
                }
                if kind == "printer" { airPicker }
                if !session.isMobileAccount {
                    Text(tr("Đăng nhập tài khoản StartupBot trên điện thoại để đồng bộ.", "Sign in to StartupBot on this phone to sync."))
                } else if kind == "printer" {
                    station
                } else if inventory != nil {
                    if pos {
                        chooseSource
                        if let counter, counter.thread == thread { transferHistory(counter) }
                        destinations
                    }
                    if let link {
                        connected(link)
                        if let catalog {
                            if !pos {
                                items(catalog)
                                chooseSource
                            }
                            if let counter, counter.thread == thread {
                                if pos { sales(counter, catalog) }
                                else { prices }
                            }
                        }
                    } else if !pos { connection }
                }
                if let notice { Text(verbatim: notice).accessibilityIdentifier("retail-notice") }
                if let problem { Text(verbatim: problem).foregroundStyle(.red).accessibilityIdentifier("retail-error") }
            }
            .disabled(busy)
            .navigationBarBackButtonHidden(true)
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle(Text(verbatim: ["kiotviet", "sapo"].contains(kind) ? brand(kind) : title)).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(tr("Đóng", "Close")) { dismiss() }.accessibilityIdentifier("retail-close")
                }
                ToolbarItem(placement: .primaryAction) {
                    if busy { ProgressView() }
                    else if session.isMobileAccount {
                        Button { start { try await refresh() } } label: {
                            Label(tr("Làm mới", "Refresh"), systemImage: "arrow.clockwise")
                        }.accessibilityIdentifier("retail-refresh")
                    }
                }
            }
        }
        .privacySensitive()
        .overlay {
            if scene != .active { Color(uiColor: .systemBackground).ignoresSafeArea() }
        }
        .accessibilityHidden(scene != .active)
        .interactiveDismissDisabled(busy)
        .onAppear { if session.isMobileAccount { start { try await refresh() } } }
        .onDisappear { operation?.cancel(); clearCredentials?.cancel(); key = ""; secret = ""; air.dismiss() }
        .onChange(of: session.clientRevision) { _, _ in dismiss() }
        .onChange(of: scene) { _, phase in
            if phase == .active {
                clearCredentials?.cancel()
                if let hiddenAt, hiddenAt.duration(to: .now) >= .seconds(60) { key = ""; secret = "" }
                hiddenAt = nil
            }
            if phase == .background {
                hiddenAt = .now
                proof = nil; generation += 1
                clearCredentials?.cancel()
                clearCredentials = Task { @MainActor in
                    do { try await Task.sleep(for: .seconds(60)) } catch { return }
                    key = ""; secret = ""
                }
            }
        }
        .sheet(isPresented: $reviewingTransfers, onDismiss: {
            if session.clientRevision == revision && session.isMobileAccount { start { try await refresh() } }
        }) {
            if session.clientRevision == revision, let url = ConnectorDirectory.retailURL(for: kind == "printer" ? "printer" : "pos") {
                CloudDesktopBrowser(url: url).ignoresSafeArea()
            }
        }
        .navigationDestination(item: $setup) { item in
            if item.id == "zalo" { ZaloConnectionSheet(revision: revision) }
            else { RetailConnectionSheet(kind: item.id, title: brand(item.id), revision: revision) }
        }
    }

    private var airPicker: some View {
        Section {
            Button {
                air.choose { if !$0 { problem = tr("Không mở được AirPrint.", "Could not open AirPrint.") } }
            } label: {
                Label(air.name ?? tr("Chọn máy in AirPrint", "Choose an AirPrint printer"), systemImage: "printer")
            }.accessibilityIdentifier("retail-airprint")
            Button { reviewingTransfers = true } label: {
                Label(tr("Quản lý máy in tại quầy", "Manage counter printer"), systemImage: "printer.fill")
            }.accessibilityIdentifier("retail-counter-printer")
        } footer: {
            Text(tr("Dùng chung Wi-Fi với máy in AirPrint. Mở đơn đã chốt bên dưới để in ngay trên điện thoại.",
                    "Use the same Wi-Fi as your AirPrint printer. Open a confirmed order below to print from your phone."))
        }
    }

    @ViewBuilder private var station: some View {
        Section {
            if let owner {
                ForEach(owner.accounts?.filter { $0.phase == "active" } ?? [], id: \.slot) { shop in
                    NavigationLink {
                        ZaloDashboard(revision: revision, owner: owner, shop: shop, air: air)
                    } label: {
                        Label(owner.shopLabel(shop), systemImage: "doc.text")
                    }
                }
                Button { setup = Setup(id: "zalo") } label: {
                    Label(tr("Kết nối Zalo", "Connect Zalo"), systemImage: "plus")
                }
            }
        } header: { Text(tr("Đơn Zalo", "Zalo orders")) }
        footer: {
            Text(tr("Để tự in cả khi khóa điện thoại, ghép máy in một lần trên máy tại quầy. Sau đó mở Zalo → In phiếu trên điện thoại và bật tự in.",
                    "For automatic printing while your phone is locked, pair the printer once at the counter. Then enable auto-print under Zalo → Print slips on your phone."))
        }
    }

    private var storeName: String { store.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
    private var validStore: Bool { storeName.range(of: #"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$"#, options: .regularExpression) != nil }

    // Keep one secure editor mounted. iOS may mirror two password fields or
    // offer to save the first value when switching between separate editors.
    private var credentials: some View {
        let client = provider == "kiotviet" ? "Client ID" : tr("Khóa API", "API key")
        let password = provider == "kiotviet" ? tr("Mã bí mật", "Client secret") : tr("Mật khẩu API", "API password")
        let first = editing == .identifier
        let title = first ? client : password
        return VStack(alignment: .leading, spacing: 6) {
            HStack {
                fieldButton(.identifier, client, !key.isEmpty)
                fieldButton(.secret, password, !secret.isEmpty)
            }
            SecureField(title, text: first ? $key : $secret)
                .focused($focused, equals: .identifier)
                .submitLabel(first ? .next : .done)
                .onSubmit {
                    if first { editing = .secret; focused = .identifier } else { focused = nil }
                }
                .frame(minHeight: 44)
                .privacySensitive()
                .accessibilityIdentifier(first ? "retail-key" : "retail-secret")
        }
    }

    private func fieldButton(_ field: Field, _ title: String, _ filled: Bool) -> some View {
        Button { editing = field; focused = .identifier } label: {
            HStack(spacing: 4) {
                if filled { Image(systemName: "checkmark.circle").accessibilityHidden(true) }
                Text(verbatim: title).multilineTextAlignment(.center)
            }
            .font(.body).foregroundStyle(editing == field ? Color.primary : Color.secondary)
            .frame(maxWidth: .infinity, minHeight: 44)
            .background(editing == field ? Color.primary.opacity(0.07) : Color.clear, in: RoundedRectangle(cornerRadius: 10))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(editing == field ? .isSelected : [])
        .accessibilityValue(Text(verbatim: filled ? tr("Đã nhập", "Entered") : ""))
        .accessibilityIdentifier(field == .identifier ? "retail-key-edit" : "retail-secret-edit")
    }

    private var connection: some View {
        Section {
            TextField(provider == "kiotviet" ? tr("Tên gian hàng", "Store name") : tr("Tên trước .mysapo.net", "Name before .mysapo.net"), text: $store)
                .focused($focused, equals: .store)
                .submitLabel(.next).onSubmit { focused = .identifier }
                .accessibilityIdentifier("retail-store")
            if !store.isEmpty && !validStore {
                Text(tr("Chỉ nhập tên gian hàng, không dán đường dẫn.", "Enter the store name only, without a URL.")).foregroundStyle(.secondary)
            }
            credentials
            Button(tr("Đồng ý kết nối", "Agree and connect")) {
                var command = request("connect")
                command.store = storeName
                command.key = key.trimmingCharacters(in: .whitespacesAndNewlines)
                command.secret = secret.trimmingCharacters(in: .whitespacesAndNewlines)
                command.consent = true
                focused = nil; editing = .identifier
                key = ""; secret = ""
                submit(command)
            }
            .disabled(!validStore || key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
                      secret.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || key.count > 256 || secret.count > 512 || uncertain)
            .accessibilityIdentifier("retail-connect")
        } footer: {
            let access = provider == "kiotviet"
                ? tr("Dùng khóa có quyền đọc danh mục và chi nhánh.", "Use credentials with catalog and branch read access.")
                : tr("Dùng khóa có quyền đọc danh mục.", "Use credentials with catalog read access.")
            Text(verbatim: access + tr(" Chỉ cấp quyền tạo đơn nếu dùng POS. Khi đồng ý, khóa được lưu mã hóa để dùng trên các thiết bị của bạn.",
                                      " Grant order creation only for POS. By agreeing, you save encrypted credentials for your devices."))
        }
        .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.asciiCapable)
    }

    @ViewBuilder private var destinations: some View {
        Section {
            if !links.isEmpty {
                Picker(tr("Nơi nhận đơn", "Destination"), selection: $provider) {
                    ForEach(links) { item in Text(verbatim: brand(item.provider) + " · " + item.store).tag(item.provider) }
                }
                .disabled(uncertain)
                .onChange(of: provider) { _, _ in resetSelection(keepSource: true) }
            }
            ForEach(["kiotviet", "sapo"].filter { id in !links.contains { $0.provider == id } }, id: \.self) { id in
                Button { setup = Setup(id: id) } label: { Label(brand(id), systemImage: "plus") }
                    .accessibilityIdentifier("retail-add-" + id)
            }
        } footer: {
            Text(tr("Kết nối phần mềm bán hàng để chuyển đơn Zalo. Máy in được ghép riêng.", "Connect your sales software to transfer Zalo orders. Pair printers separately."))
        }
    }

    private func connected(_ item: RetailConnection.Link) -> some View {
        Section {
            Label(item.store, systemImage: "checkmark.circle").accessibilityIdentifier("retail-linked")
            if catalog == nil {
                let chooseOrder = item.provider == "kiotviet" ? tr("Chọn chi nhánh và đơn", "Choose branch and order") : tr("Chọn đơn hàng", "Choose order")
                Button(pos ? chooseOrder : tr("Xem bảng giá", "View prices")) {
                    start {
                        let snapshot = try await send(request("catalog"))
                        guard snapshot.store == item.store, snapshot.provider == item.provider, snapshot.products != nil else { throw APIError.badURL }
                        catalog = snapshot
                        if let source { try await details(source) }
                    }
                }.accessibilityIdentifier("retail-catalog")
            }
            if !pos {
                Button(tr("Ngắt kết nối", "Disconnect"), role: .destructive) { removing = true }
                    .disabled(uncertain)
                    .confirmationDialog(item.store, isPresented: $removing, titleVisibility: .visible) {
                        Button(tr("Ngắt kết nối và xóa khóa", "Disconnect and delete credentials"), role: .destructive) {
                            var command = request("disconnect")
                            command.consent = true
                            submit(command)
                        }
                        Button(tr("Hủy", "Cancel"), role: .cancel) {}
                    }
            }
        }
    }

    private func items(_ data: RetailConnection) -> some View {
        DisclosureGroup(tr("Bảng giá", "Price list") + " · " + String(data.products?.count ?? 0)) {
            ForEach(Array((data.products ?? []).prefix(50).enumerated()), id: \.offset) { _, product in
                LabeledContent(product.name + " · " + product.unit, value: money(product.price))
            }
            if (data.products?.count ?? 0) > 50 { Text(tr("Hiện 50 mặt hàng đầu.", "Showing the first 50 items.")) }
        }
    }

    @ViewBuilder private var chooseSource: some View {
        if sources.isEmpty {
            let hasInbox = inventory?.sources?.contains(where: { $0.inboxOnly == true }) == true
            Button { setup = Setup(id: "zalo") } label: {
                if hasInbox {
                    Label(tr("Mở Zalo để thiết lập nhận đơn", "Set up orders in Zalo"), systemImage: "list.clipboard")
                } else {
                    Label(tr("Kết nối Zalo", "Connect Zalo"), systemImage: "plus")
                }
            }
            if hasInbox {
                Text(tr("Chọn tài khoản đã kết nối, thêm bảng giá và bật nhận đơn.",
                        "Choose a connected account, add a price list and enable ordering."))
                    .foregroundStyle(.secondary)
            }
        } else {
            Picker(pos ? tr("Nguồn đơn", "Order source") : tr("Cập nhật giá cho Zalo", "Update Zalo prices for"), selection: $thread) {
                Text(tr("Chọn Zalo", "Select Zalo")).tag("")
                ForEach(sources, id: \.thread) { shop in Text(verbatim: sourceLabel(shop)).tag(shop.thread) }
            }
            .disabled(uncertain)
            .onChange(of: thread) { _, current in
                if counter?.thread == current { return }
                counter = nil; order = ""; proof = nil
                if let source, pos || catalog != nil { start { try await details(source) } }
            }
        }
    }

    private var prices: some View {
        Section {
            Button(tr("So sánh giá", "Compare prices")) {
                preview("prices")
            }.accessibilityIdentifier("retail-compare")
            if let changes = proof?.changes {
                if changes.isEmpty { Text(tr("Không có giá mới khớp tên và đơn vị.", "No price changes with matching names and units.")) }
                ForEach(changes.indices, id: \.self) { i in
                    LabeledContent(changes[i].name, value: money(changes[i].price) + " → " + money(changes[i].value))
                }
                if !changes.isEmpty, let token = proof?.token, let link, let source {
                    Text(verbatim: brand(provider) + " · " + link.store + " → Zalo · " + sourceLabel(source))
                        .fixedSize(horizontal: false, vertical: true)
                    Button(tr("Cập nhật giá Zalo", "Update Zalo prices") + " (" + String(changes.count) + ")") { confirm("applyPrices", token) }
                        .accessibilityIdentifier("retail-apply-prices")
                        .disabled(uncertain)
                }
            }
        }
    }

    @ViewBuilder private func sales(_ data: RetailConnection, _ snapshot: RetailConnection) -> some View {
        let eligible = (data.orders ?? []).filter(\.eligible)
        Section {
            if provider == "kiotviet" {
                Picker(tr("Chi nhánh", "Branch"), selection: $branch) {
                    Text(tr("Chọn chi nhánh", "Choose a branch")).tag(0)
                    ForEach(snapshot.branches ?? []) { item in Text(verbatim: item.name + " #" + String(item.id)).tag(item.id) }
                }.onChange(of: branch) { _, _ in proof = nil }
            }
            if (data.orders ?? []).contains(where: { $0.unsupportedQuantity == true && $0.phase == "kitchen" }) {
                Text(tr("POS chỉ nhận số lượng nguyên từ 1 đến 5.000. Đơn lẻ vẫn được quản lý trong Zalo.",
                        "POS accepts whole quantities from 1 to 5,000. Manage fractional orders in Zalo."))
            }
            if eligible.isEmpty {
                Text(tr("Chỉ chuyển đơn tự lấy mới chốt, chưa thu tiền và không có ghi chú.", "Only newly confirmed, unpaid pickup orders without notes can be transferred."))
            } else {
                Picker(tr("Đơn hàng", "Order"), selection: $order) {
                    Text(tr("Chọn đơn", "Select order")).tag("")
                    ForEach(eligible) { item in Text(verbatim: item.id + " · " + money(item.total)).tag(item.id) }
                }.accessibilityIdentifier("retail-order").onChange(of: order) { _, _ in proof = nil }
                Button(tr("Xem trước", "Preview")) {
                    preview("preview")
                }.disabled(order.isEmpty || (provider == "kiotviet" && branch == 0) || uncertain)
            }
            if let token = proof?.token, let total = proof?.total, let lines = proof?.lines, !lines.isEmpty {
                if let source { LabeledContent(tr("Nguồn đơn", "Order source"), value: sourceLabel(source) + " · " + order) }
                let branchLabel = provider == "kiotviet" ? proof?.branch.map { $0 + " #" + String(branch) } : nil
                LabeledContent(tr("Nơi nhận đơn", "Destination"), value: [brand(provider), link?.store, branchLabel].compactMap { $0 }.joined(separator: " · "))
                    .fixedSize(horizontal: false, vertical: true)
                ForEach(lines.indices, id: \.self) { i in
                    let line = lines[i]
                    VStack(alignment: .leading, spacing: 4) {
                        Text(verbatim: line.productName)
                        Text(verbatim: tr("Mã hàng · ", "SKU · ") + line.productCode).font(.body.monospaced())
                        Text(verbatim: String(line.quantity) + " × " + money(line.price))
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityElement(children: .combine)
                }
                LabeledContent(tr("Tổng", "Total"), value: money(total))
                Text(tr("Có thể thay đổi tồn kho bên nhận. Chuyển đơn không xác nhận đã in.", "This may change stock at the destination. A transfer does not confirm printing."))
                Button(tr("Đồng ý chuyển đơn", "Confirm transfer")) { confirm("transfer", token) }
                    .disabled(uncertain).accessibilityIdentifier("retail-transfer")
            }
        }
    }

    @ViewBuilder private func transferHistory(_ data: RetailConnection) -> some View {
        let transfers = (data.orders ?? []).filter { $0.transfer != nil }
        let pending = transfers.filter { ["unknown", "claimed", "changed"].contains($0.transfer?.state ?? "") }
        let history = transfers.filter { !["unknown", "claimed", "changed"].contains($0.transfer?.state ?? "") }
        if !pending.isEmpty {
            Section {
                if let source {
                    Text(verbatim: sourceLabel(source)).fixedSize(horizontal: false, vertical: true)
                }
                ForEach(pending) { transferRow($0) }
                Text(tr("Kiểm tra tại nơi nhận trước khi xác nhận. Không gửi lại đơn. Nếu đơn đang chuyển, chờ 2 phút.",
                        "Check the destination before confirming. Do not resend the order. If a transfer is in progress, wait two minutes."))
                Button {
                    proof = nil
                    reviewingTransfers = true
                } label: {
                    Label(tr("Đối chiếu trên web", "Reconcile on the web"), systemImage: "safari")
                }.accessibilityIdentifier("retail-review-transfers")
            } header: {
                Text(tr("Đơn cần đối chiếu", "Orders to reconcile"))
            } footer: {
                Text(tr("Dùng cùng tài khoản StartupBot. Chọn đúng nguồn Zalo, kiểm tra mã đơn và nơi nhận rồi chọn “Tôi đã kiểm tra”.",
                        "Use the same StartupBot account. Select the matching Zalo source, check the order ID and destination, then select “I checked”."))
            }
        }
        if !history.isEmpty {
            DisclosureGroup(tr("Lịch sử chuyển đơn", "Transfer history")) {
                ForEach(history) { transferRow($0) }
            }
        }
    }

    @ViewBuilder private func transferRow(_ sale: RetailConnection.Order) -> some View {
        if let transfer = sale.transfer {
            let branchID = transfer.destination?.branch.map { "#" + String($0) }
            let destination = [brand(transfer.provider), transfer.destination?.store, transfer.destination?.name, branchID]
                .compactMap { $0 }.joined(separator: " · ")
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: sale.transferReference + " · " + money(sale.total))
                    .textSelection(.enabled)
                Text(verbatim: destination)
                Text(verbatim: [transferStatus(transfer), transfer.remote].compactMap { $0 }.joined(separator: " · "))
                    .foregroundStyle(.secondary)
            }
            .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func transferStatus(_ value: RetailConnection.Order.Transfer) -> String {
        switch value.state {
        case "submitted": tr("Đã chuyển", "Submitted")
        case "checked": tr("Đã đối chiếu", "Reconciled")
        case "changed": tr("Đơn đã thay đổi, cần đối chiếu", "Order changed, reconcile")
        case "skipped": tr("Chưa chuyển", "Not submitted")
        default: tr("Kiểm tra bên nhận", "Check destination")
        }
    }

    private func request(_ action: String) -> RetailRequest {
        var r = RetailRequest(action, binding: identity?.binding)
        if action != "list" && action != "details" {
            r.provider = provider
            if action != "connect" { r.link = link?.id }
        }
        if ["details", "prices", "applyPrices", "preview", "transfer"].contains(action) {
            r.slot = source?.slot; r.thread = thread
            if action != "details" { r.revision = counter?.revision; r.authority = counter?.authority }
        }
        if action == "preview" || action == "transfer" {
            r.order = order
            if provider == "kiotviet" { r.branch = branch }
        }
        return r
    }

    private func preview(_ action: String) {
        let version = generation
        proof = nil
        start {
            let result = try await send(request(action))
            guard version == generation && scene == .active else { return }
            if action == "preview", provider == "kiotviet",
               result.branch == nil || result.branch != catalog?.branches?.first(where: { $0.id == branch })?.name {
                resetSelection(keepSource: true)
                problem = tr("Chi nhánh đã thay đổi. Tải lại danh mục và chọn lại chi nhánh.",
                             "Branch changed. Reload the catalog and choose a branch again.")
                return
            }
            proof = result
        }
    }

    private func confirm(_ action: String, _ token: String) {
        var command = request(action)
        command.token = token
        command.consent = true
        submit(command)
    }

    private func resetSelection(keepSource: Bool = false) {
        catalog = nil; proof = nil; order = ""; branch = 0
        if !keepSource { counter = nil }
    }

    private func start(_ work: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }
        busy = true
        // A catalog read cannot settle an earlier write. Keep its receipt or warning until refresh succeeds.
        if !uncertain { problem = nil; notice = nil }
        operation = Task { @MainActor in
            defer { busy = false }
            do { try await work() }
            catch RetailRequest.TransferError.previewRequired {
                notice = order + tr(" · Lần chuyển này chưa gửi. Kiểm tra trạng thái đơn rồi xem trước lại.",
                                    " · This transfer was not sent. Check the order status and preview again.")
                do { try await refresh() }
                catch {
                    problem = tr("Chưa tải được dữ liệu mới. Bấm Làm mới trước khi xem lại đơn.",
                                 "Couldn’t load the latest data. Tap Refresh before reviewing the order.")
                }
            }
            catch is CancellationError where !uncertain {
                // A missing mobile client can also cancel the first read while the sheet is still visible.
                guard !Task.isCancelled, session.clientRevision == revision, session.isMobileAccount,
                      inventory == nil, kind != "printer" else { return }
                problem = tr("Chưa tải được kết nối. Bấm Làm mới để thử lại.",
                             "Couldn’t load connections. Tap Refresh to try again.")
            }
            catch {
                proof = nil
                // A later read failure cannot invalidate an acknowledged write.
                if uncertain, notice != nil, problem != nil { return }
                if uncertain && pos {
                    problem = tr("Chưa xác nhận được kết quả chuyển đơn. Đừng gửi lại. Làm mới và kiểm tra bên nhận.",
                                 "Transfer not confirmed. Do not resend. Refresh and check the destination.")
                    return
                }
                if uncertain && !pos && inventory != nil && link == nil {
                    problem = tr("Chưa xác nhận được kết nối. Làm mới trước, rồi kiểm tra tên gian hàng, khóa và quyền đọc danh mục.",
                                 "Connection not confirmed. Refresh first, then check the store name, credentials and catalog access.")
                    return
                }
                problem = uncertain
                    ? tr("Chưa xác nhận được kết quả. Làm mới và kiểm tra bên nhận trước khi thử lại.",
                         "Result not confirmed. Refresh and check the destination before retrying.")
                    : tr("Không tải được dữ liệu. Kiểm tra kết nối và quyền truy cập rồi làm mới.",
                         "Could not load data. Check your connection and permissions, then refresh.")
            }
        }
    }

    private func send(_ request: RetailRequest) async throws -> RetailConnection {
        let result = try await session.reviewClient(revision).retailConnection(request)
        _ = try session.reviewClient(revision)
        return result
    }

    private func refresh() async throws {
        resetSelection()
        if kind == "printer" {
            let snapshot = try await session.reviewClient(revision).zaloConnection(.list)
            _ = try session.reviewClient(revision)
            owner = snapshot
            return
        }
        let user = try await send(RetailRequest("identity"))
        guard let binding = user.binding, !binding.isEmpty, identity == nil || identity?.binding == binding else {
            inventory = nil
            throw APIError.badURL
        }
        identity = user
        let snapshot = try await send(request("list"))
        guard let loaded = snapshot.links, snapshot.sources != nil else { throw APIError.badURL }
        inventory = snapshot
        if !pos { provider = kind }
        else if link == nil { provider = loaded.first?.provider ?? "" }
        if source == nil { thread = sources.count == 1 ? sources[0].thread : "" }
        if pos, let source { try await details(source) }
        problem = nil
        uncertain = false
    }

    private func details(_ shop: RetailConnection.Source) async throws {
        let data = try await send(request("details"))
        guard source?.thread == shop.thread, source?.slot == shop.slot, data.thread == shop.thread, data.slot == shop.slot,
              data.revision != nil, data.authority != nil, data.orders != nil else {
            throw APIError.badURL
        }
        counter = data
    }

    private func submit(_ command: RetailRequest) {
        guard !uncertain, !busy else { return }
        proof = nil
        start {
            uncertain = true
            let message: String
            switch command.action {
            case "connect":
                let result = try await send(command)
                guard result.store == command.store, result.provider == command.provider, result.id != nil else { throw APIError.badURL }
                message = tr("Đã kết nối và kiểm tra danh mục.", "Connected and verified the catalog.")
            case "disconnect":
                let result = try await send(command)
                guard result.ok == true else { throw APIError.badURL }
                message = tr("Đã xóa khóa đã lưu.", "Saved credentials removed.")
            case "applyPrices":
                let result = try await send(command)
                guard result.ok == true else { throw APIError.badURL }
                message = tr("Đã cập nhật giá, giữ nguyên tồn kho.", "Updated prices. Stock unchanged.")
            case "transfer":
                let receipt = try await retailTransferReceipt(send: { try await send(command) }) {
                    guard let source, source.thread == command.thread, source.slot == command.slot else { return }
                    resetSelection()
                    try? await details(source)
                }
                if receipt.changed {
                    message = tr("Đơn Zalo đã thay đổi. Đối chiếu với đơn đã tạo bên nhận · ",
                                 "The Zalo order changed. Reconcile with the destination order · ") + receipt.remote
                } else {
                    message = tr("Đã chuyển đơn · ", "Order submitted · ") + receipt.remote
                }
            default: throw APIError.badURL
            }
            notice = message
            do { try await refresh() }
            catch {
                problem = tr("Đã lưu kết quả. Làm mới để tải dữ liệu mới nhất.",
                             "Result confirmed. Refresh to see the latest data.")
            }
        }
    }
}
