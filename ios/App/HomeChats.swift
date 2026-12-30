import CompanionCore
import SwiftUI

struct HomeChats: View {
    @EnvironmentObject private var session: Session
    @EnvironmentObject private var home: ProviderHome
    @Environment(\.scenePhase) private var scenePhase
    @State private var now = Date.now
    @State private var linked: LinkedAIComputer?
    @State private var managedPlan: ManagedPlanCheck?
    @State private var plus: MobilePlusEntry?
    @State private var openedPlan: MobilePlusEntry?
    @State private var failedPlan: AccountWorkspaceScope?
    @State private var refreshPlan = UUID()
    @Binding var checkedPlan: AccountWorkspaceScope?
    @State private var openingComputer: UUID?
    @State private var enteringKey = false
    @State private var showingComputers = false
    let store: ThreadShortcuts
    var canSwitch: () -> Bool = { true }
    let openCompany: (AccountWorkspaceScope) -> Void

    private var allowsSwitch: Bool {
        canSwitch() && !enteringKey && !showingComputers && scenePhase == .active
    }

    private var allowsComputerSwitch: Bool { allowsSwitch && session.mobilePlusDraft == nil }

    private struct Lookup: Hashable {
        let owner: PhoneTwinScope
        let revision: UUID
        let connections: [Connection]
    }

    private var lookup: Lookup? {
        guard scenePhase == .active, let scope = session.liveAIAccount else { return nil }
        return Lookup(owner: scope, revision: session.workspaceLiveRevision, connections: session.connections)
    }

    @ViewBuilder private var planRow: some View {
        if let failedPlan, failedPlan == session.accountWorkspaceScope {
            MobilePlusRetry {
                guard session.accountWorkspaceScope == failedPlan else { return }
                self.failedPlan = nil
                managedPlan = nil
                checkedPlan = nil
                refreshPlan = UUID()
            }
        } else if let plus, session.accountWorkspaceScope == plus.scope, !session.state.planOnly {
            PlanChatLink(connectionID: plus.scope.identity.connectionID, plus: plus)
                .buttonStyle(.borderedProminent)
                .disabled(!allowsSwitch || openingComputer != nil)
                .padding(.horizontal, CompanionLayout.listInset)
        } else if let managedPlan, let name = managedPlan.name, session.accountWorkspaceScope == managedPlan.scope, !session.state.planOnly {
            PlanChatLink(connectionID: managedPlan.scope.identity.connectionID, plan: name)
                .buttonStyle(.bordered)
                .disabled(!allowsSwitch || openingComputer != nil)
                .padding(.horizontal, CompanionLayout.listInset)
        }
    }

    @ViewBuilder private var companyRow: some View {
        if let scope = session.homeCompanyScope {
            Button {
                guard scenePhase == .active, openingComputer == nil, !enteringKey, !showingComputers,
                      session.homeCompanyScope == scope else { return }
                openCompany(scope)
            } label: {
                HStack(spacing: CompanionSpacing.small) {
                    Image(systemName: "building.2").foregroundStyle(Color.accentColor).accessibilityHidden(true)
                    Text("Business profiles").multilineTextAlignment(.leading)
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.forward").font(CompanionType.detail)
                        .foregroundStyle(.secondary).accessibilityHidden(true)
                }
                .font(CompanionType.content.weight(.medium))
                .padding(.horizontal, CompanionSpacing.row)
                .padding(.vertical, CompanionSpacing.tight)
                .frame(minHeight: CompanionSpacing.tapTarget)
                .background(Color.primary.opacity(0.055), in: RoundedRectangle(cornerRadius: CompanionSpacing.row))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("home-company")
            .disabled(openingComputer != nil || enteringKey || showingComputers)
            .padding(.horizontal, CompanionLayout.listInset)
        }
    }

    @ViewBuilder private func pairedSource(_ match: LinkedAIComputer) -> some View {
        Button {
            guard allowsComputerSwitch, openingComputer == nil else { return }
            openingComputer = UUID()
        } label: {
            HStack(spacing: CompanionSpacing.small) {
                Image(systemName: "laptopcomputer").accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: match.computer.name).font(CompanionType.content.weight(.medium))
                    Text("Tap to switch").font(CompanionType.detail)
                        .foregroundStyle(Color.primary.opacity(0.72))
                }
                .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                if openingComputer != nil { ProgressView() }
                else { Image(systemName: "chevron.forward").font(CompanionType.detail).accessibilityHidden(true) }
            }
            .padding(.horizontal, CompanionSpacing.row)
            .padding(.vertical, CompanionSpacing.small)
            .frame(minHeight: CompanionSpacing.primaryControl)
            .background(Color.primary.opacity(0.055), in: RoundedRectangle(cornerRadius: CompanionSpacing.row))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("home-linked-computer")
        .disabled(!allowsComputerSwitch || openingComputer != nil)
        .padding(.horizontal, CompanionLayout.listInset)
        .task(id: openingComputer) {
            guard let attempt = openingComputer else { return }
            let fresh = await session.linkedAIComputer(for: match.scope)
            guard openingComputer == attempt, !Task.isCancelled else { return }
            openingComputer = nil
            guard allowsComputerSwitch, linked == match else { return }
            guard fresh == match else { linked = nil; return }
            session.switchComputer(to: match.computer.id, verified: match)
        }
    }

