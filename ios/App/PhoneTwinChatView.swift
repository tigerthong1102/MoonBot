import CompanionCore
import SwiftUI

struct PhoneTwinChatView: View {
    @EnvironmentObject private var session: Session

    var body: some View {
        Group {
            if let scope = session.phoneTwinScope {
                ScopedPhoneTwinChatView(scope: scope).id(scope)
            } else {
                Form { Label("Connection unknown", systemImage: "lock") }
            }
        }
        .navigationTitle("AI Twin")
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct ScopedPhoneTwinChatView: View {
    let scope: PhoneTwinScope
    @EnvironmentObject private var session: Session
    private var canAccess: Bool { presented && session.phoneTwinScope == scope && phase != .background }
    @State private var legacyData = false
    @State private var store: PhoneTwinChat?
    @State private var opening: Task<Void, Never>?
    @State private var showProgress = false
    @State private var lessonRevision = 0
    @State private var entries = [PhoneTwinEntry]()
    @State private var cursors = [Int64]()
    @State private var hasOlder = false
    @State private var presented = false
    @State private var draft = ""
    @State private var memoryInput = DeviceMemoryInput()
    @State private var preview: DeviceMemoryPreview?
    @State private var replyTo: Int64?
    @State private var prompt: String?
    @State private var paused = false
    @State private var sensitive = false
    @State private var failed = false
    @Environment(\.scenePhase) private var phase

    var body: some View {
        ScrollViewReader { proxy in
            content.onChange(of: memoryInput.revealSource) { _, id in
                if let id {
                    proxy.scrollTo("memory-source-\(id)", anchor: .center)
                    memoryInput.revealSource = nil
                }
            }
        }
        .sheet(item:$preview) { selected in
            NavigationStack {
                ScrollView {
                    if canAccess { Text(verbatim: selected.source.text).padding() }
                }
                .privacySensitive()
                .navigationTitle(Text("Memory", tableName: "DeviceMemory"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        SheetCloseButton { preview = nil }
                            .accessibilityIdentifier("memory-preview-close")
                    }
                }
            }
            .opacity(phase == .active ? 1 : 0)
        }
    }

    private var content: some View {
        Form {
            if sensitive { Text("Remove credentials or payment details before saving. The blocked content was not saved.", tableName: "PhoneTwin") }
            if failed { Text("Could not read or save this chat.", tableName: "PhoneTwin") }
            if store == nil && failed && canAccess {
                Button { openStore() } label: { Text("Retry", tableName: "PhoneTwin") }
            } else if opening != nil {
                ProgressView().opacity(showProgress ? 1 : 0).task {
                    try? await Task.sleep(for: .milliseconds(300))
                    if !Task.isCancelled { showProgress = true }
                }
            } else if let store, canAccess {
                if legacyData {
                    Text("Older lessons on this phone were not assigned to an account and have not been imported.", tableName: "PhoneTwinAccount")
                        .font(.caption).foregroundStyle(.secondary)
                }
                PhoneTwinProfileView(store: store, canAccess: { canAccess && self.store === store }, changed: { load(cursors) }, deleted: {
                    guard self.store === store else { return }
                    closeStore(saveDraft: false)
                    openStore()
                })
                .id("profile-\(ObjectIdentifier(store))")
                if paused { Text("Learning and recall are paused.", tableName: "PhoneTwin") }
                DeviceMemoryView(store: store, owner: scope, paused: paused, input: $memoryInput, lessonRevision: lessonRevision, canAccess: { canAccess && self.store === store }, preview: $preview) { load(cursors) }
                    .id("memory-\(ObjectIdentifier(store))")
                PhoneTwinImportView(store: store, paused: paused, canAccess: { canAccess && self.store === store }) { load(cursors) }
                    .id("import-\(ObjectIdentifier(store))")
                Text("This chat stays on your phone. Answer a question in the chat, approve that lesson, then send the same question to recall it.", tableName: "PhoneTwin")
                if hasOlder, let first = entries.first {
                    Button { load(cursors + [first.id]) } label: { Text("Older messages", tableName: "PhoneTwin") }
                }
                if !cursors.isEmpty {
                    Button { load(Array(cursors.dropLast())) } label: { Text("Newer messages", tableName: "PhoneTwin") }
                }
                ForEach(entries) { entry in
                    Section {
                        if let prompt = entry.prompt { Text(verbatim: prompt).font(.headline) }
                        Text(verbatim: entry.text)
                        if entry.canAnswer {
                            Button { setDraft(draft, replyingTo: entry.id, prompt: entry.text) } label: { Text("Answer this question", tableName: "PhoneTwin") }
                        }
                        if entry.candidate {
                            if !paused, let answer = entry.answer { PhoneTwinEditAnswer(initial: answer) { value in mutate { try $0.editAnswer(entry.id, answer: value) } } }
                            Button { mutate { try $0.approve(entry.id, enabled: !entry.approved) } } label: {
                                if entry.approved { Text("Withdraw lesson", tableName: "PhoneTwin") }
                                else { Text("Approve lesson", tableName: "PhoneTwin") }
                            }.disabled(paused && !entry.approved)
                        } else if let answer = entry.recalled {
                            LabeledContent { Text(verbatim: answer) } label: { Text("AI Twin", tableName: "PhoneTwin") }
                        }
                        if !paused, entry.id == entries.last?.id, !entry.candidate, entry.recalled == nil, entry.prompt == nil {
                            ForEach(Array(((try? store.references(for: entry.text, scope: "twin")) ?? []).enumerated()), id: \.offset) { _, source in
                                Text(verbatim: source.name).font(.caption).foregroundStyle(.secondary)
                                Text(verbatim: source.text)
                            }
                        }
                        Button(role: .destructive) {
                            if mutate({ try $0.remove(entry.id) }), replyTo == entry.id { setDraft(draft, replyingTo: nil, prompt: nil) }
                        } label: { Text("Delete message", tableName: "PhoneTwin") }
                    }
                }
                if replyTo != nil {
                    if let prompt { Text(verbatim: prompt) }
                    else { Text("Source question was deleted.", tableName: "PhoneTwin") }
                    Button { setDraft(draft, replyingTo: nil, prompt: nil) } label: { Text("Cancel reply", tableName: "PhoneTwin") }
                }
                if sensitive {
                    SecureField(text: draftBinding) { Text("Message", tableName: "PhoneTwin") }
                } else {
                    TextField(text: draftBinding, axis: .vertical) { Text("Message", tableName: "PhoneTwin") }
                }
                Button {
                    if mutate(latest: true, { _ = try $0.send(draft, replyingTo: replyTo) }) { draft = ""; replyTo = nil; prompt = nil }
                } label: { Text("Send", tableName: "PhoneTwin") }
                .disabled(paused || sensitive || (replyTo != nil && prompt == nil) || draft.utf16.count > 2000 || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .opacity(phase == .active ? 1 : 0)
        .privacySensitive()
        .onAppear {
            presented = true
            ProductAnalytics.log(.localTwin)
            openStore()
        }
        .onChange(of: phase) { _, next in
            if next == .background { closeStore() }
            if next == .active { openStore() }
        }
        .onChange(of: session.phoneTwinScope) { _, next in if next != scope { closeStore() } }
        .onDisappear { presented = false; closeStore() }
    }

    @MainActor private func openStore() {
        guard canAccess, phase == .active, store == nil, opening == nil else { return }
        failed = false
        showProgress = false
        opening = Task {
            defer { if !Task.isCancelled { opening = nil } }
            do {
                try Task.checkCancellation()
                let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
                let opened = try await PhoneTwinChatOpener.shared.open(path: scope.owner.database(in: support).path)
                guard !Task.isCancelled, canAccess, store == nil else { return }
                let saved = try opened.draft()
                legacyData = PhoneTwinOwner.hasUnassignedLegacyData(in: support)
                draft = saved.body
                replyTo = saved.parent
                prompt = saved.prompt
                store = opened
                load([])
            } catch {
                if !Task.isCancelled && canAccess { failed = true }
            }
        }
    }

    private var draftBinding: Binding<String> {
        Binding(get: { draft }, set: { if $0.utf16.count <= 2000 { setDraft($0, replyingTo: replyTo, prompt: prompt) } })
    }

    private func setDraft(_ body: String, replyingTo id: Int64?, prompt: String?) {
        guard canAccess else { return }
        draft = body
        replyTo = id
        self.prompt = prompt
        do { try store?.saveDraft(body, parent: id); sensitive = false }
        catch PhoneTwinContentError.sensitive { sensitive = true }
        catch { failed = true }
    }

    private func closeStore(saveDraft: Bool = true) {
        opening?.cancel()
        opening = nil
        preview = nil
        failed = false
        if !saveDraft || !presented || session.phoneTwinScope != scope { memoryInput = DeviceMemoryInput() }
        if saveDraft && session.phoneTwinScope == scope {
            do { try store?.saveDraft(draft, parent: replyTo) } catch { failed = true }
        }
        store = nil
        legacyData = false
        paused = false
        hasOlder = false
        sensitive = false
        entries = []
        cursors = []
        draft = ""
        replyTo = nil
        prompt = nil
    }

    private func load(_ pages: [Int64]) {
        lessonRevision &+= 1
        guard canAccess, let store else { return }
        do {
            paused = try store.profile().paused
            let page = try store.page(before: pages.last)
            entries = page.entries
            cursors = pages
            hasOlder = page.hasOlder
            failed = false
        } catch { entries = []; failed = true }
    }

    @discardableResult private func mutate(latest: Bool = false, _ change: (PhoneTwinChat) throws -> Void) -> Bool {
        guard canAccess, let store else { return false }
        do { try change(store); load(latest ? [] : cursors); return true }
        catch PhoneTwinContentError.sensitive { sensitive = true; return false }
        catch { failed = true; return false }
    }
}
