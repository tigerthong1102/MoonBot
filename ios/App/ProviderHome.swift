import CompanionCore
import SwiftUI

@MainActor
final class ProviderHome: ObservableObject {
    struct Scope: Hashable {
        let connectionID: String?
        let revision: UUID
        let historyRevision: UUID
    }

    struct Source: Hashable {
        let scope: Scope
        let provider: DirectProvider
        let credentialID: UUID
    }

    @Published private(set) var available: Source?
    @Published private(set) var active: Source?
    @Published private(set) var opening: UUID?
    @Published private var draftText = ""
    @Published private var hasLocalChanges = false
    private var dirtyEditor: UUID?
    @Published private(set) var pairingPrompt: PairingPrompt?
    private let preference = "startupbot.localProviderHome"
    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    private func preferenceKey(_ scope: Scope) -> String {
        preference + "." + DirectKeychain(connectionID: scope.connectionID).service
    }

    @Published private var routerScope: Scope?
    private var routerRefresh: (scope: Scope, id: UUID)?

    func routerConnected(for scope: Scope?) -> Bool {
        guard let scope, scope.connectionID != nil else { return false }
        return scope == routerScope
    }

    func setRouterConnected(_ connected: Bool, for scope: Scope) {
        guard scope.connectionID != nil else { return }
        routerRefresh = nil
        routerScope = connected ? scope : nil
        defaults.set(connected, forKey: preferenceKey(scope) + ".router")
    }

    func refreshRouterIfNeeded(for scope: Scope, isCurrent: () -> Bool,
                               account: @MainActor () async throws -> String,
                               status: @MainActor (String) async throws -> Bool) async {
        guard scope.connectionID != nil, !routerConnected(for: scope), !Task.isCancelled, isCurrent(),
              defaults.bool(forKey: preferenceKey(scope) + ".router") else { return }
        let id = UUID()
        routerRefresh = (scope, id)
        defer { if routerRefresh?.id == id { routerRefresh = nil } }
        guard let owner = try? await account(), !owner.isEmpty,
              !Task.isCancelled, routerRefresh?.id == id, isCurrent() else { return }
        let connected: Bool
        do { connected = try await status(owner) }
        catch APIError.status(code: 404, message: _) { connected = false }
        catch { return }
        guard !Task.isCancelled, routerRefresh?.id == id, isCurrent() else { return }
        setRouterConnected(connected, for: scope)
    }

    func update(_ scope: Scope?, restore: Bool = false) {
        if pairingPrompt?.scope != scope { pairingPrompt = nil }
        if routerRefresh?.scope != scope { routerRefresh = nil }
        if routerScope != nil, routerScope != scope { routerScope = nil }
        let next = scope.flatMap { binding in
            (try? DirectKeychain(connectionID: binding.connectionID).read()).map {
                Source(scope: binding, provider: $0.provider, credentialID: $0.id)
            }
        }
        if next != available { available = next }
        if active != nil, active != next {
            resetComposer()
            active = nil
        }
        if restore, let next {
            let remembered = defaults.string(forKey: preferenceKey(next.scope))
            if next.scope.connectionID == nil ? defaults.bool(forKey: preference) : remembered == next.credentialID.uuidString {
                active = next
            }
        }
    }

    func enter(_ source: Source, draft: String = "") {
        guard available == source else { return }
        if source.scope.connectionID == nil { defaults.set(true, forKey: preference) }
        else { defaults.set(source.credentialID.uuidString, forKey: preferenceKey(source.scope)) }
        if active != source {
            resetComposer()
            draftText = draft
        }
        active = source
        opening = UUID()
    }

    func draft(for source: Source) -> String {
        source == active ? draftText : ""
    }

    func setDraft(_ text: String, for source: Source) {
        guard source == active else { return }
        draftText = text
    }

    func setLocalChanges(_ changes: Bool, for source: Source) {
        guard source == active, changes != hasLocalChanges else { return }
        hasLocalChanges = changes
    }

    func hasUnsavedChanges(in scope: Scope?) -> Bool {
        guard let active, active.scope == scope else { return false }
        return !draftText.isEmpty || hasLocalChanges
    }

    func pairingWouldDiscardChanges(in scope: Scope?) -> Bool {
        guard let active, active.scope == scope else { return false }
        return hasLocalChanges
    }

    struct PairingPrompt {
        let id = UUID()
        var invite: PairingInvite
        let scope: Scope
        let source: Source?
        let editorID: UUID?
    }

