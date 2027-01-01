import SwiftUI
import CompanionCore

struct AccountAgentCreateSheet: View {
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    @ObservedObject var directory: AccountAgentDirectory
    let scope: AccountWorkspaceScope
    let created: (Bot, AccountWorkspaceScope) -> Void
    private var verifiedScope: AccountWorkspaceScope? {
        guard let live = directory.current(session, for: scope), live.agents.separateAgentCreation else { return nil }
        return live.scope
    }
    @State private var name = ""
    @State private var busy = false
    @State private var failed = false
    @State private var confirmingClose = false
    private var edited: Bool { directory.pendingAgent == nil && !name.isEmpty }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Name", text: $name)
                        .disabled(busy || directory.pendingAgent != nil)
                        .accessibilityIdentifier("account-agent-name")
                } footer: {
                    if failed || directory.pendingAgent != nil {
                        if directory.pendingAgent != nil { Text("Creation not confirmed. Retry the same request.", tableName: "AccountWorkspace") }
                        else { Text("Unable to create", tableName: "AccountWorkspace") }
                    }
                }
            }
            .navigationTitle(Text("New AI Agent", tableName: "AccountWorkspace"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { SheetCloseButton { if edited { confirmingClose = true } else { dismiss() } }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() }
                    else {
                        Button { submit() } label: { if directory.pendingAgent == nil { Text("Create") } else { Text("Retry") } }
                            .disabled(verifiedScope == nil || AccountWorkspaceContract.validName(name) == nil)
                            .accessibilityIdentifier("account-agent-create")
                    }
                }
            }
        }
        .onAppear { if let pending = directory.pendingAgent { name = pending.name } }
        .interactiveDismissDisabled(busy || edited)
        .confirmationDialog(Text("Discard unsaved changes?", tableName: "StartupBotMobile"), isPresented: $confirmingClose, titleVisibility: .visible) {
            Button(role: .destructive) { dismiss() } label: { Text("Discard changes", tableName: "StartupBotMobile") }
            Button("Cancel", role: .cancel) {}
        }
        .presentationDetents([.medium, .large])
    }

    private func submit() {
        guard !busy, let scope = verifiedScope else { return }
        busy = true; failed = false
        Task { @MainActor in
            defer { busy = false }
            do {
                let bot = try await directory.createAgent(name: name, session, scope: scope)
                guard scope == session.accountWorkspaceScope else { return }
                Haptics.success(); created(bot, scope)
                await directory.refresh(session, scope: scope)
            } catch { if scope == session.accountWorkspaceScope { failed = true } }
        }
    }
}

struct AccountGroupCreateSheet: View {
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    @ObservedObject var directory: AccountAgentDirectory
    let scope: AccountWorkspaceScope
    let created: (AccountGroupDescriptor, AccountWorkspaceScope) -> Void
    private var verified: AccountAgentDirectory.Snapshot? { directory.current(session, for: scope) }
    @State private var name = ""
    @State private var members = Set<String>()
    @State private var responder = ""
    @State private var addingAgent = false
    @State private var busy = false
    @State private var failed = false
    @State private var confirmingClose = false
    private var edited: Bool {
        directory.pendingGroup == nil && (!name.isEmpty || (!members.isEmpty && !(agents.count == 1 && members.first == agents.first?.id)))
    }

