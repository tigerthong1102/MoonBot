import CompanionCore
import SwiftUI
import UniformTypeIdentifiers

struct PhoneTwinExportDocument: FileDocument {
    static let readableContentTypes: [UTType] = [.json]
    let data: Data
    init(data: Data) { self.data = data }
    init(configuration: ReadConfiguration) throws { data = configuration.file.regularFileContents ?? Data() }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: data) }
}

struct PhoneTwinProfileView: View {
    let store: PhoneTwinChat
    let canAccess: () -> Bool
    let changed: () -> Void
    let deleted: () -> Void
    @State private var name = ""
    @State private var savedName = ""
    @State private var paused = false
    @State private var showDelete = false
    @State private var export: PhoneTwinExportDocument?
    @State private var showExport = false
    @State private var failed = false
    var body: some View {
        DisclosureGroup {
            Text("Offline Twin looks up your approved answers by exact question. It uses no AI model, provider, network or paired computer.", tableName: "PhoneTwin")
            TextField(text: $name) { Text("Twin name", tableName: "PhoneTwin") }
            Button { perform { try store.saveProfile(name: name, paused: paused) } } label: {
                if savedName.isEmpty { Text("Create named Twin", tableName: "PhoneTwin") } else { Text("Save name", tableName: "PhoneTwin") }
            }.disabled(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || name.utf16.count > 100 || name == savedName)
            Button { perform { try store.saveProfile(name: savedName, paused: !paused) } } label: {
                if paused { Text("Resume learning and recall", tableName: "PhoneTwin") } else { Text("Pause learning and recall", tableName: "PhoneTwin") }
            }
            Text("Export saves approved, unambiguous question and answer pairs as readable JSON. Anyone with the file can read them.", tableName: "PhoneTwin")
            Button {
                guard canAccess() else { return }
                do { export = try PhoneTwinExportDocument(data: store.exportLessons()); showExport = true } catch { failed = true }
            } label: { Text("Export approved lessons", tableName: "PhoneTwin") }
                .disabled(paused)
                .fileExporter(isPresented: $showExport, document: export, contentType: .json, defaultFilename: "startupbot-twin") { result in
                    export = nil
                    if case .failure = result { failed = true }
                }
            Button(role: .destructive) { showDelete = true } label: { Text("Delete local Twin", tableName: "PhoneTwin") }
                .alert(Text("Delete the Twin, all messages, drafts and imported lessons from this phone?", tableName: "PhoneTwin"), isPresented: $showDelete) {
                    Button(role: .cancel) { } label: { Text("Cancel", tableName: "PhoneTwin") }
                    Button(role: .destructive) {
                        guard canAccess() else { return }
                        do { try store.deleteTwin(); deleted() } catch { failed = true }
                    } label: { Text("Delete local Twin", tableName: "PhoneTwin") }
                } message: { Text("Delete sources",tableName:"DeviceMemory") }
            if failed { Text("Could not read or save this chat.", tableName: "PhoneTwin") }
        } label: {
            VStack(alignment: .leading) { Text("Twin profile and permissions", tableName: "PhoneTwin"); if !savedName.isEmpty { Text(verbatim: savedName) } }
        }
        .onAppear { reload() }
        .onChange(of: canAccess()) { _, valid in
            if !valid { export = nil; showExport = false; showDelete = false }
        }
    }
    private func reload() {
        guard canAccess() else { return }
        do { let profile = try store.profile(); name = profile.name; savedName = name; paused = profile.paused } catch { failed = true }
    }
    private func perform(_ operation: () throws -> Void) {
        guard canAccess() else { return }
        do { try operation(); failed = false; reload(); changed() } catch { failed = true }
    }
}

struct PhoneTwinEditAnswer: View {
    let initial: String
    let save: (String) -> Bool
    @State private var editing = false
    @State private var answer = ""
    var body: some View {
        if editing {
            TextField(text: $answer, axis: .vertical) { Text("Revised answer", tableName: "PhoneTwin") }
            Button { if save(answer) { editing = false } } label: { Text("Save for review", tableName: "PhoneTwin") }
                .disabled(answer.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || answer.utf16.count > 2000)
            Button { editing = false } label: { Text("Cancel", tableName: "PhoneTwin") }
        } else {
            Button { answer = initial; editing = true } label: { Text("Edit answer", tableName: "PhoneTwin") }
        }
    }
}
