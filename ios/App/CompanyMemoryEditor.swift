import CompanionCore
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

struct CompanyMemoryDraft {
    let editID = UUID()
    let identity: AccountWorkspaceIdentity
    let owner: CompanyOwner
    let companyID: String
    let original: CompanyMemoryItem
    var value: CompanyMemoryItem {
        didSet {
            if generated.title || generated.note {
                let before = oldValue.trimmedText
                let after = value.trimmedText
                if after.title != before.title { generated.title = false }
                if after.note != before.note { generated.note = false }
            }
            if value.kind != oldValue.kind { generated.kind = false }
        }
    }
    var allWork: Bool
    private(set) var attachment: CompanyMemoryAttachment?
    private var generated = (title: false, note: false, kind: false)
    private var kindBeforeAttachment: CompanyMemoryItem.Kind = .note
    private struct Submission {
        let ticket: UUID
        let scope: AccountWorkspaceScope
        let keysBeforeCreate: Set<String>?
        var text: CompanyMemoryItem?
    }
    private var submission: Submission?

    enum Recovery: Equatable { case editable, saved, conflict }

    init(scope: AccountWorkspaceScope, owner: CompanyOwner, companyID: String, item: CompanyMemoryItem? = nil) {
        identity = scope.identity
        self.owner = owner
        self.companyID = companyID
        original = item ?? CompanyMemoryItem(companyID: companyID)
        value = original
        allWork = original.workIds.isEmpty
    }

    private func changed(_ item: CompanyMemoryItem) -> Bool {
        !item.trimmedText.equivalent(to: original)
    }

    var dirty: Bool { attachment != nil || allWork != original.workIds.isEmpty || changed(value) }

    @MainActor
    func editorBinding(in storage: Binding<CompanyMemoryDraft?>) -> Binding<CompanyMemoryDraft> {
        Binding {
            guard let current = storage.wrappedValue, current.editID == editID else { return self }
            return current
        } set: { updated in
            guard storage.wrappedValue?.editID == editID, updated.editID == editID else { return }
            storage.wrappedValue = updated
        }
    }

    func belongs(to scope: AccountWorkspaceScope, owner: CompanyOwner, companyID: String) -> Bool {
        identity == scope.identity && self.owner == owner && self.companyID == companyID
    }

    func current(in index: CompanyMemoryIndex) -> Bool {
        index.id == companyID && submission == nil && (original.key.isEmpty || index.items.contains(original))
    }

    func conflictText(in index: CompanyMemoryIndex, scope: AccountWorkspaceScope, owner: CompanyOwner,
                      companyID: String) -> (title: String?, note: String?, location: String?)? {
        guard index.id == companyID, index.companies.contains(where: { $0.id == companyID }),
              belongs(to: scope, owner: owner, companyID: companyID), dirty, !current(in: index) else { return nil }
        let trimmed = value.trimmedText
        func edited(_ key: KeyPath<CompanyMemoryItem, String>) -> String? {
            let text = trimmed[keyPath: key]
            guard text != original[keyPath: key] else { return nil }
            return text.isEmpty ? "" : value[keyPath: key]
        }
        let title = generated.title ? nil : edited(\.title)
        let note = generated.note ? nil : edited(\.note)
        let location = edited(\.location)
        guard title != nil || note != nil || location != nil else { return nil }
        return (title, note, location)
    }

    mutating func beginSave(in index: CompanyMemoryIndex, scope: AccountWorkspaceScope, ticket: UUID = UUID()) throws {
        guard scope.identity == identity, ready(in: index) else { throw CancellationError() }
        submission = Submission(ticket: ticket, scope: scope,
                                keysBeforeCreate: original.key.isEmpty ? Set(index.items.map(\.key)) : nil,
                                text: attachment == nil ? value : nil)
    }

    mutating func rejectSave() { submission = nil }

