import CompanionCore
import SwiftUI

/// Explicit tap only: read an already-cached projection from the selected paired host.
struct ProviderDiagnosticsView: View {
    let connectionID: String?
    @EnvironmentObject private var session: Session
    @State private var snapshot: ProviderDiagnostics?
    @State private var loading = false
    @State private var failed = false
    @State private var readID = UUID()
    @State private var loadedScope: Session.RoutineRunScope?
    @State private var readTask: Task<Void, Never>?
    @State private var now = Date()

    private var currentScope: Session.RoutineRunScope? {
        guard let connectionID, session.connection?.id == connectionID else { return nil }
        return session.providerDiagnosticScope
    }
    var body: some View {
        List {
            Section {
                Text("Cached readings only. No provider check, charge, or reset is triggered.", tableName: "ProviderDiagnostics")
                    .font(.subheadline).foregroundStyle(.secondary)
                Button(action: read) {
                    if loading { ProgressView() }
                    else { Text("Read cached data", tableName: "ProviderDiagnostics") }
                }.disabled(loading || currentScope == nil)
                if failed || currentScope == nil {
                    Text("Could not read cached diagnostics. Connect as an administrator to an updated host.", tableName: "ProviderDiagnostics").foregroundStyle(.secondary)
                }
            }
            if let snapshot, loadedScope != nil, loadedScope == currentScope {
                Section {
                    dateLine("Snapshot read at", snapshot.cachedAt)
                    if snapshot.providers.isEmpty { Text("No cached provider data", tableName: "ProviderDiagnostics") }
                    if snapshot.truncated { Text("Some providers are not shown.", tableName: "ProviderDiagnostics").foregroundStyle(.secondary) }
                }
                ForEach(snapshot.providers) { provider in
                    Section {
                        let health = stale(provider.healthAt) ? ProviderDiagnostic.Health.stale : provider.healthState
                        switch health {
                        case .available: Text("Status: available", tableName: "ProviderDiagnostics")
                        case .unavailable: Text("Status: unavailable", tableName: "ProviderDiagnostics")
                        case .stale: Text("Status reading is stale", tableName: "ProviderDiagnostics")
                        case .unknown: Text("Status not reported", tableName: "ProviderDiagnostics")
                        }
                        if let at = provider.healthAt { dateLine("Recorded at", at) }
                        if provider.usageState == .stale || (provider.usageState == .recorded && (stale(provider.usageAt) || provider.windows.contains(where: { ($0.resetsAt ?? .infinity) <= now.timeIntervalSince1970 * 1000 }))) {
                            Text("Usage reading is stale", tableName: "ProviderDiagnostics")
                        } else if provider.usageState == .recorded {
                            ForEach(provider.windows) { window in
                                VStack(alignment: .leading, spacing: 5) {
                                    switch window.window {
                                    case .fiveHour: Text("5-hour window", tableName: "ProviderDiagnostics")
                                    case .weekly: Text("Weekly window", tableName: "ProviderDiagnostics")
                                    case .other: Text("Other window", tableName: "ProviderDiagnostics")
                                    }
                                    HStack {
                                        Text("Used", tableName: "ProviderDiagnostics")
                                        Spacer()
                                        Text((window.usedPercent / 100).formatted(.percent.precision(.fractionLength(0...1))))
                                    }
                                    if let reset = window.resetsAt { dateLine("Reported reset", reset) }
                                    else { Text("Reset time not reported", tableName: "ProviderDiagnostics").foregroundStyle(.secondary) }
                                }
                            }
                        } else { Text("Usage not reported", tableName: "ProviderDiagnostics") }
                        if let at = provider.usageAt { dateLine("Recorded at", at) }
                    } header: {
                        (provider.provider == "Other" ? Text("Other provider", tableName: "ProviderDiagnostics") : Text(verbatim: provider.provider)) + Text(verbatim: " · \(provider.ordinal)")
                    }
                }
            }
        }
        .navigationTitle(Text("Provider diagnostics", tableName: "ProviderDiagnostics"))
        .task(id: currentScope) { clear() }
        .task {
            while !Task.isCancelled { now = Date(); try? await Task.sleep(for: .seconds(60)) }
        }
        .onDisappear { clear() }
    }
    private func dateLine(_ key: LocalizedStringKey, _ milliseconds: Double) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(key, tableName: "ProviderDiagnostics").font(.caption).foregroundStyle(.secondary)
            Text(Date(timeIntervalSince1970: milliseconds / 1000).formatted(date: .abbreviated, time: .shortened))
        }
    }
    private func stale(_ milliseconds: Double?) -> Bool {
        guard let milliseconds else { return false }
        let age = now.timeIntervalSince1970 * 1000 - milliseconds
        return age > 15 * 60_000 || age < -60_000
    }
    private func clear() {
        readTask?.cancel(); readTask = nil; readID = UUID(); snapshot = nil; loadedScope = nil; loading = false; failed = false
    }
    private func read() {
        guard !loading, let scope = currentScope else { return }
        clear(); let id = readID; loading = true
        readTask = Task {
            let result = await session.loadProviderDiagnostics(scope: scope)
            guard !Task.isCancelled, id == readID, currentScope == scope else { return }
            now = Date(); snapshot = result; loadedScope = result == nil ? nil : scope
            failed = result == nil; loading = false; readTask = nil
        }
    }
}
