import SwiftUI
import CompanionCore

struct DirectChatButton<Content: View>: View {
    let content: Content

    let initialProvider: DirectProvider?

    init(initialProvider: DirectProvider? = nil, @ViewBuilder label: () -> Content) {
        self.initialProvider = initialProvider
        content = label()
    }

    @EnvironmentObject private var session: Session
    @EnvironmentObject private var home: ProviderHome
    @State private var presented = false

    var body: some View {
        Button {
            guard let scope = session.providerHomeScope else { return }
            home.update(scope)
            if let saved = home.available, saved.scope == scope,
               initialProvider == nil || initialProvider == saved.provider { home.enter(saved) }
            else { presented = true }
        } label: {
            content
        }
        .accessibilityIdentifier("direct-chat-open")
        .sheet(isPresented: $presented) {
            DirectChatView(store: DirectKeychain(connectionID: session.connection?.id), initialProvider: initialProvider)
                .id(session.connection?.id)
        }
        .onChange(of: session.providerHomeScope) { _, _ in presented = false }
    }
}

extension DirectChatButton where Content == DirectChatLabel {
    init() { self.init { DirectChatLabel() } }
}

struct DirectChatLabel: View {
    var body: some View {
        Label {
            Text("API key", tableName: "DirectChat")
                .fixedSize(horizontal: false, vertical: true)
        } icon: {
            Image(systemName: "key")
        }
        .frame(maxWidth: .infinity)
    }
}

