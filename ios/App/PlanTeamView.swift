import CompanionCore
import SwiftUI

struct PlanTeamView: View {
    @EnvironmentObject private var session: Session
    @Environment(\.locale) private var locale
    let connectionID: String
    let revision: UUID
    let account: String
    let plan: CompanionClient.PlanUsage
    let model, brief: String
    let blocked: Bool
    @Binding var review: PlanTeamReview?
    @Binding var latest: CompanionClient.PlanUsage?
    @State private var running: PlanTeamReview.Operation?
    @State private var stopRequested = false
    @State private var failed = false

    var body: some View {
        if let review {
            details(review)
            actions(review)
            answers(review)
        } else {
            let start = PlanTeamReview(account: account, plan: plan, model: model, brief: brief, adaptive: model.isEmpty)
            Button { run(start, .step) } label: {
                VStack(alignment: .leading) {
                    if start.adaptive {
                        Text("Ken chooses the team and models", tableName: "StartupBotMobile")
                    } else {
                        Text("Start team review", tableName: "StartupBotMobile")
                    }
                    Text(verbatim: "≤ " + usageAmount(start.limit, locale: locale))
                    if start.adaptive {
                        Text("Approve each step. Up to seven steps.", tableName: "StartupBotMobile")
                            .font(.footnote)
                    } else {
                        Text("Five reviews and a summary. Start each step yourself.", tableName: "StartupBotMobile")
                            .font(.footnote)
                    }
                }
            }
            .disabled(blocked || !start.canAdvance(using: plan))
            .accessibilityIdentifier("managed-team-start")
        }
    }

    @ViewBuilder private func details(_ team: PlanTeamReview) -> some View {
        LabeledContent {
            if team.adaptive { Text("Ken chooses the team and models", tableName: "StartupBotMobile") }
            else { Text(verbatim: team.model) }
        } label: { Text("Team review", tableName: "StartupBotMobile") }
        DisclosureGroup {
            Text(verbatim: team.brief).textSelection(.enabled)
        } label: { Text("Message") }
        LabeledContent {
            Text(verbatim: "\(team.steps) / \(team.total)")
        } label: { Text("Steps", tableName: "StartupBotMobile") }
        if team.steps > 0 {
            LabeledContent {
                Text(verbatim: usageAmount(team.cost, locale: locale) + " / " + usageAmount(team.limit, locale: locale))
            } label: { Text("Cost", tableName: "StartupBotMobile") }
            LabeledContent {
                Text(verbatim: usageAmount(team.pending, locale: locale))
            } label: { Text("Pending reservation", tableName: "StartupBotMobile") }
        }
        if running != nil { ProgressView { Text("Working…", tableName: "StartupBotMobile") } }
        if team.stopped {
            Text("Stopped", tableName: "StartupBotMobile")
        } else if team.completed {
            Text("Completed")
        }
        if failed || team.uncertain {
            Text("Delivery unconfirmed. Check usage before starting again.", tableName: "StartupBotMobile")
        }
    }

    @ViewBuilder private func answers(_ team: PlanTeamReview) -> some View {
        ForEach(Array(team.answers.indices.reversed()), id: \.self) { index in
            let answer = team.answers[index]
            VStack(alignment: .leading) {
                if let name = answer.department { Text(verbatim: name).font(.headline) }
                else { Text(label(answer.role), tableName: "StartupBotMobile").font(.headline) }
                if let model = answer.usedModel { Text(verbatim: model).font(.caption) }
                Text(verbatim: answer.text).textSelection(.enabled)
            }
        }
    }

    @ViewBuilder private func actions(_ team: PlanTeamReview) -> some View {
        if !team.completed && !team.stopped {
            if !team.uncertain {
                Button { run(team, .step) } label: { Text("Next step", tableName: "StartupBotMobile") }
                    .disabled(running != nil || failed || !team.canAdvance(using: plan))
                    .accessibilityIdentifier("managed-team-next")
            }
            Button {
                if running == .step { stopRequested = true } else { run(team, .stop) }
            } label: { Text("Stop future steps", tableName: "StartupBotMobile") }
                .disabled(stopRequested || running == .status || running == .stop)
                .accessibilityIdentifier("managed-team-stop")
        }
        Button { run(team, .status) } label: { Text("Check status", tableName: "StartupBotMobile") }
            .disabled(running != nil)
            .accessibilityIdentifier("managed-team-status")
        if team.stopped || team.completed || team.uncertain {
            Button { review = nil; failed = false } label: { Text("Clear review", tableName: "StartupBotMobile") }
                .disabled(running != nil)
        }
    }

    @MainActor private func run(_ team: PlanTeamReview, _ operation: PlanTeamReview.Operation) {
        guard running == nil, session.clientRevision == revision, session.connection?.id == connectionID else { return }
        running = operation
        review = team
        failed = false
        Task { @MainActor in
            var updated = team
            do {
                guard session.clientRevision == revision else { return }
                updated = try await session.mobileAccountRequest(connectionID: connectionID) { client in
                    try await client.teamReview(team, operation: operation, account: account, plan: plan)
                }
            } catch {
                if operation == .step { updated.markUnconfirmed() }
                failed = true
            }
            guard revision == session.clientRevision, session.connection?.id == connectionID else { return }
            review = updated
            if !failed { latest = updated.plan }
            running = nil
            if stopRequested {
                stopRequested = false
                if !updated.stopped && !updated.completed { run(updated, .stop) }
            }
        }
    }

    private func label(_ role: PlanTeamReview.Role) -> LocalizedStringKey {
        switch role {
        case .chief: "Strategy"
        case .salesDesk: "Sales"
        case .finance: "Finance"
        case .growth: "Marketing"
        case .operations: "Operations"
        case .coordinator: "Summary"
        case .specialist: "Team review"
        case .audit: "Independent check"
        }
    }
}
