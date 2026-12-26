import CompanionCore
import SwiftUI

struct ReportText: Decodable {
    let desktop: [String: String]

    static func catalogCode(_ locale: Locale) -> String {
        let base = AppLanguage.companyDefault(for: locale)
        if base != .english { return base.companyCode }
        let language = locale.language.languageCode?.identifier ?? "en"
        return ["in": "id", "iw": "he", "tl": "fil", "no": "nb"][language] ?? language
    }

    static func load(_ locale: Locale) -> ReportText? {
        let code = catalogCode(locale)
        guard let file = Bundle.main.url(forResource: code, withExtension: "json", subdirectory: "business-reports")
            ?? Bundle.main.url(forResource: "en", withExtension: "json", subdirectory: "business-reports"),
              let data = try? Data(contentsOf: file) else { return nil }
        return try? JSONDecoder().decode(Self.self, from: data)
    }

    func callAsFunction(_ key: String, _ args: [String: String] = [:]) -> String {
        let text = args.reduce(desktop[key] ?? "") { result, arg in
            let value = ["id", "time"].contains(arg.key) ? "\u{2066}\(arg.value)\u{2069}" : arg.value
            return result.replacingOccurrences(of: "{\(arg.key)}", with: value)
        }
        return args["days"] == "1" ? text.replacingOccurrences(of: "1 days", with: "1 day") : text
    }
}

struct BusinessReportLink: View {
    let previewOnly: Bool
    let saved: () async -> Void
    @Environment(\.locale) private var locale
    @EnvironmentObject private var session: Session
    @State private var labels: ReportText?

    var body: some View {
        Group {
            if let labels {
                NavigationLink {
                    BusinessReportsView(text: labels, previewOnly: previewOnly, saved: saved)
                        .id(session.clientRevision)
                } label: {
                    Label(labels("blueprint.catalog"), systemImage: "doc.text.magnifyingglass")
                }
                .accessibilityIdentifier("business-reports")
            }
        }
        .task(id: locale.identifier) { labels = ReportText.load(locale) }
    }
}

private struct BusinessReportsView: View {
    let text: ReportText
    let previewOnly: Bool
    let saved: () async -> Void
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    @State private var botID = ""
    @State private var offers: [BusinessReportOffer] = []
    @State private var selection: BusinessReportOffer?
    @State private var destination = ""
    @State private var template = "receivables"
    @State private var source = "Gmail"
    @State private var days = 7
    @State private var week = "1-5"
    @State private var clock = Calendar.current.date(bySettingHour: 8, minute: 0, second: 0, of: Date()) ?? Date()
    @State private var demo = false
    @State private var saving = false
    @State private var failed = false

    private var bot: Bot? { session.state.bots.first { $0.id == botID && $0.hidden != true } }
    private var tasks: [BotTask] { bot?.visibleTasks.filter { $0.archivedAt == nil && $0.closedAt == nil } ?? [] }
    private var title: String { text("blueprint." + template) }
    private var prompt: String { text("blueprint.prompt." + template, ["source": source, "days": String(days)]) }
    private var time: DateComponents { Calendar.current.dateComponents([.hour, .minute], from: clock) }
    @State private var zoneID = TimeZone.current.identifier
    private var zone: TimeZone? {
        guard zoneID == "UTC" || zoneID.contains("/") else { return nil }
        return TimeZone(identifier: zoneID)
    }

    private var canSave: Bool {
        guard let selection, offers.contains(selection), bot != nil, !previewOnly, zone != nil,
              selection.template == template, selection.source == source else { return false }
        return destination.isEmpty || tasks.contains { $0.threadId == destination }
    }

    var body: some View {
        Form {
            if !previewOnly { connections }
            Section {
                Picker(text("blueprint.report"), selection: $template) {
                    ForEach(["receivables", "invoices", "meetings"], id: \.self) { key in
                        Text(text("blueprint." + key)).tag(key)
                    }
                }
                .onChange(of: template) { _, next in
                    if next == "meetings" { source = "Google Calendar" }
                    else if source == "Google Calendar" { source = "Gmail" }
                    demo = false
                }
                Picker(text("blueprint.source"), selection: $source) {
                    ForEach(template == "meetings" ? ["Google Calendar"] : ["Gmail", "Outlook"], id: \.self) { Text($0).tag($0) }
                }
                Picker(text("blueprint.window"), selection: $days) {
                    ForEach([1, 7, 30], id: \.self) { Text(text("blueprint.days", ["days": String($0)])).tag($0) }
                }
            }
            schedule
            Section {
                Button(text("blueprint.try")) { demo = true }
                if demo {
                    Text(text("blueprint.demo")).font(.headline)
                    Text(prompt).textSelection(.enabled)
                    ForEach(samples, id: \.self) { Text($0) }
                }
                if failed { Text(text("settings.profile.saveError")).foregroundStyle(.red) }
                if canSave {
                    Button(text("blueprint.install")) { save() }
                        .accessibilityIdentifier("report-install-paused")
                }
            }
        }
        .navigationTitle(text("blueprint.catalog"))
        .disabled(saving)
        .task(id: botID) {
            guard !previewOnly, let bot else { return }
            let result = await session.reportOffers(bot: bot.id, revision: session.clientRevision)
            guard !Task.isCancelled, botID == bot.id else { return }
            offers = result
        }
        .onChange(of: botID) { offers = []; selection = nil; destination = ""; failed = false }
    }