struct DirectChatView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @State private var provider = DirectProvider.openAI
    @State private var selection = DirectModelSelection(.openAI)
    private var model: String { selection.value }
    @State private var newKey = ""
    @State private var catalog = DirectModelCatalog()
    @State private var savedCatalog = DirectModelCatalog()
    @State private var discovery: Task<Void, Never>?
    @State private var catalogError: DirectChatError?
    @FocusState private var composing: Bool
    private enum SetupInput { case key, model }
    @FocusState private var setupInput: SetupInput?
    @State private var savedID: UUID?
    @State private var editing = true
    @State private var modelOnly = false
    @State private var choosingModel = false
    @State private var transcript = DirectTranscript()
    private var messages: [DirectMessage] { transcript.visible }
    @State private var operation: Task<Void, Never>?
    @State private var error: DirectChatError?
    @State private var confirmChange = false
    @State private var confirmSend = false
    @State private var agentReview: AccountBatchReview?
    @State private var agentNotice: Text?
    @State private var confirmDelete = false
    @State private var brokenID: UUID?
    @State private var confirmRemoveInvalid = false
    @State private var confirmClose = false
    @State private var editorID = UUID()
    @State private var confirmClear = false
    let store: DirectKeychain
    var inHome: ProviderHome.Source? = nil
    var initialProvider: DirectProvider? = nil
    var detectOnEntry = false
    @State private var chosenProvider: DirectProvider?
    @State private var replacingDetectedKey = false
    private var confirmProvider: Bool { detectOnEntry || replacingDetectedKey }
    private var keyProvider: DirectProvider? {
        DirectProvider.detected(in: newKey) ?? chosenProvider
    }
    private var providerReady: Bool {
        !editing || modelOnly || !confirmProvider || keyProvider == provider
    }
    @EnvironmentObject private var home: ProviderHome
    @EnvironmentObject private var session: Session
    @State private var showPrivacy = false
    @StateObject private var speech: SpeechDictation
    let canDictate: Bool

    init(store: DirectKeychain, inHome: ProviderHome.Source? = nil, initialProvider: DirectProvider? = nil,
         detectOnEntry: Bool = false, speech: SpeechDictation? = nil, canDictate: Bool = true) {
        self.store = store
        self.inHome = inHome
        self.initialProvider = initialProvider
        self.detectOnEntry = detectOnEntry
        self.canDictate = canDictate
        _speech = StateObject(wrappedValue: speech ?? SpeechDictation())
    }

    private var composerVisible: Bool {
        canDictate && !editing && !choosingModel && !showPrivacy && !confirmClose && !confirmClear && !confirmDelete
    }
    private var capturing: Bool { speech.isStarting || speech.isListening }
    @Environment(\.locale) private var locale
    @Environment(\.colorScheme) private var scheme
    private var sharingAllowed: Bool { session.connection == nil || session.allowsAI }

    private var draft: String {
        get {
            guard let inHome, inHome.scope == session.providerHomeScope else { return "" }
            return home.draft(for: inHome)
        }
        nonmutating set {
            guard let inHome, inHome.scope == session.providerHomeScope else { return }
            home.setDraft(newValue, for: inHome)
        }
    }
    private var localChanges: Bool { !messages.isEmpty || !newKey.isEmpty }
    private var dirty: Bool { !draft.isEmpty || localChanges }
    private var disclosure: Text {
        let terms = Text("Your provider receives this conversation and may charge you. No StartupBot credits are used.", tableName: "DirectChat")
        guard provider == .openRouter else { return terms }
        return terms + Text(verbatim: " ") + Text("OpenRouter also forwards this conversation to the model provider.", tableName: "DirectChat")
    }
    private var storage: Text {
        Text("Only this device stores your key in Keychain. Closing this chat clears the conversation and draft.", tableName: "DirectChat")
    }
    private var destination: Text { Text(verbatim: "\(provider.rawValue) · \(model)") }

    var body: some View {
        page
        .safeAreaInset(edge: .top, spacing: 0) {
            if inHome == nil {
                ZStack {
                    Text("API key", tableName: "DirectChat")
                        .font(CompanionType.title)
                        .padding(.horizontal, CompanionSpacing.primaryControl)
                        .accessibilityAddTraits(.isHeader)
                    HStack {
                        exitButton
                        Spacer()
                    }
                }
                .padding(.horizontal, CompanionSpacing.small)
                .frame(minHeight: CompanionSpacing.primaryControl)
                .background(.bar)
            }
        }
        .sheet(isPresented: $choosingModel) {
            let options = catalog.options(provider)
            let custom = String(localized: "Model ID", table: "DirectChat", locale: locale)
            NavigationStack {
                ModelSearchList(choices: [ModelChoice(id: "", label: custom)] + options.map { ModelChoice(id: $0, label: $0) },
                                offered: Set(options + [""]),
                                selected: Binding(get: { selection.preset }, set: { selection.select($0) }), showRates: false)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            SheetCloseButton { choosingModel = false }
                        }
                    }
            }
            .privacySensitive()
        }
        .alert(Text("Discard unsaved changes?", tableName: "StartupBotMobile"), isPresented: $confirmClose) {
            Button(role: .destructive, action: exit) { Text("Discard changes", tableName: "StartupBotMobile") }
            Button("Cancel", role: .cancel) {}
        } message: { storage }
        .modifier(PairingLinkConfirmation(editorID: editorID))
        .privacySensitive()
        .opacity(phase == .active ? 1 : 0)
        .interactiveDismissDisabled(dirty)
        .onChange(of: localChanges, initial: true) { _, changes in
            if inHome == nil { home.setEditorDirty(changes, editorID: editorID); return }
            guard let inHome, inHome.scope == session.providerHomeScope else { return }
            home.setLocalChanges(changes, for: inHome)
        }
        .onAppear {
            if savedID == nil && newKey.isEmpty { load() }
            else { updateSavedModels() }
        }
        .onChange(of: newKey) { previous, input in
            guard editing, !modelOnly else { return }
            chosenProvider = nil
            if DirectProvider.detected(in: previous) != nil { replacingDetectedKey = true }
            resetCatalog()
            error = nil
            guard let detected = DirectProvider.detected(in: input), detected != provider else { return }
            provider = detected
            selection = DirectModelSelection(detected)
        }
        .task(id: phase) {
            guard phase == .active, inHome != nil else { return }
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(900)) } catch { return }
                updateSavedModels(force: true)
            }
        }
        .onChange(of: phase) { _, phase in
            if phase != .active {
                confirmSend = false
                agentReview = nil
                cancelRefresh()
                if phase == .background || speech.isListening { speech.stop() }
            }
            else { updateSavedModels() }
        }
        .onChange(of: sharingAllowed) { _, allowed in
            if !allowed { cancelSend(); confirmSend = false; speech.stop() }
        }
        .onChange(of: composerVisible) { _, visible in
            if !visible { speech.stop() }
        }
        .onReceive(speech.$transcript.dropFirst()) { text in
            guard composerVisible, speech.isListening, !text.isEmpty, phase == .active, let inHome, inHome == home.active,
                  inHome.scope == session.providerHomeScope, operation == nil else { return }
            draft = Dictation.draft(base: speech.base, transcript: text)
        }
        .onDisappear {
            agentReview = nil
            speech.stop()
            cancelRefresh()
            cancelSend()
            if inHome == nil { home.setEditorDirty(false, editorID: editorID); resetCatalog(); newKey = "" }
        }
    }

    @ViewBuilder private var exitButton: some View {
        if inHome == nil {
            SheetCloseButton(close: requestExit).accessibilityIdentifier("direct-chat-close")
        } else {
            Button(action: requestExit) {
                if session.connection == nil { Text("Sign up or sign in", tableName: "StartupBotMobile") }
                else { Text(verbatim: "StartupBot") }
            }
            .accessibilityIdentifier("home-account-source")
        }
    }

    private func requestExit() {
        cancelRefresh()
        if dirty { confirmClose = true } else { exit() }
    }

    private func exit() {
        operation?.cancel()
        if inHome != nil { home.leave() } else { dismiss() }
    }

    private var page: some View {
            ScrollViewReader { reader in
                Form {
                    if editing {
                        setup
                    } else {
                        controls
                        ForEach(messages) { message in
                            VStack(alignment: .leading, spacing: 6) {
                                if transcript.boundaries.contains(message.id) {
                                    Label("New thread", systemImage: "text.bubble").font(.subheadline.weight(.semibold))
                                }
                                Group {
                                    if message.fromUser { Text("You", tableName: "DirectChat") }
                                    else { Text(verbatim: provider.rawValue) }
                                }.font(CompanionType.detail.bold()).foregroundStyle(.secondary)
                                if message.fromUser {
                                    Text(verbatim: message.text).font(CompanionType.content).textSelection(.enabled)
                                } else {
                                    MarkdownText(source: message.text, preserveLineBreaks: true) { url in
                                        url.scheme?.lowercased() == "https" && url.host != nil ? .systemAction(url) : .discarded
                                    }.textSelection(.enabled)
                                }
                            }
                            .accessibilityElement(children: .combine)
                            .id(message.id)
                        }
                    }
                    if let error = error ?? catalogError {
                        errorText(error).foregroundStyle(.red).id("error")
                    }
                }
                .scrollDismissesKeyboard(.interactively)
                .onChange(of: messages.last?.id) { _, id in
                    if let id { reader.scrollTo(id, anchor: .top) }
                }
                .onChange(of: error ?? catalogError) { _, value in
                    if value != nil { reader.scrollTo("error") }
                }
            }
            .safeAreaInset(edge: .bottom) {
                if !editing && inHome != nil {
                    composer
                }
            }
            .sheet(isPresented: $showPrivacy) {
                NavigationStack {
                    PrivacySettingsView()
                        .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { showPrivacy = false } } }
                }
            }
    }

    @ViewBuilder private var keyField: some View {
        if !modelOnly {
            SecureField(text: $newKey) {
                if savedID == nil { Text("API key", tableName: "DirectChat") }
                else { Text("New API key", tableName: "DirectChat") }
            }
            .accessibilityIdentifier("direct-chat-key")
            .focused($setupInput, equals: .key)
            .submitLabel(.done)
            .onSubmit { setupInput = nil }
            .privacySensitive()
        }
    }

    @ViewBuilder private var modelField: some View {
        let custom = String(localized: "Model ID", table: "DirectChat", locale: locale)
        Button { choosingModel = true } label: {
            HStack {
                LabeledContent("Model") {
                    Text(verbatim: selection.preset.isEmpty ? custom : selection.preset)
                        .foregroundStyle(Color.primary.opacity(0.78))
                }
                Image(systemName: "chevron.forward").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
            }
            .frame(minHeight: CompanionSpacing.tapTarget)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityValue(Text(verbatim: selection.preset.isEmpty ? custom : selection.preset))
        .accessibilityIdentifier("direct-chat-model-picker")
        .onChange(of: selection.preset) { _, _ in error = nil }
        if !model.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && unavailableModel && error == nil && catalogError == nil {
            Text("This model is no longer listed. Choose another model.", tableName: "StartupBotMobile").foregroundStyle(Color.primary.opacity(0.82))
        }
        if selection.preset.isEmpty {
            TextField(text: $selection.custom, prompt: Text(verbatim: provider.example)) {
                Text("Model ID", tableName: "DirectChat")
            }.accessibilityIdentifier("direct-chat-model")
                .focused($setupInput, equals: .model)
        }
    }

    private var setup: some View {
        Section {
            if let brokenID {
                Button(role: .destructive) { confirmRemoveInvalid = true } label: {
                    Text("Delete key", tableName: "DirectChat")
                }
                .confirmationDialog(Text("Delete this key from this device?", tableName: "DirectChat"),
                                    isPresented: $confirmRemoveInvalid, titleVisibility: .visible) {
                    Button(role: .destructive) { removeInvalid(brokenID) } label: { Text("Delete key", tableName: "DirectChat") }
                    Button("Cancel", role: .cancel) {}
                }
            }
            keyField
            if confirmProvider && !modelOnly {
                if DirectProvider.detected(in: newKey) == nil && !newKey.isEmpty {
                    Menu {
                        ForEach(DirectProvider.allCases, id: \.self) { source in
                            Button {
                                if provider != source {
                                    resetCatalog()
                                    provider = source
                                    selection = DirectModelSelection(source)
                                }
                                chosenProvider = source
                                error = nil
                            } label: { Text(verbatim: source.rawValue) }
                        }
                    } label: {
                        HStack {
                            Text("Provider", tableName: "DirectChat")
                            Spacer()
                            if let chosenProvider { Text(verbatim: chosenProvider.rawValue) }
                            Image(systemName: "chevron.down")
                        }
                        .frame(minHeight: CompanionSpacing.tapTarget)
                        .contentShape(Rectangle())
                    }
                    .accessibilityIdentifier("direct-chat-choose-provider")
                }
            } else if !modelOnly {
                Picker(selection: Binding(get: { provider }, set: { value in
                    guard value != provider else { return }
                    resetCatalog()
                    provider = value
                    selection = DirectModelSelection(value)
                    newKey = ""
                    error = nil
                })) {
                    ForEach(DirectProvider.allCases, id: \.self) { value in Text(verbatim: value.rawValue).tag(value) }
                } label: { Text("Provider", tableName: "DirectChat") }
                .pickerStyle(.menu)
            } else { Text(verbatim: provider.rawValue) }
            if providerReady { modelField }
            if providerReady && (modelOnly || !newKey.isEmpty) {
                if !modelOnly {
                    Label {
                        HStack {
                            if DirectProvider.detected(in: newKey) == nil { Text("Provider", tableName: "DirectChat") }
                            else { Text("Automatic") }
                            Text(verbatim: provider.rawValue + " · " + (URL(string: provider.endpoint)?.host ?? ""))
                        }
                    } icon: { Image(systemName: DirectProvider.detected(in: newKey) == nil ? "questionmark.circle" : "key") }
                    .font(CompanionType.detail)
                    .accessibilityIdentifier("direct-chat-provider-destination")
                }
                Button { refreshModels() } label: {
                    HStack {
                        Label("Refresh", systemImage: "arrow.clockwise")
                        Text("Model")
                        if discovery != nil { ProgressView() }
                        else if let count = catalog.list?.count { Text(verbatim: "· " + String(count)) }
                    }
                }
                .accessibilityIdentifier("direct-chat-model-refresh")
                .disabled(discovery != nil || (!modelOnly && newKey.count < 8))
            }
            Button { save() } label: {
                if modelOnly { Text("Save") }
                else if savedID == nil { Text("Save key", tableName: "DirectChat") }
                else { Text("Replace key", tableName: "DirectChat") }
            }
            .accessibilityIdentifier("direct-chat-save")
            .confirmationDialog(Text("Changing the key or model clears the conversation.", tableName: "DirectChat"),
                                isPresented: $confirmChange, titleVisibility: .visible) {
                Button("Save", role: .destructive) { save(confirmed: true) }
                Button("Cancel", role: .cancel) {}
            } message: { storage }
            .disabled(!providerReady || brokenID != nil || discovery != nil || unavailableModel || (!modelOnly && newKey.isEmpty) || model.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            if savedID != nil { Button("Cancel") { if inHome == nil { dismiss() } else { load() } } }
        } footer: {
            VStack(alignment: .leading, spacing: 8) {
                storage
                disclosure
                if savedID != nil { Text("Changing the key or model clears the conversation.", tableName: "DirectChat") }
            }
            .foregroundStyle(Color.primary.opacity(0.78))
        }
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
    }

    private var controls: some View {
        Section {
            DisclosureGroup {
                Button { editModel() } label: {
                    Text("Model")
                }
                .accessibilityIdentifier("home-api-model")
                Button { resetCatalog(); editing = true; error = nil } label: {
                    Text("Replace key", tableName: "DirectChat")
                }
                Button(role: .destructive) { confirmDelete = true } label: {
                    Text("Delete key", tableName: "DirectChat")
                }
                .confirmationDialog(Text("Delete this key from this device?", tableName: "DirectChat"),
                                    isPresented: $confirmDelete, titleVisibility: .visible) {
                    Button(role: .destructive) { delete() } label: { Text("Delete key", tableName: "DirectChat") }
                    Button("Cancel", role: .cancel) {}
                } message: { Text("Changing the key or model clears the conversation.", tableName: "DirectChat") }
                if !messages.isEmpty {
                    Button(role: .destructive) { confirmClear = true } label: { Text("Clear chat", tableName: "DirectChat") }
                        .confirmationDialog(Text("Clear chat", tableName: "DirectChat"), isPresented: $confirmClear, titleVisibility: .visible) {
                            Button(role: .destructive) { transcript = DirectTranscript(); error = nil } label: { Text("Clear chat", tableName: "DirectChat") }
                            Button("Cancel", role: .cancel) {}
                        }
                }
                storage.font(CompanionType.detail).foregroundStyle(Color.primary.opacity(0.82))
            } label: {
                Text("API key", tableName: "DirectChat")
                    .accessibilityIdentifier("home-api-details")
            }
            if discovery != nil { ProgressView() }
            if unavailableModel && catalog.list?.isEmpty != true {
                Button { editModel() } label: {
                    Label { Text("This model is no longer listed. Choose another model.", tableName: "StartupBotMobile") } icon: { Image(systemName: "exclamationmark.triangle") }
                }
                    .accessibilityIdentifier("choose-current-model")
            }
            exitButton
        } footer: {
            disclosure.foregroundStyle(Color.primary.opacity(0.82))
        }
        .disabled(operation != nil)
    }

    private var agentCommand: AccountAgentBatch.Command {
        AccountAgentBatch.providerCommand(draft, mobileAccount: session.isMobileAccount)
    }

    private var composer: some View {
        let oversized = draft.utf8.count > 128_000
        let managing = agentCommand != .ordinary
        let canSend = !capturing && !oversized && (managing || (discovery == nil && !unavailableModel)) && !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return VStack(spacing: CompanionSpacing.tight) {
            if let agentNotice {
                agentNotice.font(CompanionType.detail)
            } else if managing {
                Text(verbatim: AgentDirectory.title).font(CompanionType.detail)
            } else {
                destination.font(CompanionType.detail).foregroundStyle(Color.primary.opacity(0.82))
                    .lineLimit(1).truncationMode(.middle)
                    .accessibilityLabel(destination)
                    .accessibilityIdentifier("home-api-recipient")
            }
            if let error = speech.error { Text(error).font(CompanionType.detail) }
            if !sharingAllowed && canSend && !managing {
                Button { showPrivacy = true } label: { ProductPrivacyCopy.sharing }
                    .accessibilityIdentifier("direct-chat-privacy")
            }
            if oversized {
                (Text("Message") + Text(verbatim: " · \(draft.utf8.count.formatted()) B > 128 000 B")).foregroundStyle(.red)
            }
            HStack(alignment: .bottom, spacing: CompanionSpacing.tight) {
                if composing {
                    Button { composing = false } label: {
                        Image(systemName: "keyboard.chevron.compact.down")
                            .frame(width: CompanionSpacing.tapTarget, height: CompanionSpacing.tapTarget)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel(Text("Hide keyboard", tableName: "ChiefAvatar"))
                }
                TextField("Message", text: Binding(get: { draft }, set: { draft = $0 }),
                          prompt: Text("Message").foregroundStyle(Color.primary.opacity(0.72)), axis: .vertical)
                .lineLimit(1...5).font(.body)
                .frame(minHeight: CompanionSpacing.tapTarget)
                .disabled(operation != nil || capturing)
                .focused($composing)
                .accessibilityIdentifier("direct-chat-draft")
            if operation != nil {
                ProgressView()
                Button("Cancel") { cancelSend() }.frame(minHeight: 44)
            } else {
                Button {
                    composing = false
                    guard composerVisible, phase == .active else { return }
                    if capturing { speech.finish() } else { speech.toggle(capturing: draft) }
                } label: {
                    Image(systemName: capturing ? "stop.fill" : "mic")
                        .frame(width: CompanionSpacing.tapTarget, height: CompanionSpacing.tapTarget)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel(capturing ? "Stop dictation" : "Start dictation")
                .accessibilityIdentifier("direct-chat-mic")
                Button {
                    if agentCommand != .ordinary { reviewAgents() }
                    else if sharingAllowed { confirmSend = true }
                    else { showPrivacy = true }
                } label: {
                    Image(systemName: "arrow.up")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(canSend ? Color.white : Color.secondary)
                        .frame(width: 34, height: 34)
                        .background(Circle().fill(canSend ? Color.accentColor : Color.secondary.opacity(0.16)))
                        .frame(width: CompanionSpacing.tapTarget, height: CompanionSpacing.tapTarget)
                        .contentShape(Rectangle())
                }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Text("Send"))
                    .disabled(!canSend)
                    .accessibilityIdentifier("direct-chat-send")
                    .alert(Text("Send this conversation?", tableName: "DirectChat"),
                           isPresented: $confirmSend) {
                        if messages.isEmpty || transcript.canIncludeHistory(draft) {
                            Button("Send") { send() }
                        }
                        if !messages.isEmpty {
                            Button { send(newThread: true) } label: {
                                Text("Send") + Text(verbatim: " · ") + Text("New thread")
                            }
                        }
                        Button("Cancel", role: .cancel) {}
                    } message: {
                        destination + Text(verbatim: "\n") + disclosure + sendFootprint
                    }
            }
            }
            .padding(.leading, composing ? CompanionSpacing.tight : CompanionSpacing.row)
            .padding(.trailing, CompanionSpacing.tight)
            .padding(.vertical, 3)
            .background(Color(uiColor: .systemBackground), in: RoundedRectangle(cornerRadius: 26))
            .overlay {
                RoundedRectangle(cornerRadius: 26).strokeBorder(
                    composing ? Color.accentColor.opacity(0.55) : Color.secondary.opacity(scheme == .dark ? 0.42 : 0.24))
                .allowsHitTesting(false)
            }
        }
        .padding(.horizontal, CompanionSpacing.row)
        .padding(.vertical, CompanionSpacing.tight)
        .background(.regularMaterial)
        .onChange(of: draft) { _, value in
            if !value.isEmpty { agentNotice = nil }
            agentReview = nil
        }
        .sheet(item: $agentReview) { review in
            AccountBatchConfirmation(review: review, confirm: { approveAgents(review) }, cancel: { agentReview = nil })
                .onChange(of: session.accountWorkspaceScope) { _, scope in
                    if scope != review.workspace { agentReview = nil }
                }
        }
    }

    private func currentHome(_ source: ProviderHome.Source, draftBytes: Data) -> Bool {
        !editing && phase == .active && inHome == source && home.active == source &&
            source.scope == session.providerHomeScope && savedID == source.credentialID &&
            draft.utf8.elementsEqual(draftBytes)
    }

    private func reviewAgents() {
        let bytes = Data(draft.utf8)
        guard operation == nil, agentReview == nil, let source = inHome, currentHome(source, draftBytes: bytes) else { return }
        composing = false
        error = nil
        agentNotice = nil
        let input = draft
        operation = Task { @MainActor in
            defer { operation = nil }
            do {
                let review = try await AccountBatchReview.prepareForHome(input, session: session, scope: source.scope)
                guard !Task.isCancelled, currentHome(source, draftBytes: bytes), review.matches(session) else { return }
                agentReview = review
            } catch {
                guard !Task.isCancelled, currentHome(source, draftBytes: bytes) else { return }
                agentNotice = Text("Unable to create", tableName: "AccountWorkspace")
            }
        }
    }

    private func approveAgents(_ review: AccountBatchReview) {
        guard agentReview?.id == review.id else { return }
        agentReview = nil
        let bytes = review.context.draft
        guard operation == nil, let source = inHome, currentHome(source, draftBytes: bytes), review.matches(session) else { return }
        operation = Task { @MainActor in
            defer { operation = nil }
            do {
                let pending = try await review.create(session) { currentHome(source, draftBytes: bytes) }
                guard !Task.isCancelled, currentHome(source, draftBytes: bytes), review.matches(session) else { return }
                draft = ""
                pending.acknowledge()
                agentNotice = Text("Done") + Text(verbatim: " · \(review.batch.count) AI Agents")
                Haptics.success()
                await session.refresh()
            } catch {
                if !Task.isCancelled, currentHome(source, draftBytes: bytes) {
                    agentNotice = Text("Creation not confirmed. Retry the same request.", tableName: "AccountWorkspace")
                }
            }
        }
    }

    private var sendFootprint: Text {
        let bytes = draft.utf8.count
        let one = bytes.formatted() + " B"
        if messages.isEmpty { return Text(verbatim: "\n") + Text("Message") + Text(verbatim: " · 1 · \(one)") }
        let fresh = Text(verbatim: "\n") + Text("New thread") + Text(verbatim: " · 1 · \(one)")
        guard transcript.canIncludeHistory(draft) else { return fresh }
        let total = (transcript.historyBytes + bytes).formatted() + " B"
        return Text(verbatim: "\n") + Text("Messages") + Text(verbatim: " · \(transcript.nextCount) · \(total)") + fresh
    }

    private func errorText(_ failure: DirectChatError) -> Text {
        switch failure {
        case .invalid, .refreshModels, .rejected: Text("Check your API key and model ID.", tableName: "DirectChat")
        case .unavailable: Text("Keychain unavailable. Try again.", tableName: "DirectChat")
        case .tooLong: Text("Message too long. Shorten it or clear the chat.", tableName: "DirectChat")
        case .cancelled: Text("Cancelled") + Text(verbatim: " · ") + disclosure
        case .incomplete: Text("Reply incomplete", tableName: "DirectChat")
        case .failed: Text("Couldn’t get a reply. Check your connection and provider account before retrying.", tableName: "DirectChat")
        }
    }

    private func cancelRefresh() {
        discovery?.cancel()
        discovery = nil
    }

    private func resetCatalog() {
        catalogError = nil
        cancelRefresh()
        catalog = DirectModelCatalog()
    }

    private var unavailableModel: Bool { !provider.supportsChat(model) || !catalog.canChoose(model) }

    private func editModel() {
        modelOnly = true
        editing = true
        error = nil
        updateSavedModels(force: true)
    }

    private func updateSavedModels(force: Bool = false) {
        guard let inHome, inHome == home.active, savedID == inHome.credentialID,
              inHome.scope == session.providerHomeScope, !editing || modelOnly,
              operation == nil, !confirmSend, force || catalog.needsRefresh() else { return }
        refreshModels(automatic: true)
    }

    private func refreshModels(automatic: Bool = false, saveAfterRefresh: Bool = false) {
        guard providerReady, discovery == nil, phase == .active, let scope = session.providerHomeScope else { return }
        if !automatic { error = nil; catalogError = nil }
        let fromStore = modelOnly || !editing
        let source = provider
        let input = newKey
        let requested = model
        let original = savedID
        discovery = Task { @MainActor in
            defer { if !Task.isCancelled { discovery = nil } }
            guard !Task.isCancelled, scope == session.providerHomeScope, provider == source, savedID == original,
                  input == newKey, providerReady else { return }
            do {
                var key = input
                if fromStore {
                    guard let saved = try store.read(), saved.id == savedID, saved.provider == provider
                    else { throw DirectChatError.unavailable }
                    key = saved.key
                }
                let credential = try DirectCredential(provider: provider, model: provider.example, key: key)
                let result = try await DirectModelCatalog.read(credential)
                guard !Task.isCancelled, phase == .active, credential.provider == provider, input == newKey,
                      scope == session.providerHomeScope, savedID == original, providerReady else { return }
                if fromStore {
                    guard let inHome, inHome == home.active, inHome.scope == session.providerHomeScope,
                          try store.read()?.id == savedID else { return }
                }
                catalog.replace(result.models)
                if fromStore { savedCatalog = catalog }
                let unchanged = model == requested
                selection.apply(result)
                catalogError = result.models.isEmpty ? .invalid : nil
                if saveAfterRefresh, unchanged, editing, modelOnly == fromStore, !confirmClose,
                   result.models.contains(model.trimmingCharacters(in: .whitespacesAndNewlines)), provider.supportsChat(model) {
                    persist(confirmed: false)
                }
            } catch {
                if !Task.isCancelled {
                    catalog.invalidate()
                    if fromStore { savedCatalog.invalidate() }
                    if error as? DirectChatError == .invalid {
                        catalog.replace([])
                        if fromStore { savedCatalog = catalog }
                    }
                    if !automatic || error as? DirectChatError == .invalid {
                        catalogError = error as? DirectChatError ?? .failed
                    }
                }
            }
        }
    }

    private func removeInvalid(_ id: UUID) {
        do {
            guard let scope = session.providerHomeScope,
                  store.service == DirectKeychain(connectionID: scope.connectionID).service,
                  try store.invalidID() == id else { throw DirectChatError.unavailable }
            try store.delete()
            brokenID = nil
            load()
        } catch { self.error = .unavailable }
    }

    private func load() {
        cancelRefresh()
        if inHome == nil || !newKey.isEmpty { resetCatalog() }
        replacingDetectedKey = false
        chosenProvider = nil
        newKey = ""
        modelOnly = false
        error = nil
        do {
            brokenID = try store.invalidID()
            if brokenID != nil { self.error = .invalid; return }
            let credential = try store.read()
            if savedID != credential?.id {
                savedCatalog = DirectModelCatalog()
                transcript = DirectTranscript()
            }
            if let credential, inHome == nil, initialProvider == nil || initialProvider == credential.provider {
                openHome(credential)
                return
            }
            if let inHome, credential?.id != inHome.credentialID {
                home.update(session.providerHomeScope)
                return
            }
            savedID = credential?.id
            if inHome != nil { catalog = savedCatalog; catalogError = savedCatalog.list?.isEmpty == true ? .invalid : nil }
            provider = initialProvider ?? credential?.provider ?? .openAI
            selection = DirectModelSelection(provider, saved: credential?.provider == provider ? credential?.model : nil)
            editing = credential == nil || initialProvider != nil
            if catalog.list?.contains(model) == true { selection.select(model) }
            updateSavedModels()
        } catch { self.error = .unavailable }
    }

    private func openHome(_ credential: DirectCredential, keeping draft: String = "") {
        guard let scope = session.providerHomeScope, store.service == DirectKeychain(connectionID: scope.connectionID).service else { return }
        home.update(scope)
        guard let saved = home.available, saved.credentialID == credential.id else { error = .unavailable; return }
        if inHome == nil { dismiss() }
        home.enter(saved, draft: draft)
    }

    private func save(confirmed: Bool = false) {
        guard providerReady, discovery == nil, !unavailableModel, phase == .active else { return }
        setupInput = nil
        if catalog.needsRefresh() {
            guard modelOnly || (try? DirectCredential(provider: provider, model: model, key: newKey)) != nil else {
                error = .invalid
                return
            }
            refreshModels(saveAfterRefresh: true)
            return
        }
        persist(confirmed: confirmed)
    }

    private func persist(confirmed: Bool) {
        guard editing, providerReady, !unavailableModel, phase == .active, !catalog.needsRefresh(),
              catalog.list?.contains(model.trimmingCharacters(in: .whitespacesAndNewlines)) == true else { return }
        do {
            var key = newKey
            if modelOnly {
                guard let saved = try store.read(), saved.id == savedID, saved.provider == provider
                else { throw DirectChatError.unavailable }
                key = saved.key
            }
            let credential = try DirectCredential(provider: provider, model: model, key: key)
            guard let scope = session.providerHomeScope,
                  store.service == DirectKeychain(connectionID: scope.connectionID).service else { throw DirectChatError.unavailable }
            let current = try store.read()
            guard current?.id == savedID else { throw DirectChatError.unavailable }
            if let current, credential.matches(current) {
                if inHome == nil { openHome(current) } else { load() }
                return
            }
            if !confirmed && (inHome == nil && current != nil || !draft.isEmpty || !messages.isEmpty) {
                confirmChange = true
                return
            }
            try store.save(credential)
            newKey = ""
            openHome(credential, keeping: modelOnly ? draft : "")
        } catch { self.error = error as? DirectChatError ?? .unavailable }
    }

    private func delete() {
        do {
            guard let inHome, inHome.scope == session.providerHomeScope,
                  inHome == home.active, try store.read()?.id == savedID else { throw DirectChatError.unavailable }
            try store.delete()
            home.leave()
            home.update(session.providerHomeScope)
        } catch { self.error = .unavailable }
    }

    private func cancelSend() {
        guard let operation else { return }
        operation.cancel()
        if agentCommand == .ordinary { error = .cancelled }
    }

    private func send(newThread: Bool = false) {
        guard agentCommand == .ordinary, operation == nil, discovery == nil, !unavailableModel, !editing, phase == .active, sharingAllowed, let inHome,
              inHome.scope == session.providerHomeScope, inHome == home.active else { return }
        error = nil
        composing = false
        transcript.begin(newThread: newThread)
        let turn = DirectMessage(fromUser: true, text: draft)
        operation = Task { @MainActor in
            defer { operation = nil }
            do {
                guard !Task.isCancelled, sharingAllowed, inHome == home.active,
                      inHome.scope == session.providerHomeScope, phase == .active else { return }
                guard let credential = try store.read(), credential.id == savedID,
                      credential.provider == provider, credential.model == model else {
                    load()
                    self.error = .invalid
                    return
                }
                let outgoing = transcript.request(turn, newThread: newThread)
                let answer = try await DirectChatTransport().send(credential, messages: outgoing)
                guard !Task.isCancelled, sharingAllowed, inHome == home.active,
                      inHome.scope == session.providerHomeScope else { return }
                transcript.accept(turn, reply: answer.text, newThread: newThread)
                if answer.incomplete { error = .incomplete }
                draft = ""
            } catch {
                guard !Task.isCancelled, inHome == home.active, inHome.scope == session.providerHomeScope else { return }
                self.error = error as? DirectChatError ?? .failed
                if self.error == .rejected {
                    catalog.replace([])
                    savedCatalog = catalog
                } else if self.error == .refreshModels {
                    catalog.invalidate()
                    savedCatalog = catalog
                    operation = nil
                    updateSavedModels(force: true)
                }
            }
        }
    }
}
