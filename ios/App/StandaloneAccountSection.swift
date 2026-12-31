import CompanionCore
import StoreKit
import SwiftUI

struct AIPlanLink {
    let origin: String

    init?(_ setting: String?) {
        let pattern = #"\Ahttps://(?!xn--)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.startupbot\.ai\z"#
        guard let setting, setting.range(of: pattern, options: .regularExpression) != nil else { return nil }
        origin = setting
    }

    static func matchesGateway(_ connection: Connection, origin: String?) -> Bool {
        guard let origin else { return false }
        return connection.activeEndpoint?.url == origin && connection.serverEnvironmentId == "startupbot-mobile:" + origin
    }

    func eligible(storefront: () async -> String? = { await Storefront.current?.countryCode }) async -> Bool {
        await storefront() == "USA" && !Task.isCancelled
    }
}

extension Session {
    func billingHandoff(_ target: MobileBillingTarget, locale: Locale, scope: AccountWorkspaceScope) async throws -> URL {
        try await accountWorkspaceRequest(scope) { client in
            try await client.mobileBillingHandoff(target, locale: locale, beforeDispatch: workspaceDispatch(scope))
        }
    }
}

enum AIPlanStatus: Equatable {
    enum Terms: Equatable {
        case fixed, renewing, pendingUpgrade(StartupBotPlanTier)
    }

    case loading, available(String?), unavailable
    case resume(StartupBotPlanTier)
    case managed(String, ends: Date, terms: Terms)

    static func managed(_ name: String, ends: Date, autoRenew: Bool) -> Self {
        .managed(name, ends: ends, terms: autoRenew ? .renewing : .fixed)
    }

    static func verified(_ plan: MobilePlusPlan) -> Self {
        if let tier = plan.pendingUpgrade {
            return .managed(plan.displayName, ends: plan.ends, terms: .pendingUpgrade(tier))
        }
        let renewing = !plan.canPrepare && plan.autoRenew == true &&
            !plan.settling && !plan.reconciling && !plan.receiptReview
        return .managed(plan.displayName, ends: plan.ends, autoRenew: renewing)
    }

    var name: String? {
        switch self {
        case .available(let name): name
        case .managed(let name, _, _): name
        default: nil
        }
    }

    var tier: StartupBotPlanTier? { name.flatMap(StartupBotPlanTier.init(name:)) }

    var resumeTier: StartupBotPlanTier? {
        switch self {
        case .resume(let tier), .managed(_, _, .pendingUpgrade(let tier)): tier
        default: nil
        }
    }

    func isLower(_ target: MobileBillingTarget) -> Bool {
        guard case let .plan(choice) = target, let tier else { return false }
        return choice.monthlyUSD < tier.monthlyUSD
    }

    func permits(_ target: MobileBillingTarget, now: Date = .now) -> Bool {
        if let resumeTier {
            if target == .billing { return true }
            if case let .managed(_, ends, _) = self, ends <= now { return false }
            return target == .plan(resumeTier)
        }
        guard case let .plan(choice) = target else { return true }
        if case .available(nil) = self { return true }
        guard let tier else { return false }
        let upgrade = choice.monthlyUSD > tier.monthlyUSD
        if case let .managed(_, ends, terms) = self {
            return ends > now && (terms == .renewing || upgrade)
        }
        return upgrade
    }
}

struct StandaloneAccountSection<Profile: View>: View {
    @EnvironmentObject private var session: Session
    @Environment(\.locale) private var locale
    @Environment(\.scenePhase) private var phase
    let connectionID: String
    let revision: UUID
    @ViewBuilder let profile: Profile
    @State private var eligible = false
    @State private var plan: AIPlanStatus = .loading
    @State private var planScope: AccountWorkspaceScope?
    @State private var showingPlans = false
    @State private var refresh = UUID()
    @State private var pending: MobileBillingTarget?
    @State private var opening: Task<Void, Never>?
    @State private var failed = false
    @State private var billingFrom: String?

    private var link: AIPlanLink? {
        AIPlanLink(Bundle.main.object(forInfoDictionaryKey: "StartupBotAIBillingOrigin") as? String)
    }

    private var current: Bool {
        guard phase == .active, session.status == .live, session.clientRevision == revision,
              let connection = session.connection, connection.id == connectionID else { return false }
        #if !(DEBUG && AI_PLAN_FIXTURE && targetEnvironment(simulator))
        guard session.accountWorkspaceScope != nil else { return false }
        #endif
        return AIPlanLink.matchesGateway(connection, origin: MobileChatButton.connection?.activeEndpoint?.url)
    }

    var body: some View {
        Section {
            profile
                // A Form fans Section modifiers out to its children. Present once
                // from the stable account row, even when returning from Safari.
                .sheet(isPresented: $showingPlans, onDismiss: cancelOpening) {
                    if current && link != nil {
                        AIPlanPicker(plan: displayedPlan, canPurchase: eligible, pending: pending, failed: $failed,
                                     refresh: { refresh = UUID() }, open: open)
                    } else {
                        ProgressView()
                    }
                }
                .onChange(of: session.accountWorkspaceScope) { _, _ in
                    cancelOpening()
                    showingPlans = false
                    billingFrom = nil
                }
                .task(id: current) {
                    eligible = false
                    guard current, let link else { return }
                    await updateEligibility(link)
                    for await _ in Storefront.updates {
                        guard !Task.isCancelled else { return }
                        await updateEligibility(link)
                    }
                }
            if current && link != nil {
                Button { showingPlans = true } label: {
                    HStack(spacing: 12) {
                        Image(systemName: "creditcard").accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Plan & billing", tableName: "StartupBotMobile").foregroundStyle(.primary)
                            Text(verbatim: displayedPlan.name ?? "Startup AI Plan")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                                .accessibilityIdentifier("account-ai-plan-name")
                        }
                        Spacer()
                        Image(systemName: "chevron.forward").font(.caption.bold()).foregroundStyle(.tertiary)
                    }
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("account-ai-plans")
                .task(id: session.accountWorkspaceScope) { await refreshPlan() }
                .id(refresh)
                .onDisappear {
                    cancelOpening()
                    plan = .loading
                }
            }
        } header: {
            Text("Standalone account", tableName: "StartupBotMobile")
        }
    }

