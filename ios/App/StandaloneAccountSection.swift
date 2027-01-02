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
    func billingHandoff(_ target: MobileBillingTarget, locale: Locale, scope: AccountWorkspaceScope, intent: String? = nil) async throws -> URL {
        try await accountWorkspaceRequest(scope) { client in
            try await client.mobileBillingHandoff(target, locale: locale, intent: intent, beforeDispatch: workspaceDispatch(scope))
        }
    }
}

enum AIPlanStatus: Equatable {
    enum Terms: Equatable {
        case pass, renewing, nonRenewing, renewalReview, pendingUpgrade(StartupBotPlanTier)
    }

    case loading, available(String?), unavailable, invoicesOnly(String?)
    case resume(StartupBotPlanTier)
    case managed(String, ends: Date, terms: Terms, allowedTiers: [StartupBotPlanTier]? = nil)

    static func subscription(_ name: String, ends: Date, autoRenew: Bool?, allowedTiers: [StartupBotPlanTier]? = nil) -> Self {
        guard let autoRenew else {
            guard let tier = StartupBotPlanTier(name: name), allowedTiers == [tier] else { return .invoicesOnly(name) }
            return .managed(name, ends: ends, terms: .renewalReview, allowedTiers: allowedTiers)
        }
        return .managed(name, ends: ends, terms: autoRenew ? .renewing : .nonRenewing, allowedTiers: allowedTiers)
    }

    static func pass(_ name: String, ends: Date, allowedTiers: [StartupBotPlanTier]? = nil, pendingUpgrade: StartupBotPlanTier?) -> Self {
        if let pendingUpgrade, let allowedTiers, allowedTiers != [pendingUpgrade] { return .invoicesOnly(name) }
        return .managed(name, ends: ends, terms: pendingUpgrade.map(Terms.pendingUpgrade) ?? .pass, allowedTiers: allowedTiers)
    }

    static func verified(_ status: MobileBillingStatus) -> Self {
        switch status {
        case .unavailable: return .unavailable
        case .invoicesOnly: return .invoicesOnly(nil)
        case .inactive: return .available(nil)
        case .resume(let tier): return .resume(tier)
        case .active(let plan):
            if !plan.canPrepare, let resume = plan.pendingUpgrade, plan.settling, plan.reconciling,
               !plan.receiptReview, plan.allowedTiers == [resume] {
                return .managed(plan.displayName, ends: plan.ends, terms: .pendingUpgrade(resume), allowedTiers: [resume])
            }
            guard !plan.settling, !plan.reconciling, !plan.receiptReview else { return .invoicesOnly(plan.displayName) }
            if plan.canPrepare {
                let tier = StartupBotPlanTier(name: plan.displayName)
                guard plan.autoRenew == false, tier == .plus || tier == .pro else { return .invoicesOnly(plan.displayName) }
                return .pass(plan.displayName, ends: plan.ends, allowedTiers: plan.allowedTiers,
                             pendingUpgrade: plan.pendingUpgrade)
            }
            return .subscription(plan.displayName, ends: plan.ends, autoRenew: plan.autoRenew,
                                 allowedTiers: plan.allowedTiers)
        }
    }

    var name: String? {
        switch self {
        case .available(let name), .invoicesOnly(let name): name
        case .managed(let name, _, _, _): name
        default: nil
        }
    }

    var tier: StartupBotPlanTier? { name.flatMap(StartupBotPlanTier.init(name:)) }

    var resumeTier: StartupBotPlanTier? {
        switch self {
        case .resume(let tier), .managed(_, _, .pendingUpgrade(let tier), _): tier
        default: nil
        }
    }

    func serviceURL(for target: MobileBillingTarget, locale: Locale) -> URL? {
        guard case .managed(_, _, .renewalReview, _) = self, permits(target),
              case .plan = target else { return nil }
        let language = locale.language.languageCode?.identifier == "vi" ? "vi" : "en"
        return URL(string: "https://app.startupbot.ai/billing?lang=\(language)&view=invoices&entry=service")
    }

    func checkoutIntent(for target: MobileBillingTarget) -> String? {
        guard case let .plan(choice) = target else { return nil }
        if case .available(nil) = self { return "buy" }
        guard case let .managed(_, ends, .renewing, nil) = self, let tier, choice.monthlyUSD > tier.monthlyUSD,
              let milliseconds = Int64(exactly: (ends.timeIntervalSince1970 * 1000).rounded()) else { return nil }
        return "upgrade:\(tier.rawValue):\(milliseconds)"
    }

    func isLower(_ target: MobileBillingTarget) -> Bool {
        guard case let .plan(choice) = target, let tier else { return false }
        return choice.monthlyUSD < tier.monthlyUSD
    }

    func permits(_ target: MobileBillingTarget, now: Date = .now) -> Bool {
        switch self {
        case .loading, .unavailable: return false
        case .invoicesOnly: return target == .billing
        case .resume(let tier): return target == .billing || target == .plan(tier)
        case .managed(_, let ends, let terms, let allowedTiers):
            if target == .billing { return true }
            guard ends > now, tier != nil else { return false }
            if case let .plan(choice) = target, let allowedTiers, allowedTiers != [choice] { return false }
            switch terms {
            case .pendingUpgrade(let tier): return target == .plan(tier)
            case .renewing: return true
            case .nonRenewing: return target == .credits
            case .renewalReview:
                guard let tier else { return false }
                return target == .plan(tier)
            case .pass: break
            }
        case .available(nil): return target != .credits
        case .available: break
        }
        guard case let .plan(choice) = target, let tier else { return target == .billing }
        return choice.monthlyUSD > tier.monthlyUSD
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
        return try await preview.activePlan()
        #else
        guard current, let scope = session.accountWorkspaceScope, scope.identity.connectionID == connectionID,
              scope.identity.clientRevision == revision else { throw CancellationError() }
        let status = try await session.accountWorkspaceRequest(scope) { client in
            try await client.mobileBillingStatus(beforeDispatch: session.workspaceDispatch(scope))
        }
        guard checkUsage, status == .inactive else { return .verified(status) }
        try Task.checkCancellation()
        guard current, scope == session.accountWorkspaceScope else { throw CancellationError() }
        let snapshot = try await session.accountUsage(connectionID: connectionID, revision: revision)
        if let commercial = snapshot.usage.commercial, commercial.active { return .available(commercial.name) }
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

    private func destination(_ target: MobileBillingTarget, scope: AccountWorkspaceScope?, selection: AIPlanStatus) async throws -> URL {
        #if DEBUG && AI_PLAN_FIXTURE && targetEnvironment(simulator)
        guard let url = AIPlanPreview.current?.destination(target, locale: locale) else { throw CancellationError() }
        return url
        #else
        guard let scope else { throw CancellationError() }
        return try await session.billingHandoff(target, locale: locale, scope: scope, intent: selection.checkoutIntent(for: target))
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
                if case .plan = target {
                    let verified = try await activePlan(checkUsage: selection.name != nil)
                    guard allowed() else { return }
                    guard verified == selection, verified.permits(target) else {
                        refresh = UUID()
                        return
                    }
                }
                let url: URL
                if case .managed(_, _, .renewalReview, _) = selection, case .plan = target {
                    guard let service = selection.serviceURL(for: target, locale: locale) else { return }
                    url = service
                } else {
                    url = try await destination(target, scope: scope, selection: selection)
                }
                await updateEligibility(link, onTap: true)
                guard allowed() else { return }
                billingFrom = plan.name ?? ""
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
