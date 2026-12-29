import CompanionCore
import SwiftUI

struct ZaloAttentionTarget: Equatable {
    let id: String
    let thread: String
    let binding: String
    let revision: UUID

    init(_ notice: ZaloConnection.Attention, binding: String, revision: UUID) {
        id = notice.id
        thread = notice.thread
        self.binding = binding
        self.revision = revision
    }

    func shop(in owner: ZaloConnection, currentRevision: UUID) -> ZaloConnection.Shop? {
        guard revision == currentRevision, owner.binding == binding,
              let matches = owner.accounts?.filter({ $0.thread == thread }), matches.count == 1 else { return nil }
        return matches.first
    }
}

struct ZaloAnswerReview: View {
    let vi: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(vi ? "Chưa rõ khách đã nhận câu trả lời tự động. Cửa hàng đang tạm dừng gửi tin. Đừng gửi lại." : "Auto-reply delivery is unconfirmed. Sending is paused for this shop. Don’t resend.", systemImage: "exclamationmark.bubble")
                .foregroundStyle(.red)
            Text(vi ? "1. Trên StartupBot bản web, mở Zalo và chọn cửa hàng này." : "1. In StartupBot on the web, open Zalo and select this shop.")
            Text(vi ? "2. Mở “Đối chiếu tin chưa rõ kết quả” nếu có. So sánh nội dung và giờ gửi với hội thoại Zalo." : "2. Open “Review uncertain receipts” if shown. Compare the reply and time with the Zalo chat.")
            Text(vi ? "3. Nếu khách đã nhận, chọn “Đã kiểm tra, bên nhận có tin”. Nếu muốn bỏ tin này, chọn “Dừng câu trả lời này”." : "3. If the reply arrived, choose “I verified the message arrived”. To discard it, choose “Stop this reply”.")
        }.fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("zalo-answer-review")
    }
}

struct ZaloAttentionBanner: View {
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var scene
    let revision: UUID
    @State private var notice: ZaloConnection.Attention?
    @State private var binding: String?
    @State private var selection: Destination?
    @State private var requested: ZaloAttentionTarget?
    @State private var failed: ZaloAttentionTarget?

    private struct Destination: Identifiable {
        let id: String
        let owner: ZaloConnection
        let shop: ZaloConnection.Shop
    }

    private var vi: Bool { AppLanguage.currentLocale.language.languageCode?.identifier == "vi" }
    private func summary(_ item: ZaloConnection.Attention) -> String {
        switch item.topic ?? item.kind {
        case "answerReview": return vi ? "Đã dừng gửi tin. Cần đối chiếu câu trả lời tự động." : "Sending paused. Check an unconfirmed auto-reply."
        case "sendLimit": return vi ? "Hết lượt gửi. Kiểm tra đơn đang chờ báo khách." : "Sending limit reached. Check the order awaiting a reply."
        case "parking": return vi ? "Khách hỏi chỗ đậu xe. Bạn xác nhận nhé." : "Please confirm where the customer can park."
        case "price": return vi ? "Khách cần báo giá. Bạn xác nhận giá giúp Ken." : "Please confirm a price for the customer."
        case "booking": return vi ? "Khách muốn đặt lịch. Bạn kiểm tra giờ trống." : "Check availability for a booking request."
        case "support": return vi ? "Khách cần hỗ trợ. Bạn xem và trả lời." : "Please review a support request."
        case "refund": return vi ? "Bạn kiểm tra khoản cần hoàn." : "Review a pending refund."
        case "payment": return vi ? "Bạn kiểm tra giao dịch của khách." : "Check the customer's payment."
        case "order": return vi ? "Đơn hàng cần bạn kiểm tra." : "Review a customer order."
        default: return vi ? "Khách đang chờ bạn trả lời." : "A customer needs your help."
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            if let notice, let binding {
                let target = ZaloAttentionTarget(notice, binding: binding, revision: revision)
                Button { if requested == nil { requested = target } } label: {
                    HStack(spacing: 12) {
                        Image(systemName: "bell.badge.fill").foregroundStyle(.red).accessibilityHidden(true)
                        Text(verbatim: "Ken · Zalo · \(notice.count)\n" + summary(notice))
                            .font(CompanionType.content).multilineTextAlignment(.leading)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Image(systemName: "chevron.right").foregroundStyle(.secondary).accessibilityHidden(true)
                    }.padding(.horizontal).padding(.vertical, 8).frame(minHeight: 48)
                }.buttonStyle(.plain).disabled(requested != nil).accessibilityIdentifier("zalo-attention")
                Divider()
                if failed == target { Text(vi ? "Chưa mở được. Chạm để thử lại." : "Couldn’t open. Tap to retry.").font(CompanionType.detail) }
            }
        }
        .sheet(item: $selection) { target in
            NavigationStack {
                ZaloDashboard(revision: revision, owner: target.owner, shop: target.shop, focus: target.id)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button(vi ? "Đóng" : "Close") { selection = nil }
                        }
                    }
            }
        }
        .task(id: scene == .active && selection == nil) {
            guard scene == .active, selection == nil else { return }
            while !Task.isCancelled, revision == session.clientRevision {
                var delay = 20
                do {
                    let result = try await session.reviewClient(revision).zaloConnection(.attention(binding: binding))
                    try Task.checkCancellation()
                    guard revision == session.clientRevision, result.phase == "attention",
                          let key = result.binding, binding == nil || key == binding else { return }
                    binding = key
                    if notice?.id != result.attention?.id || notice?.thread != result.attention?.thread { failed = nil }
                    notice = result.attention
                    if result.connected != true { delay = 300 }
                } catch {
                    if Task.isCancelled { return }
                    binding = nil
                    notice = nil
                    delay = 60
                }
                do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            }
        }
        .task(id: requested) {
            guard let request = requested else { return }
            defer { if requested == request { requested = nil } }
            do {
                let owner = try await session.reviewClient(request.revision).zaloConnection(.list)
                try Task.checkCancellation()
                guard let shop = request.shop(in: owner, currentRevision: session.clientRevision) else { throw APIError.badURL }
                selection = Destination(id: request.id, owner: owner, shop: shop)
                failed = nil
            } catch { if !Task.isCancelled { failed = request } }
        }
    }
}
