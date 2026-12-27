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
    @FocusState private var focused: Bool

    private var vi: Bool { AppLanguage.currentLocale.language.languageCode?.identifier == "vi" }
    private func tr(_ viText: String, _ en: String) -> String { vi ? viText : en }

    var body: some View {
        NavigationStack {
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
                        Button(tr("Xem các bot", "View bots")) { run(.list) }
                    }
                } else {
                    if let shops = owner?.accounts, !shops.isEmpty {
                        Section {
                            ForEach(shops, id: \.slot) { shop in
                                LabeledContent(shop.name ?? "Zalo", value: shop.phase == "active"
                                    ? tr("Đã kết nối", "Connected") : tr("Cần kiểm tra", "Check connection"))
                            }
                        }
                    }
                    entry
                }
                if busy { ProgressView().frame(maxWidth: .infinity) }
                if let problem {
                    Section {
                        Text(verbatim: problem).accessibilityIdentifier("zalo-error")
                        Button(tr("Tải lại", "Reload")) { run(.list) }
                    }
                }
            }
            .disabled(busy)
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle(tr("Kết nối Zalo", "Connect Zalo"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(tr("Đóng", "Close")) { dismiss() }.accessibilityIdentifier("zalo-close")
                }
            }
        }
        .privacySensitive()
        .opacity(scene == .active ? 1 : 0)
        .onAppear { if session.isMobileAccount { run(.list) } }
        .onDisappear { task?.cancel(); token = "" }
        .onChange(of: session.clientRevision) { _, _ in dismiss() }
    }

    private var entry: some View {
        Section {
            HStack {
                Image("shop-zalo").resizable().frame(width: 32, height: 32).accessibilityHidden(true)
                Text(verbatim: "Zalo Bot API").font(CompanionType.content.weight(.medium))
            }
            SecureField(tr("Mã bot", "Bot token"), text: $token)
                .focused($focused).textInputAutocapitalization(.never).autocorrectionDisabled()
                .privacySensitive().accessibilityIdentifier("zalo-token")
                .disabled(owner?.slot == nil)
                .onSubmit(verify)
            Button(tr("Kiểm tra bot", "Verify bot"), action: verify)
                .disabled(owner?.slot == nil || token.isEmpty).accessibilityIdentifier("zalo-verify")
        } footer: {
            Text(verbatim: tr("Dán mã do Zalo Bot Manager cấp. Chỉ kết nối bot bạn được phép quản lý. Đừng gửi mã vào tin nhắn.",
                              "Paste the token from Zalo Bot Manager. Only connect a bot you can manage. Never send tokens in chat."))
        }
    }

    private func confirmation(_ owner: ZaloConnection, _ bot: ZaloConnection) -> some View {
        Section {
            Text(verbatim: bot.name ?? "Zalo").font(CompanionType.content.weight(.medium))
            LabeledContent(tr("Mã định danh", "Bot ID"), value: bot.accountId ?? "")
            LabeledContent(tr("Tài khoản", "Account"), value: owner.account ?? "")
            Text(verbatim: tr("Ken nhận tin khi khách đồng ý và tự nhận đơn sau khi bạn lưu bảng giá.",
                              "Ken responds with customer consent and automates orders after you save prices."))
            Text(verbatim: bot.providerPlan == true
                 ? tr("Tin gửi đi dùng gói Zalo của bạn. Zalo có thể tính phí. StartupBot không tự mua thêm lượt.",
                      "Replies use your Zalo plan. Zalo may charge you. StartupBot will not buy additional messages.")
                 : tr("Giới hạn \(bot.limit ?? 0) tin trong 24 giờ. Tin gửi đi dùng hạn mức của bot.",
                      "Up to \(bot.limit ?? 0) messages per 24 hours, using your bot’s allowance."))
            DisclosureGroup(tr("Điều khoản và quyền riêng tư", "Terms and privacy")) {
                Text(verbatim: (bot.terms ?? []).joined(separator: "\n\n")).font(CompanionType.detail)
            }
            Button(tr("Đồng ý kết nối", "Agree and connect")) { run(.approve(owner: owner, candidate: bot)) }
                .accessibilityIdentifier("zalo-approve")
            Button(tr("Đổi bot", "Choose another bot")) { result = nil }
        }
    }

    private func verify() {
        guard !busy, let owner else { return }
        let input = token.trimmingCharacters(in: .whitespacesAndNewlines)
        token = ""
        focused = false
        run(.verify(owner: owner, token: input, language: vi ? "vi" : "en"))
    }

    private func run(_ action: ZaloConnection.Request) {
        guard !busy, revision == session.clientRevision else { return }
        busy = true
        problem = nil
        if case .list = action { owner = nil; token = "" }
        result = nil
        task = Task { @MainActor in
            defer { busy = false; task = nil }
            do {
                let client = try session.reviewClient(revision)
                let reply = try await client.zaloConnection(action)
                try Task.checkCancellation()
                _ = try session.reviewClient(revision)
                if case .list = action { owner = reply } else { result = reply }
            } catch {
                guard !Task.isCancelled, revision == session.clientRevision else { return }
                switch action {
                case .list:
                    problem = tr("Chưa tải được danh sách bot. Hãy kiểm tra kết nối và tải lại.",
                                 "Couldn’t load your bots. Check your connection and reload.")
                case .verify:
                    problem = tr("Chưa xác minh được bot. Kiểm tra mã trong Zalo Bot Manager rồi thử lại.",
                                 "Couldn’t verify this bot. Check the token in Zalo Bot Manager and try again.")
                case .approve:
                    owner = nil
                    problem = tr("Chưa xác nhận được kết quả. Tải lại danh sách bot trước khi thử lại.",
                                 "Connection unconfirmed. Reload your bots before trying again.")
                }
            }
        }
    }
}