    static func recentChats(_ snapshot: ThreadShortcuts.Snapshot, state: CompanionState,
                            mobileChief: Bot?) -> [ThreadShortcuts.Entry] {
        snapshot.recentChats.filter { entry in
            guard let chief = mobileChief, entry.thread == chief.id, chief.threadId == chief.id,
                  case let .bot(bot) = entry.parent, bot.id == chief.id,
                  state.hasLoadedPage(forThread: entry.thread) else { return true }
            return !state.visibleTranscript(forThread: entry.thread).isEmpty
        }
    }

    var body: some View {
        let snapshot = store.snapshot(session.state, includeRooms: !session.isMobileAccount,
                                      now: now.timeIntervalSince1970 * 1_000)
        let entries = Self.recentChats(snapshot, state: session.state, mobileChief: session.isMobileAccount ? session.homeChief : nil)
        let current = linked.flatMap { saved in
            saved.isCurrent(account: lookup?.owner, revision: session.workspaceLiveRevision, computers: session.connections) ? saved : nil
        }
        let workspace = scenePhase == .active ? session.accountWorkspaceScope : nil
        let routerWorkspace = session.state.planOnly ? nil : workspace
        GeometryReader { geometry in
            ScrollView {
                if entries.isEmpty {
                    let paid = routerWorkspace.map { plus?.scope == $0 } ?? false
                    let offerPersonalKey = scenePhase == .active && session.isMobileAccount && session.status == .live && !session.state.planOnly
                        && !paid && (workspace == nil || checkedPlan == workspace)
                        && session.homeChief != nil && home.available == nil && !home.routerConnected(for: session.providerHomeScope)
                        && !(session.homeChief?.tasks ?? []).contains { $0.modelSelection?.instanceId == "openai-direct" }
                    let needsAI = offerPersonalKey && ManagedPlanCheck.suggestSetup(in: workspace, after: managedPlan)
                    VStack(spacing: CompanionSpacing.row) {
                        HomeChiefWelcome(needsAI: needsAI)
                            .disabled(openingComputer != nil)
                        planRow
                        companyRow
                        if offerPersonalKey {
                            HomeAIChoices(enteringKey: $enteringKey, showingComputers: $showingComputers, showsHint: current == nil && needsAI)
                        }
                        if let current { pairedSource(current) }
                    }
                    .padding(.bottom, CompanionSpacing.section)
                    .frame(minHeight: geometry.size.height)
                } else {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        HomeChiefWelcome(compact: true)
                            .disabled(openingComputer != nil)
                        planRow
                        companyRow
                            .padding(.bottom, CompanionSpacing.small)
                        if let current { pairedSource(current) }
                        if entries.count > 1 {
                            Text("Recent chats", tableName: "ThreadShortcuts")
                                .font(.title3.bold())
                                .accessibilityAddTraits(.isHeader)
                                .padding(.horizontal, CompanionLayout.listInset)
                                .padding(.vertical, CompanionSpacing.small)
                        }
                        ForEach(entries) { entry in
                            HomeChatRow(entry: entry, last: entry.id == entries.last?.id)
                        }
                    }
                    .padding(.bottom, CompanionSpacing.row)
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .refreshable { await session.refresh() }
        }
        .sheet(isPresented: $enteringKey) {
            DirectChatView(store: DirectKeychain(connectionID: session.connection?.id), detectOnEntry: true)
                .id(session.clientRevision)
        }
        .navigationDestination(isPresented: $showingComputers) { ConnectedComputersView() }
        .navigationDestination(isPresented: Binding(get: { openedPlan != nil }, set: { if !$0 { openedPlan = nil } })) {
            if let openedPlan, openedPlan.scope.identity == session.accountWorkspaceIdentity {
                MobilePlusChat(entry: openedPlan)
            }
        }
        .onChange(of: session.accountWorkspaceIdentity) { _, identity in
            if openedPlan?.scope.identity != identity { openedPlan = nil }
        }
        .onChange(of: session.clientRevision) { _, _ in
            enteringKey = false
            showingComputers = false
        }
        .onChange(of: allowsComputerSwitch) { _, allowed in if !allowed { openingComputer = nil } }
        .onDisappear { openingComputer = nil }
        .task(id: openedPlan == nil ? workspace.map { PlusPoll(scope: $0, refresh: refreshPlan) } : nil) {
            guard let scope = workspace, openedPlan == nil else { return }
            var checkedUsage = false
            @MainActor func isCurrent() -> Bool {
                !Task.isCancelled && scenePhase == .active && openedPlan == nil && scope == session.accountWorkspaceScope
            }
            @MainActor func applyPlan(_ result: MobilePlusAvailability) async -> Bool {
                checkedPlan = scope
                plus = nil
                switch result {
                case .active(let entry) where entry.plan.ends > .now:
                    failedPlan = nil
                    plus = entry
                    checkedUsage = false
                    managedPlan = nil
                    if home.shouldOpenPaidChat(entry, in: session, idle: allowsSwitch && openingComputer == nil) {
                        openedPlan = entry
                    }
                    return false
                case .unavailable, .active:
                    managedPlan = nil
                    failedPlan = scope
                    checkedUsage = false
                    return true
                case .inactive: break
                }
                guard !session.state.planOnly else {
                    failedPlan = nil
                    managedPlan = nil
                    checkedUsage = false
                    return true
                }
                guard !checkedUsage else { return true }
                managedPlan = nil
                let identity = scope.identity
                let usage = try? await session.accountUsage(connectionID: identity.connectionID, revision: identity.clientRevision)
                guard isCurrent() else { return false }
                guard let usage else {
                    failedPlan = scope
                    return true
                }
                // Only cache a successful lookup. Transient failures share the bounded plan retry schedule.
                checkedUsage = true
                failedPlan = nil
                let name = usage.usage.commercial.flatMap { $0.active ? $0.displayName : nil }
                managedPlan = ManagedPlanCheck(scope: scope, name: name)
                return true
            }
            while isCurrent() {
                await PlanActivation.observe(while: { isCurrent() }, read: { await session.checkMobilePlus(scope) },
                                             needsRetry: { await applyPlan($0) })
                guard isCurrent(), let entry = plus, entry.scope == scope else { return }
                do { try await PaidBalanceLookup.waitForExpiry(entry.plan.ends) } catch { return }
                guard isCurrent(), plus == entry else { return }
                // Renewal can still be pending. Reuse the bounded activation checks
                // so transient failures preserve the draft and a new period can appear.
                plus = nil
                checkedPlan = nil
            }
        }
        .task(id: routerWorkspace) {
            guard let workspace = routerWorkspace else { return }
            let id = workspace.identity.connectionID
            let scope = ProviderHome.Scope(connectionID: id, revision: workspace.identity.clientRevision,
                                           historyRevision: workspace.identity.historyRevision)
            await home.refreshRouterIfNeeded(for: scope, isCurrent: {
                session.accountWorkspaceScope == workspace && session.providerHomeScope == scope && !session.state.planOnly
            }, account: {
                try await session.mobileAccountRequest(connectionID: id) { try await $0.mobileHistoryScope().account }
            }, status: { owner in
                let router = try await session.mobileAccountRequest(connectionID: id) {
                    try await $0.personalRouter(account: owner, operation: .status)
                }
                return router.enabled == true && router.connected == true
            })
        }
        .task(id: lookup) {
            openingComputer = nil
            linked = nil
            guard let scope = lookup?.owner, let match = await session.linkedAIComputer(for: scope),
                  !Task.isCancelled, lookup?.owner == match.scope else { return }
            linked = match
        }
        .onChange(of: scenePhase) { if scenePhase == .active { now = .now } }
        .task(id: snapshot.nextSnooze) {
            guard let wake = snapshot.nextSnooze else { return }
            let deadline = Date(timeIntervalSince1970: wake / 1_000)
            do {
                while deadline.timeIntervalSinceNow > 0 {
                    try await Task.sleep(for: .seconds(min(86_400, deadline.timeIntervalSinceNow)))
                }
                try Task.checkCancellation()
                now = .now
            } catch { return }
        }
    }
}

private struct HomeChatRow: View {
    @EnvironmentObject private var session: Session
    @AppStorage(PrefKey.messageDot) private var messageDot = true
    let entry: ThreadShortcuts.Entry
    let last: Bool

    var body: some View {
        if let chat = entry.parent.projected(in: session.state, forThread: entry.thread) {
            let line = session.state.messageLine(for: chat)
            let displayTitle: String = {
                if case let .bot(bot) = chat {
                    return HomeChatLaunch.displayThreadTitle(entry.title, threadID: entry.thread, bot: bot, mobile: session.isMobileAccount)
                }
                return entry.title
            }()
            NavigationLink(value: chat) {
                HStack(spacing: CompanionLayout.rowGap) {
                    ChatAvatarView(chat: chat, size: 44).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 3) {
                        ConversationHeading(title: displayTitle, line: line, showsDot: messageDot,
                                            subtitle: displayTitle == chat.name ? "" : chat.name)
                        ConversationExcerpt(line: line)
                    }
                    .padding(.vertical, CompanionSpacing.small)
                    .overlay(alignment: .bottom) { if !last { Divider().opacity(0.62) } }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("home-thread.\(entry.thread)")
            .padding(.horizontal, CompanionLayout.listInset)
        }
    }
}
