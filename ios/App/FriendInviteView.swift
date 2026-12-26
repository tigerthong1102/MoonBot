import CompanionCore
import MessageUI
import SwiftUI

struct FriendSpark: Shape {
    func path(in rect: CGRect) -> Path {
        var icon = Path()
        icon.addEllipse(in: CGRect(x: 5.25, y: 3.75, width: 7.5, height: 7.5))
        icon.move(to: CGPoint(x: 2.5, y: 20.5))
        icon.addCurve(to: CGPoint(x: 9, y: 14.4), control1: CGPoint(x: 2.5, y: 16.8), control2: CGPoint(x: 5.3, y: 14.4))
        icon.addCurve(to: CGPoint(x: 15.5, y: 20.5), control1: CGPoint(x: 12.7, y: 14.4), control2: CGPoint(x: 15.5, y: 16.8))
        icon.move(to: CGPoint(x: 18.5, y: 6.5))
        icon.addQuadCurve(to: CGPoint(x: 22, y: 11), control: CGPoint(x: 19, y: 10.25))
        icon.addQuadCurve(to: CGPoint(x: 18.5, y: 15.5), control: CGPoint(x: 19, y: 11.75))
        icon.addQuadCurve(to: CGPoint(x: 15, y: 11), control: CGPoint(x: 18, y: 11.75))
        icon.addQuadCurve(to: CGPoint(x: 18.5, y: 6.5), control: CGPoint(x: 18, y: 10.25))
        icon.closeSubpath()
        let scale = min(rect.width, rect.height) / 24
        return icon.strokedPath(StrokeStyle(lineWidth: 1.9, lineCap: .round, lineJoin: .round))
            .applying(CGAffineTransform(translationX: rect.midX - 12 * scale, y: rect.midY - 12 * scale)
                .scaledBy(x: scale, y: scale))
    }
}

struct FriendInvitation: Decodable, Identifiable {
    let id, tag, native, dir: String
    let aliases, apps: [String]
    let strings: [String: String]

    static let all: [Self] = {
        guard let url = Bundle.main.url(forResource: "invitations", withExtension: "json"),
              let data = try? Data(contentsOf: url) else { return [] }
        return (try? JSONDecoder().decode([Self].self, from: data)) ?? []
    }()

    static func resolve(_ locale: String) -> Self? {
        var parts = locale.lowercased().replacingOccurrences(of: "_", with: "-").split(separator: "-")
        while !parts.isEmpty {
            let key = parts.joined(separator: "-")
            if let match = all.first(where: { $0.id == key || $0.tag.lowercased() == key || $0.aliases.contains(key) }) {
                return match
            }
            parts.removeLast()
        }
        return all.first
    }

    subscript(_ key: String) -> String { strings[key] ?? "" }
    var download: String { "https://startupbot.ai/" + (id == "zh" ? "zh-cn" : id) + "/download/" }
    func link(_ code: String?) -> String {
        guard let code, code.range(of: #"\A[a-f0-9]{24}\z"#, options: .regularExpression) != nil else { return download }
        return "https://app.startupbot.ai/invite/\(code)/\(id)"
    }
    func message(_ code: String?) -> String { self["draftSubject"] + "\n" + link(code) }
    var message: String { message(nil) }

    static func recipient(selection: String?, ui: Self) -> Self {
        selection.flatMap(resolve) ?? ui
    }

    static func valid(_ address: String) -> Bool {
        let pattern = #"\A(?=.{1,64}@)[a-z0-9_+'-]+(?:\.[a-z0-9_+'-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\z"#
        return address.utf8.count <= 254 && address.range(of: pattern, options: .regularExpression) != nil
    }
}

struct FriendInviteView: View {
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    @Environment(\.layoutDirection) private var direction
    @Environment(\.openURL) private var openURL
    let ui: FriendInvitation
    let connectionID: String?
    let revision: UUID
    @State private var sender: String?
    @State private var referral: String?
    @State private var address = ""
    @State private var selected: String?
    @State private var notice = ""
    @State private var response = ""
    @State private var showSMS = false
    @State private var sending = false
    @State private var loading = true
    @State private var attempt = 0
    private var failedLookup: Bool { connectionID != nil && !loading && referral == nil }
    private var trustedAccount: Bool {
        guard let connection = session.connection, connection.id == connectionID,
              session.clientRevision == revision, session.isMobileAccount else { return false }
        return AIPlanLink.matchesGateway(connection, origin: MobileChatButton.origin?.string)
    }