    @ViewBuilder private var connections: some View {
        Section {
            Picker("Agent", selection: $botID) {
                Text("Choose an agent").tag("")
                ForEach(session.state.bots.filter { $0.hidden != true }) { Text($0.name).tag($0.id) }
            }
            if !offers.isEmpty {
                Text(text("apps.suggested.picked")).font(.subheadline)
                ForEach(offers, id: \.key) { offer in
                    Button {
                        guard !saving else { return }
                        template = offer.template
                        source = offer.source
                        selection = offer
                        failed = false
                        demo = false
                    } label: { Text(text("blueprint." + offer.template) + " · " + offer.source) }
                }
            }
        }
    }

    @ViewBuilder private var schedule: some View {
        Section {
            Picker(text("blueprint.repeat"), selection: $week) {
                Text(text("routines.repeat.daily")).tag("*")
                Text(text("routines.repeat.weekdays")).tag("1-5")
                Text(text("widget.days.weekends")).tag("0,6")
            }
            DatePicker(text("blueprint.time"), selection: $clock, displayedComponents: .hourAndMinute)
            TextField(text("routines.cron.timeZone"), text: $zoneID)
                .autocorrectionDisabled().textInputAutocapitalization(.never)
            if zone == nil { Text(text("blueprint.invalid")).foregroundStyle(.red) }
            if !previewOnly && bot != nil { destinationPicker }
            Text(text("routines.cron.pausedPreview")).font(.headline)
            if let zone {
                ForEach(nextDates, id: \.self) { date in
                    Text(date, format: .dateTime.month().day().hour().minute()).environment(\.timeZone, zone)
                }
            }
            Text(text("routines.cron.clockChanges")).font(.footnote)
            Text(prompt).textSelection(.enabled)
        }
    }

    @ViewBuilder private var destinationPicker: some View {
        Group {
            Picker(text("routines.results.label"), selection: $destination) {
                Text(text("routines.results.previous")).tag("")
                if !destination.isEmpty && !tasks.contains(where: { $0.threadId == destination }) {
                    Text(text("routines.results.unavailable")).tag(destination).disabled(true)
                }
                ForEach(tasks, id: \.threadId) { Text($0.title).tag($0.threadId) }
            }
            if destination.isEmpty { Text(text("routines.results.previousHelp")).font(.footnote) }
        }
    }

    private var nextDates: [Date] {
        guard let zone else { return [] }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let now = Date()
        return Array((0...14).compactMap { offset -> Date? in
            guard let date = calendar.date(byAdding: .day, value: offset, to: now),
                  let next = calendar.date(bySettingHour: time.hour ?? 8, minute: time.minute ?? 0, second: 0,
                                           of: date, matchingPolicy: .nextTimePreservingSmallerComponents,
                                           repeatedTimePolicy: .first), next > now else { return nil }
            let weekend = [1, 7].contains(calendar.component(.weekday, from: next))
            return week == "*" || weekend == (week == "0,6") ? next : nil
        }.prefix(3))
    }

    private var samples: [String] {
        if template == "meetings" {
            return [(1, "09:00", "CAL-001"), (5, "14:30", "CAL-002")].filter { $0.0 <= days }.map {
                text("blueprint.demoMeeting", ["day": String($0.0), "time": $0.1, "id": $0.2])
            }
        }
        let balance = template == "receivables"
        return [(1, 2_000_000, 500_000, "DEMO-001"), (5, 900_000, 900_000, "DEMO-002"), (13, 700_000, 0, "DEMO-003")].compactMap { row in
            guard row.0 <= days, !balance || row.1 > row.2 else { return nil }
            let amount = row.1 - (balance ? row.2 : 0)
            return text(balance ? "blueprint.demoBalance" : "blueprint.demoInvoice",
                        ["id": row.3, "amount": amount.formatted(.currency(code: "VND"))])
        }
    }

    private func save() {
        guard !saving, canSave, let selection, let hour = time.hour, let minute = time.minute else { return }
        let draft = BusinessReportDraft(offer: selection, botID: botID, name: title, prompt: prompt,
                                        days: days, hour: hour, minute: minute, week: week,
                                        zone: zoneID, thread: destination.isEmpty ? nil : destination)
        let revision = session.clientRevision
        saving = true
        Task {
            let success = await session.saveReport(draft, revision: revision)
            guard revision == session.clientRevision else { return }
            if success { await saved(); dismiss() }
            else { failed = true }
            saving = false
        }
    }
}
