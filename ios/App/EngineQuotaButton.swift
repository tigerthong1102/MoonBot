import SwiftUI
import CompanionCore

private func windowName(_ window: String?) -> Text? {
    switch window {
    case "5-hour": return Text("5-hour window", tableName: "ProviderDiagnostics")
    case "weekly": return Text("Weekly window", tableName: "ProviderDiagnostics")
    case "monthly": return Text("Monthly", tableName: "StartupBotMobile")
    default: return nil
    }
}

extension EngineQuota {
    static func settingsSelections(_ bots: [Bot]) -> Set<ModelSelection>? {
        let selections = visibleSelections(bots)
        if selections.isEmpty && bots.contains(where: { $0.hidden != true }) { return nil }
        return selections
    }
}

struct EngineQuotaButton: View {
    static func botNames(_ bots: [Bot]) -> [String: String] {
        AgentDirectory.displayNames(bots.filter { $0.hidden != true && !$0.id.isEmpty && $0.id != "private" })
    }

    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var phase
    let connectionID: String
    @State private var report: EngineQuota?
    @State private var daily: DailyTokens?
    @State private var day = ""
    @State private var open = false
    @State private var refresh = 0
    @State private var checking = false
    @State private var lastForced = 0

    private var ready: Bool { phase == .active && session.status == .live && !session.isMobileAccount }
    private var taskKey: String { "\(ready)-\(refresh)-\(open)" }

    var body: some View {
        if !session.isMobileAccount, let selections = EngineQuota.settingsSelections(session.state.bots) {
            usageButton(selections)
        }
    }

