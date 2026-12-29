import CompanionCore
import SwiftUI

struct ZaloConnectionSheet: View {
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scene
    let revision: UUID
    @State private var owner: ZaloConnection?
    @State private var result: ZaloConnection?
    @State private var token = ""
    @State private var busy = false
    @State private var problem: String?
    @State private var task: Task<Void, Never>?
    @State private var needsStatus = false
    @State private var oa = false
    @State private var adding = false
    @State private var selectedThread: String?
    @State private var usePlan = false
    @State private var dailyLimit = ""
    @State private var showGuide = false
    @FocusState private var focused: Bool

    private var vi: Bool { AppLanguage.currentLocale.language.languageCode?.identifier == "vi" }
    private func tr(_ viText: String, _ en: String) -> String { vi ? viText : en }

    var body: some View {
        Group {
            Form {
                if !session.isMobileAccount {
                    Text(verbatim: tr("Hãy dùng tài khoản StartupBot trên điện thoại để kết nối Zalo.",
                                      "Use your StartupBot account on this phone to connect Zalo."))
                } else if let result {
                    if result.phase == "candidate", let owner {
                        confirmation(owner, result)
                    } else {
                        Section {
                            Label(result.name ?? "Zalo", systemImage: result.phase == "active" ? "checkmark.circle" : "exclamationmark.triangle")
                                .font(CompanionType.content.weight(.medium))
                            if result.phase == "managed" {
                                Text(verbatim: tr("Bot đang nhận tin ở một kết nối khác. Hãy ngắt kết nối cũ trước. StartupBot chưa thay đổi gì.",
                                                  "This bot is connected elsewhere. Disconnect it there first. StartupBot left it unchanged."))
                            } else {
                                Text(verbatim: result.phase == "active"
                                 ? tr("Đã kết nối. Ken sẽ nhận tin khi khách đồng ý. Thêm bảng giá để Ken tự nhận đơn.",
                                      "Connected. Ken can respond after customers agree. Add prices to automate orders.")
                                 : tr("Chưa xác nhận được đường nhận tin. Kiểm tra trạng thái trước khi thử lại.",
                                      "Message delivery is unconfirmed. Check the status before trying again."))
                            }
                        }
                        Button(tr("Bảng điều hành", "Dashboard")) { run(.list) }
                    }
                } else if !needsStatus {
                    if let owner, let shops = owner.accounts, !shops.isEmpty {
                        Section(tr("Bảng điều hành", "Dashboard")) {
                            if shops.count > 1, let net = owner.totals?.net {
                                LabeledContent(tr("Thực thu tất cả Bot", "Net receipts across bots"), value: net.formatted(.number.locale(Locale(identifier: vi ? "vi_VN" : "en_US"))) + " ₫")
                            }
                            ForEach(shops, id: \.slot) { shop in
                                if shop.canOpenDesk {
                                    NavigationLink {
                                        ZaloDashboard(revision: revision, owner: owner, shop: shop)
                                    } label: {
                                        VStack(alignment: .leading, spacing: 5) {
                                            Text(verbatim: owner.shopLabel(shop)).font(CompanionType.content.weight(.medium))
                                                .fixedSize(horizontal: false, vertical: true)
                                            Text(verbatim: shopSummary(shop))
                                                .font(CompanionType.detail).foregroundStyle(.secondary)
                                        }
                                    }
                                    .accessibilityIdentifier("zalo-dashboard-" + shop.slot)
                                } else {
                                    LabeledContent(owner.shopLabel(shop), value: shop.phase == "active"
                                        ? tr("Đã kết nối", "Connected") : tr("Cần kiểm tra", "Check connection"))
                                }
                            }
                        }
                    }
                    if owner?.accounts?.isEmpty == false && !adding {
                        Button { adding = true } label: {
                            Label(tr("Kết nối thêm Zalo", "Connect another Zalo bot"), systemImage: "plus")
                        }.accessibilityIdentifier("zalo-add-another")
                    } else {
                        connectionMethods
                        .onChange(of: oa) { _, _ in
                            token = ""
                            focused = false
                            showGuide = false
                            problem = nil
                        }
                        if oa {
                            ZaloOaForm(revision: revision, binding: owner?.binding, vi: vi)
                        } else { entry }
                    }
                }
                if busy { ProgressView().frame(maxWidth: .infinity) }
                if let problem {
                    Section {
                        Text(verbatim: problem).accessibilityIdentifier("zalo-error")
                        if needsStatus {
                            Button(tr("Kiểm tra trạng thái", "Check status")) { run(.list) }
                        }
                    }
                }
            }
            .navigationDestination(item: $selectedThread) { thread in
                if let owner, let shop = owner.accounts?.first(where: { $0.thread == thread }) {
                    ZaloDashboard(revision: revision, owner: owner, shop: shop)
                }
            }
            .disabled(busy)
            .navigationBarBackButtonHidden(true)
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle(tr("Kết nối Zalo", "Connect Zalo"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    SheetCloseButton { dismiss() }.accessibilityIdentifier("zalo-close")
                }
            }
        }
        .privacySensitive()
        .overlay {
            if scene != .active { Color(uiColor: .systemBackground).ignoresSafeArea() }
        }
        .accessibilityHidden(scene != .active)
        .onAppear { if session.isMobileAccount && result == nil && !needsStatus { run(.initial) } }
        .onDisappear { task?.cancel(); token = "" }
        .onChange(of: session.clientRevision) { _, _ in dismiss() }
    }

