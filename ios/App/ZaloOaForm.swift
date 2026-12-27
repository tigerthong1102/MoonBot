import CompanionCore
import SwiftUI

struct ZaloOaForm: View {
    @EnvironmentObject private var session: Session
    let revision: UUID
    let binding: String?
    let vi: Bool
    @State private var profiles = [ZaloConnection.Profile]()
    @State private var adding = false
    @State private var id = ""
    @State private var token = ""
    @State private var message: String?
    @State private var remove: ZaloConnection.Profile?
    @State private var operation: Task<Void, Never>?
    @State private var busy = false
    private func tr(_ a: String, _ b: String) -> String { vi ? a : b }

    var body: some View {
        ForEach(profiles, id: \.oaId) { profile in
            Section {
                HStack {
                    Text(verbatim: profile.name + " · " + profile.oaId)
                    Spacer()
                    Button { start(.refresh(profile)) } label: {
                        Image(systemName: "arrow.clockwise").frame(width: 44, height: 44)
                    }.accessibilityLabel(tr("Làm mới", "Refresh"))
                    Button { remove = profile } label: {
                        Image(systemName: "trash").frame(width: 44, height: 44)
                    }.accessibilityLabel(tr("Ngắt kết nối", "Disconnect"))
                }.buttonStyle(.borderless).disabled(busy)
            }
        }
        Section {
            Text(verbatim: "Zalo Official Account").font(CompanionType.content.weight(.medium))
            if !profiles.isEmpty {
                Button {
                    adding.toggle()
                    id = ""
                    token = ""
                    message = nil
                } label: {
                    Label(adding ? tr("Hủy", "Cancel") : tr("Thêm OA hoặc đổi mã", "Add an OA or update a token"),
                          systemImage: adding ? "xmark" : "plus")
                }.disabled(busy).accessibilityIdentifier("zalo-oa-add")
            }
            if profiles.isEmpty || adding {
                Group {
                    TextField("OA ID", text: $id)
                        .keyboardType(.numberPad).accessibilityIdentifier("zalo-oa-id")
                        .onChange(of: id) { _, value in if !value.isEmpty { message = nil } }
                    SecureField(tr("Mã truy cập OA", "OA access token"), text: $token)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                        .privacySensitive().accessibilityIdentifier("zalo-oa-token")
                        .onChange(of: token) { _, value in if !value.isEmpty { message = nil } }
                }.disabled(busy)
            }
            Text(verbatim: tr("Chỉ đọc hồ sơ OA. Mã được lưu mã hóa. Chưa nhận hoặc gửi tin nhắn OA.", "Read-only OA profile. Your token is stored encrypted. OA messaging is unavailable.")).font(CompanionType.detail).foregroundStyle(.secondary)
            if profiles.isEmpty || adding {
                Button(tr("Kết nối API Zalo OA", "Connect Zalo OA API")) {
                    let oaId = id.trimmingCharacters(in: .whitespacesAndNewlines)
                    let input = token.trimmingCharacters(in: .whitespacesAndNewlines)
                    token = ""
                    start(.connect(id: oaId, token: input, version: profiles.first { $0.oaId == oaId }?.version))
                }.disabled(busy || id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty).accessibilityIdentifier("zalo-oa-connect")
            }
            if busy { ProgressView() }
            if let message { Text(verbatim: message).accessibilityIdentifier("zalo-oa-message") }
            DisclosureGroup {
                Text(verbatim: tr("1. Vào oa.zalo.me, chọn tài khoản doanh nghiệp bạn quản lý. Sao chép OA ID trong thông tin tài khoản.", "1. Open oa.zalo.me and select the business account you manage. Copy the OA ID from its profile.")).font(CompanionType.detail)
                Text(verbatim: tr("2. Vào developers.zalo.me, chọn ứng dụng đã được cấp quyền quản lý OA. Nếu chưa có, tạo ứng dụng và nhờ quản trị viên OA cấp quyền.", "2. Open developers.zalo.me and select the app authorized to manage your OA. If needed, create an app and ask the OA administrator to grant access.")).font(CompanionType.detail)
                Text(verbatim: tr("3. Trong công cụ API Explorer, chọn ứng dụng và OA, rồi cấp quyền. Sao chép mã truy cập OA (Access Token). Nếu doanh nghiệp đã tích hợp API, hãy lấy mã từ người quản lý ứng dụng.", "3. In API Explorer, select your app and OA and grant access. Copy the OA Access Token. For an existing integration, get the token from your app administrator.")).font(CompanionType.detail)
                Text(verbatim: tr("4. Nhập OA ID, dán mã truy cập và chọn “Kết nối API Zalo OA”. Khi mã hết hạn, dùng mã mới. Giữ kín mã, đừng chia sẻ với ai.", "4. Enter the OA ID, paste the access token and select “Connect Zalo OA API”. Replace expired tokens. Keep your token private.")).font(CompanionType.detail)
            } label: {
                Label(tr("Hướng dẫn lấy API Zalo OA", "How to get Zalo OA API access"), systemImage: "questionmark.circle")
                    .font(CompanionType.detail).foregroundStyle(.secondary)
            }.accessibilityIdentifier("zalo-oa-guide")
        }
        .task(id: binding) { if binding != nil && !busy { await load(.list, silent: true) } }
        .onDisappear { operation?.cancel(); token = "" }
        .confirmationDialog(tr("Xóa kết nối OA đã lưu trong StartupBot?", "Remove this saved OA connection from StartupBot?"), isPresented: Binding(
            get: { remove != nil }, set: { if !$0 { remove = nil } }
        ), titleVisibility: .visible, presenting: remove) { profile in
            Button(tr("Ngắt kết nối", "Disconnect"), role: .destructive) { start(.disconnect(profile)) }
        }
    }

    private func start(_ action: ZaloConnection.OA) {
        guard !busy else { return }
        busy = true
        message = nil
        operation = Task { await load(action, silent: false); busy = false }
    }
    private func load(_ action: ZaloConnection.OA, silent: Bool) async {
        do {
            let client = try session.reviewClient(revision)
            let key: String?
            if let binding { key = binding } else { key = try await client.zaloConnection(.list).binding }
            guard let key else { throw APIError.badURL }
            try Task.checkCancellation()
            let result = try await session.reviewClient(revision).zaloConnection(.oa(binding: key, action))
            try Task.checkCancellation()
            _ = try session.reviewClient(revision)
            guard result.phase == "oa", let list = result.profiles else { throw APIError.badURL }
            if silent && (busy || operation != nil) { return }
            profiles = list
            if silent {
                adding = !id.isEmpty || !token.isEmpty
            } else {
                id = ""
                token = ""
                adding = false
                if case .disconnect = action { message = tr("Đã ngắt kết nối", "Disconnected") }
                else { message = tr("Đã xác minh hồ sơ", "Profile verified") }
            }
        } catch {
            if !silent && !Task.isCancelled && revision == session.clientRevision {
                message = tr("Chưa kết nối được. Kiểm tra OA ID, mã truy cập và quyền đọc hồ sơ.", "Couldn’t connect. Check the OA ID, access token and profile permissions.")
            }
        }
    }
}
