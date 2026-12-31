import SwiftUI
import UniformTypeIdentifiers
import CompanionCore

struct DeviceMemoryPreview: Identifiable {
    let id: Int64
    let source: DeviceSource
}

struct DeviceMemoryInput {
    var scope = "twin"
    var draft = ""
    var skill = false
    var expanded = false
    var revealSource: Int64?
}

struct DeviceMemoryView: View {
    @Environment(\.locale) private var locale
    let store: PhoneTwinChat
    let owner: PhoneTwinScope
    let paused: Bool
    @Binding var input: DeviceMemoryInput
    let lessonRevision: Int
    let canAccess: () -> Bool
    private var scope: String { input.scope }
    private var draft: String { input.draft }
    private var skill: Bool { input.skill }
    @State private var preparing = false
    @State private var used = 0
    @State private var count = 10
    @State private var items = [DeviceSourceInfo]()
    @State private var pending: DeviceSourceInfo?
    @State private var picking = false
    @State private var exporting = false
    @State private var file: PhoneTwinExportDocument?
    @State private var url: URL?
    @FocusState private var editing: Bool
    @Binding var preview: DeviceMemoryPreview?
    let changed: () -> Void
    @State private var failed = false
    @State private var sensitive = false
    @State private var titles: [Int64:String] = [:]
    @State private var filename = ""
    @State private var bundleCount = 0

    private enum Selection: Sendable {
        case source(DeviceSource)
        case bundle(DeviceSourceBundle)
    }

    private func storageSize(_ bytes: Int) -> String {
        Int64(bytes).formatted(.byteCount(style: .decimal, spellsOutZero: false).locale(locale))
    }