    private func shopSummary(_ shop: ZaloConnection.Shop) -> String {
        if shop.phase == "disconnecting" { return tr("Chưa xác nhận ngắt kết nối", "Disconnection unconfirmed") }
        var parts = [shop.phase == "active" ? tr("Đã kết nối", "Connected") :
            shop.phase == "paused" ? tr("Đã tạm dừng", "Paused") : tr("Chỉ xem", "Read only")]
        if let open = shop.open, open > 0 { parts.append(String(open) + tr(" đơn đang xử lý", open == 1 ? " open order" : " open orders")) }
        if let messages = shop.messages, messages > 0 {
            parts.append(String(messages) + tr(" tin cần xem", messages == 1 ? " message to review" : " messages to review"))
        }
        return parts.joined(separator: " · ")
    }

    private var connectionMethods: some View {
        HStack(spacing: CompanionSpacing.tight) {
            methodButton(false, tr("Mã Bot (Token)", "Bot token"))
            methodButton(true, tr("API Zalo OA", "Zalo OA API"))
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(3)
        .background(Color(uiColor: .quaternarySystemFill), in: Capsule())
        .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 0, trailing: 0))
        .listRowBackground(Color.clear)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(tr("Cách kết nối", "Connection method"))
    }

    private func methodButton(_ isOA: Bool, _ title: String) -> some View {
        let selected = oa == isOA
        return Button { oa = isOA } label: {
            Text(verbatim: title)
                .font(.body)
                .foregroundStyle(selected ? Color.primary : Color.secondary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 4)
                .padding(.vertical, CompanionSpacing.tight)
                .frame(maxWidth: .infinity, minHeight: 44, maxHeight: .infinity)
                .background(selected ? Color(uiColor: .systemBackground) : Color.clear, in: Capsule())
                .overlay {
                    Capsule()
                        .strokeBorder(Color.primary.opacity(selected ? 0.15 : 0.07), lineWidth: 1)
                        .allowsHitTesting(false)
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private var entry: some View {
        Section {
            HStack {
                Image("shop-zalo").resizable().frame(width: 32, height: 32).accessibilityHidden(true)
                SecureField(tr("Mã Bot (Token)", "Bot token"), text: $token)
                    .font(.body)
                    .focused($focused).textInputAutocapitalization(.never).autocorrectionDisabled()
                    .privacySensitive().accessibilityIdentifier("zalo-token")
                    .onChange(of: token) { _, text in if !text.isEmpty { problem = nil } }
                    .onSubmit(verify)
            }
            Button(tr("Kết nối Zalo", "Connect Zalo"), action: verify)
                .disabled(token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty).accessibilityIdentifier("zalo-verify")
            DisclosureGroup(isExpanded: $showGuide) {
                Text(verbatim: tr("1. Trong Zalo, tìm và mở “Zalo Bot Manager”.",
                                  "1. In Zalo, search for “Zalo Bot Manager” and open the chat.")).font(CompanionType.detail)
                Text(verbatim: tr("2. Chưa có bot? Chọn “Tạo bot” trong menu. Đặt tên bắt đầu bằng “Bot”, ví dụ “Bot Bếp Mai”, rồi bấm “Tạo Bot”.",
                                  "2. Need a bot? Choose “Create bot” in the menu. Start the name with “Bot”, for example “Bot Mai Kitchen”, then select “Create Bot”.")).font(CompanionType.detail)
                Text(verbatim: tr("3. Tìm tin nhắn Zalo gửi khi tạo bot. Sao chép riêng mã “Bot Token”, gồm cả dấu “:” trong mã.",
                                  "3. Find the message Zalo sent when you created your bot. Copy just the “Bot Token” value, including the colon in the code.")).font(CompanionType.detail)
                Text(verbatim: tr("4. Dán vào ô “Mã Bot (Token)” và bấm “Kết nối Zalo”. Kiểm tra đúng tên bot rồi đồng ý.",
                                  "4. Paste it into “Bot token” and select “Connect Zalo”. Check the bot name before you agree.")).font(CompanionType.detail)
            } label: {
                Text(verbatim: tr("Hướng dẫn lấy mã Bot",
                                  "How to get your bot token"))
                    .font(CompanionType.detail).foregroundStyle(.secondary)
            }
            .accessibilityIdentifier("zalo-token-guide")
            .onChange(of: showGuide) { _, open in if open { focused = false } }
        } footer: {
            Text(verbatim: tr("Giữ kín mã, đừng chia sẻ với ai.",
                              "Keep your token private. Never share it with anyone."))
        }
    }

    private func confirmation(_ owner: ZaloConnection, _ bot: ZaloConnection) -> some View {
        let plan = bot.providerPlan == true && (bot.allowPlan != true || usePlan)
        let custom = bot.maxLimit != nil && !plan
        let cap = Int(dailyLimit)
        let valid = !custom || ((cap ?? 0) > 0 && (cap ?? 0) <= (bot.maxLimit ?? 0))
        return Section {
            Text(verbatim: bot.name ?? "Zalo").font(CompanionType.content.weight(.medium))
            if let account = owner.account, !account.isEmpty {
                Text(verbatim: "StartupBot · " + account).font(CompanionType.detail).foregroundStyle(.secondary)
            }
            Text(verbatim: tr("Ken nhận tin khi khách đồng ý và tự nhận đơn sau khi bạn lưu bảng giá.",
                              "Ken responds with customer consent and automates orders after you save prices."))
            if bot.allowPlan == true {
                Toggle(tr("Dùng gói Zalo, không giới hạn thêm", "Use my Zalo plan without an extra cap"), isOn: $usePlan)
            }
            if plan {
                Text(tr("StartupBot không giới hạn số tin gửi. Zalo có thể tính phí. StartupBot không tự mua thêm lượt.",
                        "StartupBot won’t cap sends. Zalo fees may apply. StartupBot won’t buy extra messages."))
            } else if let maximum = bot.maxLimit {
                TextField(tr("Số tin tối đa trong 24 giờ", "Maximum messages per 24 hours"), text: $dailyLimit)
                    .keyboardType(.numberPad).accessibilityIdentifier("zalo-daily-limit")
                Text(tr("Chọn từ 1 đến \(maximum) tin mỗi 24 giờ. Zalo có thể tính phí.",
                        "Choose 1 to \(maximum) messages per 24 hours. Zalo fees may apply."))
                    .foregroundStyle(valid ? Color.secondary : Color.red)
            } else {
                Text(tr("Giới hạn \(bot.limit ?? 0) tin trong 24 giờ. Zalo có thể tính phí.",
                        "Up to \(bot.limit ?? 0) messages per 24 hours. Zalo fees may apply."))
            }
            DisclosureGroup(tr("Chi tiết và điều khoản", "Details and terms")) {
                if let id = bot.accountId {
                    LabeledContent(tr("ID Bot trên Zalo", "Zalo bot ID"), value: id)
                        .font(CompanionType.detail)
                }
                Text(verbatim: tr("Điều khoản và quyền riêng tư", "Terms and privacy")).font(CompanionType.detail.weight(.medium))
                Text(verbatim: (bot.terms ?? []).joined(separator: "\n\n")).font(CompanionType.detail)
            }
            Button(tr("Đồng ý kết nối", "Agree and connect")) {
                if valid { run(.approve(owner, bot, custom ? cap : nil)) }
            }.disabled(!valid)
                .accessibilityIdentifier("zalo-approve")
            Button(tr("Đổi bot", "Choose another bot")) { result = nil }
        }
    }

    private func verify() {
        guard !busy else { return }
        let input = token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !input.isEmpty else { return }
        token = ""
        focused = false
        showGuide = false
        run(.verify(input))
    }

    private enum Action {
        case initial, list, verify(String), approve(ZaloConnection, ZaloConnection, Int?)

        var blocksInput: Bool {
            if case .initial = self { return false }
            return true
        }
    }

    private func run(_ action: Action) {
        guard !busy, revision == session.clientRevision else { return }
        task?.cancel()
        busy = action.blocksInput
        problem = nil
        task = Task { @MainActor in
            defer {
                if !Task.isCancelled { busy = false; task = nil }
            }
            do {
                try Task.checkCancellation()
                let client = try session.reviewClient(revision)
                let reply: ZaloConnection
                switch action {
                case .initial, .list:
                    reply = try await client.zaloConnection(.list)
                case .verify(let input):
                    if owner?.slot == nil || owner?.binding == nil {
                        let fresh = try await client.zaloConnection(.list)
                        try Task.checkCancellation()
                        _ = try session.reviewClient(revision)
                        owner = fresh
                    }
                    guard let owner, owner.slot != nil, owner.binding != nil else { throw APIError.badURL }
                    reply = try await client.zaloConnection(.verify(owner: owner, token: input, language: vi ? "vi" : "en"))
                case let .approve(user, bot, limit):
                    reply = try await client.zaloConnection(.approve(owner: user, candidate: bot, dailyLimit: limit))
                }
                try Task.checkCancellation()
                _ = try session.reviewClient(revision)
                switch action {
                case .initial, .list:
                    adding = !token.isEmpty || focused || oa || showGuide
                    owner = reply
                    result = nil
                    needsStatus = false
                case .verify, .approve:
                    adding = false
                    dailyLimit = String(reply.limit ?? 0)
                    usePlan = false
                    guard reply.phase == "active" else { result = reply; return }
                    needsStatus = true
                    result = nil
                    let refreshed = try await client.zaloConnection(.list)
                    try Task.checkCancellation()
                    _ = try session.reviewClient(revision)
                    guard refreshed.binding == owner?.binding, let thread = reply.thread,
                          refreshed.accounts?.contains(where: {
                              $0.slot == reply.slot && $0.thread == thread && $0.phase == "active"
                          }) == true else {
                        result = reply
                        needsStatus = false
                        return
                    }
                    owner = refreshed
                    needsStatus = false
                    selectedThread = thread
                }
            } catch {
                guard !Task.isCancelled, revision == session.clientRevision else { return }
                if needsStatus {
                    problem = tr("Chưa tải được cửa hàng. Kiểm tra trạng thái trước khi tiếp tục.", "Shop unavailable. Check status before continuing.")
                    return
                }
                switch action {
                case .initial:
                    return
                case .approve:
                    owner = nil
                    result = nil
                    needsStatus = true
                    problem = tr("Chưa xác nhận được kết nối. Hãy kiểm tra trạng thái trước khi thử lại.",
                                 "Connection unconfirmed. Check the status before trying again.")
                case .verify where owner?.slot != nil && owner?.binding != nil:
                    owner = nil
                    problem = tr("Không thể kết nối Zalo. Hãy kiểm tra mã Bot rồi thử lại.",
                                 "Couldn’t connect to Zalo. Check your bot token and try again.")
                case .list, .verify:
                    problem = tr("Không thể kết nối Zalo. Hãy kiểm tra kết nối mạng rồi thử lại.",
                                 "Couldn’t connect to Zalo. Check your internet connection and try again.")
                }
            }
        }
    }
}
