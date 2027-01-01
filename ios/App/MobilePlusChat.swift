import CompanionCore
import SwiftUI
import PhotosUI

struct MobilePlusEntry: Equatable {
    let scope: AccountWorkspaceScope
    let plan: MobilePlusPlan
}

struct PlusPoll: Hashable {
    let scope: AccountWorkspaceScope
    let refresh: UUID
}

enum MobilePlusAvailability {
    case active(MobilePlusEntry), inactive, unavailable
}

struct MobilePlusRetry: View {
    let retry: () -> Void
    var body: some View {
        VStack {
            Text("Balance and usage are unavailable. Try refreshing.", tableName: "StartupBotMobile")
            Button("Refresh", action: retry)
        }
    }
}

extension Session {
    func managedSnapshotIdentity(for id: String) -> AccountWorkspaceIdentity? {
        guard status == .live, state.planOnly, accountWorkspaceScope == nil,
              let identity = accountWorkspaceIdentity, identity.connectionID == id else { return nil }
        return identity
    }

    func checkMobilePlus(_ scope: AccountWorkspaceScope) async -> MobilePlusAvailability {
        let result = await readMobilePlus(scope)
        guard !Task.isCancelled, accountWorkspaceScope == scope else { return .unavailable }
        switch result {
        case .active(let entry):
            if mobilePlusDraft?.verified(for: entry.plan) == nil { mobilePlusDraft = nil }
        case .inactive: mobilePlusDraft = nil
        case .unavailable: break
        }
        return result
    }

    func readMobilePlus(_ scope: AccountWorkspaceScope) async -> MobilePlusAvailability {
        do {
            let entry = try await mobilePlus(scope)
            guard !Task.isCancelled, accountWorkspaceScope == scope else { return .unavailable }
            return entry.map(MobilePlusAvailability.active) ?? .inactive
        } catch { return .unavailable }
    }

    func mobilePlus(_ scope: AccountWorkspaceScope) async throws -> MobilePlusEntry? {
        guard let connection,
              AIPlanLink.matchesGateway(connection, origin: MobileChatButton.connection?.activeEndpoint?.url)
        else { return nil }
        return try await accountWorkspaceRequest(scope) { client in
            let result = try await client.mobilePlusStatus(beforeDispatch: workspaceDispatch(scope))
            return result.map { MobilePlusEntry(scope: scope, plan: $0) }
        }
    }
}

struct PlanOnlyChat: View {
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var phase
    let connectionID: String
    @State private var entry: MobilePlusEntry?
    @State private var checked: AccountWorkspaceIdentity?
    @State private var failed: AccountWorkspaceScope?
    @State private var refresh = UUID()

    var body: some View {
        let identity = session.accountWorkspaceIdentity
        let scope = phase == .active ? session.accountWorkspaceScope : nil
        Group {
            if let checked, checked == identity {
                AccountUsageView(connectionID: connectionID, fromChat: true,
                                 activated: entry.flatMap { $0.scope.identity == checked ? $0 : nil },
                                 plusUnavailable: failed?.identity == checked)
                    .toolbar {
                        if let failed, failed == scope {
                            ToolbarItem(placement: .topBarTrailing) {
                                Button {
                                    refresh = UUID()
                                } label: {
                                    Label("Refresh", systemImage: "arrow.clockwise")
                                }
                            }
                        }
                    }
            } else if let entry, entry.scope.identity == identity {
                MobilePlusChat(entry: entry)
            } else if scope != nil {
                ProgressView()
            } else {
                Text("Not connected")
            }
        }
        .onChange(of: phase == .active ? session.managedSnapshotIdentity(for: connectionID) : nil,
                  initial: true) { _, owner in
            // A cached balance is not an authorization grant.
            if let owner, entry?.scope.identity != owner { checked = owner }
        }
        .task(id: scope.map { PlusPoll(scope: $0, refresh: refresh) }) {
            guard let scope, scope.identity.connectionID == connectionID, entry?.scope.identity != identity else { return }
            await PlanActivation.observe(while: {
                phase == .active && scope == session.accountWorkspaceScope
            }, read: { await session.checkMobilePlus(scope) }, needsRetry: { value in
                switch value {
                case .unavailable:
                    failed = scope
                    checked = scope.identity
                    return true
                case .active(let entry):
                    failed = nil
                    self.entry = entry
                case .inactive:
                    failed = nil
                    entry = nil
                    checked = scope.identity
                }
                return entry == nil
            })
        }
    }
}