    private var displayedPlan: AIPlanStatus {
        planScope == session.accountWorkspaceScope ? plan : .loading
    }

    private func cancelOpening() {
        opening?.cancel()
        opening = nil
        pending = nil
        failed = false
    }

    private func refreshPlan() async {
        plan = .loading
        let owner = session.accountWorkspaceScope
        planScope = owner
        var checkUsage = true
        await PlanActivation.observe(while: {
            current && owner == session.accountWorkspaceScope
        }, read: { () -> AIPlanStatus in
            do { return try await activePlan(checkUsage: checkUsage) }
            catch { return .unavailable }
        }, needsRetry: { result in
            plan = result
            if case .resume = result { return billingFrom != nil }
            if let name = result.name { return name == billingFrom }
            if case .available(nil) = result { checkUsage = false }
            return true
        })
        if !Task.isCancelled { billingFrom = nil }
    }

    private func activePlan(checkUsage: Bool) async throws -> AIPlanStatus {
        #if DEBUG && AI_PLAN_FIXTURE && targetEnvironment(simulator)
        guard let preview = AIPlanPreview.current else { throw CancellationError() }
        let name = try await preview.activePlan()
        if let name, name.hasPrefix("resume:") {
            guard let tier = StartupBotPlanTier(rawValue: String(name.dropFirst("resume:".count))) else { return .unavailable }
            return .resume(tier)
        }
        if name == "plus-pending-super" {
            return .managed("Startup AI Plus", ends: Date(timeIntervalSince1970: 4_102_444_800), terms: .pendingUpgrade(.super))
        }
        if preview.scenario == "renewing", let name {
            return .managed(name, ends: Date(timeIntervalSince1970: 4_102_444_800), autoRenew: true)
        }
        return .available(name)
        #else
        guard current, let scope = session.accountWorkspaceScope, scope.identity.connectionID == connectionID,
              scope.identity.clientRevision == revision else { throw CancellationError() }
        let status = try? await session.accountWorkspaceRequest(scope) { client in
            try await client.mobileBillingStatus(beforeDispatch: session.workspaceDispatch(scope))
        }
        switch status {
        case .active(let grant): return .verified(grant)
        case .resume(let tier): return .resume(tier)
        case .inactive, nil: break
        }
        if !checkUsage { return status == nil ? .unavailable : .available(nil) }
        try Task.checkCancellation()
        guard current, scope == session.accountWorkspaceScope else { throw CancellationError() }
        let snapshot = try await session.accountUsage(connectionID: connectionID, revision: revision)
        if let commercial = snapshot.usage.commercial, commercial.active { return .available(commercial.name) }
        if status == nil { return .unavailable }
        return .available(nil)
        #endif
    }

    private func updateEligibility(_ link: AIPlanLink, onTap: Bool = false) async {
        #if DEBUG && AI_PLAN_FIXTURE && targetEnvironment(simulator)
        let allowed = await AIPlanPreview.current?.eligible(link, onTap: onTap) == true
        #else
        let allowed = await link.eligible()
        #endif
        guard !Task.isCancelled else { return }
        eligible = allowed
        if !allowed { cancelOpening() }
    }

    private func destination(_ target: MobileBillingTarget, scope: AccountWorkspaceScope?) async throws -> URL {
        #if DEBUG && AI_PLAN_FIXTURE && targetEnvironment(simulator)
        guard let url = AIPlanPreview.current?.destination(target, locale: locale) else { throw CancellationError() }
        return url
        #else
        guard let scope else { throw CancellationError() }
        return try await session.billingHandoff(target, locale: locale, scope: scope)
        #endif
    }

    private func open(_ target: MobileBillingTarget) {
        let scope = session.accountWorkspaceScope
        let selection = displayedPlan
        func allowed() -> Bool {
            !Task.isCancelled && current && eligible && showingPlans && scope == session.accountWorkspaceScope &&
                displayedPlan == selection && selection.permits(target)
        }
        guard opening == nil, allowed(), let link else { return }
        failed = false
        pending = target
        opening = Task {
            defer {
                if !Task.isCancelled {
                    opening = nil
                    pending = nil
                }
            }
            await updateEligibility(link, onTap: true)
            guard allowed() else { return }
            do {
                if case let .plan(tier) = target, selection.tier == tier || selection.isLower(target) {
                    let verified = try await activePlan(checkUsage: false)
                    guard allowed() else { return }
                    guard verified == selection, verified.permits(target) else {
                        refresh = UUID()
                        return
                    }
                }
                let url = try await destination(target, scope: scope)
                await updateEligibility(link, onTap: true)
                guard allowed() else { return }
                billingFrom = plan.name ?? "" // A first purchase may still be settling on return.
                if !(await UIApplication.shared.open(url)), allowed() {
                    failed = true
                    billingFrom = nil
                }
            } catch {
                if allowed() { failed = true }
            }
        }
    }
}
