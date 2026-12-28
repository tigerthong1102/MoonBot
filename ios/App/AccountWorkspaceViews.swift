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
                            .disabled(scope != session.accountWorkspaceScope || AccountWorkspaceContract.validName(name) == nil)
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
    @State private var confirmingClose = false
    private var edited: Bool { directory.pendingGroup == nil && (!name.isEmpty || !members.isEmpty) }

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
        .onAppear {
            if let pending = directory.pendingGroup {
                name = pending.name; members = Set(pending.members); responder = pending.responder
            }
        }
        .onChange(of: members) { _, value in
            if !value.contains(responder) { responder = ordered.first ?? "" }
        }
        .interactiveDismissDisabled(busy || edited)
        .confirmationDialog(Text("Discard unsaved changes?", tableName: "StartupBotMobile"), isPresented: $confirmingClose, titleVisibility: .visible) {
            Button(role: .destructive) { dismiss() } label: { Text("Discard changes", tableName: "StartupBotMobile") }
            Button("Cancel", role: .cancel) {}
        }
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
            } else if route.historyChanged(in: directory.current(session)) {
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