    private func usageButton(_ selections: Set<ModelSelection>) -> some View {
        Button { open = true } label: {
            Label {
                Text("Usage and limits", tableName: "StartupBotMobile")
            } icon: {
                Image(systemName: "gauge.with.dots.needle.67percent")
            }
            .frame(maxWidth: .infinity, minHeight: CompanionSpacing.tapTarget, alignment: .leading)
            .contentShape(Rectangle())
        }
        .accessibilityIdentifier("usage-and-limits")
        .sheet(isPresented: $open) {
            let names = Self.botNames(session.state.bots)
            NavigationStack {
                TimelineView(.periodic(from: .now, by: 1)) { time in
                    details(time.date, selections: selections, names: names)
                }
                .navigationTitle(Text("Usage and limits", tableName: "StartupBotMobile"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Close") { open = false } }
                    ToolbarItem(placement: .primaryAction) { Button("Refresh") { refresh += 1 }.disabled(checking) }
                }
            }
        }
        .task(id: taskKey) {
            guard open && ready else { report = nil; daily = nil; checking = false; return }
            let ticket = refresh
            var force = ticket > lastForced
            if force { lastForced = ticket }
            while !Task.isCancelled {
                checking = true
                let snapshot = try? await session.readQuota(connectionID: connectionID) { client in
                    try await client.engineQuota(account: nil, refresh: force)
                }
                guard !Task.isCancelled, ticket == refresh else { return }
                report = snapshot
                force = false
                let today = String(Date.now.ISO8601Format().prefix(10))
                let tokens = try? await session.readQuota(connectionID: connectionID) { try await $0.dailyTokens(day: today) }
                guard !Task.isCancelled, ticket == refresh else { return }
                daily = tokens
                day = today
                checking = false
                try? await Task.sleep(nanoseconds: 60_000_000_000)
            }
        }
    }

    private func details(_ date: Date, selections: Set<ModelSelection>, names: [String: String]) -> some View {
        let now = Int64(date.timeIntervalSince1970 * 1000)
        let engines = report?.engines.filter { engine in
            engine.driver != "claude" && selections.contains {
                $0.instanceId == engine.engine && engine.covers($0.model)
            }
        } ?? []
        let today = day == String(date.ISO8601Format().prefix(10)) ? daily : nil
        let activeCaps = today?.caps?.caps.filter { $0.tokensLeft(now: now) != nil } ?? []
        return List {
            ForEach(activeCaps, id: \.id) { cap in
                if let left = cap.tokensLeft(now: now) {
                    Section {
                        quotaRow(Text(verbatim: "StartupBot"), 100 * Double(left) / cap.limit, cap.resetsAt, false, over: cap.used > cap.limit ? 100 * cap.used / cap.limit : nil)
                        HStack {
                            Text("Remaining", tableName: "StartupBotMobile").foregroundStyle(.secondary)
                            Spacer()
                            Text(verbatim: left.formatted() + " / " + Int64(cap.limit).formatted()).monospacedDigit()
                        }
                    } header: {
                        HStack {
                            Text("Workspace")
                            Text(verbatim: "·")
                            switch cap.period {
                            case "day": Text("Daily tokens", tableName: "StartupBotMobile")
                            case "month": Text("Monthly tokens", tableName: "StartupBotMobile")
                            default: Text("Total tokens", tableName: "StartupBotMobile")
                            }
                        }
                    }
                }
            }
            if !activeCaps.isEmpty {
                Group {
                    switch today?.caps?.stops {
                    case "unattended": Text("At the limit, only unattended work stops.", tableName: "StartupBotMobile")
                    case "everything": Text("At the limit, all work stops, including your messages.", tableName: "StartupBotMobile")
                    default: EmptyView()
                    }
                }.font(.footnote).foregroundStyle(.secondary)
            }
            if let total = today?.total, total.hasReportedTokens {
                Section {
                    tokenRows(total.input, total.output, partial: total.partial)
                } header: {
                    HStack {
                        Text(verbatim: "StartupBot ·")
                        Text("All bots today (UTC)", tableName: "StartupBotMobile")
                    }
                }
            }
            if engines.isEmpty {
                if checking {
                    ProgressView()
                } else {
                    Section {
                        Text("Data unavailable", tableName: "StartupBotMobile")
                    } header: { Text("Provider") }
                }
            }
            ForEach(engines, id: \.engine) { engine in
                Section {
                    if let report, let left = report.left(engine, now: now) {
                        let showMeter = selections.contains {
                            $0.instanceId == engine.engine && engine.meterCovers($0.model)
                        }
                        quotaMeters(report, engine: engine, now: now, left: left, showMeter: showMeter)
                    } else { Text("Data unavailable", tableName: "StartupBotMobile") }
                } header: { Text(verbatim: [engine.name, engine.meter].compactMap { $0 }.joined(separator: " · ")) }
            }
            if let bots = today?.bots, !bots.isEmpty {
                Section {
                    ForEach(bots, id: \.key) { bot in
                        let name = bot.key.flatMap { names[String($0.dropFirst(4))] }
                        BotTokens(row: bot, isBot: true, currentName: name)
                    }
                } header: { Text("All bots today (UTC)", tableName: "StartupBotMobile") }
            }
        }
    }
}

struct MobileQuotaSection: View {
    let report: EngineQuota?
    let checking: Bool