    private var agents: [Bot] { verified?.agents.bots.filter { $0.hidden != true } ?? [] }
    private var locked: Bool { busy || directory.pendingGroup != nil }
    private var ordered: [String] { directory.pendingGroup?.members ?? agents.map(\.id).filter(members.contains) }
    private var eligible: Bool {
        verified?.groups?.supported == true &&
        AccountWorkspaceContract.validName(name) != nil && ordered.count >= 2 && ordered.contains(responder)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Name", text: $name)
                        .disabled(locked)
                        .accessibilityIdentifier("account-group-name")
                }
                if verified?.groups == nil {
                    if let live = session.accountWorkspaceScope, live.identity == scope.identity {
                        if directory.refreshingScope == live {
                            ProgressView("Loading…")
                        } else {
                            Section {
                                Text("Unable to load")
                                Button("Retry") {
                                    Task { await directory.retryGroupRoster(session, for: scope) }
                                }
                                .accessibilityIdentifier("account-group-reload")
                            }
                        }
                    } else {
                        Label("Not connected", systemImage: "wifi.slash")
                    }
                }
                Section {
                    if verified?.groups?.supported == true && verified?.agents.separateAgentCreation == true {
                        Button { addingAgent = true } label: {
                            Label { Text("New AI Agent", tableName: "AccountWorkspace") } icon: { Image(systemName: "plus") }
                        }
                        .disabled(locked)
                        .accessibilityIdentifier("group-add-agent")
                    }
                    let labels = AgentDirectory.displayNames(agents)
                    ForEach(agents) { bot in
                        Button {
                            if members.contains(bot.id) { members.remove(bot.id) }
                            else { members.insert(bot.id) }
                        } label: {
                            HStack(spacing: CompanionSpacing.row) {
                                BotAvatarView(bot: bot, size: 34, state: .idle, animated: false)
                                Text(verbatim: labels[bot.id] ?? bot.name).foregroundStyle(.primary)
                                Spacer()
                                Image(systemName: members.contains(bot.id) ? "checkmark.circle.fill" : "circle")
                                    .foregroundStyle(members.contains(bot.id) ? Color.accentColor : Color.secondary)
                            }
                            .frame(minHeight: CompanionSpacing.tapTarget)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(locked)
                        .accessibilityIdentifier("account-group-member-" + bot.id)
                        .accessibilityAddTraits(members.contains(bot.id) ? .isSelected : [])
                    }
                } header: { Text(verbatim: AgentDirectory.title).textCase(nil) }
                footer: { if verified?.groups?.supported == true && ordered.count < 2 { Text("Select at least 2 AI Agents.", tableName: "AccountWorkspace") } }
                if !ordered.isEmpty && verified != nil {
                    Picker(selection: $responder) {
                        let labels = AgentDirectory.displayNames(agents)
                        ForEach(ordered, id: \.self) { id in
                            Text(verbatim: labels[id] ?? "AI Agent").tag(id)
                        }
                    } label: { Text("Default responder", tableName: "AccountWorkspace") }
                    .disabled(locked)
                    .accessibilityIdentifier("account-group-responder")
                }
                if failed || directory.pendingGroup != nil {
                    if directory.pendingGroup != nil { Text("Creation not confirmed. Retry the same request.", tableName: "AccountWorkspace").foregroundStyle(.secondary) }
                    else { Text("Unable to create", tableName: "AccountWorkspace").foregroundStyle(.secondary) }
                }
            }
            .navigationTitle("New group")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { SheetCloseButton { if edited { confirmingClose = true } else { dismiss() } }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() }
                    else {
                        Button { submit() } label: { if directory.pendingGroup == nil { Text("Create") } else { Text("Retry") } }
                            .disabled(!eligible)
                            .accessibilityIdentifier("account-group-create")
                    }
                }
            }
        }
        .sheet(isPresented: $addingAgent) {
            AccountAgentCreateSheet(directory: directory, scope: scope) { bot, live in
                guard live.identity == scope.identity, session.accountWorkspaceScope == live else { return }
                members.insert(bot.id)
                addingAgent = false
            }
        }
        .onChange(of: ordered) { _, selection in
            guard verified != nil else { return }
            if !selection.contains(responder) { responder = selection.first ?? "" }
        }
        .onAppear {
            if let pending = directory.pendingGroup {
                name = pending.name; members = Set(pending.members); responder = pending.responder
            } else if agents.count == 1, let only = agents.first, members.isEmpty {
                members.insert(only.id)
                responder = only.id
            }
        }
        .interactiveDismissDisabled(busy || edited)
        .confirmationDialog(Text("Discard unsaved changes?", tableName: "StartupBotMobile"), isPresented: $confirmingClose, titleVisibility: .visible) {
            Button(role: .destructive) { dismiss() } label: { Text("Discard changes", tableName: "StartupBotMobile") }
            Button("Cancel", role: .cancel) {}
        }
        .presentationDetents([.large])
    }
    private func submit() {
        guard eligible, !busy, let scope = verified?.scope else { return }
        let ids = ordered; let selected = responder
        busy = true; failed = false
        Task { @MainActor in
            defer { busy = false }
            do {
                let group = try await directory.createGroup(name: name, members: ids, responder: selected, session, scope: scope)
                guard scope == session.accountWorkspaceScope else { return }
                Haptics.success(); created(group, scope)
                await directory.refresh(session, scope: scope)
            } catch { if scope == session.accountWorkspaceScope { failed = true } }
        }
    }
}

