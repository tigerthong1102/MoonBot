import SwiftUI
import UniformTypeIdentifiers
import CompanionCore

struct PhoneTwinImportView: View {
    let store: PhoneTwinChat
    var paused = false
    let canAccess: () -> Bool
    let changed: () -> Void
    @State private var expanded = false
    @State private var picking = false
    @State private var document: URL?
    @State private var transcript = ""
    @State private var filename = ""
    @State private var question = ""
    @State private var answer = ""
    @State private var selected = [(String,String)]()
    @State private var sources = [(id: String, name: String)]()
    @State private var inspected: String?
    @State private var excerpts = [(String,String)]()
    @State private var blocked = false
    @State private var failed = false

    private var lines: [String] {
        transcript.components(separatedBy: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }

    var body: some View {
        DisclosureGroup(isExpanded: $expanded) {
            Text("Paste text or choose TXT, MD or DOCX body text (up to 4 MiB). DOCX files with external links are unsupported. For PDFs, paste text you have permission to copy. Scans need separate transcription. Limit 64 KiB and 256 lines of extracted text. Select question and answer lines up to 2,000 characters. Your private draft stays on this device until you approve or discard it. Only approved excerpts become lessons. To update a source, withdraw it and import again.", tableName: "PhoneTwin")
            Button { picking = true } label: { Text("Choose a document", tableName: "PhoneTwin") }
                .fileImporter(isPresented: $picking, allowedContentTypes: [.plainText, UTType(filenameExtension: "md") ?? .text, UTType(filenameExtension: "docx") ?? .data]) { result in
                    guard canAccess() else { return }
                    switch result {
                    case .success(let url): document = url
                    case .failure: failed = true
                    }
                }
            if document != nil { ProgressView() }
            let input = Binding(get: { transcript }, set: { replace($0, name: "") })
            if blocked {
                SecureField(text: input) { Text("Transcript", tableName: "PhoneTwin") }
            } else {
                TextField(text: input, axis: .vertical) { Text("Transcript", tableName: "PhoneTwin") }.lineLimit(2...5)
            }
            if !blocked && !lines.isEmpty {
                selector("Question line", current: $question, prefixes: ["Q:", "Hỏi:"])
                selector("Answer line", current: $answer, prefixes: ["A:", "Đáp:"])
                Button { selected.append((question, answer)); question = ""; answer = ""; persist() } label: { Text("Add excerpt", tableName: "PhoneTwin") }
                    .disabled(question.isEmpty || answer.isEmpty || selected.contains { $0.0 == question } || selected.count >= 128)
            }
            if !transcript.isEmpty { Button(role: .destructive) { replace("", name: "") } label: { Text("Discard import draft", tableName: "PhoneTwin") } }
            ForEach(selected.indices, id: \.self) { index in Text(verbatim: selected[index].0 + "\n" + selected[index].1) }
            if !selected.isEmpty {
                Button {
                    guard canAccess() else { return }
                    do {
                    try store.importLessons(name: filename.isEmpty ? AppLanguage.message(LocalizedStringResource("Pasted transcript", table: "PhoneTwin")) : filename, pairs: selected)
                    replace("", name: ""); reload(); changed()
                } catch PhoneTwinContentError.sensitive { blocked = true } catch { failed = true } } label: { Text("Approve selected excerpts", tableName: "PhoneTwin") }.disabled(paused)
            }
            ForEach(sources, id: \.id) { source in
                Button {
                    guard canAccess() else { return }
                    if inspected == source.id { inspected = nil; excerpts = [] }
                    else { do { excerpts = try store.importedExcerpts(source.id); inspected = source.id } catch { failed = true } }
                } label: { Label { Text(verbatim: source.name) } icon: { Image(systemName: "doc.text.magnifyingglass") } }
                if inspected == source.id {
                    ForEach(excerpts.indices, id: \.self) { index in Text(verbatim: excerpts[index].0 + "\n" + excerpts[index].1) }
                    Button(role: .destructive) {
                        guard canAccess() else { return }
                        do { try store.withdrawImport(source.id); inspected = nil; excerpts = []; reload(); changed() } catch { failed = true }
                    } label: { Text("Withdraw imported source", tableName: "PhoneTwin") }
                }
            }
            if blocked { Text("Remove credentials or payment details before saving. The blocked content was not saved.", tableName: "PhoneTwin") }
            if failed { Text("Could not import this text. Check the format and limits.", tableName: "PhoneTwin") }
        } label: { Text("Import excerpts", tableName: "PhoneTwin") }
        .disabled(document != nil)
        .task(id: document) {
            guard canAccess(), let url = document else { return }
            do {
                let text = try await Task.detached(priority: .userInitiated) { try Self.read(url) }.value
                guard !Task.isCancelled, canAccess() else { return }
                replace(text, name: String(url.lastPathComponent.prefix(100)))
            } catch {
                guard !Task.isCancelled, canAccess() else { return }
                failed = true
            }
            document = nil
        }
        .onAppear { restore(); reload() }
    }

    nonisolated private static func read(_ url: URL) throws -> String {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        var data = Data()
        while data.count <= PhoneTwinDocument.maxFile {
            let remaining = PhoneTwinDocument.maxFile + 1 - data.count
            guard let chunk = try handle.read(upToCount: min(8192, remaining)), !chunk.isEmpty else { break }
            data.append(chunk)
        }
        return try PhoneTwinDocument.read(data, extension: url.pathExtension.lowercased())
    }

    private func selector(_ label: LocalizedStringKey, current: Binding<String>, prefixes: [String]) -> some View {
        Menu {
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                let prefix = prefixes.first { line.hasPrefix($0) } ?? ""
                let value = line.dropFirst(prefix.count).trimmingCharacters(in: .whitespaces)
                if !value.isEmpty && value.utf16.count <= 2000 { Button { current.wrappedValue = value; persist() } label: { Text(verbatim: line) } }
            }
        } label: { VStack(alignment: .leading) { Text(label, tableName: "PhoneTwin"); Text(verbatim: current.wrappedValue) } }
    }

    private func replace(_ value: String, name: String) {
        guard canAccess() else { return }
        guard value.utf8.count <= 65536 else { failed = true; return }
        if PhoneTwinSensitive.blocks(name) || PhoneTwinSensitive.blocks(value) {
            blocked = true
            transcript = name.isEmpty ? value : ""; filename = ""; selected = []; question = ""; answer = ""
            do { try store.saveImportDraft(PhoneTwinImportDraft()) } catch { failed = true }
            return
        }
        let normalized = value.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        guard !normalized.utf8.contains(0), normalized.components(separatedBy: "\n").count <= 256 else {
            failed = true; return
        }
        blocked = false
        selected = []; question = ""; answer = ""; filename = name
        transcript = normalized; failed = false; persist()
    }

    private func persist() {
        guard canAccess() else { return }
        var state = PhoneTwinImportDraft()
        state.transcript = transcript
        state.name = filename
        state.question = question
        state.answer = answer
        state.selected = selected.map { [$0.0, $0.1] }
        do { try store.saveImportDraft(state) } catch PhoneTwinContentError.sensitive { blocked = true } catch { failed = true }
    }

    private func restore() {
        guard canAccess() else { return }
        do {
            let state = try store.importDraft()
            transcript = state.transcript
            filename = state.name
            question = state.question
            answer = state.answer
            selected = state.selected.compactMap { $0.count == 2 ? ($0[0], $0[1]) : nil }
            expanded = !transcript.isEmpty
        } catch { failed = true }
    }

    private func reload() {
        guard canAccess() else { return }
        do { sources = try store.importedSources() } catch { failed = true }
    }
}
