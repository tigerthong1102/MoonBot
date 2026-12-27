// Modified for StartupBot; original copyright and license retained.
import CompanionCore
import SwiftUI

struct BotOverviewView: View {
    let bot: Bot

    @EnvironmentObject private var session: Session
    @State private var overview: BotOverview?
    @State private var loading = false
    @State private var failed = false
    @State private var selectedDataScope: NativeDataScope?
    @State private var dataParentConnectionID: String?
    @State private var capturedDataParent = false

    var body: some View {
        List {
            BotMemoryUsageSection(botID: bot.id)
            if let scope = session.installedSkillsScope(botId: bot.id) {
                Section {
                    NavigationLink {
                        InstalledSkillsView(scope: scope)
                    } label: {
                        Label { Text("Installed skills", tableName: "InstalledSkills") } icon: { Image(systemName: "square.stack") }
                    }
                }
            }
            if let scope = session.nativeDataScope(botID: bot.id), capturedDataParent, scope.connectionID == dataParentConnectionID {
                Section {
                    Button {
                        if session.nativeDataIsCurrent(scope) { selectedDataScope = scope }
                    } label: {
                        Label { Text("Data tables", tableName: "NativeDataTables") } icon: { Image(systemName: "tablecells") }
                    }
                }
            }
            if let overview {
                Section("Who") {
                    Text(overview.who.name).font(.headline)
                    if !overview.who.title.isEmpty {
                        Text(overview.who.title)
                    }
                    if !overview.who.blurb.isEmpty {
                        Text(overview.who.blurb)
                    }
                    if !overview.who.soulLead.isEmpty {
                        Text(overview.who.soulLead)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }

                Section("Does") {
                    if overview.does.isEmpty {
                        Text("Nothing scheduled or learned yet.")
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(Array(overview.does.enumerated()), id: \.offset) { _, line in
                            Label(line, systemImage: "calendar.badge.clock")
                        }
                    }
                }

                Section("Can reach") {
                    ForEach(Array(overview.reaches.enumerated()), id: \.offset) { _, line in
                        Label(line, systemImage: "network")
                    }
                }

                Section("Won't") {
                    ForEach(Array(overview.wont.enumerated()), id: \.offset) { _, line in
                        Label(line, systemImage: "hand.raised")
                    }
                }

                Section("Recent changes") {
                    if overview.recent.isEmpty {
                        Text("No changes recorded yet.")
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(Array(overview.recent.enumerated()), id: \.offset) { _, change in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(change.summary)
                                Text(Date(timeIntervalSince1970: change.at / 1_000).formatted(date: .abbreviated, time: .shortened))
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            } else if failed {
                Section {
                    ContentUnavailableView("Couldn't load", systemImage: "wifi.exclamationmark")
                }
            }
        }
        .onAppear {
            if !capturedDataParent { dataParentConnectionID = session.connection?.id; capturedDataParent = true }
        }
        .navigationTitle("What \(bot.name) does")
        .navigationBarTitleDisplayMode(.inline)
        .navigationDestination(item: $selectedDataScope) { pinned in
            NativeDataTablesView(scope: pinned).id(pinned)
        }
        .overlay { if loading && overview == nil { ProgressView() } }
        .task(id: session.connection?.id) {
            overview = nil
            failed = false
            await load()
        }
        .refreshable { await load() }
    }

    private func load() async {
        let connectionID = session.connection?.id
        loading = true
        defer {
            if !Task.isCancelled, session.connection?.id == connectionID { loading = false }
        }
        let loaded = await session.botOverview(for: bot)
        guard !Task.isCancelled, session.connection?.id == connectionID else { return }
        if let loaded {
            overview = loaded
            failed = false
        } else {
            failed = true
        }
    }
}
