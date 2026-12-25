import SwiftUI
import CompanionCore

struct AccountAgentCreateSheet: View {
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    @ObservedObject var directory: AccountAgentDirectory
    let scope: AccountWorkspaceScope
    let created: (Bot) -> Void
    @State private var name = ""
    @State private var busy = false
    @State private var failed = false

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
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() }
                    else {
                        Button { submit() } label: { if directory.pendingAgent == nil { Text("Create") } else { Text("Retry") } }
                            .disabled(scope != session.accountWorkspaceScope || AccountWorkspaceContract.validName(name) == nil)
                            .accessibilityIdentifier("account-agent-create")
                    }
                }
            }
        }
        .onAppear { if let pending = directory.pendingAgent { name = pending.name } }
        .interactiveDismissDisabled(busy)
        .presentationDetents([.medium, .large])
    }

    private func submit() {
        guard !busy, scope == session.accountWorkspaceScope else { return }
        busy = true; failed = false
        Task { @MainActor in
            defer { busy = false }
            do {
                let bot = try await directory.createAgent(name: name, session, scope: scope)
                guard scope == session.accountWorkspaceScope else { return }
                Haptics.success(); created(bot)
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
    let created: (AccountGroupDescriptor) -> Void
    @State private var name = ""
    @State private var members = Set<String>()
    @State private var responder = ""
    @State private var busy = false
    @State private var failed = false

    private var agents: [Bot] { directory.current(session)?.agents.bots.filter { $0.hidden != true } ?? [] }
    private var locked: Bool { busy || directory.pendingGroup != nil }
    private var ordered: [String] { directory.pendingGroup?.members ?? agents.map(\.id).filter(members.contains) }
    private var eligible: Bool {
        scope == session.accountWorkspaceScope && directory.current(session)?.groups?.supported == true &&
        AccountWorkspaceContract.validName(name) != nil && (2...12).contains(ordered.count) && ordered.contains(responder)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Name", text: $name)
                        .disabled(locked)
                        .accessibilityIdentifier("account-group-name")
                }
                Section {
                    ForEach(agents) { bot in
                        Button {
                            if members.contains(bot.id) { members.remove(bot.id) }
                            else if members.count < 12 { members.insert(bot.id) }
                        } label: {
                            HStack(spacing: CompanionSpacing.row) {
                                BotAvatarView(bot: bot, size: 34, state: .idle, animated: false)
                                Text(verbatim: bot.name).foregroundStyle(.primary)
                                Spacer()
                                Image(systemName: members.contains(bot.id) ? "checkmark.circle.fill" : "circle")
                                    .foregroundStyle(members.contains(bot.id) ? Color.accentColor : Color.secondary)
                            }
                            .frame(minHeight: CompanionSpacing.tapTarget)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(locked || (!members.contains(bot.id) && members.count >= 12))
                        .accessibilityIdentifier("account-group-member-" + bot.id)
                        .accessibilityAddTraits(members.contains(bot.id) ? .isSelected : [])
                    }
                } header: { Text(verbatim: "AI Agents") }
                footer: { Text("Select 2–12 AI Agents.", tableName: "AccountWorkspace") }
                if !members.isEmpty {
                    Picker(selection: $responder) {
                        ForEach(ordered, id: \.self) { id in
                            Text(verbatim: agents.first(where: { $0.id == id })?.name ?? "AI Agent").tag(id)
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
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) }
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
        .onAppear {
            if let pending = directory.pendingGroup {
                name = pending.name; members = Set(pending.members); responder = pending.responder
            }
        }
        .onChange(of: members) { _, value in
            if !value.contains(responder) { responder = ordered.first ?? "" }
        }
        .interactiveDismissDisabled(busy)
        .presentationDetents([.large])
    }
    private func submit() {
        guard eligible, !busy else { return }
        let ids = ordered; let selected = responder
        busy = true; failed = false
        Task { @MainActor in
            defer { busy = false }
            do {
                let group = try await directory.createGroup(name: name, members: ids, responder: selected, session, scope: scope)
                guard scope == session.accountWorkspaceScope else { return }
                Haptics.success(); created(group)
                await directory.refresh(session, scope: scope)
            } catch { if scope == session.accountWorkspaceScope { failed = true } }
        }
    }
}

struct AccountGroupChatView: View {
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var phase
    @ObservedObject var directory: AccountAgentDirectory
    @ObservedObject var model: AccountGroupConversation
    let route: AccountGroupRoute
    @FocusState private var focused: Bool
    @State private var approval: AccountGroupTurnIntent?
    @State private var askingApproval = false
    @State private var presentationReady = false
    private var active: Bool { route.scope == session.accountWorkspaceScope && route.id == model.groupID }
    private var verified: Bool { presentationReady && active && phase == .active && model.verifiedScope == route.scope && model.group?.id == route.id }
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
                        if model.failedRead {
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
                        ForEach(model.messages) { message in
                            messageRow(message, group: group).id(message.id)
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
            approval = nil; askingApproval = false; focused = false
            presentationReady = false; model.invalidatePresentation()
        }
        .onChange(of: phase) { _, value in
            if value != .active {
                approval = nil; askingApproval = false
                presentationReady = false; model.invalidatePresentation()
            }
        }
        .onDisappear {
            approval = nil; askingApproval = false
            presentationReady = false; model.invalidatePresentation()
        }
        .alert(ProductPrivacyCopy.title, isPresented: $askingApproval) {
            Button { approval = nil } label: { ProductPrivacyCopy.decline }
            Button {
                guard let intent = approval, active, verified, phase == .active,
                      intent.text.utf8.elementsEqual(model.draft.utf8), model.responder == intent.responder else { approval = nil; return }
                approval = nil
                session.allowAI(true, for: route.scope.identity.clientRevision)
                if session.allowsAI { send(intent) }
            } label: { ProductPrivacyCopy.allowAndSend }
        } message: { ProductPrivacyCopy.chatDisclosure }
        .privacySensitive()
    }

    private func readCurrent() async {
        guard active, phase == .active else { return }
        await model.refresh(session, scope: route.scope)
        guard !Task.isCancelled, active, phase == .active else { return }
        presentationReady = model.verifiedScope == route.scope
    }

    private func messageRow(_ message: Message, group: AccountGroupDescriptor) -> some View {
        let user = message.role == .user
        return HStack {
            if user { Spacer(minLength: CompanionSpacing.section) }
            VStack(alignment: .leading, spacing: CompanionSpacing.tight) {
                if !user {
                    if let from = message.from, group.memberIds.contains(from.botId) {
                        Text(verbatim: from.name).font(CompanionType.detail.weight(.semibold)).foregroundStyle(.primary)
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
                    ForEach(group.memberIds, id: \.self) { id in
                        Text(verbatim: agents.first(where: { $0.id == id })?.name ?? "AI Agent").tag(id)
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
                        .disabled(phase != .active || !membersVerified || !model.canPrepare(session, scope: route.scope))
                        .accessibilityIdentifier("account-group-send")
                }
            }
            ProductPrivacyCopy.chatDisclosure.font(CompanionType.detail).foregroundStyle(.secondary)
        }
        .padding(.horizontal, CompanionLayout.listInset)
        .padding(.vertical, CompanionSpacing.small)
        .background(.regularMaterial)
    }
    private func prepareSend() {
        guard phase == .active, membersVerified, let intent = model.prepare(session, scope: route.scope) else { return }
        if session.allowsAI { send(intent) }
        else { approval = intent; askingApproval = true }
    }
    private func send(_ intent: AccountGroupTurnIntent) {
        guard active, verified, phase == .active, membersVerified, session.allowsAI else { return }
        focused = false
        Task { await model.send(intent, session, scope: route.scope) }
    }
}