    mutating func recordFailure(_ error: Error, ticket: UUID) {
        guard submission?.ticket == ticket, case let APIError.status(code, _) = error,
              (400..<500).contains(code), code != 408 else { return }
        submission?.text = nil
    }

    enum SaveStage { case uploading(UUID), submitting(UUID) }
    enum SaveLimit { case upload, text }

    mutating func rejectedWhileLocked(_ error: Error, during stage: SaveStage?) -> Bool {
        guard case .submitting(let id) = stage, id == editID,
              case APIError.status(code: 409, message: let reason) = error,
              reason == "opc_paused" || reason == "opc_busy" else { return false }
        rejectSave()
        return true
    }

    mutating func rejectedLimit(_ error: Error, during stage: SaveStage?) -> SaveLimit? {
        guard case APIError.status(code: 409, message: "opc_limit") = error else { return nil }
        switch stage {
        case .uploading(let id) where id == editID && attachment != nil && submission == nil: return .upload
        case .submitting(let id) where id == editID:
            rejectSave()
            return .text
        default: return nil
        }
    }

    mutating func reconcile(in index: CompanyMemoryIndex, scope: AccountWorkspaceScope) -> Recovery {
        guard scope.identity == identity, index.id == companyID else { return .conflict }
        guard let submission else { return current(in: index) ? .editable : .conflict }
        let candidates: [CompanyMemoryItem]
        if let prior = submission.keysBeforeCreate {
            candidates = index.items.filter { !prior.contains($0.key) }
        } else {
            candidates = index.items.filter { $0.key == original.key }
            guard !candidates.isEmpty else { return .conflict }
        }
        if candidates.isEmpty || candidates == [original] {
            rejectSave()
            return .editable
        }
        // Matching metadata cannot establish that a file's contents are the same.
        guard submission.scope == scope, let sent = submission.text, attachment == nil, sent == value,
              allWork == value.workIds.isEmpty, index.writable(original), index.writable(value),
              candidates.count == 1, candidates[0].confirmsSavedText(sent, companyID: companyID) else { return .conflict }
        return .saved
    }

    func ready(in index: CompanyMemoryIndex) -> Bool {
        guard dirty, current(in: index), allWork == value.workIds.isEmpty,
              let checked = index.prepared(value, attachment: attachment) else { return false }
        return attachment != nil || changed(checked)
    }

    mutating func setCompany(_ company: CompanyMemoryIndex.Company, selected: Bool) {
        guard !company.paused, company.id != companyID, selected != value.companyIds.contains(company.id) else { return }
        value.approved = false
        if selected {
            value.companyIds.append(company.id)
        } else {
            value.companyIds.removeAll { $0 == company.id }
            let removed = Set(company.work.map(\.id))
            value.workIds.removeAll(where: removed.contains)
        }
    }

    func unavailableCompanies(in index: CompanyMemoryIndex) -> [String] {
        guard current(in: index), index.writable(original) else { return [] }
        let active = Set(index.companies.filter { !$0.paused }.map(\.id))
        return value.companyIds.filter { $0 != companyID && !active.contains($0) }
    }

    mutating func removeUnavailableCompanies(in index: CompanyMemoryIndex) {
        let removed = Set(unavailableCompanies(in: index))
        guard !removed.isEmpty else { return }
        value.approved = false
        value.companyIds.removeAll(where: removed.contains)
        let remaining = Set(value.companyIds)
        let otherWork = index.companies.filter { removed.contains($0.id) }.flatMap { $0.work.map(\.id) }
        let retainedWork = index.companies.filter { remaining.contains($0.id) }.flatMap { $0.work.map(\.id) }
        let detached = Set(otherWork).subtracting(retainedWork).subtracting(original.workIds)
        value.workIds.removeAll(where: detached.contains)
    }

    mutating func removeAttachment() {
        guard attachment != nil else { return }
        attachment = nil
        value.approved = false
        if generated.title { value.title = "" }
        if generated.note { value.note = "" }
        if generated.kind { value.kind = kindBeforeAttachment }
        generated = (false, false, false)
    }