private struct ChangedGroupHistory: View {
    var body: some View {
        Text("Group history changed. Start a new message.", tableName: "AccountWorkspace")
            .foregroundStyle(.secondary)
    }
}

struct AccountGroupDestination: View {
    @EnvironmentObject private var session: Session
    @ObservedObject var directory: AccountAgentDirectory
    let route: AccountGroupRoute

    var body: some View {
        Group {
            if let current = route.rebound(in: directory.current(session)) {
                AccountGroupChatView(directory: directory, model: directory.conversation(current.id), route: current)
                    .id(current.scope)
            } else if route.historyWasErased(for: session.accountWorkspaceIdentity) || route.historyChanged(in: directory.current(session)) {
                ChangedGroupHistory()
            } else if let live = session.accountWorkspaceScope, directory.refreshingScope == live {
                ProgressView("Loading…")
            } else if session.accountWorkspaceScope == nil {
                Label("Not connected", systemImage: "wifi.slash")
            } else {
                VStack {
                    Text("Unable to load")
                    Button("Retry") {
                        Task { await directory.refresh(session, scope: session.accountWorkspaceScope) }
                    }
                }
            }
        }
        .toolbar(.visible, for: .navigationBar)
        .task(id: session.accountWorkspaceScope) {
            guard let live = session.accountWorkspaceScope, live.identity == route.scope.identity,
                  directory.current(session) == nil, directory.refreshingScope != live else { return }
            await directory.refresh(session, scope: live)
        }
    }
}

struct AccountGroupChatView: View {
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var phase
    @Environment(\.colorScheme) private var scheme
    @ObservedObject var directory: AccountAgentDirectory
    @ObservedObject var model: AccountGroupConversation
    let route: AccountGroupRoute
    @FocusState private var focused: Bool
    private struct ConsentPrompt {
        let intent: AccountGroupTurnIntent?
        let snapshot: ScopedAccountGroupConsent
        let enableGeneralSharing: Bool
    }
    @State private var approval: ConsentPrompt?
    @State private var askingApproval = false
    @State private var consentWorking = false
    @State private var consentNotice: ConsentNotice?
    @State private var consentTask: Task<Void, Never>?
    @State private var consentNonce = UUID()
    private enum ConsentNotice { case failed, revoked }
    private var consentLabelColor: Color {
        scheme == .dark ? Color(.sRGB, red: 0.76, green: 0.76, blue: 0.76, opacity: 1) : Color(.sRGB, red: 0.42, green: 0.42, blue: 0.42, opacity: 1)
    }
    private var consentActionColor: Color {
        scheme == .dark ? Color(.sRGB, red: 0.38, green: 0.68, blue: 1, opacity: 1)
            : Color(.sRGB, red: 0, green: 0.32, blue: 0.72, opacity: 1)
    }
    @State private var presentationReady = false
    private var active: Bool { route.scope == session.accountWorkspaceScope && route.id == model.groupID }
    private var verified: Bool { presentationReady && active && phase == .active && model.verifiedScope == route.scope && model.group?.id == route.id && model.group?.threadId == route.threadID }
    private var agents: [Bot] { directory.current(session)?.agents.bots ?? [] }
    private var groupTitle: Text { verified ? Text(verbatim: model.group?.name ?? "") : Text("Groups") }
    private var membersVerified: Bool {
        guard let group = model.group else { return false }
        return Set(group.memberIds).isSubset(of: Set(agents.map(\.id)))
    }