private extension MobilePlusPlan {
    var balancePending: Bool { reconciling || settling || receiptReview }
    var pendingLabel: LocalizedStringKey { receiptReview ? "Usage under review." : "Pending reservation" }
}

struct MobilePlusBalance: View {
    static func percentage(_ remaining: Double, locale: Locale) -> String {
        let tiny = remaining > 0 && remaining < 0.01
        let fraction = (tiny ? 0.01 : remaining) / 100
        let value = fraction.formatted(.percent.locale(locale).precision(.fractionLength(0...2)))
        return tiny ? "\u{2066}<\(value)\u{2069}" : value
    }

    let plan: MobilePlusPlan
    @Environment(\.locale) private var locale
    var body: some View {
        Section {
            if plan.balancePending {
                Text(plan.pendingLabel, tableName: "StartupBotMobile")
            } else {
                LabeledContent {
                    Text(verbatim: Self.percentage(plan.remaining, locale: locale))
                } label: { Text("Available for AI", tableName: "StartupBotMobile") }
            }
            if let next = plan.next {
                LabeledContent("Next partial reset") {
                    Text(next, format: .dateTime.year().month().day().hour().minute().timeZone())
                }
            }
            LabeledContent {
                Text(plan.ends, format: .dateTime.year().month().day().hour().minute().timeZone())
            } label: {
                switch plan.autoRenew {
                case true?: Text("Auto-renews", tableName: "StartupBotMobile")
                case false?: Text("Expires without renewal", tableName: "StartupBotMobile")
                case nil: Text("Current period ends", tableName: "StartupBotMobile")
                }
            }
        } header: { Text(verbatim: plan.displayName) }
    }
}

/// No keys or conversation data are kept in a fallback choice.
private struct PlusAPIChoice: Equatable {
    let scope: AccountWorkspaceScope
    let source: ProviderHome.Source
    let model: String

    @MainActor static func current(_ session: Session, scope: AccountWorkspaceScope) -> Self? {
        let id = scope.identity.connectionID
        guard session.phoneTwinScope?.clientRevision == scope.identity.clientRevision,
              session.accountWorkspaceScope == scope,
              let binding = session.providerHomeScope, binding.connectionID == id,
              let credential = try? DirectKeychain(connectionID: id).read(),
              credential.provider.supportsChat(credential.model) else { return nil }
        return Self(scope: scope, source: .init(scope: binding, provider: credential.provider, credentialID: credential.id),
                    model: credential.model)
    }
}

struct MobilePlusChat: View {
    @Environment(\.hasHomeDraft) private var hasHomeDraft
    @EnvironmentObject private var rootHome: ProviderHome
    @StateObject private var apiHome = ProviderHome(transient: true)
    @State private var editorID = UUID()
    private var hasPaidEdits: Bool {
        !draft.isEmpty || !files.isEmpty || pending != nil || importing || importFailed || capturing
    }
    @State private var apiChoice: PlusAPIChoice?
    @State private var fallback: PlusAPIChoice?
    @State private var fallbackFailed = false
    @State private var dispatched = false
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var phase
    let entry: MobilePlusEntry
    @State private var verified: MobilePlusEntry?
    @State private var refresh = UUID()
    @State private var historyOwner: MobilePlusPlan?
    @State private var manualChoice: String?
    private var selected: String { plan?.selectedModel(manualChoice) ?? "" }
    @State private var draft = ""
    @State private var turns: [MobilePlusTurn] = []
    @State private var limitNotice: MobilePlusDetails?
    @State private var pending: UUID?
    @State private var active: UUID?
    @State private var partial = ""
    @State private var flight: Task<Void, Never>?
    @State private var loading = true
    @State private var lastEdit = Date.distantPast
    @State private var warmAt = Date.distantPast
    @State private var warmRequest = UUID()
    @FocusState private var composing: Bool
    @StateObject private var speech = SpeechDictation()
    @State private var settings = false
    @State private var files: [PendingMessageAttachment] = []
    @State private var fileOwner: MobilePlusPlan?
    @State private var documentPicker = false
    @State private var photoPicker = false
    @State private var photos: [PhotosPickerItem] = []
    @State private var importing = false
    @State private var importFailed = false
    @State private var rejectedForSize = false
    @State private var photoLimitReached = false
    @State private var attachmentRequest = UUID()
    @State private var failed = false
    private var capturing: Bool { speech.isListening || speech.isStarting }
    private var editable: Bool { active == nil && pending == nil && !importing && plan != nil }
    private var canSwitch: Bool {
        editable && !capturing && files.isEmpty && draft.isEmpty && !documentPicker && !photoPicker &&
            !importFailed && !hasHomeDraft && apiHome.active == nil
    }
    private var requestText: String {
        draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            ? String(localized: "Review file", table: "NativeFileReview") : draft
    }
    private var attachmentStatus: PlusAttachments.Status {
        guard let plan else { return .ready }
        if rejectedForSize { return .tooLarge }
        return PlusAttachments.status(files, plan: plan, request: requestText)
    }
    private var needsImageModel: Bool { photoCount > 0 && plan?.supportsImages(selected) == false }
    private var photoCount: Int { files.filter { $0.kind == .image }.count }