    mutating func attach(_ picked: CompanyMemoryAttachment) {
        var fill = attachment == nil
            ? (title: value.title.isEmpty, note: value.note.isEmpty, kind: value.kind == .note)
            : generated
        removeAttachment()
        let isImage = picked.file.type.hasPrefix("image/")
        if value.kind == .image && !isImage { fill.kind = true }
        kindBeforeAttachment = value.kind
        attachment = picked
        value.approved = false
        if fill.title {
            let title = (picked.file.name as NSString).deletingPathExtension
            if title.utf16.count <= 120 { value.title = title }
        }
        if fill.kind {
            value.kind = isImage ? .image : .file
        }
        if fill.note, picked.file.type.hasPrefix("text/"),
           let text = String(data: picked.bytes, encoding: .utf8), text.utf16.count <= 3000 {
            value.note = text
        }
        generated = fill
    }
}

extension CompanyMemoryItem.Kind {
    var label: LocalizedStringKey {
        switch self {
        case .note: return "Notes"
        case .skill: return "Skills"
        case .file: return "Files"
        case .image: return "Photos"
        case .license: return "License"
        }
    }

    var symbol: String {
        switch self {
        case .note: return "note.text"
        case .skill: return "list.bullet.rectangle"
        case .file: return "doc"
        case .image: return "photo"
        case .license: return "doc.text"
        }
    }
}

private struct MemoryPhoto: Transferable {
    let attachment: CompanyMemoryAttachment
    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .image) { received in
            MemoryPhoto(attachment: try read(received.file, photo: true))
        }
    }

    static func read(_ url: URL, photo: Bool) throws -> CompanyMemoryAttachment {
        let access = url.startAccessingSecurityScopedResource()
        defer { if access { url.stopAccessingSecurityScopedResource() } }
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        let maximum = CompanyMemoryFile.maximumBytes
        var bytes = Data()
        while bytes.count <= maximum {
            try Task.checkCancellation()
            guard let next = try handle.read(upToCount: min(65_536, maximum + 1 - bytes.count)), !next.isEmpty else { break }
            bytes.append(next)
        }
        var name = url.lastPathComponent
        if photo {
            if bytes.starts(with: [0xff, 0xd8, 0xff]) { name = "Photo.jpg" }
            else if bytes.starts(with: [0x89, 0x50, 0x4e, 0x47]) { name = "Photo.png" }
            else { name = "Photo.webp" }
        }
        return try CompanyMemoryAttachment(name: name, bytes: bytes)
    }
}

struct CompanyMemoryExport: FileDocument {
    static var readableContentTypes: [UTType] {
        [.jpeg, .png, .webP, .pdf, .plainText, UTType(mimeType: "text/markdown") ?? .text, .data]
    }
    var contentType: UTType { UTType(mimeType: attachment.file.type) ?? .data }
    let attachment: CompanyMemoryAttachment
    init(_ attachment: CompanyMemoryAttachment) { self.attachment = attachment }
    init(configuration: ReadConfiguration) throws { throw CocoaError(.fileReadUnsupportedScheme) }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: attachment.bytes)
    }
}

struct CompanyMemoryEditor: View {
    @Binding var draft: CompanyMemoryDraft
    let index: CompanyMemoryIndex
    let readOnly: Bool
    let download: () -> Void
    let remove: () -> Void
    @Binding var importing: Bool
    @State private var selectingFile = false
    @State private var selectedFile: URL?
    @State private var selectedPhoto: PhotosPickerItem?
    @State private var importFailed = false

    private var companies: [AgentDirectory.NamedRow<CompanyMemoryIndex.Company>] {
        AgentDirectory.namedRows(index.companies, name: \.name, matching: "")
    }
    private var assigned: [AgentDirectory.NamedRow<CompanyMemoryIndex.Company>] {
        companies.filter { draft.value.companyIds.contains($0.id) }
    }
    private var missing: Set<String> {
        Set(draft.value.workIds).subtracting(assigned.flatMap { $0.item.work.map(\.id) })
    }
    private var file: CompanyMemoryFile? { draft.attachment?.file ?? draft.value.file }