    var body: some View {
        ScrollViewReader { reader in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: CompanionSpacing.row) {
                    if !active {
                        Label("Not connected", systemImage: "wifi.slash").foregroundStyle(.secondary)
                    } else if !verified {
                        if model.verifiedScope == route.scope, let group = model.group, group.threadId != route.threadID {
                            ChangedGroupHistory()
                                .task {
                                    guard active, directory.refreshingScope != route.scope else { return }
                                    await directory.refresh(session, scope: route.scope)
                                }
                        } else if model.failedRead {
                            Text("Unable to load").foregroundStyle(.secondary)
                            Button("Retry") { Task { await readCurrent() } }
                                .frame(minHeight: CompanionSpacing.tapTarget)
                        } else { ProgressView("Loading…") }
                    } else if let group = model.group {
                        if model.hasMore {
                            Button("Load earlier messages") { Task { await model.refresh(session, scope: route.scope, earlier: true) } }
                                .frame(maxWidth: .infinity, minHeight: CompanionSpacing.tapTarget)
                                .disabled(model.loading)
                        }
                        if model.threadChanged { Text("Group history changed. Start a new message.", tableName: "AccountWorkspace").foregroundStyle(.secondary) }
                        if !membersVerified {
                            Button("Refresh") { Task { await directory.refresh(session, scope: route.scope) } }
                                .frame(minHeight: CompanionSpacing.tapTarget)
                        }
                        if model.messages.isEmpty && !group.busy { Text("Start a conversation", tableName: "AccountWorkspace").foregroundStyle(.secondary) }
                        let labels = AgentDirectory.qualifiers(bots: agents)
                        ForEach(model.messages) { message in
                            messageRow(message, group: group, labels: labels).id(message.id)
                        }
                        if model.pendingAwaitingLedger && !model.sending {
                            HStack(spacing: CompanionSpacing.small) { ProgressView().controlSize(.small); Text("Awaiting settlement") }
                                .font(CompanionType.detail).foregroundStyle(.secondary)
                        } else if group.busy || model.sending {
                            HStack(spacing: CompanionSpacing.small) { ProgressView().controlSize(.small); Text("Working") }
                                .font(CompanionType.detail).foregroundStyle(.secondary)
                        }
                        if model.failedSend && model.pending != nil && !model.pendingAwaitingLedger && !model.sending && !group.busy {
                            Text("Send not confirmed. Retry without sending twice.", tableName: "AccountWorkspace")
                                .font(CompanionType.detail).foregroundStyle(.secondary)
                        }
                        if model.failedStop { Text("Unable to stop", tableName: "AccountWorkspace").font(CompanionType.detail).foregroundStyle(.secondary) }
                    }
                }
                .padding(.horizontal, CompanionLayout.listInset)
                .padding(.vertical, CompanionSpacing.row)
                .frame(maxWidth: CompanionLayout.chatWidth)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            .refreshable { await readCurrent() }
            .onChange(of: model.messages.last?.id) { _, id in
                if let id, verified { withAnimation { reader.scrollTo(id, anchor: .bottom) } }
            }
        }
        .background { ChatPaperView().opacity(0.26) }
        .safeAreaInset(edge: .bottom, spacing: 0) { if verified, let group = model.group { composer(group) } }
        .navigationTitle(groupTitle)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar)
        .task(id: phase) {
            guard phase == .active, active else { return }
            presentationReady = false; model.invalidatePresentation()
            while !Task.isCancelled, active, phase == .active {
                await readCurrent()
                let fast = model.group?.busy == true || model.sending || model.pending != nil
                do { try await Task.sleep(for: .seconds(fast ? 2 : 10)) } catch { break }
            }
        }
        .onChange(of: session.accountWorkspaceScope) { _, _ in
            invalidateConsent(); focused = false
            presentationReady = false; model.invalidatePresentation()
        }
        .onChange(of: phase) { _, value in
            if value != .active {
                invalidateConsent()
                presentationReady = false; model.invalidatePresentation()
            }
        }
        .onDisappear {
            invalidateConsent()
            presentationReady = false; model.invalidatePresentation()
        }
        .alert(ProductPrivacyCopy.title, isPresented: $askingApproval) {
            if approval?.intent != nil {
                Button { decideConsent(false) } label: { ProductPrivacyCopy.decline }
                Button { decideConsent(true) } label: { ProductPrivacyCopy.allowAndSend }
            } else {
                Button("Cancel", role: .cancel) { approval = nil }
                Button(role: .destructive) { decideConsent(false) } label: { Text("Revoke group sharing", tableName: "AccountWorkspace") }
            }
        } message: {
            if approval?.intent != nil {
                let groupDisclosure = groupTitle + Text(verbatim: "\n\n") + Text("Group chat sends your message and recent group history to OpenRouter and its model provider for a reply. Usage may consume credits. You can revoke group sharing here.", tableName: "AccountWorkspace")
                // A group grant cannot implicitly grant broader AI access.
                if approval?.enableGeneralSharing == true {
                    ProductPrivacyCopy.disclosure + Text(verbatim: "\n\n") + groupDisclosure
                } else { groupDisclosure }
            } else {
                groupTitle + Text(verbatim: "\n\n") + Text("Stop sharing future group messages with AI providers? Already admitted replies may still complete.", tableName: "AccountWorkspace")
            }
        }
        .privacySensitive()
    }

    private func readCurrent() async {
        guard active, phase == .active else { return }
        await model.refresh(session, scope: route.scope)
        guard !Task.isCancelled, active, phase == .active else { return }
        presentationReady = model.verifiedScope == route.scope
    }

    private func messageRow(_ message: Message, group: AccountGroupDescriptor, labels: [String: String]) -> some View {
        let user = message.role == .user
        return HStack {
            if user { Spacer(minLength: CompanionSpacing.section) }
            VStack(alignment: .leading, spacing: CompanionSpacing.tight) {
                if !user {
                    if message.role == .bot, let from = message.from, group.memberIds.contains(from.botId) {
                        let qualifier = labels[from.botId].flatMap { label in
                            agents.contains { $0.id == from.botId && $0.name == from.name } ? label : nil
                        }
                        Text(verbatim: [from.name, qualifier].compactMap { $0 }.joined(separator: " · "))
                            .font(CompanionType.detail.weight(.semibold)).foregroundStyle(.primary)
                    } else {
                        Text(verbatim: "AI Agent").font(CompanionType.detail.weight(.semibold)).foregroundStyle(.secondary)
                    }
                }
                if user { Text(verbatim: message.selectableText).font(.body).textSelection(.enabled) }
                else {
                    MarkdownText(source: message.selectableText, preserveLineBreaks: true) { url in
                        guard let scheme = url.scheme?.lowercased(), ["https", "http"].contains(scheme) else { return .discarded }
                        return .systemAction(url)
                    }
                }
            }
            .padding(CompanionLayout.bubbleInset)
            .background(user ? Color.accentColor.opacity(0.12) : Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 16))
            if !user { Spacer(minLength: CompanionSpacing.section) }
        }
        .accessibilityElement(children: .combine)
    }

    private func composer(_ group: AccountGroupDescriptor) -> some View {
        VStack(alignment: .leading, spacing: CompanionSpacing.small) {
            HStack {
                Picker(selection: $model.responder) {
                    let labels = AgentDirectory.displayNames(agents)
                    ForEach(group.memberIds, id: \.self) { id in
                        Text(verbatim: labels[id] ?? "AI Agent").tag(id)
                    }
                } label: { Text("Responder", tableName: "AccountWorkspace") }
                .disabled(!membersVerified || model.pending != nil || model.sending || group.busy)
                .accessibilityIdentifier("account-group-chat-responder")
                Spacer()
                if model.canStop(session, scope: route.scope) {
                    Button { Task { await model.stop(session, scope: route.scope) } } label: { Text("Stop", tableName: "AccountWorkspace") }
                        .disabled(model.stopping || phase != .active)
                        .frame(minHeight: CompanionSpacing.tapTarget)
                        .accessibilityIdentifier("account-group-stop")
                }
            }
            HStack(alignment: .bottom) {
                TextField("Message", text: $model.draft, axis: .vertical)
                    .lineLimit(1...5).textFieldStyle(.roundedBorder)
                    .focused($focused)
                    .frame(minHeight: CompanionSpacing.tapTarget)
                    .disabled(model.pending != nil || model.sending)
                    .accessibilityIdentifier("account-group-draft")
                if !model.pendingAwaitingLedger {
                    Button { prepareSend() } label: { if model.pending == nil { Text("Send") } else { Text("Retry") } }
                        .buttonStyle(.borderedProminent)
                        .frame(minHeight: CompanionSpacing.tapTarget)
                        .disabled(phase != .active || consentWorking || askingApproval || !membersVerified || !model.canPrepare(session, scope: route.scope))
                        .accessibilityIdentifier("account-group-send")
                }
            }
            HStack(alignment: .center, spacing: CompanionSpacing.small) {
                Text("Group AI sharing", tableName: "AccountWorkspace").font(CompanionType.detail).foregroundStyle(consentLabelColor)
                Spacer(minLength: CompanionSpacing.small)
                if consentWorking { ProgressView().controlSize(.small) }
                Button { prepareRevoke() } label: {
                    Text("Revoke group sharing", tableName: "AccountWorkspace")
                        .font(CompanionType.detail)
                        .frame(minWidth: CompanionSpacing.tapTarget, minHeight: CompanionSpacing.tapTarget)
                        .contentShape(Rectangle())
                }
                    .tint(consentActionColor)
                    .disabled(consentWorking || askingApproval)
                    .accessibilityIdentifier("account-group-revoke-consent")
            }
            if let consentNotice {
                if consentNotice == .failed {
                    Text("Unable to verify group sharing. Choose again.", tableName: "AccountWorkspace")
                        .font(CompanionType.detail).foregroundStyle(consentLabelColor)
                        .accessibilityIdentifier("account-group-consent-failed")
                } else {
                    Text("Group sharing is off.", tableName: "AccountWorkspace")
                        .font(CompanionType.detail).foregroundStyle(consentLabelColor)
                }
            }
        }
        .padding(.horizontal, CompanionLayout.listInset)
        .padding(.vertical, CompanionSpacing.small)
        .background(.regularMaterial)
    }
    private func invalidateConsent() {
        consentTask?.cancel(); consentTask = nil; consentNonce = UUID()
        approval = nil; askingApproval = false; consentWorking = false; consentNotice = nil
    }

    private func currentConsent(_ nonce: UUID) -> Bool {
        !Task.isCancelled && consentNonce == nonce && active && verified && phase == .active
    }

    private func performConsent(_ operation: @escaping @MainActor (UUID) async throws -> Void) {
        guard !consentWorking, active, verified, phase == .active else { return }
        let nonce = UUID(); consentNonce = nonce
        consentWorking = true; consentNotice = nil
        consentTask = Task { @MainActor in
            defer { if consentNonce == nonce { consentWorking = false; consentTask = nil } }
            do { try await operation(nonce) }
            catch {
                // HTTP 409 does not constitute approval.
                if currentConsent(nonce) { consentNotice = .failed }
            }
        }
    }

    private func prepareSend() {
        guard phase == .active, membersVerified, !askingApproval,
              let intent = model.prepare(session, scope: route.scope) else { return }
        performConsent { nonce in
            let snapshot = try await session.readGroupConsent(route.scope, groupID: route.id)
            guard currentConsent(nonce), membersVerified, model.matches(intent, session, scope: route.scope) else { return }
            if snapshot.receipt.accepted && session.allowsAI {
                focused = false
                await model.send(intent, session, scope: route.scope, consent: snapshot)
            } else {
                approval = .init(intent: intent, snapshot: snapshot, enableGeneralSharing: !session.allowsAI)
                askingApproval = true
            }
        }
    }

    private func prepareRevoke() {
        guard !askingApproval else { return }
        performConsent { nonce in
            let snapshot = try await session.readGroupConsent(route.scope, groupID: route.id)
            guard currentConsent(nonce) else { return }
            guard snapshot.receipt.accepted else { consentNotice = .revoked; return }
            approval = .init(intent: nil, snapshot: snapshot, enableGeneralSharing: false)
            askingApproval = true
        }
    }

    private func decideConsent(_ accepted: Bool) {
        guard let prompt = approval else { return }
        approval = nil
        performConsent { nonce in
            guard currentConsent(nonce) else { return }
            if accepted {
                guard let intent = prompt.intent, membersVerified,
                      model.matches(intent, session, scope: route.scope),
                      session.allowsAI || prompt.enableGeneralSharing else { return }
            }
            let result = try await session.decideGroupConsent(prompt.snapshot, accepted: accepted, scope: route.scope, groupID: route.id)
            guard currentConsent(nonce) else { return }
            if !accepted {
                consentNotice = .revoked
                return
            }
            guard let intent = prompt.intent, membersVerified, model.matches(intent, session, scope: route.scope) else { return }
            if prompt.enableGeneralSharing {
                session.allowAI(true, for: route.scope.identity.clientRevision)
            }
            guard session.allowsAI else { return }
            focused = false
            await model.send(intent, session, scope: route.scope, consent: result)
        }
    }
}