    private var scope: AccountWorkspaceScope? {
        guard phase == .active, entry.scope.identity == session.accountWorkspaceIdentity else { return nil }
        return session.accountWorkspaceScope
    }

    private var plan: MobilePlusPlan? {
        guard let verified, verified.scope == scope else { return nil }
        return (historyOwner ?? entry.plan).verifiedForDisplay(verified.plan)
    }

    private var ready: Bool {
        guard let plan else { return false }
        return editable && !settings && apiHome.active == nil && session.allowsAI && plan.canSend && plan.models.contains(selected)
    }

    private var canSend: Bool {
        ready && limitNotice == nil && !capturing && !documentPicker && !photoPicker && !importFailed && attachmentStatus == .ready && !needsImageModel &&
            draft.utf16.count <= 1000 && (!files.isEmpty || !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }

    var body: some View {
        Group {
            if entry.scope.identity != session.accountWorkspaceIdentity {
                Text("The workspace changed. Refresh and try again.")
            } else if plan != nil {
                chat
            } else if loading && scope != nil {
                ProgressView()
            } else {
                MobilePlusRetry { refresh = UUID() }.disabled(scope == nil)
            }
        }
        .privacySensitive()
        .navigationTitle(Text(verbatim: plan?.displayName ?? "StartupBot"))
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $settings, onDismiss: {
            if fallback != nil { refresh = UUID() }
        }) { planSettings }
        .sheet(isPresented: Binding(get: { apiHome.active != nil }, set: { if !$0 { apiHome.leave() } }),
               onDismiss: closeFallback) {
            if let source = apiHome.active, source.scope == session.providerHomeScope {
                NavigationStack {
                    ProviderHomeContent(source: source)
                        .navigationTitle(Text("API fallback", tableName: "DirectChat"))
                        .navigationBarTitleDisplayMode(.inline)
                }
                .modifier(PairingLinkConfirmation(editorID: nil))
                .environmentObject(apiHome)
            }
        }
        .sheet(isPresented: $documentPicker) {
            MobileTextImportSheet(addNamed: { name, text in
                guard let plan, let fileOwner, plan.sharesHistory(with: fileOwner), editable else { throw CancellationError() }
                let item = PendingMessageAttachment(data: Data(text.utf8), name: name, mime: "text/plain", kind: .file)
                guard PlusAttachments.status(files + [item], plan: plan) != .invalid else { throw MobileTextDraft.Problem.invalidFile }
                files.append(item)
                limitNotice = nil
                importFailed = false
                documentPicker = false
            })
            .opacity(plan == nil ? 0 : 1)
            .accessibilityHidden(plan == nil)
            .allowsHitTesting(plan != nil)
        }
        .photosPicker(isPresented: $photoPicker, selection: $photos,
                      maxSelectionCount: max(1, PlusAttachments.maximumItems - photoCount),
                      matching: .images, preferredItemEncoding: .current)
        .onChange(of: photos) { _, items in
            guard !items.isEmpty else { return }
            photos = []
            importPhotos(items)
        }
        .onReceive(speech.$transcript.dropFirst()) { value in
            guard speech.isListening, !value.isEmpty, editable, session.allowsAI, !settings else { return }
            let dictated = Dictation.draft(base: speech.base, transcript: value)
            if dictated != draft { limitNotice = nil }
            draft = dictated
        }
        .onChange(of: hasPaidEdits, initial: true) { _, dirty in
            session.setPaidEditor(editorID, owner: entry.scope.identity, dirty: dirty)
        }
        .onDisappear {
            session.setPaidEditor(editorID, owner: entry.scope.identity, dirty: false)
            closeFallback()
            interrupt()
            guard let historyOwner, entry.scope.identity == session.accountWorkspaceIdentity else { return }
            session.mobilePlusDraft = MobilePlusDraft(owner: historyOwner, text: draft, files: files, model: manualChoice,
                pending: pending, dispatched: dispatched, turns: turns, importFailed: importFailed || importing,
                limitNotice: limitNotice)
        }
        .onChange(of: session.accountWorkspaceScope) { _, _ in
            fallback = nil
            if apiHome.active?.scope != session.providerHomeScope { apiHome.leave() }
            interrupt()
        }
        .onChange(of: phase) { _, phase in
            guard phase != .active else { return }
            fallback = nil
            // iOS temporarily deactivates the scene while asking for microphone access.
            if phase == .background || !speech.isStarting || speech.isListening { interrupt() }
        }
        .onChange(of: session.allowsAI) { _, allowed in
            if !allowed { fallback = nil; interrupt() }
        }
        .task(id: scope.map { PlusPoll(scope: $0, refresh: refresh) }) {
            guard let scope else { return }
            await poll(scope)
        }
        .onChange(of: canSwitch) { _, idle in
            if idle, fallback != nil, !settings, !dispatched { refresh = UUID() }
        }
        .onChange(of: selected) { _, value in
            guard !value.isEmpty && ready else { return }
            warmAt = .distantPast
            warmRequest = UUID()
        }
        .task(id: warmRequest) { await prepare() }
    }

