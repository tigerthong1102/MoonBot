// Paired workspace only. Account-wide resources require a separate account capability.
import SwiftUI
import CompanionCore

struct WorkspaceResourcesView: View {
    @EnvironmentObject private var session: Session
    let connectionID: String
    var body: some View {
        List {
            if !session.isMobileAccount && session.connection?.id == connectionID {
                Section("AI Agents") {
                    ForEach(session.state.bots) { bot in
                        NavigationLink(bot.name) { WorkspaceBotResourcesView(bot: bot, connectionID: connectionID) }
                    }
                }
                Section("Vault") {
                    NavigationLink("Saved credentials") { WorkspaceVaultSummaryView(connectionID: connectionID) }
                }
                Section("Files") {
                    Text("Use chat attachments on this device. Manage your workspace files on the connected computer.").foregroundStyle(.secondary)
                }
            } else {
                Text("This workspace is no longer connected.")
            }
        }.navigationTitle("Workspace resources")
    }
}

private struct WorkspaceBotResourcesView: View {
    @EnvironmentObject private var session: Session
    let bot: Bot
    let connectionID: String
    @State private var skills: WorkspaceSkills?
    @State private var memory: WorkspaceMemoryCapacity?
    @State private var loading = false
    var body: some View {
        List {
            if session.connection?.id == connectionID && !session.isMobileAccount {
                Section("Skills") {
                    if let skills {
                        if skills.skills.isEmpty { Text("No skills") }
                        ForEach(Array(skills.skills.enumerated()), id: \.offset) { _, skill in
                            HStack { Text(skill.name); Spacer(); Image(systemName: skill.enabled ? "checkmark.circle" : "circle").accessibilityLabel(skill.enabled ? "Enabled" : "Disabled") }
                        }
                    } else { Text(loading ? "Loading…" : "Unable to load") }
                }
                Section("Memory") {
                    if let memory {
                        LabeledContent("Lines", value: "\(memory.index.lines) / \(memory.index.maxLines)")
                        LabeledContent("Bytes", value: "\(memory.index.bytes) / \(memory.index.maxBytes)")
                    } else { Text(loading ? "Loading…" : "Unable to load") }
                }
                Button("Refresh") { Task { await refresh() } }.disabled(loading)
            }
        }.navigationTitle(bot.name).task { await refresh() }
        .onChange(of: session.connection?.id) { _, _ in skills = nil; memory = nil }
    }
    private func refresh() async {
        guard !loading, session.connection?.id == connectionID, !session.isMobileAccount else { return }
        loading = true
        defer { loading = false }
        async let s = session.workspaceSkills(botID: bot.id)
        async let m = session.workspaceMemoryCapacity(botID: bot.id)
        let (nextSkills, nextMemory) = await (s, m)
        guard !Task.isCancelled, session.connection?.id == connectionID else { return }
        skills = nextSkills; memory = nextMemory
    }
}

private struct WorkspaceVaultSummaryView: View {
    @EnvironmentObject private var session: Session
    let connectionID: String
    @State private var index: WorkspaceVaultIndex?
    @State private var loading = false
    var body: some View {
        List {
            if session.connection?.id == connectionID && !session.isMobileAccount {
                if let index {
                    LabeledContent("Saved secrets", value: String(index.secrets.count))
                    LabeledContent("Saved logins", value: String(index.logins.count))
                } else { Text(loading ? "Loading…" : "Unable to load") }
                Button("Refresh") { Task { await refresh() } }.disabled(loading)
            }
        }.navigationTitle("Vault").task { await refresh() }
        .onChange(of: session.connection?.id) { _, _ in index = nil }
    }
    private func refresh() async {
        guard !loading, session.connection?.id == connectionID, !session.isMobileAccount else { return }
        loading = true
        defer { loading = false }
        let result = await session.workspaceVaultIndex()
        guard !Task.isCancelled, session.connection?.id == connectionID else { return }
        index = result
    }
}