struct AgentCreationMenu: View {
    enum Action { case group, agent, section, twin, council(Room) }

    @EnvironmentObject private var session: Session
    @ObservedObject var directory: AccountAgentDirectory
    let creating: Bool
    let rooms: [Room]
    let prepare: () -> Void
    let select: (Action) -> Void
    @State private var showing = false
    @State private var pending: Action?
    @ScaledMetric(relativeTo: .subheadline) private var width: CGFloat = 192

    var body: some View {
        GlassButton(systemImage: "plus") {
            prepare()
            showing = true
        }
        .accessibilityLabel("Create")
        .accessibilityIdentifier("agents-create-menu")
        .popover(isPresented: $showing) {
            let revision = session.clientRevision
            let identity = session.accountWorkspaceIdentity
            ViewThatFits(in: .vertical) {
                actions.fixedSize(horizontal: false, vertical: true)
                ScrollView { actions }
            }
            .frame(width: min(width, 252))
            .presentationCompactAdaptation(.popover)
            .onDisappear {
                defer { pending = nil }
                guard let pending, revision == session.clientRevision, identity == session.accountWorkspaceIdentity else { return }
                select(pending)
            }
        }
        .onChange(of: session.clientRevision) { _, _ in pending = nil; showing = false }
        .onChange(of: session.accountWorkspaceIdentity) { _, _ in pending = nil; showing = false }
    }