    func setEditorDirty(_ dirty: Bool, editorID: UUID) {
        if dirty { dirtyEditor = editorID }
        else if dirtyEditor == editorID {
            dirtyEditor = nil
            if pairingPrompt?.editorID == editorID { pairingPrompt = nil }
        }
    }

    func deferPairing(_ invite: PairingInvite, in scope: Scope?) -> Bool {
        guard let scope, dirtyEditor != nil || pairingWouldDiscardChanges(in: scope) else { return false }
        if let pending = pairingPrompt, pending.scope == scope, pending.source == active, pending.editorID == dirtyEditor {
            pairingPrompt?.invite = invite
        } else {
            pairingPrompt = PairingPrompt(invite: invite, scope: scope, source: active, editorID: dirtyEditor)
        }
        return true
    }

    func resolvePairing(_ prompt: PairingPrompt, discard: Bool, in scope: Scope?) -> PairingInvite? {
        guard let pending = pairingPrompt, pending.id == prompt.id else { return nil }
        pairingPrompt = nil
        guard discard, scope == prompt.scope, active == prompt.source, dirtyEditor == prompt.editorID else { return nil }
        return pending.invite
    }

    private func resetComposer() {
        pairingPrompt = nil
        draftText = ""
        hasLocalChanges = false
    }

    func leave() {
        resetComposer()
        if let active {
            defaults.removeObject(forKey: active.scope.connectionID == nil ? preference : preferenceKey(active.scope))
        }
        active = nil
    }
}

struct PairingLinkConfirmation: ViewModifier {
    @EnvironmentObject private var home: ProviderHome
    @EnvironmentObject private var session: Session
    let editorID: UUID?

    func body(content: Content) -> some View {
        let prompt = home.pairingPrompt.flatMap { $0.editorID == editorID ? $0 : nil }
        return content.alert(Text("Discard unsaved changes?", tableName: "StartupBotMobile"),
                             isPresented: Binding(get: { prompt != nil }, set: { _ in }),
                             presenting: prompt) { request in
            Button(role: .destructive) {
                if let invite = home.resolvePairing(request, discard: true, in: session.providerHomeScope) {
                    session.acceptPairingInvite(invite)
                }
            } label: { Text("Discard changes", tableName: "StartupBotMobile") }
            Button("Cancel", role: .cancel) {
                _ = home.resolvePairing(request, discard: false, in: session.providerHomeScope)
            }
        }
    }
}

extension Session {
    var providerHomeScope: ProviderHome.Scope? {
        guard status != .unauthorized, connection == nil || status != .unpaired else { return nil }
        return .init(connectionID: connection?.id, revision: clientRevision, historyRevision: accountWorkspaceHistoryRevision)
    }
}

struct ProviderPairingButton<Label: View>: View {
    @EnvironmentObject private var home: ProviderHome
    @EnvironmentObject private var session: Session
    @State private var pending: ProviderHome.Source?
    let action: () -> Void
    @ViewBuilder let label: () -> Label

    var body: some View {
        Button {
            if home.pairingWouldDiscardChanges(in: session.providerHomeScope) {
                pending = home.active
            } else {
                action()
            }
        } label: { label() }
        .alert(Text("Discard unsaved changes?", tableName: "StartupBotMobile"),
               isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }),
               presenting: pending) { source in
            Button(role: .destructive) {
                guard source == home.active, source.scope == session.providerHomeScope else { return }
                action()
            } label: { Text("Discard changes", tableName: "StartupBotMobile") }
            Button("Cancel", role: .cancel) {}
        }
    }
}

struct ProviderHomeContent: View {
    let source: ProviderHome.Source
    var speech: SpeechDictation? = nil
    var canDictate = true

    var body: some View {
        DirectChatView(store: DirectKeychain(connectionID: source.scope.connectionID), inHome: source,
                       speech: speech, canDictate: canDictate)
            .id(source)
    }
}

struct HomeSourceButton: View {
    @EnvironmentObject private var home: ProviderHome
    @EnvironmentObject private var session: Session
    var body: some View {
        if let source = home.available, source.scope == session.providerHomeScope {
            Button { home.enter(source) } label: {
                AIProviderLogo(name: source.provider.rawValue, file: AIProviderCatalog.current.keys.first { $0.api == source.provider }?.logo)
                    .frame(width: CompanionSpacing.tapTarget, height: CompanionSpacing.tapTarget)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel(Text("API key", tableName: "DirectChat"))
            .accessibilityValue(Text(verbatim: source.provider.rawValue))
            .accessibilityIdentifier("home-api-source")
        }
    }
}