    var body: some View {
        let engines = report?.engines.filter { $0.driver != "claude" } ?? []
        Section {
            if checking {
                ProgressView()
            } else if let report, !engines.isEmpty {
                ForEach(engines, id: \.engine) { engine in
                    TimelineView(.periodic(from: .now, by: 1)) { time in
                        let now = Int64(time.date.timeIntervalSince1970 * 1000)
                        VStack(alignment: .leading, spacing: CompanionSpacing.tight) {
                            Text(verbatim: [engine.name, engine.meter].compactMap { $0 }.joined(separator: " · "))
                                .font(.headline)
                            if let left = report.left(engine, now: now) {
                                Text("StartupBot API spending limit today (UTC)", tableName: "StartupBotMobile")
                                    .font(.subheadline)
                                quotaMeters(report, engine: engine, now: now, left: left, showMeter: true)
                                DailyAllowance(engine: engine)
                            } else { Text("Data unavailable", tableName: "StartupBotMobile") }
                        }
                    }
                }
            } else {
                Text("Data unavailable", tableName: "StartupBotMobile")
            }
        } header: { Text("API key", tableName: "DirectChat").textCase(nil) }
    }
}

@MainActor
@ViewBuilder
private func quotaMeters(_ report: EngineQuota, engine: EngineQuota.Engine, now: Int64, left: Double, showMeter: Bool) -> some View {
    if engine.held == true || engine.windows?.isEmpty != false {
        quotaRow(showMeter ? windowName(engine.window) : nil, left, engine.resetsAt, engine.held == true)
    }
    ForEach(Array((showMeter ? engine.windows ?? [] : []).enumerated()), id: \.offset) { _, row in
        if let value = report.left(engine, now: now, row: row) {
            quotaRow(windowName(row.window), value, row.resetsAt, false)
        }
    }
}

@MainActor
private func quotaRow(_ label: Text?, _ value: Double, _ at: Int64?, _ held: Bool, over: Double? = nil) -> some View {
    VStack(alignment: .leading, spacing: 6) {
        HStack {
            if let label { label }
            Spacer()
            if held {
                Text("Paused", tableName: "StartupBotMobile").bold()
            } else {
                Text("Remaining", tableName: "StartupBotMobile").foregroundStyle(.secondary)
                Text(verbatim: EngineQuota.percent(value)).bold().monospacedDigit().fixedSize()
            }
        }
        if !held {
            ProgressView(value: value, total: 100).tint(value <= 10 ? .orange : .accentColor)
            HStack {
                Text("Used or reserved", tableName: "StartupBotMobile")
                let roundedLeft = (1...99).contains(value) ? value.rounded() : value
                Text(verbatim: EngineQuota.percent(over ?? (100 - roundedLeft))).monospacedDigit()
            }.font(.caption)
        }
        if let at {
            let reset = Date(timeIntervalSince1970: Double(at) / 1000)
            HStack {
                Image(systemName: "clock.arrow.circlepath")
                Text(reset, style: .relative)
                Text(reset, format: .dateTime.day().month().hour().minute())
            }.font(.caption).foregroundStyle(.primary)
        }
    }
}

private struct BotTokens: View {
    let row: DailyTokens.Counts
    let isBot: Bool
    var currentName: String? = nil

    private var title: String {
        let name = currentName ?? row.label ?? ""
        guard !isBot, let key = row.key, key.hasPrefix("model:"),
              let driver = key.dropFirst(6).split(separator: "/", maxSplits: 1).first else { return name }
        return name + " · " + String(driver)
    }

    var body: some View {
        let prefix = (row.unmeasuredTurns ?? 0) > 0 ? "≥ " : ""
        let label = Text(verbatim: title)
        if let sum = row.measuredSum {
            DisclosureGroup {
                LabeledContent { Text(verbatim: prefix + row.input.formatted()) } label: { Text("Input", tableName: "StartupBotMobile") }
                LabeledContent { Text(verbatim: prefix + row.output.formatted()) } label: { Text("Output", tableName: "StartupBotMobile") }
                if isBot {
                    ForEach(row.models, id: \.key) { model in BotTokens(row: model, isBot: false) }
                }
            } label: {
                LabeledContent { Text(verbatim: prefix + sum.formatted()).monospacedDigit() } label: { label }
            }
        } else {
            LabeledContent { Text("Data unavailable", tableName: "StartupBotMobile") } label: { label }
            if isBot {
                ForEach(row.models, id: \.key) { model in BotTokens(row: model, isBot: false) }
            }
        }
    }
}

private struct DailyAllowance: View {
    @Environment(\.locale) private var locale
    let engine: EngineQuota.Engine

    var body: some View {
        if let left = engine.available, let cap = engine.cap, left >= 0, left <= cap {
            LabeledContent {
                Text(verbatim: usageAmount(left, locale: locale) + " / " + usageAmount(cap, locale: locale))
            } label: { Text("Remaining", tableName: "StartupBotMobile") }
        }
        if let reserved = engine.reserved, reserved > 0 {
            LabeledContent { Text(verbatim: usageAmount(reserved, locale: locale)) } label: {
                Text("Pending reservation", tableName: "StartupBotMobile")
            }
        }
        if let input = engine.input, let output = engine.output {
            tokenRows(input, output, partial: engine.partial == true)
        }
    }
}
