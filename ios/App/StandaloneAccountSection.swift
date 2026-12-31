import CompanionCore
import StoreKit
import SwiftUI

struct AIPlanLink {
    enum Section: String {
        case plans, billing, credits
    }

    private let origin: String

    init?(_ setting: String?) {
        let pattern = #"\Ahttps://(?!xn--)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.startupbot\.ai\z"#
        guard let setting, setting.range(of: pattern, options: .regularExpression) != nil else { return nil }
        origin = setting
    }

    static func matchesGateway(_ connection: Connection, origin: String?) -> Bool {
        guard let origin else { return false }
        return connection.activeEndpoint?.url == origin && connection.serverEnvironmentId == "startupbot-mobile:" + origin
    }

    func destination(locale: Locale, section: Section = .plans, storefront: () async -> String? = { await Storefront.current?.countryCode }) async -> URL? {
        guard await storefront() == "USA", !Task.isCancelled else { return nil }
        let language = locale.language.languageCode?.identifier == "vi" ? "vi" : "en"
        let page = ["https://billing.startupbot.ai", "https://app.startupbot.ai"].contains(origin)
            ? "https://app.startupbot.ai/billing" : origin + "/"
        return URL(string: page + "?lang=" + language + "#" + section.rawValue)
    }
}

struct StandaloneAccountSection<Profile: View>: View {
    @EnvironmentObject private var session: Session
    @Environment(\.locale) private var locale
    @Environment(\.scenePhase) private var phase
    @Environment(\.dynamicTypeSize) private var typeSize
    let connectionID: String
    let revision: UUID
    @ViewBuilder let profile: Profile
    @State private var eligible = false
    @State private var plan: PlanStatus = .loading
    @State private var opening: Task<Void, Never>?
    @State private var failed = false
    @State private var billingFrom: String?

    private enum PlanStatus {
        case loading, available(String?), unavailable
    }

    private var link: AIPlanLink? {
        AIPlanLink(Bundle.main.object(forInfoDictionaryKey: "StartupBotAIBillingOrigin") as? String)
    }

    private var current: Bool {
        guard phase == .active, session.status == .live, session.clientRevision == revision,
              let connection = session.connection, connection.id == connectionID else { return false }
        return AIPlanLink.matchesGateway(connection, origin: MobileChatButton.connection?.activeEndpoint?.url)
    }

    var body: some View {
        Section {
            profile
                .task(id: current) {
                    eligible = false
                    guard current, let link else { return }
                    await updateEligibility(link)
                    for await _ in Storefront.updates {
                        guard !Task.isCancelled else { return }
                        await updateEligibility(link)
                    }
                }
            if current && eligible {
                planRow
                    .task(id: session.accountWorkspaceScope) { await refreshPlan() }
                    .onDisappear {
                        opening?.cancel()
                        opening = nil
                        failed = false
                        plan = .loading
                    }
                accountLink(.billing, label: "Billing")
                accountLink(.credits, label: "Buy Startup AI Credit")
            }
        } header: {
            Text("Standalone account", tableName: "StartupBotMobile")
        }
    }

    private func accountLink(_ section: AIPlanLink.Section, label: LocalizedStringKey) -> some View {
        Button { open(section) } label: {
            HStack {
                Text(label, tableName: "StartupBotMobile")
                Spacer()
                Image(systemName: "arrow.up.right").accessibilityHidden(true)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .accessibilityIdentifier("account-ai-" + section.rawValue)
        .disabled(opening != nil)
    }

    private var planRow: some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10))
            : AnyLayout(HStackLayout(spacing: 12))
        return layout {
            VStack(alignment: .leading, spacing: 4) {
                Group {
                    if case let .available(name?) = plan {
                        Text(verbatim: name)
                    } else {
                        Text(verbatim: "Startup AI Plan")
                    }
                }
                .font(.body.weight(.medium))
                .accessibilityIdentifier("account-ai-plan-name")
                if case .unavailable = plan {
                    Text("Data unavailable", tableName: "StartupBotMobile")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
                Text("Use the same account in your browser.", tableName: "StartupBotMobile")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                if failed {
                    Text("Try again.").font(.footnote)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)

            Button(action: { open(.plans) }) {
                Text("See Startup AI Plan", tableName: "StartupBotMobile")
                    .font(.subheadline.weight(.semibold))
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .foregroundStyle(Color(uiColor: .systemBackground))
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .background(.primary, in: Capsule())
                    .frame(minHeight: 46)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("account-ai-plans")
            .disabled(opening != nil)
        }
        .padding(.vertical, 4)
    }

    private func refreshPlan() async {
        plan = .loading
        let owner = session.accountWorkspaceScope
        var checkUsage = true
        await PlanActivation.observe(while: {
            current && eligible && owner == session.accountWorkspaceScope
        }, read: { () -> PlanStatus in
            do { return .available(try await activePlan(checkUsage: checkUsage)) }
            catch { return .unavailable }
        }, needsRetry: { result in
            plan = result
            if case let .available(name) = result {
                if let name { return name == billingFrom }
                checkUsage = false
            }
            return true
        })
        if !Task.isCancelled { billingFrom = nil }
    }

    private func activePlan(checkUsage: Bool) async throws -> String? {
        #if DEBUG && AI_PLAN_FIXTURE && targetEnvironment(simulator)
        guard let preview = AIPlanPreview.current else { throw CancellationError() }
        return try await preview.activePlan()
        #else
        if let scope = session.accountWorkspaceScope, scope.identity.connectionID == connectionID,
           scope.identity.clientRevision == revision {
            if !checkUsage { return try await session.mobilePlus(scope)?.plan.displayName }
            if let entry = try? await session.mobilePlus(scope) { return entry.plan.displayName }
        }
        try Task.checkCancellation()
        guard current else { throw CancellationError() }
        let snapshot = try await session.accountUsage(connectionID: connectionID, revision: revision)
        guard let commercial = snapshot.usage.commercial, commercial.active else { return nil }
        return commercial.name
        #endif
    }

    private func destination(_ link: AIPlanLink, section: AIPlanLink.Section = .plans, onTap: Bool) async -> URL? {
        #if DEBUG && AI_PLAN_FIXTURE && targetEnvironment(simulator)
        return await AIPlanPreview.current?.destination(link, locale: locale, section: section, onTap: onTap)
        #else
        return await link.destination(locale: locale, section: section)
        #endif
    }

    private func updateEligibility(_ link: AIPlanLink) async {
        let allowed = await destination(link, onTap: false) != nil
        guard !Task.isCancelled else { return }
        eligible = allowed
    }

    private func open(_ section: AIPlanLink.Section) {
        guard opening == nil, current, eligible, let link else { return }
        failed = false
        opening = Task {
            defer { if !Task.isCancelled { opening = nil } }
            let url = await destination(link, section: section, onTap: true)
            guard !Task.isCancelled, current, eligible else { return }
            guard let url else { eligible = false; return }
            if case let .available(name) = plan { billingFrom = name }
            let opened = await UIApplication.shared.open(url)
            if !Task.isCancelled {
                failed = !opened
                if !opened { billingFrom = nil }
            }
        }
    }
}
