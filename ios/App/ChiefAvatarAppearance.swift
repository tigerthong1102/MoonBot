import CompanionCore
import CryptoKit
import ImageIO
import SwiftUI
import UIKit

struct ChiefAvatarIdentity: Hashable {
    let preferenceKey: String
    let botKey: String

    init(connection: Connection, botID: String) {
        let mobile = connection.serverEnvironmentId?.hasPrefix("startupbot-mobile:") == true
        let scope = Self.digest(["chief-avatar-v1", connection.id, connection.serverEnvironmentId ?? "",
                                 mobile ? "" : connection.localPairingId ?? connection.companionDeviceId ?? ""])
        preferenceKey = "chief.avatar." + scope
        botKey = Self.digest([botID])
    }

    static let defaultPool = ["animal-cat", "animal-fox", "animal-panda", "animal-tiger",
                              "animal-rabbit", "animal-owl", "animal-dog", "animal-bear",
                              "animal-dragon", "animal-lion", "animal-koala", "animal-otter"]

    var defaultBody: String {
        let hash = SHA256.hash(data: Data((preferenceKey + botKey).utf8))
        let index = hash.prefix(4).reduce(UInt64(0)) { ($0 << 8) | UInt64($1) }
        return Self.defaultPool[Int(index % UInt64(Self.defaultPool.count))]
    }

    private static func digest(_ parts: [String]) -> String {
        let bytes = Data(parts.map { "\($0.utf8.count):\($0)" }.joined().utf8)
        return SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }
}

struct AgentAvatarStyle: Hashable {
    let crop: AvatarCrop
    let url: String?
    let body: String?
    let color: String
}

@MainActor
final class ChiefAvatarPreferences: ObservableObject {
    static let shared = ChiefAvatarPreferences()
    @Published private(set) var revision = 0
    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    func choice(for identity: ChiefAvatarIdentity) -> String? {
        guard let value = defaults.dictionary(forKey: identity.preferenceKey)?[identity.botKey] as? String,
              AnimalCatalog.ids.contains(value) else { return nil }
        return value
    }

    func choose(_ body: String?, for identity: ChiefAvatarIdentity) {
        if let body, !AnimalCatalog.ids.contains(body) { return }
        var choices = defaults.dictionary(forKey: identity.preferenceKey) ?? [:]
        if let body { choices[identity.botKey] = body }
        else { choices.removeValue(forKey: identity.botKey) }
        if choices.isEmpty { defaults.removeObject(forKey: identity.preferenceKey) }
        else { defaults.set(choices, forKey: identity.preferenceKey) }
        revision += 1
    }

    private func homeKey(for connection: Connection) -> String {
        ChiefAvatarIdentity(connection: connection, botID: "").preferenceKey + ".home"
    }

    func home(for connection: Connection) -> String? {
        defaults.string(forKey: homeKey(for: connection))
    }

    func chooseHome(_ id: String, for connection: Connection) {
        guard id.isEmpty || RegionalHomeCatalog.bundled.designs.contains(where: { $0.id == id }) else { return }
        defaults.set(id, forKey: homeKey(for: connection))
    }

    func forget(_ connection: Connection) {
        defaults.removeObject(forKey: homeKey(for: connection))
        defaults.removeObject(forKey: ChiefAvatarIdentity(connection: connection, botID: "").preferenceKey)
        revision += 1
    }

    func style(for bot: Bot, identity: ChiefAvatarIdentity?, mobile: Bool) -> AgentAvatarStyle {
        let body = bot.mascotBody ?? identity?.defaultBody
        if mobile, let identity, let selected = choice(for: identity) {
            return AgentAvatarStyle(crop: .mascot, url: nil, body: selected, color: bot.color)
        }
        return AgentAvatarStyle(crop: bot.avatarCrop ?? .mascot, url: bot.avatarUrl, body: body, color: bot.color)
    }
}

struct AvatarImageScope: Hashable {
    let connectionID: String
    let revision: UUID
    let botID: String
    let style: AgentAvatarStyle
}

