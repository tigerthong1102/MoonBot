import SwiftUI
import CompanionCore

struct DeviceTwinDraftView: View {
    let store: PhoneTwinChat
    let owner: PhoneTwinScope
    let canAccess: () -> Bool
    let lessonRevision: Int
    @EnvironmentObject private var session: Session
    @State private var question = ""
    @State private var expanded = false
    @State private var sources = [DeviceSource]()
    @State private var attempt: UUID?
    @State private var result = ""
    @State private var approved: String?
    @State private var failed = false
    @State private var task: Task<Void, Never>?

    var body: some View {
        DisclosureGroup(isExpanded:$expanded) {
            Text("Draft notice",tableName:"DeviceMemory").font(.footnote)
            TextField(text:$question,axis:.vertical) { Text("Sample question",tableName:"DeviceMemory") }
                .disabled(task != nil).autocorrectionDisabled().lineLimit(2...5)
                .onChange(of:question) { _,_ in clear() }
            Button { review() } label: { Text("Review excerpts",tableName:"DeviceMemory") }
                .disabled(task != nil || question.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty || question.utf16.count>1000)
            if let id = attempt {
                ForEach(Array(sources.enumerated()),id:\.offset) { _,source in
                    Text(verbatim:source.name).font(.caption)
                    Text(verbatim:source.text).font(.footnote)
                }
                Button { request(id) } label: { Text("Generate once",tableName:"DeviceMemory") }
                    .disabled(task != nil)
            }
            if task != nil { ProgressView() }
            if failed { Text("Draft error",tableName:"DeviceMemory") }
            if let approved {
                Text("On-device AI Twin",tableName:"PhoneTwin").font(.caption)
                Text(verbatim:approved).textSelection(.enabled)
            }
            if !result.isEmpty { Text(verbatim:result).textSelection(.enabled) }
        } label: { Text("Online draft",tableName:"DeviceMemory") }
        .buttonStyle(.borderless)
        .onChange(of:expanded) { _,open in
            if !open && task == nil { approved = nil; sources = []; attempt = nil }
        }
        .onChange(of:lessonRevision) { _,_ in clear() }
        .onDisappear { clear() }
    }

    private func clear() {
        task?.cancel()
        task = nil
        attempt = nil
        sources = []
        result = ""
        approved = nil
        failed = false
    }

    private func review() {
        clear()
        guard canAccess() else { return }
        if let answer = try? store.approvedAnswer(question) {
            approved = answer
            return
        }
        guard let rows = try? store.references(for:question,scope:"twin",drafting:true),
              !rows.isEmpty else { failed = true; return }
        sources = rows
        attempt = UUID()
    }

    private func request(_ id: UUID) {
        guard task == nil, id == attempt, canAccess() else { return }
        let selected = sources, sample = question
        task = Task { @MainActor in
            defer { if attempt == id { attempt = nil; sources = []; task = nil } }
            do {
                let reply = try await session.deviceTwinDraft(scope:owner,id:id,question:sample,sources:selected) {
                    canAccess() && attempt == id && (try? store.references(for:sample,scope:"twin",drafting:true)) == selected
                }
                if !Task.isCancelled && attempt == id && canAccess() { result = reply }
            } catch { if !Task.isCancelled && attempt == id { failed = true } }
        }
    }
}