    var body: some View {
        if readOnly { Label("Paused", systemImage: "pause.circle") }
        Section {
            Picker("Type", selection: $draft.value.kind) {
                ForEach(CompanyMemoryItem.Kind.allCases, id: \.self) { kind in
                    Label(kind.label, systemImage: kind.symbol).tag(kind)
                }
            }
            .onChange(of: draft.value.kind) { _, _ in draft.value.approved = false }
            field("Title", text: $draft.value.title, id: "title", limit: 120)
            field("Notes for Ken", text: fact(\.note), id: "note", limit: 3000, multiline: true)
            field("Location", text: fact(\.location), id: "location", limit: 180)
        }
        .disabled(readOnly)
        .modifier(CompanyInputPrivacy())
        attachments
        links.disabled(readOnly)
        Section {
            Toggle("Let Ken use these notes and location", isOn: $draft.value.approved)
                .disabled(readOnly || !draft.value.hasFacts)
                .accessibilityIdentifier("memory-approve")
            if !readOnly && draft.value.blocksSharing {
                Text("Remove credentials or payment details before saving. The blocked content was not saved.", tableName: "PhoneTwin")
                    .font(.footnote).foregroundStyle(.red)
            }
        } footer: {
            Text("Files and filenames stay private. Ken can use only the notes and location you approve.")
        }
        if !readOnly && !draft.original.key.isEmpty {
            Button("Delete", role: .destructive, action: remove)
                .disabled(draft.dirty)
                .accessibilityIdentifier("memory-delete")
        }
    }

    private func fact(_ key: WritableKeyPath<CompanyMemoryItem, String>) -> Binding<String> {
        Binding(get: { draft.value[keyPath: key] }, set: { text in
            if text != draft.value[keyPath: key] { draft.value.approved = false }
            draft.value[keyPath: key] = text
        })
    }

