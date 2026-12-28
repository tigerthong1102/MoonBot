import SwiftUI
import UniformTypeIdentifiers
import CompanionCore

struct DeviceMemoryView: View {
    let store: PhoneTwinChat
    let owner: PhoneTwinScope
    let paused: Bool
    let canAccess: () -> Bool
    let changed: () -> Void
    @State private var scope = "twin"
    @State private var draft = ""
    @State private var skill = false
    @State private var used = 0
    @State private var count = 10
    @State private var items = [DeviceSourceInfo]()
    @State private var pending: DeviceSourceInfo?
    @State private var picking = false
    @State private var exporting = false
    @State private var file: PhoneTwinExportDocument?
    @State private var url: URL?
    @State private var preview: DeviceSource?
    @State private var failed = false
    @State private var sensitive = false
    @State private var filename = ""

    var body: some View {
        DisclosureGroup {
            Picker(selection:$scope) {
                Text("AI Twin").tag("twin")
                Text(verbatim:"Ken CEO").tag("ken")
                Text("Personal",tableName:"DeviceMemory").tag("personal")
            } label: { Text("Memory",tableName:"DeviceMemory") }
            .disabled(!draft.isEmpty || url != nil)
            Text("Storage notice",tableName:"DeviceMemory").font(.footnote).foregroundStyle(.secondary)
            if scope != "twin" { Text("Source sharing",tableName:"DeviceMemory").font(.footnote) }
            ProgressView(value:Double(used),total:Double(PhoneTwinChat.localAllowance)) {
                Text(verbatim:ByteCountFormatter.string(fromByteCount:Int64(used),countStyle:.decimal) + " / 2 GB")
            }
            if !(paused && scope=="twin") {
                Toggle(isOn:$skill) { Text(verbatim:"Skill · SKILL.md") }.disabled(url != nil)
                Button { picking = true } label: { Text("Choose a document",tableName:"PhoneTwin") }
                    .disabled(!draft.isEmpty || url != nil)
                    .fileImporter(isPresented:$picking, allowedContentTypes:[.plainText,.json,UTType(filenameExtension:"md") ?? .text,UTType(filenameExtension:"docx") ?? .data]) {
                        guard canAccess() else { return }
                        do { url = try $0.get() } catch { failed = true }
                    }
                if url != nil { ProgressView() }
                TextField(text:$draft,axis:.vertical) { Text("Paste text",tableName:"DeviceMemory") }
                    .lineLimit(2...5).autocorrectionDisabled().textInputAutocapitalization(.never)
                    .disabled(url != nil)
                if !draft.isEmpty {
                    HStack {
                        Button {
                            save(DeviceSource(scope:scope,name:"Note-"+String(Int(Date().timeIntervalSince1970)),kind:skill ? "skill" : "text",text:draft))
                        } label: { Text("Save") }.disabled(draft.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
                        Button { draft = "" } label: { Text("Cancel") }
                    }.buttonStyle(.borderless).disabled(url != nil)
                }
            }
            if scope=="twin" && !paused && !items.isEmpty {
                DeviceTwinDraftView(store:store,owner:owner,canAccess:canAccess)
                    .id(used)
            }
            if sensitive { Text("Remove credentials or payment details before saving. The blocked content was not saved.",tableName:"PhoneTwin") }
            if failed { Text("Source error",tableName:"DeviceMemory") }
            ForEach(items.prefix(count)) { item in
                Button {
                    guard canAccess() else { return }
                    do { preview = try store.deviceSource(item) } catch { failed = true }
                } label: {
                    Text(verbatim:item.name + " · " + ByteCountFormatter.string(fromByteCount:Int64(item.bytes),countStyle:.decimal))
                }
                HStack {
                    Button {
                        guard canAccess() else { return }
                        do {
                            file = PhoneTwinExportDocument(data:try JSONEncoder().encode(store.deviceSource(item)))
                            filename = item.scope + "-" + String(item.id) + ".sbmemory.json"
                            exporting = true
                        } catch { failed = true }
                    } label: { Text("Export",tableName:"DeviceMemory") }.disabled(!draft.isEmpty || url != nil)
                    Spacer()
                    Button(role:.destructive) { pending = item } label: { Text("Delete",tableName:"DeviceMemory") }
                }.buttonStyle(.borderless)
            }
            if items.count>count { Button { count += 10; reload() } label: { Text("Show more",tableName:"DeviceMemory") } }
        } label: { Label { Text("Memory",tableName:"DeviceMemory") } icon: { Image(systemName:"paperclip") } }
        .onAppear { reload() }
        .onChange(of:scope) { _,_ in draft = ""; count = 10; skill = false; failed = false; sensitive = false; reload() }
        .sheet(isPresented:Binding(get:{ preview != nil },set:{ if !$0 { preview = nil } })) {
            NavigationStack {
                ScrollView {
                    if canAccess(), let preview { Text(verbatim: preview.text).padding() }
                }
                .privacySensitive()
                .navigationTitle(Text("Memory", tableName: "DeviceMemory"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        SheetCloseButton { preview = nil }
                            .accessibilityIdentifier("memory-preview-close")
                    }
                }
            }
        }
        .alert(Text("Delete",tableName:"DeviceMemory"),isPresented:Binding(get:{ pending != nil },set:{ if !$0 { pending = nil } }),presenting:pending) { item in
            Button(role:.destructive) {
                guard canAccess() else { return }
                do { try store.forgetDeviceSource(item); reload(); changed() } catch { failed = true }
            } label: { Text("Delete",tableName:"DeviceMemory") }
            Button(role:.cancel) { } label: { Text("Cancel") }
        } message: { item in Text(verbatim:item.name) }
        .fileExporter(isPresented:$exporting,document:file,contentType:.json,defaultFilename:filename) { result in
            file = nil
            if case .failure = result { failed = true }
        }
        .task(id:url) {
            guard let url, canAccess() else { return }
            let destination = scope, asSkill = skill
            defer { self.url = nil }
            do {
                let source = try await Task.detached { try Self.read(url,scope:destination,skill:asSkill) }.value
                if !Task.isCancelled && scope == destination { save(source) }
            } catch { failed = true }
        }
    }

    private func reload() {
        guard canAccess() else { return }
        do { items = try store.deviceSources(scope,limit:count+1); used = try store.deviceUsage() }
        catch { items = []; failed = true }
    }

    private func save(_ source: DeviceSource) {
        guard canAccess() else { return }
        failed = false; sensitive = false
        do {
            try store.saveDeviceSource(source,scope:scope)
            draft = ""; skill = false; reload(); changed()
        } catch PhoneTwinContentError.sensitive { sensitive = true }
        catch { failed = true }
    }

    nonisolated private static func read(_ url: URL, scope: String, skill: Bool) throws -> DeviceSource {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let handle = try FileHandle(forReadingFrom:url)
        defer { try? handle.close() }
        var data = Data()
        while data.count <= PhoneTwinDocument.maxFile {
            guard let chunk = try handle.read(upToCount:8192), !chunk.isEmpty else { break }
            data.append(chunk)
        }
        guard data.count <= PhoneTwinDocument.maxFile else { throw DeviceMemoryError.invalid }
        // A file picker may change the name of an exported source.
        var isEnvelope = url.pathExtension.lowercased() == "json"
        if !isEnvelope, data.first(where: { $0 > 32 }) == 0x7b,
           let dictionary = try? JSONSerialization.jsonObject(with:data) as? [String:Any],
           let format = dictionary["format"] as? String {
            isEnvelope = format.hasPrefix("startupbot-memory-")
        }
        if isEnvelope {
            return try JSONDecoder().decode(DeviceSource.self,from:data)
        }
        let body = try PhoneTwinDocument.read(data,extension:url.pathExtension.lowercased(),forMemory:true)
        return DeviceSource(scope:scope,name:url.lastPathComponent,
            kind:skill || url.lastPathComponent.lowercased()=="skill.md" ? "skill" : "document",text:body)
    }
}