    private var letter: FriendInvitation {
        FriendInvitation.recipient(selection: selected, ui: ui)
    }
    private var email: String { address.trimmingCharacters(in: .whitespaces).lowercased() }
    private var validation: String {
        if email == sender { return ui["self"] }
        return email.isEmpty || FriendInvitation.valid(email) ? "" : ui["invalid"]
    }
    private func identifying(_ key: String, _ value: String) -> String {
        ui[key].replacingOccurrences(of: "{email}", with: "\u{2066}" + value + "\u{2069}")
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 16) {
                Image("StartupBotLogo").resizable().scaledToFit().frame(width: 64, height: 64)
                    .frame(maxWidth: .infinity, minHeight: 92).background(.blue.gradient, in: RoundedRectangle(cornerRadius: 18))
                    .accessibilityHidden(true)
                    .overlay(alignment: direction == .rightToLeft ? .topTrailing : .topLeading) {
                        if response != "accepted" { languageMenu.padding(6) }
                    }
                Text(verbatim: ui["title"]).font(.title2.bold())
                if response == "accepted" {
                    Text(verbatim: identifying("accepted", email))
                    Button { dismiss() } label: { Text(verbatim: ui["done"]) }.buttonStyle(.borderedProminent)
                } else {
                    emailForm
                    Divider()
                    if failedLookup {
                        Text(verbatim: ui["lookupFailed"])
                        Button("Retry") { loading = true; attempt += 1 }
                    } else if !loading { shareOptions }
                }
            }.multilineTextAlignment(.center).padding()
        }
        .navigationTitle(Text(verbatim: ui["menu"])).navigationBarTitleDisplayMode(.inline)
        .task(id: attempt) {
            defer { if !Task.isCancelled { loading = false } }
            guard let connectionID, trustedAccount else { return }
            let profile = try? await session.mobileAccountRequest(connectionID: connectionID) { try await $0.invitationProfile() }
            guard !Task.isCancelled, trustedAccount, let profile, let code = profile.code,
                  letter.link(code) != letter.download, FriendInvitation.valid(profile.sender) else { return }
            sender = profile.sender
            referral = code
        }
        .sheet(isPresented: $showSMS) { InviteSMS(message: letter.message(referral)) { failed in
            showSMS = false
            if failed { notice = ui["shareFailed"] }
        } }
    }

    private var languageMenu: some View {
        Menu {
            Picker(selection: Binding(get: { letter.id }, set: {
                selected = $0
                notice = ""
                if response == "finish" { response = "" }
            })) {
                ForEach(FriendInvitation.all) { row in Text(verbatim: row.native).tag(row.id) }
            } label: { Text(verbatim: ui["language"]) }
        } label: {
            Image(systemName: "globe").frame(width: 44, height: 44)
                .foregroundStyle(.primary).background(.regularMaterial, in: Circle())
        }
        .accessibilityLabel(Text(verbatim: ui["language"]))
        .accessibilityValue(Text(verbatim: letter.native))
        .accessibilityIdentifier("friend-language")
        .disabled(sending)
    }

    private var emailForm: some View {
        Group {
            HStack(spacing: 8) {
                TextField(text: $address) { Text(verbatim: ui["email"]) }
                    .keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                    .textFieldStyle(.roundedBorder).multilineTextAlignment(.leading)
                    .environment(\.layoutDirection, .leftToRight).disabled(sending)
                    .onChange(of: address) { response = "" }
                    .accessibilityIdentifier("friend-email")
                Button {
                    guard !sending else { return }
                    sending = true
                    Task { await send() }
                } label: {
                    if loading || sending {
                        ProgressView().accessibilityLabel(Text(verbatim: ui["sending"]))
                    } else if sender == nil {
                        Image(systemName: "envelope").accessibilityLabel(Text(verbatim: ui["draft"]))
                    } else {
                        Text(verbatim: ui["send"]).fixedSize(horizontal: false, vertical: true)
                    }
                }
                .buttonStyle(.borderedProminent).frame(minWidth: 44, maxWidth: 100, minHeight: 44)
                .accessibilityIdentifier("friend-send")
                .disabled(loading || failedLookup || sending || email.isEmpty || !validation.isEmpty || !response.isEmpty)
            }
            if let sender { Text(verbatim: identifying("disclosure", sender)).font(.footnote).foregroundStyle(.secondary) }
            if !validation.isEmpty || !response.isEmpty {
                Text(verbatim: validation.isEmpty ? ui[response] : validation).font(.footnote)
            }
        }
    }

    private var shareOptions: some View {
        VStack(spacing: 12) {
            if MFMessageComposeViewController.canSendText() {
                Button { showSMS = true } label: {
                    Label { Text(verbatim: "SMS") } icon: { Image(systemName: "message") }
                }
            }
            ShareLink(item: letter.message(referral)) {
                Label { Text(verbatim: ui["share"]) } icon: { Image(systemName: "square.and.arrow.up") }
            }
            Text(verbatim: ui["choose"].replacingOccurrences(of: "{app}", with: letter.apps.joined(separator: " / ")))
                .font(.footnote).foregroundStyle(.secondary)
            Button {
                UIPasteboard.general.string = letter.link(referral)
                notice = ui["copied"]
            } label: {
                Label { Text(verbatim: ui["copy"]) } icon: { Image(systemName: "link") }
            }
            if !notice.isEmpty { Text(verbatim: notice).font(.footnote) }
        }.buttonStyle(.bordered)
    }

    @MainActor private func send() async {
        defer { sending = false }
        guard let sender, let connectionID else {
            var url = URLComponents()
            url.scheme = "mailto"
            url.path = email
            url.queryItems = [URLQueryItem(name: "subject", value: letter["draftSubject"]),
                              URLQueryItem(name: "body", value: [letter["intro"], letter["body"], "https://app.startupbot.ai/", letter.download].joined(separator: "\n\n"))]
            guard let destination = url.url else { response = "invalid"; return }
            openURL(destination) { accepted in response = accepted ? "finish" : "shareFailed" }
            return
        }
        guard trustedAccount else { response = "signedOut"; return }
        do {
            try await session.mobileAccountRequest(connectionID: connectionID) {
                try await $0.inviteFriend(sender: sender, email: email, lang: letter.id)
            }
            response = "accepted"
        } catch APIError.status(let code, _) {
            switch code {
            case 400: response = "invalid"
            case 401, 403: response = "signedOut"
            case 429: response = "limit"
            default: response = "failed"
            }
        } catch { response = "failed" }
    }
}

private struct InviteSMS: UIViewControllerRepresentable {
    let message: String
    let complete: (Bool) -> Void

    final class Coordinator: NSObject, MFMessageComposeViewControllerDelegate {
        let complete: (Bool) -> Void
        init(_ complete: @escaping (Bool) -> Void) { self.complete = complete }
        func messageComposeViewController(_ controller: MFMessageComposeViewController, didFinishWith result: MessageComposeResult) {
            complete(result == .failed)
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(complete) }
    func makeUIViewController(context: Context) -> MFMessageComposeViewController {
        let controller = MFMessageComposeViewController()
        controller.messageComposeDelegate = context.coordinator
        controller.body = message
        return controller
    }
    func updateUIViewController(_ controller: MFMessageComposeViewController, context: Context) {}
}