extension Session {
    func chiefAvatarIdentity(for bot: Bot) -> ChiefAvatarIdentity? {
        guard status != .unauthorized, status != .unpaired, let connection,
              homeChief?.id == bot.id else { return nil }
        return ChiefAvatarIdentity(connection: connection, botID: bot.id)
    }

    func avatarScope(for bot: Bot, style: AgentAvatarStyle) -> AvatarImageScope? {
        guard status != .unauthorized, status != .unpaired, let connection,
              state.bot(bot.id) != nil else { return nil }
        return AvatarImageScope(connectionID: connection.id, revision: clientRevision, botID: bot.id, style: style)
    }
}

@MainActor
enum ChiefTabAvatarRenderer {
    static let size: CGFloat = 28

    private static func render<V: View>(_ content: V) -> UIImage? {
        let renderer = ImageRenderer(content: content.frame(width: size, height: size))
        renderer.scale = 3
        return renderer.uiImage?.withRenderingMode(.alwaysOriginal)
    }

    static func mascot(_ style: AgentAvatarStyle) -> UIImage? {
        render(MausFaceStill(color: style.color, size: size, bodyId: style.body,
                             at: Date(timeIntervalSinceReferenceDate: 0)))
    }

    static let brand: UIImage? = render(Image("StartupBotMascot").resizable().scaledToFit())

    static func attachment(_ data: Data, crop: AvatarCrop) -> UIImage? {
        guard crop != .mascot, data.count <= 10 * 1024 * 1024,
              let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 256,
              ] as CFDictionary) else { return nil }
        let mask: AnyShape
        switch crop {
        case .circle: mask = AnyShape(Circle())
        case .rounded: mask = AnyShape(RoundedRectangle(cornerRadius: size * 0.22, style: .continuous))
        case .square, .mascot: mask = AnyShape(Rectangle())
        }
        return render(Image(uiImage: UIImage(cgImage: image)).resizable().scaledToFill()
            .frame(width: size, height: size).clipShape(mask))
    }
}

struct ChiefTabAvatarSnapshot {
    let scope: AvatarImageScope
    let image: UIImage
}

struct MobileChiefAvatarSection: View {
    @EnvironmentObject private var session: Session
    @ObservedObject private var preferences = ChiefAvatarPreferences.shared
    let bot: Bot

    private struct PickerTarget: Identifiable {
        let id = UUID()
        let identity: ChiefAvatarIdentity
        let revision: UUID
    }

    @State private var target: PickerTarget?

    private var identity: ChiefAvatarIdentity? { session.chiefAvatarIdentity(for: bot) }
    private var selected: String? {
        guard let identity else { return nil }
        return preferences.style(for: bot, identity: identity, mobile: true).body
    }

    var body: some View {
        if let identity {
            Section {
                HStack {
                    Spacer()
                    BotAvatarView(bot: bot, size: 112)
                    Spacer()
                }
                .listRowBackground(Color.clear)

                Button {
                    target = PickerTarget(identity: identity, revision: session.clientRevision)
                } label: {
                    Label { Text(verbatim: AnimalCatalog.title(AppLanguage.currentLocale)) } icon: { Image(systemName: "pawprint.fill") }
                }
                .disabled(session.status != .live || AnimalCatalog.items.isEmpty)
                .accessibilityIdentifier("chief-avatar-choose")
                .sheet(item: $target) { opened in
                    AnimalPicker(selected: selected) { id in
                        defer { target = nil }
                        guard session.status == .live, session.clientRevision == opened.revision,
                              session.chiefAvatarIdentity(for: bot) == opened.identity else { return }
                        session.saveIcon(home: false, value: id)
                    }
                }

                if preferences.choice(for: identity) != nil &&
                    (session.iconSync.snapshot?.mascotRevision.isEmpty != false || session.iconSync.snapshot?.mascot != "") {
                    Button("Default") {
                        guard session.status == .live, session.chiefAvatarIdentity(for: bot) == identity else { return }
                        session.saveIcon(home: false, value: "")
                    }
                }
            } header: {
                Text(verbatim: AnimalCatalog.title(AppLanguage.currentLocale))
                if session.iconSync.failed { AccountIconSaveWarning() }
            }
            .onChange(of: session.clientRevision) { _, _ in target = nil }
        }
    }
}

