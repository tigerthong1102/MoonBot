import SwiftUI

struct DirectChatButton<Content: View>: View {
    let content: Content

    init(@ViewBuilder label: () -> Content) {
        content = label()
    }

    @EnvironmentObject private var session: Session
    @State private var presented = false

    var body: some View {
        Button { presented = true } label: {
            content
        }
        .accessibilityIdentifier("direct-chat-open")
        .sheet(isPresented: $presented) {
            DirectChatView(store: DirectKeychain(connectionID: session.connection?.id))
                .id(session.connection?.id)
        }
        .onChange(of: session.connection?.id) { _, _ in presented = false }
    }
}

extension DirectChatButton where Content == DirectChatLabel {
    init() { self.init { DirectChatLabel() } }
}

struct DirectChatLabel: View {
    var body: some View {
        Label {
            Text("Chat with your API key", tableName: "DirectChat")
                .fixedSize(horizontal: false, vertical: true)
        } icon: {
            Image(systemName: "key")
        }
        .frame(maxWidth: .infinity)
    }
}

private struct DirectChatView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @State private var provider = DirectProvider.openAI
    @State private var model = ""
    @State private var newKey = ""
    @State private var savedID: UUID?
    @State private var editing = true
    @State private var modelOnly = false
    @State private var draft = ""
    @State private var messages: [DirectMessage] = []
    @State private var operation: Task<Void, Never>?
    @State private var error: DirectChatError?
    @State private var confirmSend = false
    @State private var confirmDelete = false
    @State private var confirmClose = false
    @State private var confirmClear = false
    let store: DirectKeychain

    private var dirty: Bool { !draft.isEmpty || !messages.isEmpty || !newKey.isEmpty }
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
        NavigationStack {
            ScrollViewReader { reader in
                Form {
                    if editing {
                        setup
                    } else {
                        controls
                        ForEach(messages) { message in
                            VStack(alignment: .leading, spacing: 6) {
                                Group {
                                    if message.fromUser { Text("You", tableName: "DirectChat") }
                                    else { Text(verbatim: provider.rawValue) }
                                }.font(.caption.bold()).foregroundStyle(.secondary)
                                Text(verbatim: message.text).textSelection(.enabled)
                            }
                            .accessibilityElement(children: .combine)
                            .id(message.id)
                        }
                    }
                    if let error {
                        errorText(error).foregroundStyle(.red).id("error")
                    }
                }
                .scrollDismissesKeyboard(.interactively)
                .onChange(of: messages.last?.id) { _, id in
                    if let id { reader.scrollTo(id, anchor: .top) }
                }
                .onChange(of: error) { _, value in
                    if value != nil { reader.scrollTo("error") }
                }
            }
            .safeAreaInset(edge: .bottom) {
                if !editing { composer }
            }
            .navigationTitle(Text("Chat with your API key", tableName: "DirectChat"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") {
                        if dirty { confirmClose = true } else { dismiss() }
                    }
                    .confirmationDialog(Text("Close"), isPresented: $confirmClose, titleVisibility: .visible) {
                        Button("Close", role: .destructive) { dismiss() }
                        Button("Cancel", role: .cancel) {}
                    } message: { storage }
                }
            }
        }
        .privacySensitive()
        .opacity(phase == .active ? 1 : 0)
        .interactiveDismissDisabled(dirty)
        .onAppear { load() }
        .onDisappear { operation?.cancel(); newKey = ""; draft = ""; messages = [] }
    }

    private var setup: some View {
        Section {
            if !modelOnly {
                Picker(selection: Binding(get: { provider }, set: { value in
                    guard value != provider else { return }
                    provider = value
                    model = ""
                    newKey = ""
                    error = nil
                })) {
                    ForEach(DirectProvider.allCases, id: \.self) { value in Text(verbatim: value.rawValue).tag(value) }
                } label: { Text("Provider", tableName: "DirectChat") }
            } else { Text(verbatim: provider.rawValue) }
            VStack(alignment: .leading) {
                Text("Model ID", tableName: "DirectChat").font(.caption).foregroundStyle(.secondary)
                TextField(text: $model, prompt: Text(verbatim: provider.example)) {
                    Text("Model ID", tableName: "DirectChat")
                }.accessibilityIdentifier("direct-chat-model")
            }
            if !modelOnly {
                SecureField(text: $newKey) {
                    if savedID == nil { Text("API key", tableName: "DirectChat") }
                    else { Text("New API key", tableName: "DirectChat") }
                }
                .accessibilityIdentifier("direct-chat-key")
            }
            Button { save() } label: {
                if modelOnly { Text("Save") }
                else if savedID == nil { Text("Save key", tableName: "DirectChat") }
                else { Text("Replace key", tableName: "DirectChat") }
            }
            .accessibilityIdentifier("direct-chat-save")
            .disabled((!modelOnly && newKey.isEmpty) || model.isEmpty)
            if savedID != nil { Button("Cancel") { load() } }
        } header: {
            Text("No StartupBot account or computer needed.", tableName: "DirectChat").textCase(nil)
        } footer: {
            VStack(alignment: .leading, spacing: 8) {
                storage
                disclosure
                if savedID != nil { Text("Changing the key or model clears the conversation.", tableName: "DirectChat") }
            }
        }
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
    }

    private var controls: some View {
        Section {
            DisclosureGroup {
                Button { modelOnly = true; editing = true; error = nil } label: {
                    Text("Model ID", tableName: "DirectChat")
                }
                Button { editing = true; error = nil } label: {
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
                storage.font(.footnote).foregroundStyle(.secondary)
            } label: { destination }
            if !messages.isEmpty {
                Button(role: .destructive) { confirmClear = true } label: { Text("Clear chat", tableName: "DirectChat") }
                    .confirmationDialog(Text("Clear chat", tableName: "DirectChat"), isPresented: $confirmClear, titleVisibility: .visible) {
                        Button(role: .destructive) { messages = []; error = nil } label: { Text("Clear chat", tableName: "DirectChat") }
                        Button("Cancel", role: .cancel) {}
                    }
            }
        } footer: { disclosure }
        .disabled(operation != nil)
    }

    private var composer: some View {
        HStack(alignment: .bottom) {
            TextField("Message", text: $draft, axis: .vertical)
                .lineLimit(1...5).textFieldStyle(.roundedBorder)
                .disabled(operation != nil)
                .accessibilityIdentifier("direct-chat-draft")
            if let operation {
                ProgressView()
                Button("Cancel") { operation.cancel() }.frame(minHeight: 44)
            } else {
                Button("Send") { confirmSend = true }
                    .buttonStyle(.borderedProminent)
                    .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    .accessibilityIdentifier("direct-chat-send")
                    .alert(Text("Send this conversation?", tableName: "DirectChat"),
                           isPresented: $confirmSend) {
                        Button("Send") { send() }
                        Button("Cancel", role: .cancel) {}
                    } message: { destination + Text(verbatim: "\n") + disclosure }
            }
        }
        .padding()
        .background(.regularMaterial)
    }

    private func errorText(_ failure: DirectChatError) -> Text {
        switch failure {
        case .invalid: Text("Check your API key and model ID.", tableName: "DirectChat")
        case .unavailable: Text("Keychain unavailable. Try again.", tableName: "DirectChat")
        case .tooLong: Text("Message too long. Shorten it or clear the chat.", tableName: "DirectChat")
        case .incomplete: Text("Reply incomplete", tableName: "DirectChat")
        case .failed: Text("Couldn’t get a reply. Check your connection and provider account before retrying.", tableName: "DirectChat")
        }
    }

    private func load() {
        newKey = ""
        modelOnly = false
        error = nil
        do {
            let credential = try store.read()
            if savedID != credential?.id {
                messages = []
                draft = ""
            }
            savedID = credential?.id
            provider = credential?.provider ?? .openAI
            model = credential?.model ?? ""
            editing = credential == nil
        } catch { self.error = .unavailable }
    }

    private func save() {
        do {
            var key = newKey
            if modelOnly {
                guard let saved = try store.read(), saved.id == savedID, saved.provider == provider
                else { throw DirectChatError.unavailable }
                key = saved.key
            }
            let credential = try DirectCredential(provider: provider, model: model, key: key)
            try store.save(credential)
            load()
        } catch { self.error = error as? DirectChatError ?? .unavailable }
    }

    private func delete() {
        do {
            try store.delete()
            load()
        } catch { self.error = .unavailable }
    }

    private func send() {
        guard operation == nil, !editing, phase == .active else { return }
        error = nil
        let turn = DirectMessage(fromUser: true, text: draft)
        operation = Task { @MainActor in
            defer { operation = nil }
            do {
                guard let credential = try store.read(), credential.id == savedID,
                      credential.provider == provider, credential.model == model else {
                    load()
                    self.error = .invalid
                    return
                }
                let answer = try await DirectChatTransport().send(credential, messages: messages + [turn])
                guard !Task.isCancelled else { return }
                messages += [turn, DirectMessage(fromUser: false, text: answer.text)]
                if answer.incomplete { error = .incomplete }
                draft = ""
            } catch {
                if !Task.isCancelled { self.error = error as? DirectChatError ?? .failed }
            }
        }
    }
}
