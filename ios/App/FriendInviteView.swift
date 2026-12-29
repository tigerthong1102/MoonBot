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
    @Environment(\.colorScheme) private var scheme
    @Environment(\.dynamicTypeSize) private var typeSize
    @FocusState private var editing: Bool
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
    private var fieldColor: Color {
        Color(uiColor: scheme == .dark ? .tertiarySystemBackground : .secondarySystemBackground)
    }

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
        GeometryReader { viewport in
            let inset: CGFloat = viewport.size.width < 375 ? 12 : 16
            let width = min(484, max(0, viewport.size.width - 2 * inset))
            ScrollView {
                VStack(spacing: 0) {
                    banner(compact: viewport.size.height < 440, wide: width >= 440)
                    VStack(spacing: 20) {
                        Text(verbatim: ui["title"])
                            .font(.title3.bold())
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityAddTraits(.isHeader)
                        if response == "accepted" {
                            Text(verbatim: identifying("accepted", email))
                            Button { dismiss() } label: { Text(verbatim: ui["done"]) }
                                .buttonStyle(InviteActionStyle())
                        } else if connectionID == nil {
                            Text(verbatim: ui["signedOut"]).foregroundStyle(.secondary)
                            MobileChatButton(prominent: true, offerSavedAccounts: true)
                        } else {
                            emailForm(width: width)
                            Divider()
                            if loading {
                                ProgressView()
                            } else if failedLookup {
                                Text(verbatim: ui["lookupFailed"]).foregroundStyle(.secondary)
                                Button("Retry") { loading = true; attempt += 1 }
                                    .buttonStyle(InviteActionStyle())
                            } else {
                                shareOptions
                            }
                        }
                    }
                    .multilineTextAlignment(.center)
                    .padding(width < 340 ? 16 : 22)
                    .padding(.bottom, 2)
                }
                .frame(width: width)
                .background(Color(uiColor: scheme == .dark ? .secondarySystemBackground : .systemBackground))
                .clipShape(.rect(cornerRadius: 24))
                .shadow(color: .black.opacity(0.16), radius: 20, y: 8)
                .padding(.vertical, 12)
                .frame(maxWidth: .infinity, minHeight: viewport.size.height)
            }
            .scrollDismissesKeyboard(.interactively)
            .scrollBounceBehavior(.basedOnSize)
        }
        .background(Color.black.opacity(scheme == .dark ? 0.60 : 0.38).ignoresSafeArea())
        .accessibilityAction(.escape) { if !sending { dismiss() } }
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

    private func banner(compact: Bool, wide: Bool) -> some View {
        let height: CGFloat = compact ? 80 : (wide ? 128 : 110)
        // The shared logo includes a transparent margin around the rounded tile.
        let size = (height * 0.618 / 0.81).rounded()
        let dark = scheme == .dark
        let colors = dark
            ? [Color(red: 0.14, green: 0.24, blue: 0.40), Color(red: 0.19, green: 0.19, blue: 0.29)]
            : [Color(red: 0.62, green: 0.78, blue: 0.95), Color(red: 0.84, green: 0.90, blue: 0.98),
               Color(red: 0.92, green: 0.92, blue: 0.96)]
        return LinearGradient(colors: colors, startPoint: .topLeading, endPoint: .bottomTrailing)
            .frame(height: height)
            .overlay {
                Image("StartupBotLogo").resizable().scaledToFit()
                    .frame(width: size, height: size)
                    .accessibilityHidden(true)
            }
            .overlay(alignment: direction == .rightToLeft ? .topTrailing : .topLeading) {
                if connectionID != nil && response != "accepted" { languageMenu.padding(10) }
            }
            .overlay(alignment: direction == .rightToLeft ? .topLeading : .topTrailing) {
                Button { dismiss() } label: { bannerIcon("xmark") }
                    .accessibilityLabel(Text(verbatim: ui["close"]))
                    .accessibilityIdentifier("friend-close")
                    .disabled(sending)
                    .padding(10)
            }
    }

    private func bannerIcon(_ symbol: String) -> some View {
        Image(systemName: symbol)
            .font(.system(size: 18, weight: .medium))
            .foregroundStyle(Color(uiColor: .label))
            .frame(width: 38, height: 38)
            .background(.regularMaterial, in: Circle())
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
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
            bannerIcon("globe")
        }
        .accessibilityLabel(Text(verbatim: ui["language"]))
        .accessibilityValue(Text(verbatim: letter.native))
        .accessibilityIdentifier("friend-language")
        .disabled(sending)
    }

    private func emailForm(width: CGFloat) -> some View {
        let stacked = typeSize.isAccessibilitySize || (width < 350 && ui["send"].count > 7)
        let row = stacked ? AnyLayout(VStackLayout(spacing: 10)) : AnyLayout(HStackLayout(spacing: 10))
        let disabled = loading || failedLookup || sending || email.isEmpty || !validation.isEmpty || !response.isEmpty
        return VStack(alignment: .leading, spacing: 9) {
            Text(verbatim: ui["email"])
                .font(.subheadline.weight(.medium))
                .multilineTextAlignment(.leading)
                .accessibilityHidden(true)
            row {
                TextField(text: $address, prompt: Text(verbatim: "alex@example.com")) { Text(verbatim: ui["email"]) }
                    .keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                    .textFieldStyle(.plain).multilineTextAlignment(.leading)
                    .environment(\.layoutDirection, .leftToRight)
                    .focused($editing)
                    .padding(.horizontal, 13)
                    .frame(maxWidth: .infinity, minHeight: 48)
                    .background(fieldColor, in: .rect(cornerRadius: 12))
                    .overlay {
                        RoundedRectangle(cornerRadius: 12)
                            .strokeBorder(editing ? Color.accentColor : .primary.opacity(0.12), lineWidth: editing ? 2 : 1)
                    }
                    .contentShape(Rectangle())
                    .onTapGesture { editing = true }
                    .disabled(sending)
                    .onChange(of: address) { response = "" }
                    .accessibilityIdentifier("friend-email")
                Button {
                    guard !disabled else { return }
                    editing = false
                    sending = true
                    Task { await send() }
                } label: {
                    if sending {
                        ProgressView().accessibilityLabel(Text(verbatim: ui["sending"]))
                    } else {
                        Text(verbatim: ui["send"]).fixedSize(horizontal: false, vertical: true)
                    }
                }
                .buttonStyle(InviteActionStyle())
                .layoutPriority(1)
                .accessibilityIdentifier("friend-send")
                .disabled(disabled)
            }
            if !validation.isEmpty || !response.isEmpty {
                Text(verbatim: validation.isEmpty ? ui[response] : validation)
                    .font(.footnote).foregroundStyle(.red).multilineTextAlignment(.leading)
            }
        }
    }

    @ViewBuilder private var shareOptions: some View {
        if let referral, !letter.link(referral).isEmpty, let url = URL(string: letter.link(referral)) {
            VStack(spacing: 16) {
                Text(displayLink(url.absoluteString, code: referral))
                    .font(.system(.footnote, design: .monospaced))
                    .foregroundStyle(Color(uiColor: .secondaryLabel))
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(fieldColor, in: .rect(cornerRadius: 12))
                    .environment(\.layoutDirection, .leftToRight)
                    .accessibilityIdentifier("friend-link")
                HStack(spacing: 12) {
                    Button {
                        UIPasteboard.general.string = url.absoluteString
                        notice = ui["copied"]
                    } label: {
                        Label {
                            Text(verbatim: notice.isEmpty ? ui["copy"] : notice)
                                .fixedSize(horizontal: false, vertical: true)
                        } icon: { Image(systemName: notice.isEmpty ? "link" : "checkmark") }
                    }
                    .buttonStyle(InviteActionStyle())
                    .accessibilityIdentifier("friend-copy")
                    ShareLink(item: url) {
                        Image(systemName: "square.and.arrow.up")
                            .font(.body.weight(.medium))
                            .foregroundStyle(Color(uiColor: .label))
                            .frame(width: 48, height: 48)
                            .background(fieldColor, in: Circle())
                    }
                    .accessibilityLabel(Text(verbatim: ui["share"]))
                    .accessibilityIdentifier("friend-share")
                }
            }
        }
    }

    private func displayLink(_ link: String, code: String) -> AttributedString {
        var text = AttributedString(link)
        if let range = text.range(of: code) {
            text[range].inlinePresentationIntent = .stronglyEmphasized
            text[range].foregroundColor = Color(uiColor: .label)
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

private struct InviteActionStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .padding(.horizontal, 17)
            .padding(.vertical, 8)
            .frame(minWidth: 48, minHeight: 48)
            .foregroundStyle(Color(uiColor: .systemBackground))
            .background(Color(uiColor: .label), in: Capsule())
            .opacity(enabled ? (configuration.isPressed ? 0.78 : 1) : 0.40)
    }
}
