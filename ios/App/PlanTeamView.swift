import CompanionCore
import SwiftUI

enum PlanTeamFailure {
    case notSent, unconfirmed, statusUnavailable

    static func classify(_ error: Error, operation: PlanTeamReview.Operation, dispatched: Bool, previous: Self? = nil) -> Self? {
        if operation == .status {
            if error is CancellationError || previous == .unconfirmed { return previous }
            return .statusUnavailable
        }
        guard operation == .step, !dispatched else { return .unconfirmed }
        return error is CancellationError ? nil : .notSent
    }
}

struct PlanTeamView: View {
    @EnvironmentObject private var session: Session
    @Environment(\.locale) private var locale
    let connectionID: String
    let revision: UUID
    let account: String
    let plan: CompanionClient.PlanUsage
    let model, brief: String
    let blocked: Bool
    private var stepBlocked: Bool { blocked || !session.allowsAI }
    let verification: PlanVerification
    let permit: UUID?
    @Binding var review: PlanTeamReview?
    @Binding var latest: CompanionClient.PlanUsage?
    @Binding var archiveBusy: Bool
    @State private var remember = false
    @State private var saved: [PlanTeamReview.Saved]?
    @State private var deleting: PlanTeamReview.Saved?
    @State private var archiveError = false
    @State private var running: PlanTeamReview.Operation?
    @State private var stopRequested = false
    @State private var confirming = false
    @State private var automatic = false
    @Environment(\.scenePhase) private var phase
    @State private var failure: PlanTeamFailure?
    private var failed: Bool { failure == .unconfirmed }
    @State private var business = ""
    @State private var custom = ""
    @State private var area = ""
    @State private var competitors = ""
    @State private var suggest = false
    @State private var amendment = ""
    private var correction: String? {
        let value = amendment.trimmingCharacters(in: .whitespacesAndNewlines)
        return value.isEmpty ? nil : value
    }
    private var typedBrief: String {
        guard model.isEmpty else { return brief }
        guard !brief.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return "" }
        var parts: [String] = []
        if !business.isEmpty {
            let label = businessName(business, custom, locale)
            guard CompanySetup.validField(label, limit: 100) else { return "" }
            parts.append(String(localized: "Business type", locale: locale) + " · " + label)
        }
        if !competitors.isEmpty {
            guard let names = CompanyAction.marketField(competitors, 180) else { return "" }
            parts.append(String(localized: "business.marketTitle", locale: locale) + " · " + names)
        }
        parts.append(brief)
        if suggest {
            guard let saved = CompanyAction.validArea(area) else { return "" }
            parts.append(String(localized: "business.marketPrompt", locale: locale).replacingOccurrences(of: "◇", with: saved))
        } else if !area.isEmpty {
            guard let saved = CompanyAction.validArea(area) else { return "" }
            parts.append(String(localized: "business.marketArea", locale: locale) + " · " + saved)
        }
        return parts.joined(separator: "\n")
    }

    var body: some View {
        if let review {
            if review.completed { answers(review) }
            details(review)
            actions(review)
            if !review.completed { answers(review) }
        } else {
            if model.isEmpty {
                archive
                Toggle("business.remember", isOn: $remember)
                    .accessibilityIdentifier("ken-save-progress")
                BusinessTypePicker(selection: $business, custom: $custom, optional: true)
                DisclosureGroup("business.marketTitle") {
                    KenLabeledField(title: "business.marketArea", text: $area, axis: .vertical, identifier: "team-area")
                    KenLabeledField(title: "business.marketName", text: $competitors, axis: .vertical, identifier: "team-competitors")
                    Toggle("business.marketAsk", isOn: $suggest)
                        .accessibilityIdentifier("team-competitor-suggestions")
                    if suggest {
                        let text = String(localized: "business.marketPrompt", locale: locale)
                        Text(verbatim: text.replacingOccurrences(of: "◇", with: CompanyAction.validArea(area) ?? "…"))
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                }
            }
            let start = PlanTeamReview(account: account, plan: plan, model: model, brief: typedBrief, adaptive: model.isEmpty, saveProgress: remember)
            retryNotice
            Button { run(start, .step) } label: {
                VStack(alignment: .leading) {
                    if start.adaptive {
                        Text("Ken chooses the team and models", tableName: "StartupBotMobile")
                    } else {
                        Text("Start team review", tableName: "StartupBotMobile")
                    }
                    Text(verbatim: "≤ " + usageAmount(start.limit, locale: locale))
                    if start.adaptive {
                        Text("business.runGuide")
                            .font(.footnote)
                    } else {
                        Text("Five reviews and a summary. Start each step yourself.", tableName: "StartupBotMobile")
                            .font(.footnote)
                    }
                }
            }
            .disabled(stepBlocked || !start.canAdvance(using: plan))
            .accessibilityIdentifier("managed-team-start")
        }
    }

    @ViewBuilder private func details(_ team: PlanTeamReview) -> some View {
        LabeledContent {
            if team.adaptive { Text("Ken chooses the team and models", tableName: "StartupBotMobile") }
            else { Text(verbatim: team.model) }
        } label: { Text("Team review", tableName: "StartupBotMobile") }
        DisclosureGroup {
            Text(verbatim: team.brief).font(.callout).lineSpacing(3).textSelection(.enabled)
            ForEach(team.corrections.indices, id: \.self) { index in
                Text(verbatim: team.corrections[index]).font(.callout).lineSpacing(3).textSelection(.enabled)
            }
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
            KenReport(position: index + 1, title: label(answer.role), answer: answer,
                      latest: index == team.answers.count - 1).id(index)
        }
    }

    @ViewBuilder private var retryNotice: some View {
        if failure == .notSent {
            Text("Couldn't send this message. Try again.").foregroundStyle(.red)
        }
    }

    @ViewBuilder private func actions(_ team: PlanTeamReview) -> some View {
        if !team.completed && !team.stopped {
            if !team.uncertain {
                if team.canCorrect {
                    KenLabeledField(title: "business.correction", text: $amendment, axis: .vertical,
                                    identifier: "ken-correction")
                        .disabled(running != nil)
                    if let correction, correction.utf8.count > 600 {
                        Text("Shorten your question or remove an attachment.").foregroundStyle(.red)
                    }
                }
                retryNotice
                Button { run(team, .step) } label: { Text("Next step", tableName: "StartupBotMobile") }
                    .disabled(stepBlocked || running != nil || failed || (correction?.utf8.count ?? 0) > 600 || !team.canAdvance(using: plan))
                    .accessibilityIdentifier("managed-team-next")
                if let approval = team.approveRemaining(account: account, using: plan), correction == nil {
                    Button("business.continueAll") {
                        confirming = true
                    }
                    .disabled(stepBlocked || running != nil || failed)
                    .accessibilityIdentifier("ken-approve-remaining")
                    .confirmationDialog("business.continueAll", isPresented: $confirming, titleVisibility: .visible) {
                        Button("business.continueAll") {
                            guard running == nil, !stepBlocked, !failed, correction == nil, phase == .active,
                                  approval.allows(team, account: account, using: plan) else { return }
                            run(team, .step, approval: approval)
                        }
                        Button("Cancel", role: .cancel) {}
                    } message: {
                        Text("business.internalOnly") + Text(verbatim: " ≤ " + usageAmount(team.limit - team.cost, locale: locale))
                    }
                }
            }
            Button {
                automatic = false
                if running == .step { stopRequested = true } else { run(team, .stop) }
            } label: { Text("Stop future steps", tableName: "StartupBotMobile") }
                .disabled(stopRequested || running == .status || running == .stop)
                .accessibilityIdentifier("managed-team-stop")
        }
        if failure == .statusUnavailable {
            Text("Data unavailable", tableName: "StartupBotMobile").foregroundStyle(.red)
        }
        Button { run(team, .status) } label: { Text("Check status", tableName: "StartupBotMobile") }
            .disabled(running != nil)
            .accessibilityIdentifier("managed-team-status")
            .onDisappear { automatic = false; confirming = false }
            .onChange(of: phase) { if phase != .active { automatic = false; confirming = false } }
            .onChange(of: stepBlocked) { if stepBlocked { automatic = false; confirming = false } }
            .onChange(of: permit) { automatic = false; confirming = false }
            .onChange(of: plan.models) { automatic = false; confirming = false }
            .onChange(of: plan.active) { if !plan.active { automatic = false; confirming = false } }
        if team.stopped || team.completed || team.uncertain || team.saveProgress {
            Button { review = nil; failure = nil; business = ""; custom = ""; competitors = ""; area = ""; suggest = false; amendment = ""; remember = false; saved = nil } label: { Text("Clear review", tableName: "StartupBotMobile") }
                .disabled(running != nil)
        }
    }

    @ViewBuilder private var archive: some View {
        Button("business.saved") { load() }
            .disabled(blocked).accessibilityIdentifier("ken-saved")
            .confirmationDialog("business.forget", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), presenting: deleting) { item in
                Button("Delete", role: .destructive) { load(item, remove: true) }
                Button("Cancel", role: .cancel) {}
            }
        if archiveError { Text("business.unavailable") }
        if let saved {
            if saved.isEmpty { Text("business.empty") }
            ForEach(saved) { item in
                HStack {
                    Button {
                        load(item)
                    } label: {
                        VStack(alignment: .leading) {
                            if let preview = item.preview { Text(verbatim: preview).lineLimit(2) }
                            Text(verbatim: String(item.task.prefix(8)) + " · " + usageAmount(item.cost, locale: locale))
                            HStack { Text("business.expires"); Text(Date(timeIntervalSince1970: Double(item.expires) / 1000), format: .dateTime.day().month().hour().minute()) }
                        }
                    }.accessibilityIdentifier("ken-restore")
                    Spacer()
                    Button(role: .destructive) { deleting = item } label: { Label("Delete", systemImage: "trash").labelStyle(.iconOnly) }
                }.buttonStyle(.borderless).disabled(blocked)
            }
        }
    }

    @MainActor private func load(_ item: PlanTeamReview.Saved? = nil, remove: Bool = false) {
        guard !blocked, review == nil, session.clientRevision == revision, session.connection?.id == connectionID else { return }
        archiveBusy = true
        archiveError = false
        Task { @MainActor in
            defer { archiveBusy = false }
            do {
                if let item, !remove {
                    let job = try await session.verifiedPlanRequest(
                        connectionID: connectionID, revision: revision, verification: verification, permit: permit, requiresAI: false
                    ) { client, generation, authorize in
                        try await client.openTeam(item, account: account, period: plan.period,
                                                  historyGeneration: generation, beforeDispatch: authorize)
                    }
                    latest = job.plan
                    failure = nil
                    review = job
                    amendment = ""
                } else {
                    saved = try await session.verifiedPlanRequest(
                        connectionID: connectionID, revision: revision, verification: verification, permit: permit, requiresAI: false
                    ) { client, generation, authorize in
                        if let item {
                            try await client.deleteTeam(item, account: account, period: plan.period,
                                                        historyGeneration: generation, beforeDispatch: authorize)
                        }
                        return try await client.savedTeams(account: account, period: plan.period,
                                                           historyGeneration: generation, beforeDispatch: authorize)
                    }
                }
            } catch { archiveError = true }
        }
    }

    @MainActor private func run(_ team: PlanTeamReview, _ operation: PlanTeamReview.Operation,
                                approval: PlanTeamReview.Approval? = nil, stopPermit: UUID? = nil) {
        guard running == nil, session.clientRevision == revision, session.connection?.id == connectionID else { return }
        let conversation = verification.snapshot?.conversationID
        let authorization = operation == .stop ? stopPermit ?? permit : permit
        guard operation != .step || (!stepBlocked && verification.permits(permit)) else { return }
        let update = operation == .step && team.canCorrect ? correction : nil
        running = operation
        automatic = approval != nil
        review = team
        if operation != .status { failure = nil }
        Task { @MainActor in
            var updated = team
            var current = plan
            defer { automatic = false; if running == operation { running = nil } }
            while session.clientRevision == revision && session.connection?.id == connectionID {
                if let approval {
                    guard automatic, verification.permits(permit), !stopRequested, UIApplication.shared.applicationState == .active,
                          approval.allows(updated, account: account, using: current) else { break }
                }
                let job = updated, usage = current
                var dispatched = false
                do {
                    updated = try await session.verifiedPlanRequest(
                        connectionID: connectionID, revision: revision, verification: verification, permit: authorization, requiresAI: operation == .step,
                        beforeDispatch: {
                            if operation == .step && (stopRequested || (approval != nil && !automatic)) {
                                throw CancellationError()
                            }
                            dispatched = true
                        }
                    ) { client, generation, authorize in
                        try await client.teamReview(job, operation: operation, account: account, plan: usage,
                                                    correction: update, historyGeneration: generation, beforeDispatch: authorize)
                    }
                    failure = nil
                } catch {
                    if operation == .step && dispatched { updated.markUnconfirmed() }
                    failure = PlanTeamFailure.classify(error, operation: operation, dispatched: dispatched, previous: failure)
                    if operation == .status { return }
                    automatic = false
                }
                guard revision == session.clientRevision, session.connection?.id == connectionID else { return }
                if operation == .step && !dispatched && updated.steps == 0 {
                    review = nil
                    stopRequested = false
                    return
                }
                review = updated
                if failed || !dispatched { break }
                if operation == .step { amendment = "" }
                current = updated.plan
                latest = current
                if approval == nil || updated.completed || updated.stopped { break }
                await Task.yield()
            }
            if stopRequested {
                stopRequested = false
                if !updated.stopped && !updated.completed {
                    guard let currentPermit = verification.stopPermit(for: conversation) else {
                        failure = .unconfirmed
                        return
                    }
                    running = nil
                    run(updated, .stop, stopPermit: currentPermit)
                }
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
