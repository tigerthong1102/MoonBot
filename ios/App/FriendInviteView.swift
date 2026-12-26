import CompanionCore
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
    let aliases: [String]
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
    func link(_ code: String?) -> String {
        guard let code, code.range(of: #"\A(?:[A-Z][A-Z0-9]{8}[0-9]|[a-f0-9]{24})\z"#, options: .regularExpression) != nil else { return "" }
        return "https://app.startupbot.ai/" + (code.count == 10 ? code : "invite/\(code)/en")
    }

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
    let ui: FriendInvitation
    let connectionID: String?
    let revision: UUID
    @State private var sender: String?
    @State private var referral: String?
    @State private var address = ""
    @State private var selected: String?
    @State private var notice = ""
    @State private var response = ""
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
                } else if connectionID == nil {
                    Text(verbatim: ui["signedOut"])
                } else {
                    emailForm
                    Divider()
                    if failedLookup {
                        Text(verbatim: ui["lookupFailed"])
                        Button("Retry") { loading = true; attempt += 1 }
                    } else if !loading, referral != nil { shareOptions }
                }
            }.multilineTextAlignment(.center).padding()
        }
        .navigationTitle(Text(verbatim: ui["menu"])).navigationBarTitleDisplayMode(.inline)
        .task(id: attempt) {
            defer { if !Task.isCancelled { loading = false } }
            guard let connectionID, trustedAccount else { return }
            let locale = ui.id
            let profile = try? await session.mobileAccountRequest(connectionID: connectionID) { try await $0.invitationProfile(locale: locale) }
            guard !Task.isCancelled, trustedAccount, let profile, let code = profile.code,
                  !letter.link(code).isEmpty, FriendInvitation.valid(profile.sender) else { return }
            sender = profile.sender
            referral = code
        }
    }

    private var languageMenu: some View {
        Menu {
            Picker(selection: Binding(get: { letter.id }, set: {
                selected = $0
                notice = ""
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
                    } else {
                        Text(verbatim: ui["send"]).fixedSize(horizontal: false, vertical: true)
                    }
                }
                .buttonStyle(.borderedProminent).frame(minWidth: 44, maxWidth: 100, minHeight: 44)
                .accessibilityIdentifier("friend-send")
                .disabled(loading || failedLookup || sending || email.isEmpty || !validation.isEmpty || !response.isEmpty)
            }
            if !validation.isEmpty || !response.isEmpty {
                Text(verbatim: validation.isEmpty ? ui[response] : validation).font(.footnote)
            }
        }
    }

    @ViewBuilder private var shareOptions: some View {
        if let referral, !letter.link(referral).isEmpty, let url = URL(string: letter.link(referral)) {
            VStack(spacing: 12) {
                Text(displayLink(url.absoluteString, code: referral))
                    .font(.system(.footnote, design: .monospaced))
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(12)
                    .background(.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
                    .environment(\.layoutDirection, .leftToRight)
                Button {
                    UIPasteboard.general.string = url.absoluteString
                    notice = ui["copied"]
                } label: {
                    Label { Text(verbatim: ui["copy"]) } icon: { Image(systemName: "link") }
                }.buttonStyle(.borderedProminent)
                ShareLink(item: url) {
                    Label { Text(verbatim: ui["share"]) } icon: { Image(systemName: "square.and.arrow.up") }
                }.buttonStyle(.bordered)
                if !notice.isEmpty { Text(verbatim: notice).font(.footnote) }
            }
        }
    }

    private func displayLink(_ link: String, code: String) -> AttributedString {
        var text = AttributedString(link)
        if let range = text.range(of: code) {
            text[range].inlinePresentationIntent = .stronglyEmphasized
        }
        return text
    }

    @MainActor private func send() async {
        defer { sending = false }
        guard let sender, let connectionID, referral != nil, trustedAccount else { response = "signedOut"; return }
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
