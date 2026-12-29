// Paired workspace only. Account-wide resources require a separate account capability.
import SwiftUI
import CompanionCore

struct WorkspaceResourcesView: View {
    @EnvironmentObject private var session: Session
    let scope: WorkspaceResourceScope
    var body: some View {
        List {
            if session.allowsWorkspaceResources(scope) {
                Section {
                    ForEach(session.state.bots.filter { session.allowsWorkspaceResources(scope, botID: $0.id) }) { bot in
                        NavigationLink(bot.name) { WorkspaceBotResourcesView(bot: bot, scope: scope) }
                    }
                } header: { Text(verbatim: AgentDirectory.title).textCase(nil) }
                Section("Vault") {
                    NavigationLink("Saved credentials") { WorkspaceVaultSummaryView(scope: scope) }
                }
                Section("Files") {
                    if session.canReadWorkspaceInventory {
                        NavigationLink {
                            WorkspaceInventoryView(connectionID: scope.connectionID, connectionRevision: scope.clientRevision)
                                .id(scope.clientRevision)
                        } label: {
                            Text("Workspace files", tableName: "WorkspaceInventory")
                        }
                        .accessibilityIdentifier("resource-workspace-inventory")
                    } else {
                        Text("Use chat attachments on this device. Manage your workspace files on the connected computer.").foregroundStyle(.secondary)
                    }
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
    let scope: WorkspaceResourceScope
    @State private var skills: WorkspaceSkills?
    @State private var memory: WorkspaceMemoryCapacity?
    @State private var loading = false
    var body: some View {
        List {
            if session.allowsWorkspaceResources(scope, botID: bot.id) {
                Section("Skills") {
                    if let skills {
                        if skills.skills.isEmpty { Text("No skills") }
                        ForEach(Array(skills.skills.enumerated()), id: \.offset) { _, skill in
                            HStack { Text(skill.name); Spacer(); Image(systemName: skill.enabled ? "checkmark.circle" : "circle").accessibilityLabel(Text(skill.enabled ? LocalizedStringKey("Enabled") : LocalizedStringKey("Disabled"))) }
                        }
                    } else { Text(loading ? LocalizedStringKey("Loading…") : LocalizedStringKey("Unable to load")) }
                }
                Section("Memory") {
                    if let memory {
                        LabeledContent("Lines", value: "\(memory.index.lines) / \(memory.index.maxLines)")
                        LabeledContent("Bytes", value: "\(memory.index.bytes) / \(memory.index.maxBytes)")
                    } else { Text(loading ? LocalizedStringKey("Loading…") : LocalizedStringKey("Unable to load")) }
                }
                Button("Refresh") { Task { await refresh() } }.disabled(loading)
            }
        }.navigationTitle(bot.name).task { await refresh() }
        .onChange(of: session.workspaceResourceScope) { _, _ in skills = nil; memory = nil }
        .onChange(of: session.state.bots.filter { $0.hidden != true }.map(\.id)) { _, _ in
            if !session.allowsWorkspaceResources(scope, botID: bot.id) { skills = nil; memory = nil }
        }
    }
    private func refresh() async {
        guard !loading, session.allowsWorkspaceResources(scope, botID: bot.id) else { return }
        loading = true
        defer { loading = false }
        async let s = session.workspaceSkills(botID: bot.id, scope: scope)
        async let m = session.workspaceMemoryCapacity(botID: bot.id, scope: scope)
        let (nextSkills, nextMemory) = await (s, m)
        guard !Task.isCancelled, session.allowsWorkspaceResources(scope, botID: bot.id) else { return }
        skills = nextSkills; memory = nextMemory
    }
}

private struct WorkspaceVaultSummaryView: View {
    @EnvironmentObject private var session: Session
    let scope: WorkspaceResourceScope
    @State private var index: WorkspaceVaultIndex?
    @State private var loading = false
    var body: some View {
        List {
            if session.allowsWorkspaceResources(scope) {
                if let index {
                    LabeledContent("Saved secrets", value: String(index.secrets.count))
                    LabeledContent("Saved logins", value: String(index.logins.count))
                } else { Text(loading ? LocalizedStringKey("Loading…") : LocalizedStringKey("Unable to load")) }
                Button("Refresh") { Task { await refresh() } }.disabled(loading)
            }
        }.navigationTitle("Vault").task { await refresh() }
        .onChange(of: session.workspaceResourceScope) { _, _ in index = nil }
    }
    private func refresh() async {
        guard !loading, session.allowsWorkspaceResources(scope) else { return }
        loading = true
        defer { loading = false }
        let result = await session.workspaceVaultIndex(scope: scope)
        guard !Task.isCancelled, session.allowsWorkspaceResources(scope) else { return }
        index = result
    }
}
