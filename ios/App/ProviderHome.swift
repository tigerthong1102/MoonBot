import SwiftUI

@MainActor
final class ProviderHome: ObservableObject {
    struct Scope: Equatable {
        let connectionID: String?
        let revision: UUID
    }

    struct Source: Equatable {
        let scope: Scope
        let provider: DirectProvider
        let credentialID: UUID
    }

    @Published private(set) var available: Source?
    @Published private(set) var active: Source?
    @Published private(set) var opening: UUID?
    private var pendingDraft: (Source, String)?
    private let preference = "startupbot.localProviderHome"

    func update(_ scope: Scope?, restore: Bool = false) {
        let next = scope.flatMap { binding in
            (try? DirectKeychain(connectionID: binding.connectionID).read()).map {
                Source(scope: binding, provider: $0.provider, credentialID: $0.id)
            }
        }
        if next != available { available = next; pendingDraft = nil }
        if active != next { active = nil }
        if restore, next?.scope.connectionID == nil, UserDefaults.standard.bool(forKey: preference) {
            active = next
        }
    }

    func enter(_ source: Source, draft: String = "") {
        guard available == source else { return }
        if source.scope.connectionID == nil { UserDefaults.standard.set(true, forKey: preference) }
        pendingDraft = draft.isEmpty ? nil : (source, draft)
        active = source
        opening = UUID()
    }

    func takeDraft(for source: Source) -> String {
        guard source == active, let (target, draft) = pendingDraft, target == source else { return "" }
        pendingDraft = nil
        return draft
    }

    func leave() {
        pendingDraft = nil
        if active?.scope.connectionID == nil { UserDefaults.standard.removeObject(forKey: preference) }
        active = nil
    }
}

extension Session {
    var providerHomeScope: ProviderHome.Scope? {
        guard status != .unauthorized, connection == nil || status != .unpaired else { return nil }
        return .init(connectionID: connection?.id, revision: clientRevision)
    }
}

struct ProviderHomeContent: View {
    let source: ProviderHome.Source

    var body: some View {
        DirectChatView(store: DirectKeychain(connectionID: source.scope.connectionID), inHome: source)
            .id(source.credentialID)
    }
}

struct HomeSourceButton: View {
    @EnvironmentObject private var home: ProviderHome
    @EnvironmentObject private var session: Session
    var body: some View {
        if let source = home.available, source.scope == session.providerHomeScope {
            Button { home.enter(source) } label: {
                Image(systemName: "key")
                    .font(.body.weight(.medium))
                    .frame(width: CompanionSpacing.tapTarget, height: CompanionSpacing.tapTarget)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel(Text("API key", tableName: "DirectChat"))
            .accessibilityValue(Text(verbatim: source.provider.rawValue))
            .accessibilityIdentifier("home-api-source")
        }
    }
}