struct AccountIconSaveWarning: View {
    var body: some View {
        Label("Could not confirm the change. Review the current list before trying again.", systemImage: "exclamationmark.icloud")
    }
}

struct AccountIconSync {
    var snapshot: CompanionClient.AccountAppearance?
    var home: String?
    var failed = false
    var saving = false
    var pending: [String: String] = [:]
    var read = UUID()
}

extension Session {
    var accountMascot: String? {
        guard isMobileAccount, status != .unauthorized, let snapshot = iconSync.snapshot,
              !snapshot.mascotRevision.isEmpty else { return nil }
        if snapshot.mascot.isEmpty { return "animal-cat" }
        return AnimalCatalog.ids.contains(snapshot.mascot) ? snapshot.mascot : nil
    }

    var accountHome: String? {
        guard isMobileAccount, status != .unauthorized, let connection else { return nil }
        return iconSync.home ?? ChiefAvatarPreferences.shared.home(for: connection)
    }

    var accountHomeRegion: String? {
        accountHome.map { id in String(id.prefix { $0 != ":" }) }
    }

    private func cacheHome(_ id: String) {
        guard let connection else { return }
        ChiefAvatarPreferences.shared.chooseHome(id, for: connection)
        iconSync.home = id
    }

    // Never export existing device preferences, device region or installation seed.
    // Only a deliberate edit on the signed-in account can write to its record.
    private func applyIcons(_ snapshot: CompanionClient.AccountAppearance) {
        if iconSync.snapshot != snapshot { iconSync.snapshot = snapshot }
        if !snapshot.homeRevision.isEmpty, iconSync.pending["home"] == nil, accountHome != snapshot.home,
           snapshot.home.isEmpty || RegionalHomeCatalog.bundled.designs.contains(where: { $0.id == snapshot.home }) {
            cacheHome(snapshot.home)
        }
        guard !snapshot.mascotRevision.isEmpty, iconSync.pending["mascot"] == nil,
              let bot = homeChief, let identity = chiefAvatarIdentity(for: bot) else { return }
        let preferences = ChiefAvatarPreferences.shared
        let body = snapshot.mascot.isEmpty ? "animal-cat" : snapshot.mascot
        if preferences.choice(for: identity) != body { preferences.choose(body, for: identity) }
    }

    func refreshIcons() async {
        let revision = clientRevision
        guard status == .live, !iconSync.saving else { return }
        let read = iconSync.read
        guard let result = try? await requestIcons(revision), !Task.isCancelled,
              clientRevision == revision, status == .live, read == iconSync.read, !iconSync.saving else { return }
        if iconSync.failed { iconSync.failed = false }
        applyIcons(result)
    }

    func saveIcon(home: Bool, value: String) {
        guard isMobileAccount, status != .unauthorized else { return }
#if DEBUG
        if (try? reviewClient(clientRevision)) == nil {
            guard connection?.id == "preview-current" else { iconSync.failed = true; return }
            if home { cacheHome(value) }
            else if let bot = homeChief, let identity = chiefAvatarIdentity(for: bot) {
                ChiefAvatarPreferences.shared.choose(value.isEmpty ? nil : value, for: identity)
            }
            return
        }
#endif
        iconSync.pending[home ? "home" : "mascot"] = value
        guard !iconSync.saving else { return }
        iconSync.read = UUID()
        iconSync.saving = true
        let revision = clientRevision
        Task {
            defer { if revision == clientRevision { iconSync.saving = false } }
            while revision == clientRevision, let (field, selected) = iconSync.pending.first {
                iconSync.pending[field] = nil
                do {
                    let snapshot: CompanionClient.AccountAppearance
                    if let cached = iconSync.snapshot { snapshot = cached }
                    else { snapshot = try await requestIcons(revision) }
                    let saved = try await requestIcons(revision, updating: snapshot, home: field == "home", value: selected)
                    guard revision == clientRevision else { return }
                    iconSync.failed = false
                    applyIcons(saved)
                } catch {
                    guard revision == clientRevision else { return }
                    iconSync.failed = true
                    if let fresh = try? await requestIcons(revision), revision == clientRevision { applyIcons(fresh) }
                }
            }
        }
    }
}
