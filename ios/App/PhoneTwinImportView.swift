import SwiftUI
import UniformTypeIdentifiers
import CompanionCore

struct PhoneTwinImportView: View {
    let store: PhoneTwinChat
    let changed: () -> Void
    @State private var expanded = false
    @State private var picking = false
    @State private var transcript = ""
    @State private var filename = ""
    @State private var question = ""
    @State private var answer = ""
    @State private var selected = [(String,String)]()
    @State private var sources = [(id: String, name: String)]()
    @State private var failed = false

    private var lines: [String] {
        transcript.components(separatedBy: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }

    var body: some View {
        DisclosureGroup(isExpanded: $expanded) {
            Text("Choose TXT/MD or paste text. Limit 64 KiB and 256 lines. Select question and answer lines up to 2,000 characters. Only approved excerpts are saved. To update a source, withdraw it and import again.", tableName: "PhoneTwin")
            Button { picking = true } label: { Text("Choose TXT or MD", tableName: "PhoneTwin") }
                .fileImporter(isPresented: $picking, allowedContentTypes: [.plainText, UTType(filenameExtension: "md") ?? .text]) { result in
                    do {
                        let url = try result.get()
                        guard ["txt","md","markdown"].contains(url.pathExtension.lowercased()) else { replace("", name: ""); failed = true; return }
                        let scoped = url.startAccessingSecurityScopedResource()
                        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                        let handle = try FileHandle(forReadingFrom: url)
                        defer { try? handle.close() }
                        var data = Data()
                        while data.count <= 65536, let chunk = try handle.read(upToCount: min(8192, 65537 - data.count)), !chunk.isEmpty {
                            data.append(chunk)
                        }
                        guard data.count <= 65536, let text = String(data: data, encoding: .utf8) else { replace("", name: ""); failed = true; return }
                        replace(text, name: String(url.lastPathComponent.prefix(100)))
                    } catch { failed = true }
                }
            TextField(text: Binding(get: { transcript }, set: { replace($0, name: "") }), axis: .vertical) { Text("Transcript", tableName: "PhoneTwin") }
                .lineLimit(2...5)
            if !lines.isEmpty {
                selector("Question line", current: $question, prefixes: ["Q:", "Hỏi:"])
                selector("Answer line", current: $answer, prefixes: ["A:", "Đáp:"])
                Button { selected.append((question, answer)); question = ""; answer = "" } label: { Text("Add excerpt", tableName: "PhoneTwin") }
                    .disabled(question.isEmpty || answer.isEmpty || selected.contains { $0.0 == question } || selected.count >= 128)
            }
            ForEach(selected.indices, id: \.self) { index in Text(verbatim: selected[index].0 + "\n" + selected[index].1) }
            if !selected.isEmpty {
                Button { do {
                    try store.importLessons(name: filename.isEmpty ? AppLanguage.message(LocalizedStringResource("Pasted transcript", table: "PhoneTwin")) : filename, pairs: selected)
                    replace("", name: ""); reload(); changed()
                } catch { failed = true } } label: { Text("Approve selected excerpts", tableName: "PhoneTwin") }
            }
            ForEach(sources, id: \.id) { source in
                Text(verbatim: source.name)
                Button(role: .destructive) { do { try store.withdrawImport(source.id); reload(); changed() } catch { failed = true } }
                    label: { Text("Withdraw imported source", tableName: "PhoneTwin") }
            }
            if failed { Text("Could not import this text. Check the format and limits.", tableName: "PhoneTwin") }
        } label: { Text("Import excerpts", tableName: "PhoneTwin") }
        .onAppear { reload() }
    }

    private func selector(_ label: LocalizedStringKey, current: Binding<String>, prefixes: [String]) -> some View {
        Menu {
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                let prefix = prefixes.first { line.hasPrefix($0) } ?? ""
                let value = line.dropFirst(prefix.count).trimmingCharacters(in: .whitespaces)
                if !value.isEmpty && value.utf16.count <= 2000 { Button { current.wrappedValue = value } label: { Text(verbatim: line) } }
            }
        } label: { VStack(alignment: .leading) { Text(label, tableName: "PhoneTwin"); Text(verbatim: current.wrappedValue) } }
    }

    private func replace(_ value: String, name: String) {
        selected = []; question = ""; answer = ""; filename = name
        let normalized = value.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        guard value.utf8.count <= 65536, !normalized.utf8.contains(0), normalized.components(separatedBy: "\n").count <= 256 else {
            transcript = ""; failed = true; return
        }
        transcript = normalized; failed = false
    }

    private func reload() {
        do { sources = try store.importedSources() } catch { failed = true }
    }
}
