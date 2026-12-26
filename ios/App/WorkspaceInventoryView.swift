import CompanionCore
import SwiftUI

struct WorkspaceInventoryView: View {
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var scenePhase
    let connectionID: String?
    let connectionRevision: UUID
    private enum Selection: Hashable { case bot(String), team(String) }
    private struct LoadKey: Equatable { let revision: UUID; let streamEpoch: UInt64; let refresh: UUID; let selection: Selection?; let active: Bool }
    @State private var selected: Selection?
    @State private var selectedStream: UInt64?
    private var selection: Selection? { selectedStream == session.pairedReadStreamEpoch ? selected : nil }
    private func select(_ value: Selection?, rendered: LoadKey) {
        guard key == rendered, rendered.active else { return }
        selectedStream = rendered.streamEpoch
        selected = value
    }
    @State private var refreshID = UUID()
    @State private var loadedKey: LoadKey?
    @State private var shared: WorkspaceSharedFiles?
    @State private var folder: WorkspaceTeamFiles?
    private var authorized: Bool {
        guard let connectionID else { return false }
        return session.canReadWorkspaceInventory && session.isCurrentPairedReadScope(connectionID: connectionID, revision: connectionRevision, streamEpoch: session.pairedReadStreamEpoch)
    }
    private var key: LoadKey { LoadKey(revision: session.clientRevision, streamEpoch: session.pairedReadStreamEpoch, refresh: refreshID, selection: selection, active: authorized && scenePhase == .active) }
    private var bots: [Bot] { session.state.bots.filter { $0.hidden != true } }
    private func valid(_ target: Selection) -> Bool {
        switch target { case let .bot(id): return bots.contains { $0.id == id }; case .team: return session.canReadTeamFileInventory }
    }
    var body: some View {
        let rendered = key
        List {
            if !key.active { errorRow }
            else if let selection {
                Button { guard key == rendered, rendered.active else { return }; back() } label: {
                    Label { Text("Back to files", tableName: "WorkspaceInventory") } icon: { Image(systemName: "arrow.left") }
                }
                if !valid(selection) { errorRow }
                else if loadedKey != key { ProgressView().frame(maxWidth: .infinity) }
                else {
                    switch selection { case let .bot(id): sharedSection(botID: id); case let .team(path): teamSection(path: path) }
                }
            } else { destinations }
        }
        .navigationTitle(Text("Workspace files", tableName: "WorkspaceInventory"))
        .navigationBarTitleDisplayMode(.inline)
        .task(id: rendered) { await load(rendered) }
        .onChange(of: session.pairedReadStreamEpoch) { _, _ in selected = nil; selectedStream = nil; shared = nil; folder = nil; loadedKey = nil }
        .onChange(of: session.clientRevision) { _, _ in selected = nil; selectedStream = nil; shared = nil; folder = nil; loadedKey = nil }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button { refreshID = UUID() } label: { Label { Text("Refresh", tableName: "WorkspaceInventory") } icon: { Image(systemName: "arrow.clockwise") } }
                    .disabled(!authorized || selection == nil)
            }
        }
    }
    private var errorRow: some View { Text("Files could not be loaded", tableName: "WorkspaceInventory").foregroundStyle(.secondary) }
    @ViewBuilder private var destinations: some View {
        let rendered = key
        Section {
            if bots.isEmpty { Text("No bots available", tableName: "WorkspaceInventory").foregroundStyle(.secondary) }
            ForEach(bots) { bot in
                Button { guard valid(.bot(bot.id)) else { return }; select(.bot(bot.id), rendered: rendered) } label: {
                    if WorkspaceInventoryPath.safeName(bot.name) { Text(verbatim: bot.name) } else { Text("Bot", tableName: "WorkspaceInventory") }
                }
            }
        } header: { Text("Shared files from bots", tableName: "WorkspaceInventory") }
          footer: { Text("Only files attached to bot messages are listed.", tableName: "WorkspaceInventory") }
        if session.canReadTeamFileInventory {
            Section {
                Button { guard session.canReadTeamFileInventory else { return }; select(.team(""), rendered: rendered) } label: {
                    Label { Text("Team files", tableName: "WorkspaceInventory") } icon: { Image(systemName: "folder") }
                }
            } footer: { Text("Team files require a signed-in Team Cloud member.", tableName: "WorkspaceInventory") }
        }
    }
    @ViewBuilder private func sharedSection(botID: String) -> some View {
        Section {
            if let shared {
                if shared.files.isEmpty { Text("No shared files yet", tableName: "WorkspaceInventory").foregroundStyle(.secondary) }
                ForEach(Array(shared.files.enumerated()), id: \.offset) { _, file in
                    if let name = file.name { Text(verbatim: name) } else { Text("Shared file", tableName: "WorkspaceInventory") }
                }
                if shared.limited { Text("Some entries are not shown.", tableName: "WorkspaceInventory").font(.caption).foregroundStyle(.secondary) }
            } else { errorRow }
        } header: {
            if let bot = bots.first(where: { $0.id == botID }), WorkspaceInventoryPath.safeName(bot.name) { Text(verbatim: bot.name) }
            else { Text("Shared files from bots", tableName: "WorkspaceInventory") }
        } footer: {
            Text("Only files attached to bot messages are listed.", tableName: "WorkspaceInventory")
            Text("Use your computer to open or change files.", tableName: "WorkspaceInventory")
        }
    }
    @ViewBuilder private func teamSection(path: String) -> some View {
        Section {
            if let folder {
                if folder.entries.isEmpty { Text("No files in this folder", tableName: "WorkspaceInventory").foregroundStyle(.secondary) }
                ForEach(folder.entries) { entry in
                    if entry.kind == .folder {
                        let rendered = key
                        Button {
                            guard key == rendered, loadedKey == rendered, key.active, valid(.team(path)),
                                  self.folder?.entries.contains(where: { $0.relativePath == entry.relativePath && $0.kind == .folder }) == true else { return }
                            select(.team(entry.relativePath), rendered: rendered)
                        } label: { Label { Text(verbatim: entry.name) } icon: { Image(systemName: "folder") } }
                    } else {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(verbatim: entry.name)
                            Text(ByteCountFormatter.string(fromByteCount: entry.size, countStyle: .file)).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                }
                if folder.limited { Text("Some entries are not shown.", tableName: "WorkspaceInventory").font(.caption).foregroundStyle(.secondary) }
            } else { errorRow }
        } header: {
            if let name = path.split(separator: "/").last { Text(verbatim: String(name)) } else { Text("Team files", tableName: "WorkspaceInventory") }
        } footer: {
            Text("Team files require a signed-in Team Cloud member.", tableName: "WorkspaceInventory")
            Text("Use your computer to open or change files.", tableName: "WorkspaceInventory")
        }
    }
    private func back() {
        if let selection, case let .team(path) = selection, !path.isEmpty {
            select(.team(path.components(separatedBy: "/").dropLast().joined(separator: "/")), rendered: key)
        } else { select(nil, rendered: key) }
    }
    @MainActor private func load(_ requested: LoadKey) async {
        guard key == requested, !Task.isCancelled else { return }
        shared = nil; folder = nil; loadedKey = nil
        guard requested.active, let connectionID, let selection = requested.selection, valid(selection),
              session.isCurrentPairedReadScope(connectionID: connectionID, revision: requested.revision, streamEpoch: requested.streamEpoch) else { return }
        switch selection {
        case let .bot(id):
            let result = await session.workspaceSharedFiles(botID: id, connectionID: connectionID, revision: requested.revision, streamEpoch: requested.streamEpoch)
            guard !Task.isCancelled, key == requested, valid(selection) else { return }
            shared = result
        case let .team(path):
            let result = await session.workspaceTeamFiles(folder: path, connectionID: connectionID, revision: requested.revision, streamEpoch: requested.streamEpoch)
            guard !Task.isCancelled, key == requested, valid(selection) else { return }
            folder = result
        }
        loadedKey = requested
    }
}
