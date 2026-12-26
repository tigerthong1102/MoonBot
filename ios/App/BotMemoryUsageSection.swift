import CompanionCore
import SwiftUI

struct BotMemoryUsageSection: View {
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var scenePhase
    let botID: String
    private struct ReadKey: Equatable { let connection: String; let revision: UUID; let stream: UInt64; let botID: String }
    private struct Read: Equatable { let key: ReadKey; let id: UUID }
    @State private var requested: Read?
    @State private var resolved: Read?
    @State private var result: BotMemoryUsage?
    private var eligible: Bool { session.canReadBotMemoryUsage(botID: botID) }
    private var key: ReadKey? {
        guard eligible, scenePhase == .active, let connection = session.connection,
              session.isCurrentPairedReadScope(connectionID: connection.id, revision: session.clientRevision, streamEpoch: session.pairedReadStreamEpoch) else { return nil }
        return ReadKey(connection: connection.id, revision: session.clientRevision, stream: session.pairedReadStreamEpoch, botID: botID)
    }
    private var toLoad: Read? { guard let key, requested?.key == key else { return nil }; return requested }
    var body: some View {
        let renderedKey = key
        let load = toLoad
        Group {
            if eligible {
                Section {
                    Button {
                        guard let renderedKey, key == renderedKey else { return }; requested = Read(key: renderedKey, id: UUID())
                    } label: {
                        if load == nil { Text("Show memory usage", tableName: "BotMemoryUsage") } else { Text("Refresh", tableName: "BotMemoryUsage") }
                    }.disabled(renderedKey == nil).accessibilityIdentifier("bot-memory-usage-load")
                    if let load {
                        if resolved != load { ProgressView() }
                        else if let result { counters(result) }
                        else { Text("Memory usage could not be loaded.", tableName: "BotMemoryUsage").foregroundStyle(.secondary) }
                    }
                } header: { Text("Memory usage", tableName: "BotMemoryUsage") }
                  footer: { Text("Only usage counters. Use your computer to read or change memory.", tableName: "BotMemoryUsage") }
            }
        }
        .onChange(of: key) { _, next in if requested?.key != next { requested = nil; resolved = nil; result = nil } }
        .task(id: load) { await fetch(load) }
    }
    @ViewBuilder private func counters(_ usage: BotMemoryUsage) -> some View {
        LabeledContent { Text(usage.lines, format: .number) } label: { Text("Stored lines", tableName: "BotMemoryUsage") }
        LabeledContent { Text(usage.loadedLines, format: .number) } label: { Text("Loaded lines", tableName: "BotMemoryUsage") }
        LabeledContent { Text(usage.maxLines, format: .number) } label: { Text("Line limit", tableName: "BotMemoryUsage") }
        LabeledContent { Text(ByteCountFormatter.string(fromByteCount: usage.bytes, countStyle: .file)) } label: { Text("Stored size", tableName: "BotMemoryUsage") }
        LabeledContent { Text(ByteCountFormatter.string(fromByteCount: usage.loadedBytes, countStyle: .file)) } label: { Text("Loaded size", tableName: "BotMemoryUsage") }
        LabeledContent { Text(ByteCountFormatter.string(fromByteCount: usage.maxBytes, countStyle: .file)) } label: { Text("Size limit", tableName: "BotMemoryUsage") }
        if usage.truncated { Text("Some memory is not loaded each turn.", tableName: "BotMemoryUsage").font(.footnote).foregroundStyle(.secondary) }
    }
    @MainActor private func fetch(_ read: Read?) async {
        guard toLoad == read, !Task.isCancelled else { return }; result = nil; resolved = nil
        guard let read else { requested = nil; return }
        let response = await session.botMemoryUsage(botID: read.key.botID, connectionID: read.key.connection, revision: read.key.revision, streamEpoch: read.key.stream)
        guard !Task.isCancelled, toLoad == read else { return }; result = response; resolved = read
    }
}
