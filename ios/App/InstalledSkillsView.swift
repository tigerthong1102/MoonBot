// Modified for StartupBot.
import CompanionCore
import SwiftUI

struct InstalledSkillsView: View {
    let scope: InstalledSkillsScope
    @EnvironmentObject private var session: Session
    @State private var result: InstalledSkillsSummary?
    @State private var loading = false
    @State private var failed = false
    @State private var scopeLost = false
    @State private var requestId: UUID?
    private var current: Bool { session.installedSkillsIsCurrent(scope) && !scopeLost }

    var body: some View {
        List {
            Section {
                Text("Managed skills installed for this bot. Engine, project and linked-folder skills are not included.", tableName: "InstalledSkills")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            if !current {
                Section {
                    Text("Connection changed. Reopen this inventory.", tableName: "InstalledSkills")
                        .foregroundStyle(.secondary)
                }
            } else if let result {
                Section {
                    if result.skills.isEmpty {
                        Text("No installed skills.", tableName: "InstalledSkills").foregroundStyle(.secondary)
                    } else {
                        ForEach(result.skills) { skill in
                            HStack(alignment: .top) {
                                Text(verbatim: skill.name).font(.body).textSelection(.enabled)
                                Spacer(minLength: 8)
                                if skill.enabled {
                                    Label { Text("Enabled", tableName: "InstalledSkills") } icon: { Image(systemName: "checkmark.circle").accessibilityHidden(true) }
                                    .foregroundStyle(.primary)
                                } else {
                                    Label { Text("Disabled", tableName: "InstalledSkills") } icon: { Image(systemName: "minus.circle").accessibilityHidden(true) }
                                    .foregroundStyle(.secondary)
                                }
                            }
                            .accessibilityElement(children: .combine)
                        }
                    }
                    if result.truncated {
                        Text("Showing the first 500 installed skills.", tableName: "InstalledSkills")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                }
            } else if failed {
                Section {
                    Text("Installed skills unavailable. Update or reconnect to the desktop.", tableName: "InstalledSkills")
                    Button { Task { await load() } } label: { Text("Retry", tableName: "InstalledSkills") }
                }
            } else { ProgressView() }
        }
        .navigationTitle(Text("Installed skills", tableName: "InstalledSkills"))
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .refreshable { await load() }
        .toolbar {
            if current {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { Task { await load() } } label: { Image(systemName: "arrow.clockwise") }
                        .accessibilityLabel(Text("Refresh", tableName: "InstalledSkills"))
                        .disabled(loading)
                }
            }
        }
        .onChange(of: current) { _, active in
            if !active { result = nil; loading = false; requestId = nil; scopeLost = true }
        }
    }

    private func load() async {
        guard current, !loading else { return }
        let id = UUID()
        requestId = id
        loading = true
        failed = false
        result = nil
        let loaded = await session.loadInstalledSkills(scope)
        guard !Task.isCancelled, requestId == id, current else { return }
        loading = false
        requestId = nil
        result = loaded
        failed = loaded == nil
    }
}