    private var chat: some View {
        ScrollViewReader { scroll in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: CompanionSpacing.row) {
                    if turns.isEmpty && active == nil && selected.isEmpty && plan != nil {
                        Text("Choose a model for this thread").foregroundStyle(.secondary)
                    }
                    ForEach(turns) { turn in
                        question(turn.question)
                        if !turn.attachmentNames.isEmpty {
                            Text(verbatim: turn.attachmentNames.joined(separator: " · "))
                                .font(CompanionType.detail).foregroundStyle(.secondary)
                                .frame(maxWidth: .infinity, alignment: .trailing)
                        }
                        KenReading(source: turn.answer)
                        notices(turn.details)
                    }
                    if let limitNotice {
                        notices(limitNotice, withoutText: true)
                    }
                    if active != nil {
                        question(draft)
                        if partial.isEmpty { ProgressView() }
                        else { Text(verbatim: partial).textSelection(.enabled) }
                    }
                    if pending != nil && active == nil {
                        Text("Delivery unconfirmed. Check usage before starting again.", tableName: "StartupBotMobile")
                    }
                    Color.clear.frame(height: 1).id("plus-tail")
                }
                .padding(.horizontal, CompanionLayout.listInset)
                .padding(.vertical, CompanionSpacing.small)
            }
            .onChange(of: partial) { _, _ in scroll.scrollTo("plus-tail", anchor: .bottom) }
            .onChange(of: active, initial: true) { _, _ in scroll.scrollTo("plus-tail", anchor: .bottom) }
            .scrollDismissesKeyboard(.interactively)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { composer }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    composing = false
                    speech.stop()
                    apiChoice = scope.flatMap { PlusAPIChoice.current(session, scope: $0) }
                    if fallback != apiChoice { fallback = nil }
                    settings = true
                } label: { Image(systemName: "gearshape") }
                .accessibilityLabel("Settings")
                .disabled(plan == nil || active != nil || importing)
            }
            if dispatched || !turns.isEmpty || pending != nil {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("New thread", systemImage: "plus") {
                        turns.removeAll()
                        pending = nil
                        failed = false
                        limitNotice = nil
                        partial = ""
                        fallback = nil
                        fallbackFailed = false
                        dispatched = false
                        manualChoice = nil
                    }.disabled(active != nil || importing || capturing)
                }
            }
        }
    }

    private func question(_ text: String) -> some View {
        Text(verbatim: text).textSelection(.enabled)
            .padding(CompanionLayout.bubbleInset)
            .background(.tint.opacity(0.10), in: RoundedRectangle(cornerRadius: CompanionSpacing.row))
            .frame(maxWidth: .infinity, alignment: .trailing)
    }

    private var recentModels: [String] {
        var seen = Set([PlanModelGroup.auto])
        let recent = [limitNotice?.model].compactMap { $0 } + turns.reversed().map(\.details.model)
        return recent.filter { seen.insert($0).inserted }
    }

    private var planSettings: some View {
        NavigationStack {
            List {
                if let plan {
                    MobilePlusBalance(plan: plan)
                    let ids = recentModels
                    if !ids.isEmpty {
                        Section("Model") {
                            ForEach(ids, id: \.self) { model in
                                VStack(alignment: .leading) {
                                    Text(verbatim: PlanModelGroup.label(model))
                                    if PlanModelGroup.label(model) != model {
                                        Text(verbatim: model).font(CompanionType.detail).foregroundStyle(.secondary)
                                    }
                                }
                            }
                        }
                    }
                    if let apiChoice, apiChoice.scope == scope, canSwitch || (!dispatched && fallback == apiChoice) {
                        if dispatched {
                            Text(verbatim: [String(localized: "New thread"), String(localized: "Settings"),
                                            String(localized: "API fallback", table: "DirectChat")].joined(separator: " › "))
                                .font(CompanionType.detail).foregroundStyle(.secondary)
                        } else {
                            Section {
                                Toggle(isOn: Binding(get: { fallback == apiChoice }, set: { enabled in
                                    fallbackFailed = false
                                    fallback = enabled && !dispatched && session.allowsAI && canSwitch &&
                                        apiChoice == PlusAPIChoice.current(session, scope: apiChoice.scope) ? apiChoice : nil
                                })) {
                                    Text("API fallback", tableName: "DirectChat")
                                    Text(verbatim: apiChoice.source.provider.rawValue + " · " + apiChoice.model)
                                }
                                .disabled(fallback == nil && (!session.allowsAI || !canSwitch))
                                .accessibilityIdentifier("plus-api-fallback")
                            } footer: {
                                Text("For this chat only. When your plan runs out, open a new API chat before sending. Nothing is forwarded. API charges may apply.", tableName: "DirectChat")
                            }
                        }
                    }
                    Section {
                        DirectChatButton()
                        NavigationLink { AIConnections().id(session.clientRevision) } label: {
                            Text("Connect AI", tableName: "DirectChat")
                        }
                        NavigationLink { ConnectedComputersView() } label: { Text("Computers") }
                    }.disabled(!canSwitch)
                }
            }
            .privacySensitive()
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { settings = false } } }
        }
    }

    @ViewBuilder
    private func notices(_ details: MobilePlusDetails, withoutText: Bool = false) -> some View {
        if details.historyTruncated {
            Text("Some earlier messages did not fit in the context for this reply.", tableName: "StartupBotMobile")
                .font(CompanionType.detail).foregroundStyle(.secondary)
        }
        if details.truncated {
            if withoutText {
                Text("The model reached its limit before returning any text.", tableName: "StartupBotMobile")
            } else {
                Text("The reply reached its length limit.", tableName: "StartupBotMobile")
                    .font(CompanionType.detail).foregroundStyle(.secondary)
            }
        }
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: CompanionSpacing.small) {
            if !session.allowsAI {
                NavigationLink { PrivacySettingsView() } label: {
                    Text("Allow AI sharing in Privacy first.", tableName: "NativeFileReview")
                }
            }
            if let plan {
                if !plan.canSend {
                    Text(plan.balancePending ? plan.pendingLabel : "Your entire allowance is used or reserved.",
                         tableName: "StartupBotMobile")
                }
                if let manualChoice, !plan.models.contains(manualChoice) {
                    Text("This model is no longer listed. Choose another model.", tableName: "StartupBotMobile")
                }
                PlanModelPicker(models: plan.models, selected: selected, enabled: editable && !capturing,
                                canClear: false) { model in
                    guard active == nil, plan.models.contains(model) else { return }
                    if selected != model { limitNotice = nil }
                    manualChoice = model
                }
            }
            if !files.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack {
                        ForEach(files) { file in
                            PendingAttachmentChip(attachment: file) {
                                guard editable else { return }
                                files.removeAll { $0.id == file.id }
                                limitNotice = nil
                                importFailed = false
                            }
                            .disabled(!editable)
                        }
                    }
                }
            }
            if needsImageModel {
                Text("Choose a model that supports images.", tableName: "DirectChat").font(CompanionType.detail)
            }
            if importing { ProgressView("Preparing attachments…") }
            if importFailed || attachmentStatus != .ready {
                HStack {
                    if (importFailed && photoLimitReached) || attachmentStatus == .tooLarge {
                        Text("Attachments exceed the limit. Remove a file or use smaller photos.", tableName: "DirectChat")
                            .font(CompanionType.detail)
                    } else {
                        Text("Couldn't open that file. Try again.").foregroundStyle(.red)
                    }
                    if importFailed { Button("OK") { importFailed = false } }
                }
            }
            if fallbackFailed { Text("Check your API key and model ID.", tableName: "DirectChat").foregroundStyle(.red) }
            if failed { Text("Couldn't send this message. Try again.").foregroundStyle(.red) }
            if let error = speech.error { Text(error).font(CompanionType.detail) }
            PhoneComposerBar(
                draft: Binding(get: { draft }, set: { value in
                    if value != draft { limitNotice = nil }
                    draft = value
                }), focused: $composing, prefix: "plus-chat", sending: active != nil,
                capturing: capturing, starting: speech.isStarting, editable: editable, canSend: canSend,
                canDictate: editable && session.allowsAI && plan != nil, cancel: interrupt,
                dictate: {
                    guard editable, session.allowsAI, let owner = scope, let grant = plan else { return }
                    if capturing { speech.finish(); return }
                    speech.toggle(capturing: draft) {
                        guard session.accountWorkspaceScope == owner, session.allowsAI, !settings,
                              editable, grant.verifiedForDisplay(self.plan) != nil else { return .cancelled }
                        return .ready
                    }
                }, send: send
            ) { attachmentButton }
            .onChange(of: files) { _, _ in rejectedForSize = false }
            .onChange(of: manualChoice) { _, _ in rejectedForSize = false }
            .onChange(of: draft) { _, value in
                rejectedForSize = false
                failed = false
                guard ready, !value.isEmpty else { return }
                lastEdit = .now
                if Date.now.timeIntervalSince(warmAt) >= 8 { warmRequest = UUID() }
            }
            if draft.utf16.count > 900 {
                Text(verbatim: "\(draft.utf16.count) / 1000").font(CompanionType.detail)
            }
        }
        .font(CompanionType.content)
        .padding(.horizontal, CompanionSpacing.row)
        .padding(.vertical, CompanionSpacing.tight)
        .background(.regularMaterial)
    }

    @ViewBuilder private var attachmentButton: some View {
        if let plan, plan.attachments || plan.images {
            Menu {
                if plan.attachments {
                    Button("Add a document from Files", systemImage: "doc") {
                        composing = false
                        fileOwner = plan
                        documentPicker = true
                    }.disabled(files.count - photoCount >= PlusAttachments.maximumItems)
                }
                if plan.images {
                    Button("Add a photo to this message", systemImage: "photo.on.rectangle") {
                        composing = false
                        fileOwner = plan
                        photoPicker = true
                    }.disabled(photoCount >= PlusAttachments.maximumItems)
                }
            } label: {
                Image(systemName: "paperclip").frame(width: CompanionSpacing.tapTarget, height: CompanionSpacing.tapTarget)
            }
            .accessibilityLabel("More")
            .disabled(!editable || capturing)
        }
    }

    private func importPhotos(_ items: [PhotosPickerItem]) {
        guard let fileOwner, fileOwner.images, !importing, active == nil, pending == nil else { return }
        importing = true
        photoLimitReached = false
        let request = UUID()
        attachmentRequest = request
        Task { @MainActor in
            defer { if request == attachmentRequest { importing = false } }
            do {
                var result: [PendingMessageAttachment] = []
                for (index, item) in items.enumerated() {
                    guard request == attachmentRequest else { return }
                    guard let raw = try await item.loadTransferable(type: Data.self) else { throw URLError(.cannotDecodeContentData) }
                    result.append(try await plusPhoto(raw, name: "Photo " + String(photoCount + index + 1) + ".jpg"))
                }
                guard request == attachmentRequest, entry.scope.identity == session.accountWorkspaceIdentity,
                      fileOwner.sharesHistory(with: historyOwner ?? entry.plan) else { throw CancellationError() }
                guard PlusAttachments.status(files + result, plan: fileOwner) != .invalid else {
                    importFailed = true
                    return
                }
                files += result
                if !result.isEmpty { limitNotice = nil }
                importFailed = false
            } catch AttachmentImportError.tooLarge {
                if request == attachmentRequest { photoLimitReached = true; importFailed = true }
            } catch {
                if request == attachmentRequest { importFailed = true }
            }
        }
    }

    private func hideUnverifiedChat() {
        verified = nil
        composing = false
        settings = false
        fallback = nil
        documentPicker = false
        photoPicker = false
        speech.stop()
    }

    private func poll(_ owner: AccountWorkspaceScope) async {
        while !Task.isCancelled {
            if active == nil {
                loading = true
                let status = try? await session.mobilePlus(owner)
                guard !Task.isCancelled, scope == owner else { return }
                if active == nil {
                    loading = false
                    guard let status else { hideUnverifiedChat(); return }
                    if !status.plan.sharesHistory(with: historyOwner ?? entry.plan) {
                        turns.removeAll()
                        limitNotice = nil
                        manualChoice = nil
                        fallback = nil
                        fallbackFailed = false
                        rejectedForSize = false
                        dispatched = false
                        pending = nil
                        attachmentRequest = UUID()
                        importing = false
                        importFailed = false
                        failed = false
                        files.removeAll()
                        fileOwner = nil
                        documentPicker = false
                        photoPicker = false
                        settings = false
                        speech.stop()
                        draft = ""
                    }
                    if historyOwner == nil, let saved = session.mobilePlusDraft?.verified(for: status.plan) {
                        draft = saved.text
                        files = saved.files
                        manualChoice = saved.model
                        pending = saved.pending
                        dispatched = saved.dispatched
                        turns = saved.turns
                        photoLimitReached = false
                        importFailed = saved.importFailed
                        limitNotice = saved.limitNotice
                    }
                    session.mobilePlusDraft = nil
                    historyOwner = status.plan
                    verified = status
                    if let fallback { await openFallbackIfNeeded(fallback, status: status) }
                }
            }
            let interval: TimeInterval = plan?.balancePending == true && plan?.receiptReview != true ? 5 : 60
            let remaining = active == nil ? plan?.ends.timeIntervalSinceNow ?? interval : interval
            try? await Task.sleep(for: .seconds(min(interval, max(0, remaining))))
        }
    }

    private func openFallbackIfNeeded(_ choice: PlusAPIChoice, status: MobilePlusEntry) async {
        let owner = choice.scope
        func eligible(_ current: MobilePlusEntry) -> Bool {
            !Task.isCancelled && fallback == choice && !settings && !failed &&
                scope == owner && current.scope == owner && verified == status &&
                UIApplication.shared.applicationState == .active &&
                current.plan.permitsFallback(from: status.plan, idle: canSwitch,
                                             dispatched: dispatched, allowed: session.allowsAI)
        }
        guard eligible(status) else { return }
        let store = DirectKeychain(connectionID: owner.identity.connectionID)
        guard let key = try? store.read(), key.id == choice.source.credentialID,
              key.provider == choice.source.provider, key.model == choice.model,
              let listing = try? await DirectModelCatalog.read(key), listing.models.contains(choice.model) else {
            if eligible(status) { fallback = nil; fallbackFailed = true }
            return
        }
        guard eligible(status) else { return }
        let latest = try? await session.mobilePlus(owner)
        guard !Task.isCancelled, scope == owner, verified == status else { return }
        guard let latest, status.plan.verifiedForDisplay(latest.plan) != nil else {
            hideUnverifiedChat()
            return
        }
        guard eligible(latest), PlusAPIChoice.current(session, scope: owner) == choice else {
            verified = latest
            return
        }
        apiHome.update(choice.source.scope)
        guard apiHome.available == choice.source, eligible(latest) else { return }
        fallback = nil
        composing = false
        apiHome.enter(choice.source)
        rootHome.presentFallback(apiHome, in: session.providerHomeScope)
    }

    private func closeFallback() {
        rootHome.dismissFallback(apiHome, in: session.providerHomeScope)
    }

    private func interrupt() {
        speech.stop()
        flight?.cancel()
        flight = nil
        active = nil
        partial = ""
        verified = nil
        refresh = UUID()
    }

    private func prepare() async {
        guard let scope, let plan, plan.canPrepare else { return }
        let model = selected
        while !Task.isCancelled && ready && selected == model && self.scope == scope {
            warmAt = .now
            let result = try? await session.accountWorkspaceRequest(scope, requiresAI: true) { client in
                try await client.prepareMobilePlus(plan, model: model, beforeDispatch: {
                    try await MainActor.run {
                        guard self.scope == scope, ready, selected == model, UIApplication.shared.applicationState == .active
                        else { throw CancellationError() }
                    }
                })
            }
            guard result == true else { return }
            try? await Task.sleep(for: .milliseconds(8200))
            guard composing, !draft.isEmpty, lastEdit >= warmAt else { return }
        }
    }

    private func send() {
        guard canSend, let scope, let plan else { return }
        let text = requestText
        let attachments = files
        let priorDispatch = dispatched
        let submission = PlanSubmission(message: text, model: selected, chatting: true, retry: nil)
        failed = false
        limitNotice = nil
        active = submission.id
        composing = false
        warmRequest = UUID()
        partial = ""
        flight = Task { @MainActor in
            defer {
                if !Task.isCancelled && active == submission.id {
                    active = nil
                    flight = nil
                    verified = nil
                    partial = ""
                    refresh = UUID()
                }
            }
            let ticket = ProductAnalytics.startAI(.plus)
            var outcome: AIUsageEvent.Outcome?
            var reportedModel = submission.model
            defer {
                if let outcome, !Task.isCancelled, active == submission.id, self.scope == scope {
                    ProductAnalytics.finishAI(ticket, model: reportedModel, outcome: outcome)
                }
            }
            do {
                let response = try await session.accountWorkspaceRequest(scope, requiresAI: true) { client in
                    let authorized = session.chatAuthorization(for: client, approvedLiveRevision: scope.liveRevision)
                    let check: @MainActor @Sendable () throws -> Void = {
                        guard !Task.isCancelled, authorized(), self.scope == scope, active == submission.id,
                              UIApplication.shared.applicationState == .active else { throw CancellationError() }
                    }
                    return try await client.sendMobilePlus(plan, model: submission.model, text: submission.message,
                                                            id: submission.id, history: turns, attachments: attachments, beforeDispatch: {
                        try await MainActor.run {
                            try check()
                            guard self.plan == plan, plan.canSend, plan.models.contains(submission.model),
                                  files == attachments else { throw CancellationError() }
                            dispatched = true
                            pending = submission.id
                        }
                    }, onText: { delta in
                        try check()
                        partial += delta
                    })
                }
                guard !Task.isCancelled, active == submission.id, self.scope == scope else { return }
                pending = nil
                warmAt = .distantPast
                switch response {
                case .answer(let turn):
                    reportedModel = turn.details.model
                    outcome = turn.details.truncated ? .interrupted : .ok
                    files.removeAll()
                    turns.append(turn)
                    draft = ""
                case .lengthLimit(let details):
                    reportedModel = details.model
                    outcome = .interrupted
                    limitNotice = details
                }
                ProductAnalytics.log(.message)
            } catch MobilePlusDispatchError.tooLarge {
                guard !Task.isCancelled, active == submission.id, self.scope == scope else { return }
                dispatched = priorDispatch
                pending = nil
                rejectedForSize = true
            } catch MobilePlusDispatchError.expired {
                if active == submission.id { pending = nil; failed = true }
            } catch {
                if !Task.isCancelled && pending == nil && active == submission.id { failed = true }
            }
        }
    }
}