    private func choose(_ action: Action) {
        guard showing, pending == nil else { return }
        pending = action
        showing = false
    }

    private func row(_ label: Text, _ icon: String) -> some View {
        HStack(spacing: 10) {
            Image(systemName: icon)
                .resizable()
                .scaledToFit()
                .frame(width: 21, height: 18)
                .accessibilityHidden(true)
            label.multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 5)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .contentShape(Rectangle())
    }

    private var actions: some View {
        let mobile = session.isMobileAccount
        let roster = directory.current(session)
        return VStack(spacing: 0) {
            if !mobile || roster?.agents.supportsGroups != false {
                Button { choose(.group) } label: { row(Text("New group"), "person.2") }
                    .accessibilityIdentifier("account-group-new")
            }
            if mobile || session.canAdminister {
                Button { choose(.agent) } label: {
                    row(Text("New AI Agent", tableName: "AccountWorkspace"), "person.crop.circle.badge.plus")
                }
                .disabled(mobile ? roster?.agents.separateAgentCreation != true : creating)
                .accessibilityIdentifier("account-agent-new")
            }
            if !mobile && session.canAdminister && !session.state.unsectionedBots.isEmpty {
                Button { choose(.section) } label: { row(Text("New section"), "folder.badge.plus") }
                    .accessibilityIdentifier("agents-organize-section")
            }
            Divider().padding(.horizontal, 14).padding(.vertical, 3)
            Button { choose(.twin) } label: { row(Text("AI Twin"), "sparkles") }
                .accessibilityIdentifier("agents-twin")
            if !mobile && !rooms.isEmpty {
                Menu {
                    let labels = AgentDirectory.qualifiers(rooms.map { ($0.id, $0.name, $0.section) })
                    ForEach(rooms) { room in
                        Button { choose(.council(room)) } label: {
                            Text(verbatim: [room.name, labels[room.id]].compactMap { $0 }.joined(separator: " · "))
                        }
                    }
                } label: { row(Text("AI council"), "person.3") }
                .accessibilityIdentifier("agents-council")
            }
        }
        .font(.subheadline)
        .buttonStyle(.plain)
        .tint(.primary)
        .padding(.vertical, 5)
    }
}
