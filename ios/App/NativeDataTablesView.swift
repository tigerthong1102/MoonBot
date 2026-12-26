// Modified for StartupBot.
import CompanionCore
import SwiftUI

struct NativeDataTablesView: View {
    let scope: NativeDataScope
    @EnvironmentObject private var session: Session
    @State private var summary: NativeDataSummary?
    @State private var selected: NativeDataTable?
    @State private var preview: NativeDataPreview?
    @State private var scopeLost = false
    @State private var loading = false
    @State private var failed = false
    @State private var requestID: UUID?
    @State private var actionTask: Task<Void, Never>?
    private var current: Bool { !scopeLost && session.nativeDataIsCurrent(scope) }

    var body: some View {
        List {
            Section { Text("Read-only preview of saved tables on this computer.", tableName: "NativeDataTables").font(.footnote).foregroundStyle(.secondary) }
            if !current {
                Section { Text("Connection changed. Open Data tables again.", tableName: "NativeDataTables") }
            } else if loading {
                Section { ProgressView() }
            } else if failed {
                Section {
                    Text("Data tables unavailable. Wait for desktop data to become idle, then refresh.", tableName: "NativeDataTables")
                    Button { startList() } label: { Text("Refresh", tableName: "NativeDataTables") }
                }
            } else if let result = preview, let selected {
                Section {
                    Button { self.selected = nil; preview = nil } label: { Label { Text("Back to table list", tableName: "NativeDataTables") } icon: { Image(systemName: "chevron.backward") } }
                    Text(verbatim: selected.name).font(.headline)
                    if selected.partialColumns { Text("Some columns or tables are not shown.", tableName: "NativeDataTables").font(.caption).foregroundStyle(.secondary) }
                }
                if result.rows.isEmpty { Section { Text("No preview rows.", tableName: "NativeDataTables") } }
                ForEach(Array(result.rows.enumerated()), id: \.offset) { _, row in
                    Section {
                        ForEach(Array(zip(result.table.columns, row).enumerated()), id: \.offset) { _, value in
                            VStack(alignment: .leading, spacing: 4) {
                                HStack { Text(verbatim: value.0.name).font(.caption).foregroundStyle(.secondary); nativeType(value.0.type).font(.caption2).foregroundStyle(.secondary) }
                                if value.1.omitted { Text("Not shown", tableName: "NativeDataTables").foregroundStyle(.secondary) }
                                else if let text = value.1.text { Text(verbatim: text) }
                                else { Text("Empty value", tableName: "NativeDataTables").foregroundStyle(.secondary) }
                            }
                        }
                    }
                }
                if result.moreRows { Section { Text("More rows are not shown in this preview.", tableName: "NativeDataTables").font(.footnote) } }
            } else if let summary {
                if summary.tables.isEmpty { Section { Text("No saved tables.", tableName: "NativeDataTables") } }
                else {
                    Section {
                        ForEach(summary.tables) { table in
                            Button { startPreview(table) } label: {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(verbatim: table.name).font(.headline)
                                    Text(verbatim: table.columns.map(\.name).joined(separator: ", ")).font(.caption).foregroundStyle(.secondary)
                                }
                            }.buttonStyle(.plain)
                        }
                    }
                }
                if summary.limited { Section { Text("Some columns or tables are not shown.", tableName: "NativeDataTables").font(.footnote) } }
                Section { Button { startList() } label: { Text("Refresh", tableName: "NativeDataTables") } }
            }
        }
        .navigationTitle(Text("Data tables", tableName: "NativeDataTables"))
        .navigationBarTitleDisplayMode(.inline)
        .task { await loadList() }
        .onChange(of: current) { _, active in
            if !active { clearScope() }
        }
        .onDisappear { clearScope() }
    }

    private func clearScope() {
        actionTask?.cancel(); actionTask = nil; scopeLost = true; summary = nil; selected = nil; preview = nil; loading = false; failed = false; requestID = nil
    }
    private func startList() {
        guard current, !loading else { return }
        actionTask?.cancel(); actionTask = Task { await loadList() }
    }
    private func startPreview(_ table: NativeDataTable) {
        guard current, !loading else { return }
        actionTask?.cancel(); actionTask = Task { await loadPreview(table) }
    }
    private func loadList() async {
        guard current, !loading else { return }
        let id = UUID(); requestID = id; loading = true; failed = false; selected = nil; preview = nil; summary = nil
        let value = await session.nativeDataSummary(scope)
        guard current, !Task.isCancelled, requestID == id else { return }
        summary = value; failed = value == nil; loading = false; requestID = nil
    }
    private func loadPreview(_ table: NativeDataTable) async {
        guard current, !loading, summary?.tables.contains(table) == true else { return }
        let id = UUID(); requestID = id; loading = true; failed = false; selected = table; preview = nil
        let value = await session.nativeDataPreview(scope, selected: table)
        guard current, !Task.isCancelled, requestID == id, selected == table else { return }
        preview = value; failed = value == nil; loading = false; requestID = nil
    }
    @ViewBuilder private func nativeType(_ type: NativeDataColumnType) -> some View {
        switch type {
        case .text: Text("Text", tableName: "NativeDataTables")
        case .integer: Text("Integer", tableName: "NativeDataTables")
        case .decimal: Text("Decimal", tableName: "NativeDataTables")
        case .number: Text("Number", tableName: "NativeDataTables")
        case .boolean: Text("Boolean", tableName: "NativeDataTables")
        case .date: Text("Date", tableName: "NativeDataTables")
        case .datetime: Text("Date and time", tableName: "NativeDataTables")
        }
    }
}