    private func noteName() -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier:"en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd HH.mm.ss"
        return "Note-" + formatter.string(from:Date())
    }

    var body: some View {
        DisclosureGroup(isExpanded:$input.expanded) {
            Picker(selection:$input.scope) {
                Text("AI Twin").tag("twin")
                Text(verbatim:"Ken CEO").tag("ken")
                Text("Personal",tableName:"DeviceMemory").tag("personal")
            } label: { Text("Memory",tableName:"DeviceMemory") }
            .pickerStyle(.segmented)
            .disabled(!draft.isEmpty || url != nil)
            if scope != "twin" { Text("Source sharing",tableName:"DeviceMemory").font(.footnote) }
            let usage = storageSize(used) + " / " + storageSize(PhoneTwinChat.localAllowance)
            ProgressView(value:Double(used),total:Double(PhoneTwinChat.localAllowance)) {
                Text(verbatim:usage)
            }.accessibilityLabel(Text("Memory",tableName:"DeviceMemory"))
                .accessibilityValue(Text(verbatim:usage))
            if !(paused && scope=="twin") || !draft.isEmpty {
                Toggle(isOn:$input.skill) { Text(verbatim:"Skill · SKILL.md") }.disabled(url != nil)
                Button { picking = true } label: { Text("Choose a document",tableName:"PhoneTwin") }
                    .disabled(!draft.isEmpty || url != nil)
                    .fileImporter(isPresented:$picking, allowedContentTypes:[.plainText,.json,UTType(filenameExtension:"md") ?? .text,UTType(filenameExtension:"docx") ?? .data]) {
                        guard canAccess() else { return }
                        do { url = try $0.get() } catch { failed = true }
                    }
                if url != nil { ProgressView() }
                TextField(text:$input.draft,axis:.vertical) { Text("Paste text",tableName:"DeviceMemory") }
                    .accessibilityIdentifier("twin-memory-text")
                    .focused($editing)
                    .lineLimit(2...5).autocorrectionDisabled().textInputAutocapitalization(.never)
                    .disabled(url != nil)
                if !draft.isEmpty {
                    HStack {
                        Button {
                            save(DeviceSource(scope:scope,name:noteName(),kind:skill ? "skill" : "text",text:draft))
                        } label: { Text("Save") }.disabled((paused && scope=="twin") || draft.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
                        Button { editing = false; input.draft = ""; input.skill = false } label: { Text("Cancel") }
                    }.buttonStyle(.borderless).disabled(url != nil)
                }
            }
            if failed || !items.isEmpty {
                Text("Storage notice",tableName:"DeviceMemory").font(.footnote).foregroundStyle(.secondary)
            }
            if bundleCount > 1 {
                Button {
                    guard canAccess() else { return }
                    preparing = true
                } label: {
                    HStack {
                        Image(systemName:"square.and.arrow.up")
                        Text("Export",tableName:"DeviceMemory")
                        Text("Memory",tableName:"DeviceMemory")
                        Text(verbatim:"(\(bundleCount))")
                    }
                }.disabled(!draft.isEmpty || url != nil)
            }
            if scope=="twin" && !paused && !items.isEmpty {
                DeviceTwinDraftView(store:store,owner:owner,canAccess:canAccess,lessonRevision:lessonRevision)
                    .id(used)
            }
            if sensitive { Text("Remove credentials or payment details before saving. The blocked content was not saved.",tableName:"PhoneTwin") }
            if failed { Text("Source error",tableName:"DeviceMemory") }
            ForEach(items.prefix(count)) { item in
                Button {
                    guard canAccess() else { return }
                    editing = false
                    do { preview = DeviceMemoryPreview(id: item.id, source: try store.deviceSource(item)) } catch { failed = true }
                } label: {
                    let size = storageSize(item.bytes)
                    Text(verbatim:(item.kind == "skill" ? "Skill · " : "") + (titles[item.id] ?? item.name) + " · " + size)
                        .frame(maxWidth:.infinity,minHeight:44,alignment:.leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
                .id("memory-source-\(item.id)")
                HStack {
                    Button {
                        guard canAccess() else { return }
                        do {
                            file = PhoneTwinExportDocument(data:try JSONEncoder().encode(store.deviceSource(item)))
                            filename = item.scope + "-" + String(item.id) + ".sbmemory.json"
                            exporting = true
                        } catch { failed = true }
                    } label: { Text("Export",tableName:"DeviceMemory") }.accessibilityHint(Text(verbatim:titles[item.id] ?? item.name)).disabled(!draft.isEmpty || url != nil)
                    Spacer()
                    Button(role:.destructive) { pending = item } label: { Text("Delete",tableName:"DeviceMemory") }
                        .accessibilityHint(Text(verbatim:titles[item.id] ?? item.name))
                }.buttonStyle(.borderless)
            }
            if items.count>count { Button { count += 10; reload() } label: { Text("Show more",tableName:"DeviceMemory") } }
        } label: {
            Label {
                VStack(alignment:.leading,spacing:2) {
                    Text("Memory",tableName:"DeviceMemory").font(.headline)
                    if !input.expanded && !(paused && scope == "twin") {
                        Text("Choose a document",tableName:"PhoneTwin").font(.subheadline).foregroundStyle(.secondary)
                    }
                }.frame(minHeight:44,alignment:.leading)
            } icon: { Image(systemName:"paperclip") }
            .accessibilityIdentifier("twin-device-memory")
        }
        .disabled(preparing)
        .overlay { if preparing { ProgressView() } }
        .task(id:preparing) {
            guard preparing, canAccess() else { return }
            defer { preparing = false }
            let target = scope
            do {
                let data = try await store.transferWorker().export(scope:target,ids:items.map { $0.id })
                guard !Task.isCancelled, canAccess(), target == scope else { return }
                file = PhoneTwinExportDocument(data:data)
                filename = target + "-memory.sbmemory.json"
                exporting = true
            } catch { if canAccess() { failed = true } }
        }
        .onAppear { if preview == nil { reload() } }
        .onChange(of:input.expanded) { _,open in
            if open { reload() } else { titles.removeAll() }
        }
        .onChange(of:scope) { _,_ in input.draft = ""; count = 10; input.skill = false; failed = false; sensitive = false; reload() }
        .alert(Text("Delete",tableName:"DeviceMemory"),isPresented:Binding(get:{ pending != nil },set:{ if !$0 { pending = nil } }),presenting:pending) { item in
            Button(role:.destructive) {
                guard canAccess() else { return }
                do { try store.forgetDeviceSource(item); reload(); changed() } catch { failed = true }
            } label: { Text("Delete",tableName:"DeviceMemory") }
            Button(role:.cancel) { } label: { Text("Cancel") }
        } message: { item in Text(verbatim:titles[item.id] ?? item.name) }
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
                guard !Task.isCancelled, canAccess(), scope == destination else { return }
                switch source {
                case .source(let row): save(row)
                case .bundle(let bundle):
                    try await store.transferWorker().store(bundle,scope:destination)
                    guard !Task.isCancelled, canAccess(), scope == destination else { return }
                    failed = false; sensitive = false; input.skill = false; reload(); changed()
                }
            } catch PhoneTwinContentError.sensitive { sensitive = true }
            catch { if canAccess() { failed = true } }
        }
    }

    private func reload() {
        guard canAccess() else { return }
        preview = nil
        do {
            let rows = try store.deviceSources(scope,limit:max(count,DeviceSourceBundle.maxCount)+1)
            let visible = rows.prefix(input.expanded ? count : 0)
            let names = visible.map { (try? store.deviceSourceTitle($0)) ?? $0.name }
            let groups = Dictionary(grouping:names,by: { $0 })
            titles = Dictionary(uniqueKeysWithValues:zip(visible,names).map { item,name in
                (item.id, groups[name]?.count == 1 || name == item.name ? name : name + " · " + item.name)
            })
            items = rows
            bundleCount = rows.count <= DeviceSourceBundle.maxCount && rows.reduce(0, { $0+$1.bytes }) <= DeviceSourceBundle.maxExportText ? rows.count : 0
            used = try store.deviceUsage()
        } catch { titles = [:]; items = []; bundleCount = 0; failed = true }
    }

    private func save(_ source: DeviceSource) {
        guard canAccess() else { return }
        failed = false; sensitive = false
        do {
            try store.saveDeviceSource(source,scope:scope)
            editing = false; input.draft = ""; input.skill = false; reload(); changed()
            input.revealSource = items.first?.id
        } catch PhoneTwinContentError.sensitive { sensitive = true }
        catch { failed = true }
    }

    nonisolated private static func read(_ url: URL, scope: String, skill: Bool) throws -> Selection {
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
        if data.first(where: { $0 > 32 }) == 0x7b,
           let dictionary = try? JSONSerialization.jsonObject(with:data) as? [String:Any] {
            if dictionary["version"] as? Int == 1, dictionary["lessons"] is [Any] { throw DeviceMemoryError.invalid }
            let format = dictionary["format"] as? String ?? ""
            if format == DeviceSourceBundle.version {
                return .bundle(try JSONDecoder().decode(DeviceSourceBundle.self,from:data))
            }
            if format.hasPrefix("startupbot-memory-") {
                return .source(try JSONDecoder().decode(DeviceSource.self,from:data))
            }
        }
        guard url.pathExtension.lowercased() != "json" else { throw DeviceMemoryError.invalid }
        let body = try PhoneTwinDocument.read(data,extension:url.pathExtension.lowercased(),forMemory:true)
        return .source(DeviceSource(scope:scope,name:url.lastPathComponent,
            kind:skill || url.lastPathComponent.lowercased()=="skill.md" ? "skill" : "document",text:body))
    }
}
