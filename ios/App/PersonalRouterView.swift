import AuthenticationServices
import CompanionCore
import SwiftUI

struct PersonalRouterView: View {
    @EnvironmentObject private var session: Session
    let connectionID: String

    var body: some View {
        Group {
            if session.isMobileAccount, session.connection?.id == connectionID, session.status != .unauthorized {
                RouterForm(connectionID: connectionID, revision: session.clientRevision)
                    .id(session.clientRevision).id(session.credentialEntryResetGeneration)
            } else {
                Text("Data unavailable", tableName: "StartupBotMobile")
            }
        }
        .navigationTitle(Text(verbatim: "OpenRouter"))
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct RouterForm: View {
    @EnvironmentObject private var home: ProviderHome
    @EnvironmentObject private var session: Session
    @Environment(\.webAuthenticationSession) private var browser
    @Environment(\.scenePhase) private var phase
    @Environment(\.locale) private var locale
    let connectionID: String
    let revision: UUID
    @State private var account: String?
    @State private var catalog: PersonalRouter?
    @State private var choice: PersonalRouter.Model?
    @State private var receipt: PersonalRouter?
    @State private var prompt = ""
    @State private var operation: Task<Void, Never>?
    @State private var unavailable = false
    @State private var failed = false
    @State private var uncertain = false
    @State private var computerNeeded = false
    @State private var confirm = false

    var body: some View {
        Form {
            if operation != nil { ProgressView() }
            if failed { Text("Data unavailable", tableName: "StartupBotMobile") }
            if let catalog, catalog.enabled == true {
                if catalog.connected == true {
                    Section {
                        NavigationLink {
                            RouterModels(rows: catalog.models ?? [], selection: $choice)
                        } label: {
                            LabeledContent("Model") { Text(verbatim: choice?.id ?? "—") }
                        }
                        if let choice, let input = choice.maxPromptUsdPerMillion, let output = choice.maxOutputUsdPerMillion {
                            Text(verbatim: "USD / 1M tokens · ↑ \(input.formatted(.number.precision(.significantDigits(1...12)))) · ↓ \(output.formatted(.number.precision(.significantDigits(1...12))))")
                                .font(.footnote).foregroundStyle(.secondary)
                            TextField("Message", text: $prompt, axis: .vertical)
                                .lineLimit(2...8).accessibilityIdentifier("router-message")
                            Text("Each send saves a new chat and uses your OpenRouter credit.", tableName: "PersonalRouter")
                            Button("Send") { confirm = true }
                                .disabled(!canSend)
                                .accessibilityIdentifier("router-send")
                                .confirmationDialog(Text("Send"), isPresented: $confirm, titleVisibility: .visible) {
                                    Button("Send") { submit() }
                                    Button("Cancel", role: .cancel) {}
                                } message: {
                                    Text(verbatim: "OpenRouter · \(choice.id)\n\(prompt.prefix(160))")
                                }
                        }
                    }
                } else {
                    Text("Authorize OpenRouter for this session. StartupBot stores the encrypted key on its gateway.", tableName: "PersonalRouter")
                    Button("Connect") { run { try await connect() } }
                }
            } else if unavailable || catalog?.enabled == false {
                Text("Current provider (unavailable)")
            }
            if computerNeeded {
                Section {
                    Text("This task needs a computer.", tableName: "StartupBotMobile")
                    ComputerHelp()
                }
            }
            if uncertain {
                Section {
                    Text("Outcome unconfirmed")
                    Text("Check history and usage before sending again.", tableName: "PersonalRouter")
                    Button("New thread") { uncertain = false; prompt = "" }
                }
            }
            if let receipt {
                Section {
                    Text(verbatim: receipt.answer ?? "").textSelection(.enabled)
                    if receipt.state == "limited" { Text("Incomplete") }
                    if let amount = receipt.cost {
                        Text(verbatim: usageAmount(amount, locale: locale))
                    } else if let amount = receipt.reserved {
                        LabeledContent { Text(verbatim: usageAmount(amount, locale: locale)) }
                            label: { Text("Pending reservation", tableName: "StartupBotMobile") }
                    }
                } header: { Text(verbatim: receipt.model ?? "") }
            }
            Button("Refresh") { run { try await refresh() } }
            if catalog?.connected == true {
                Button(role: .destructive) {
                    run {
                        catalog = try await fetch(.disconnect)
                        rememberConnection(false)
                        choice = nil
                        prompt = ""
                        receipt = nil
                    }
                } label: { Text("Disconnect OpenRouter", tableName: "PersonalRouter") }
            }
        }
        .disabled(operation != nil || phase != .active)
        .opacity(phase == .active ? 1 : 0)
        .onAppear { if account == nil { run { try await refresh() } } }
        .onDisappear { operation?.cancel() }
    }

    private var canSend: Bool {
        guard let choice, choice.selectable, catalog?.models?.contains(choice) == true else { return false }
        return !uncertain && !failed && operation == nil && prompt.utf8.count <= 8192 &&
            !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private func run(_ action: @escaping @MainActor () async throws -> Void) {
        guard operation == nil else { return }
        failed = false
        computerNeeded = false
        operation = Task { @MainActor in
            defer { operation = nil }
            do { try await action() }
            catch { if !Task.isCancelled { failed = true } }
        }
    }

    private func fetch(_ action: PersonalRouter.Operation) async throws -> PersonalRouter {
        try Task.checkCancellation()
        guard revision == session.clientRevision, let account else { throw CancellationError() }
        return try await session.mobileAccountRequest(connectionID: connectionID) { client in
            try await client.personalRouter(account: account, operation: action)
        }
    }

    private func rememberConnection(_ connected: Bool) {
        guard let scope = session.providerHomeScope, scope.revision == revision, scope.connectionID == connectionID else { return }
        home.setRouterConnected(connected, for: scope)
    }

    private func refresh() async throws {
        guard revision == session.clientRevision else { throw CancellationError() }
        let owner = try await session.mobileAccountRequest(connectionID: connectionID) { client in
            try await client.mobileHistoryScope().account
        }
        guard account == nil || owner == account else { throw CancellationError() }
        account = owner
        let status: PersonalRouter
        do {
            status = try await fetch(.status)
        } catch APIError.status(code: 404, message: _) {
            catalog = nil
            choice = nil
            unavailable = true
            rememberConnection(false)
            return
        }
        unavailable = false
        catalog = status
        rememberConnection(status.enabled == true && status.connected == true)
        if status.enabled == true, status.connected == true {
            catalog = try await fetch(.models)
        }
        if let choice, catalog?.models?.contains(choice) != true { self.choice = nil }
    }

    private func connect() async throws {
        guard let url = try await fetch(.start).url else { throw URLError(.badURL) }
        let callback = try await browser.authenticate(using: url, callbackURLScheme: "startupbot-openrouter")
        catalog = try await fetch(.complete(authorization: url, callback: callback))
        try await refresh()
    }

    private func submit() {
        guard canSend, let choice, let generation = catalog?.historyGeneration else { return }
        let question = prompt
        run {
            receipt = nil
            uncertain = true
            do {
                receipt = try await fetch(.ask(choice, generation: generation, prompt: question, id: UUID()))
            } catch is PersonalRouter.ComputerNeeded {
                uncertain = false
                computerNeeded = true
                return
            }
            uncertain = false
            prompt = ""
        }
    }
}

private struct RouterModels: View {
    let rows: [PersonalRouter.Model]
    @Binding var selection: PersonalRouter.Model?
    @State private var query = ""
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        List {
            ForEach(rows.filter { query.isEmpty || $0.id.localizedCaseInsensitiveContains(query) }) { row in
                Button {
                    selection = row
                    dismiss()
                } label: {
                    HStack {
                        Text(verbatim: row.id)
                        Spacer()
                        if row == selection { Image(systemName: "checkmark") }
                        if !row.selectable { Text("Unavailable for chat", tableName: "PersonalRouter").font(.caption) }
                    }
                }
                .disabled(!row.selectable)
            }
        }
        .navigationTitle("Model")
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $query)
    }
}