    private func field(_ label: LocalizedStringKey, text: Binding<String>, id: String, limit: Int,
                       multiline: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(label).font(.subheadline.weight(.medium)).accessibilityHidden(true)
            TextField("", text: text, axis: multiline ? .vertical : .horizontal)
                .lineLimit(multiline ? 3...8 : 1...1)
                .textFieldStyle(.roundedBorder)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
                .accessibilityLabel(Text(label))
                .accessibilityIdentifier("memory-" + id)
            if text.wrappedValue.utf16.count > limit {
                Text(verbatim: "\(text.wrappedValue.utf16.count)/\(limit)").font(.caption).foregroundStyle(.red)
            }
        }
    }

    private var attachments: some View {
        Section {
            if let file {
                HStack {
                    Image(systemName: "paperclip")
                    Text(verbatim: file.name)
                    Spacer()
                    Text(verbatim: ByteCountFormatter.string(fromByteCount: Int64(file.size), countStyle: .file))
                        .font(.caption).foregroundStyle(.secondary)
                }
                if draft.attachment != nil {
                    if !readOnly { Button("Remove") { draft.removeAttachment() } }
                } else {
                    Button(action: download) {
                        Label("Save to Files", systemImage: "square.and.arrow.down")
                    }
                }
            }
            if !readOnly {
                Button { selectingFile = true } label: { Label("Choose File", systemImage: "folder") }
                    .accessibilityIdentifier("memory-attach")
                PhotosPicker(selection: $selectedPhoto, matching: .images, preferredItemEncoding: .compatible) {
                    Label("Photo Library", systemImage: "photo")
                }
            }
            if importFailed { Text("Couldn't load").foregroundStyle(.red) }
        } header: { Text("Files") } footer: {
            Text(verbatim: "JPEG · PNG · WebP · PDF · TXT · MD   ≤ 4 MiB")
        }
        .fileImporter(isPresented: $selectingFile, allowedContentTypes: [
            .jpeg, .png, .webP, .pdf, .plainText, UTType(filenameExtension: "md") ?? .text
        ]) { result in
            if case .success(let url) = result { selectedFile = url }
            if case .failure(let error) = result, (error as NSError).code != NSUserCancelledError { importFailed = true }
        }
        .task(id: selectedFile) {
            guard let selectedFile else { return }
            defer { self.selectedFile = nil }
            await load {
                try await Task.detached(priority: .userInitiated) { try MemoryPhoto.read(selectedFile, photo: false) }.value
            }
        }
        .task(id: selectedPhoto) {
            guard let selectedPhoto else { return }
            defer { self.selectedPhoto = nil }
            await load {
                guard let photo = try await selectedPhoto.loadTransferable(type: MemoryPhoto.self) else {
                    throw CocoaError(.fileReadCorruptFile)
                }
                return photo.attachment
            }
        }
    }

    private func load(_ file: () async throws -> CompanyMemoryAttachment) async {
        guard !readOnly, !importing else { return }
        importing = true
        defer { importing = false }
        do {
            let attachment = try await file()
            guard !Task.isCancelled else { return }
            draft.attach(attachment)
            importFailed = false
        } catch {
            if !Task.isCancelled { importFailed = true }
        }
    }

    @ViewBuilder private var links: some View {
        Section("Companies") {
            ForEach(companies.filter { readOnly ? draft.value.companyIds.contains($0.id) : !$0.item.paused }) { row in
                if readOnly || row.id == index.id {
                    Label { Text(verbatim: row.title) } icon: { Image(systemName: "checkmark.circle.fill") }
                } else {
                    Toggle(isOn: Binding(get: { draft.value.companyIds.contains(row.id) }, set: {
                        draft.setCompany(row.item, selected: $0)
                    })) { Text(verbatim: row.title) }
                    .accessibilityIdentifier("memory-company-" + row.id)
                }
            }
            let unavailable = draft.unavailableCompanies(in: index)
            if !readOnly && !unavailable.isEmpty {
                let paused = companies.filter { unavailable.contains($0.id) }
                Button { draft.removeUnavailableCompanies(in: index) } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        ForEach(paused) { row in
                            HStack { Text(verbatim: row.title); Text("Paused") }
                        }
                        if paused.count < unavailable.count { Text("Unknown") }
                        Label("Remove", systemImage: "minus.circle")
                    }
                }
                .accessibilityIdentifier("memory-remove-unavailable-companies")
            }
        }
        Section("Work") {
            Toggle("All work", isOn: Binding(get: { draft.allWork }, set: { all in
                draft.allWork = all
                draft.value.workIds = []
                draft.value.approved = false
            }))
            .accessibilityIdentifier("memory-all-work")
            if !draft.allWork {
                ForEach(assigned) { row in
                    Text(verbatim: row.title).font(.subheadline.weight(.medium))
                    ForEach(AgentDirectory.namedRows(row.item.work, name: \.title, matching: "")) { work in
                        Toggle(isOn: Binding(get: { draft.value.workIds.contains(work.id) }, set: { enabled in
                            draft.value.approved = false
                            if enabled { draft.value.workIds.append(work.id) }
                            else { draft.value.workIds.removeAll { $0 == work.id } }
                        })) { Text(verbatim: work.title) }
                        .accessibilityIdentifier("memory-work-" + work.id)
                    }
                }
                if !missing.isEmpty {
                    Button("Remove unavailable work") {
                        draft.value.workIds.removeAll(where: missing.contains)
                        draft.value.approved = false
                    }
                }
                if draft.value.workIds.isEmpty || !index.validWork(draft.value, attachment: draft.attachment) {
                    Text("Choose at least one work item per company.").font(.footnote).foregroundStyle(.secondary)
                }
            }
        }
    }
}
