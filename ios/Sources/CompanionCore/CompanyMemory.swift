import Foundation

public struct CompanyMemoryFile: Decodable, Equatable, Sendable {
    public static let maximumBytes = 4 * 1024 * 1024
    static let partSize = 12_288
    static let mime = ["jpg": "image/jpeg", "jpeg": "image/jpeg", "png": "image/png", "webp": "image/webp",
                       "pdf": "application/pdf", "txt": "text/plain", "md": "text/markdown", "markdown": "text/markdown"]
    public let name: String
    public let type: String
    public let size: Int

    var valid: Bool {
        guard (1...Self.maximumBytes).contains(size), CompanyRegistration.validField(name, limit: 160),
              name == name.trimmingCharacters(in: .whitespacesAndNewlines),
              !name.contains(where: { "\\/:".contains($0) }),
              let mime = Self.mime[(name as NSString).pathExtension.lowercased()] else { return false }
        return mime == type || (mime.hasPrefix("text/") && ["text/plain", "text/markdown"].contains(type))
    }
}

public struct CompanyMemoryAttachment: Equatable, Sendable {
    public let file: CompanyMemoryFile
    public let bytes: Data

    public init(name: String, bytes: Data) throws {
        let type = CompanyMemoryFile.mime[(name as NSString).pathExtension.lowercased()] ?? ""
        try self.init(file: .init(name: name, type: type, size: bytes.count), bytes: bytes)
    }

    init(file: CompanyMemoryFile, bytes: Data) throws {
        guard file.valid, bytes.count == file.size else { throw CocoaError(.fileReadCorruptFile) }
        let valid: Bool
        switch file.type {
        case "image/jpeg": valid = bytes.starts(with: [0xff, 0xd8, 0xff])
        case "image/png": valid = bytes.starts(with: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
        case "image/webp": valid = bytes.starts(with: "RIFF".utf8) && bytes.dropFirst(8).starts(with: "WEBP".utf8)
        case "application/pdf": valid = bytes.starts(with: "%PDF-".utf8)
        case "text/plain", "text/markdown": valid = !bytes.contains(0) && String(data: bytes, encoding: .utf8) != nil
        default: valid = false
        }
        guard valid else { throw CocoaError(.fileReadCorruptFile) }
        self.file = file
        self.bytes = bytes
    }
}

public struct CompanyMemoryItem: Decodable, Identifiable, Equatable, Sendable {
    public enum Kind: String, Decodable, CaseIterable, Sendable { case note, skill, file, image, license }
    public var id: String { key }
    public let key: String
    public let revision: Int
    public var kind: Kind
    public var title: String
    public var note: String
    public var location: String
    public var approved: Bool
    public var companyIds: [String]
    public var workIds: [String]
    public private(set) var file: CompanyMemoryFile?

    public init(companyID: String) {
        key = ""
        revision = 0
        kind = .note
        title = ""
        note = ""
        location = ""
        approved = false
        companyIds = [companyID]
        workIds = []
    }

    public var hasFacts: Bool {
        !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
            !location.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    public var blocksSharing: Bool {
        approved && location.utf16.count <= 180 && note.utf16.count <= 3000 &&
            PhoneTwinSensitive.blocks(location + "\nA: " + note)
    }

    public func equivalent(to other: Self) -> Bool {
        var comparable = self
        if companyIds.sorted() == other.companyIds.sorted() { comparable.companyIds = other.companyIds }
        if workIds.sorted() == other.workIds.sorted() { comparable.workIds = other.workIds }
        return comparable == other
    }

    static func validKey(_ key: String) -> Bool {
        key.range(of: #"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"#,
                  options: .regularExpression) != nil && key.utf8.count == 36
    }

    public var trimmedText: Self {
        var value = self
        value.title = title.trimmingCharacters(in: .whitespacesAndNewlines)
        value.note = note.trimmingCharacters(in: .whitespacesAndNewlines)
        value.location = location.trimmingCharacters(in: .whitespacesAndNewlines)
        return value
    }

    fileprivate func normalized(companyID: String, replacing attachment: CompanyMemoryFile?) -> Self? {
        func validIDs(_ ids: [String]) -> Bool {
            Set(ids).count == ids.count && ids.allSatisfy { !$0.isEmpty && $0.utf16.count <= 100 }
        }
        var value = trimmedText
        value.file = attachment ?? file
        guard CompanyRegistration.validField(title, limit: 120, natural: true), !value.title.isEmpty,
              CompanyRegistration.validField(location, limit: 180, natural: true), note.utf16.count <= 3000,
              !CompanySetup.textForControlCheck(note).unicodeScalars.contains(where: {
                  ![9, 10, 13].contains($0.value) &&
                      (CharacterSet.controlCharacters.contains($0) || CharacterSet.newlines.contains($0))
              }), validIDs(companyIds), companyIds.contains(companyID), validIDs(workIds),
              value.file?.valid != false, hasFacts || value.file != nil, !approved || hasFacts,
              kind != .file || value.file != nil, kind != .image || value.file?.type.hasPrefix("image/") == true
        else { return nil }
        return value
    }

    fileprivate var body: [String: Any] {
        ["key": key, "revision": revision, "kind": kind.rawValue, "title": title, "note": note,
         "location": location, "approved": approved, "companyIds": companyIds, "workIds": workIds]
    }

    fileprivate func confirms(_ submitted: Self) -> Bool {
        Self.validKey(key) && (submitted.key.isEmpty || submitted.key == key) && revision == submitted.revision + 1 &&
            kind == submitted.kind && title == submitted.title && note == submitted.note && location == submitted.location &&
            approved == submitted.approved && companyIds.sorted() == submitted.companyIds.sorted() &&
            workIds.sorted() == submitted.workIds.sorted() && file == submitted.file
    }

    public func confirmsSavedText(_ draft: Self, companyID: String) -> Bool {
        guard draft.key.isEmpty ? (draft.revision == 0 && draft.file == nil)
                                : (draft.revision > 0 && draft.revision < Int.max),
              let value = draft.normalized(companyID: companyID, replacing: nil) else { return false }
        return confirms(value)
    }
}

public struct CompanyMemoryIndex: Decodable, Equatable, Sendable {
    public struct Company: Decodable, Equatable, Identifiable, Sendable {
        public struct Work: Decodable, Equatable, Identifiable, Sendable {
            public let id, title: String
        }
        public let id, name: String
        public let paused: Bool
        public let work: [Work]
    }
    public let id: String
    public let companies: [Company]
    public let items: [CompanyMemoryItem]

    public var paused: Bool { companies.first(where: { $0.id == id })?.paused != false }

    func valid(for companyID: String) -> Bool {
        id == companyID && companies.contains(where: { $0.id == id }) &&
            Set(companies.map(\.id)).count == companies.count && Set(items.map(\.key)).count == items.count &&
            companies.allSatisfy { company in
                !company.id.isEmpty && company.id.utf16.count <= 100 && !company.name.isEmpty &&
                    Set(company.work.map(\.id)).count == company.work.count && company.work.allSatisfy {
                        !$0.id.isEmpty && $0.id.utf16.count <= 100 && $0.title.utf16.count <= 300
                    }
            } && items.allSatisfy { item in
                item.revision > 0 && CompanyMemoryItem.validKey(item.key) &&
                    item.normalized(companyID: id, replacing: nil) == item
            }
    }

    public func writable(_ item: CompanyMemoryItem) -> Bool {
        let active = Set(companies.filter { !$0.paused }.map(\.id))
        return active.contains(id) && Set(item.companyIds).isSubset(of: active)
    }

    private func matchesAvailableWork(_ item: CompanyMemoryItem) -> Bool {
        if item.workIds.isEmpty { return true }
        let chosen = Set(item.workIds)
        var matched = Set<String>()
        for company in companies where item.companyIds.contains(company.id) {
            let assigned = Set(company.work.map(\.id)).intersection(chosen)
            guard !assigned.isEmpty, assigned.isDisjoint(with: matched) else { return false }
            matched.formUnion(assigned)
        }
        return matched == chosen
    }

    public func validWork(_ item: CompanyMemoryItem, attachment: CompanyMemoryAttachment? = nil) -> Bool {
        if matchesAvailableWork(item) { return true }
        guard attachment == nil, !item.approved, !item.key.isEmpty, writable(item),
              var prior = items.first(where: { $0.key == item.key }), prior.approved else { return false }
        prior.approved = false
        return item.equivalent(to: prior)
    }

    public func prepared(_ item: CompanyMemoryItem, attachment: CompanyMemoryAttachment?) -> CompanyMemoryItem? {
        guard writable(item), validWork(item, attachment: attachment), !item.blocksSharing,
              item.revision < Int.max else { return nil }
        if item.key.isEmpty {
            guard item.revision == 0, item.file == nil else { return nil }
        } else {
            guard let prior = items.first(where: { $0.key == item.key }), prior.revision == item.revision,
                  prior.file == item.file, writable(prior) else { return nil }
        }
        return item.normalized(companyID: id, replacing: attachment?.file)
    }
}

public enum CompanyMemoryRequest: Sendable {
    case list
    case save(CompanyMemoryIndex, CompanyMemoryItem, CompanyMemoryAttachment?)
    case delete(CompanyMemoryIndex, CompanyMemoryItem)
    case file(CompanyMemoryIndex, CompanyMemoryItem)
}

public enum CompanyMemoryResult: Sendable {
    case list(CompanyMemoryIndex)
    case saved(CompanyMemoryItem)
    case deleted
    case file(CompanyMemoryAttachment)
}

private struct CompanyMemoryPage: Decodable {
    let index: CompanyMemoryIndex
    let cursor: (next: String, version: String)?

    private enum CodingKeys: String, CodingKey { case next, version }

    init(from decoder: Decoder) throws {
        index = try CompanyMemoryIndex(from: decoder)
        let keys = try decoder.container(keyedBy: CodingKeys.self)
        if keys.contains(.next) || keys.contains(.version) {
            cursor = try (keys.decode(String.self, forKey: .next), keys.decode(String.self, forKey: .version))
        } else {
            cursor = nil
        }
    }
}

extension CompanionClient {
    private func discardCompanyUpload(_ upload: String, id: String, account: String, generation: Int,
                                      beforeDispatch: @escaping @Sendable () async throws -> Void) async {
        struct Receipt: Decodable { let id, upload: String; let discarded: Bool }
        // A cancelled transfer still needs a live task to release its own staged parts.
        let cleanup = Task {
            let receipt: Receipt = try await self.sendCompanyMemory(
                ["action": "memoryPart", "id": id, "account": account, "upload": upload, "discard": true],
                generation: generation, beforeDispatch: beforeDispatch)
            guard receipt.id == id, receipt.upload == upload, receipt.discarded else {
                throw URLError(.cannotParseResponse)
            }
        }
        _ = try? await cleanup.value
    }

    public func companyMemory(account: String, historyGeneration: Int, company: CompanyRecord, action: CompanyMemoryRequest,
                              beforeSave: @Sendable () async throws -> Void = {},
                              beforeDiscard: (@Sendable () async throws -> Void)? = nil,
                              beforeDispatch: @escaping @Sendable () async throws -> Void = {}) async throws -> CompanyMemoryResult {
        guard !account.isEmpty, !company.id.isEmpty, company.registrationAvailable == true, !company.revoked else {
            throw CocoaError(.coderInvalidValue)
        }
        func send<T: Decodable>(_ verb: String, _ data: [String: Any] = [:]) async throws -> T {
            var body = data
            body["account"] = account
            body["id"] = company.id
            body["action"] = verb
            return try await sendCompanyMemory(body, generation: historyGeneration) {
                try await beforeDispatch()
                if verb == "memorySave" { try await beforeSave() }
                try Task.checkCancellation()
            }
        }
        let invalid = CocoaError(.coderInvalidValue)
        let mismatch = URLError(.cannotParseResponse)
        let partSize = CompanyMemoryFile.partSize
        let batchSize = 7 * partSize
        switch action {
        case .list:
            var page: CompanyMemoryPage = try await send("memoryList")
            let companies = page.index.companies
            let version = page.cursor?.version
            var cursors = Set<String>()
            var keys = Set<String>()
            var items = [CompanyMemoryItem]()
            while true {
                try Task.checkCancellation()
                let index = page.index
                guard index.companies == companies, index.valid(for: company.id),
                      !index.items.isEmpty || (cursors.isEmpty && page.cursor == nil),
                      index.items.allSatisfy({ keys.insert($0.key).inserted }) else { throw mismatch }
                items.append(contentsOf: index.items)
                guard let cursor = page.cursor else {
                    try Task.checkCancellation()
                    return .list(CompanyMemoryIndex(id: company.id, companies: companies, items: items))
                }
                guard cursor.version == version, cursors.count < 127, cursors.insert(cursor.next).inserted,
                      [cursor.next, cursor.version].allSatisfy({
                          $0.utf8.count <= 256 && !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                      }) else { throw mismatch }
                page = try await send("memoryList", ["after": cursor.next, "version": cursor.version])
            }
        case let .save(index, item, attachment):
            guard !company.paused, index.valid(for: company.id), let value = index.prepared(item, attachment: attachment)
            else { throw invalid }
            try Task.checkCancellation()
            let upload = attachment.map { _ in UUID().uuidString.lowercased() }
            do {
                var body: [String: Any] = ["item": value.body]
                if let attachment, let upload {
                    struct Receipt: Decodable { let id, upload: String; let part: Int; let count: Int? }
                    let bytes = attachment.bytes
                    for offset in stride(from: 0, to: bytes.count, by: batchSize) {
                        try Task.checkCancellation()
                        let part = offset / partSize
                        let chunk = bytes.dropFirst(offset).prefix(batchSize)
                        let count = (chunk.count + partSize - 1) / partSize
                        var fields: [String: Any] = ["upload": upload, "part": part, "data": chunk.base64EncodedString()]
                        if count > 1 { fields["count"] = count }
                        let receipt: Receipt = try await send("memoryPart", fields)
                        guard receipt.id == company.id, receipt.upload == upload, receipt.part == part,
                              (receipt.count ?? 1) == count else { throw mismatch }
                    }
                    body["upload"] = upload
                    body["file"] = ["name": attachment.file.name, "type": attachment.file.type, "size": attachment.file.size]
                }
                let saved: CompanyMemoryItem = try await send("memorySave", body)
                guard saved.confirms(value), !value.key.isEmpty || !index.items.contains(where: { $0.key == saved.key })
                else { throw mismatch }
                return .saved(saved)
            } catch {
                if case let APIError.status(code, reason) = error,
                   code == 401 || code == 403 || (code == 409 && (reason == "account_changed" || reason == "history_changed")) {
                    throw error
                }
                if let upload {
                    await discardCompanyUpload(upload, id: company.id, account: account, generation: historyGeneration,
                                               beforeDispatch: beforeDiscard ?? beforeDispatch)
                }
                throw error
            }
        case let .delete(index, item):
            struct Receipt: Decodable { let id, key: String; let deleted: Bool }
            guard !company.paused, index.valid(for: company.id), index.items.contains(item), index.writable(item)
            else { throw invalid }
            let result: Receipt = try await send("memoryDelete", ["key": item.key, "revision": item.revision])
            guard result.id == company.id, result.key == item.key, result.deleted else { throw mismatch }
            return .deleted
        case let .file(index, item):
            struct FilePart: Decodable { let id, key, data: String; let revision, part: Int; let count: Int? }
            guard index.valid(for: company.id), index.items.contains(item), let file = item.file else { throw invalid }
            var bytes = Data()
            bytes.reserveCapacity(file.size)
            while bytes.count < file.size {
                try Task.checkCancellation()
                let part = bytes.count / partSize
                let expected = min(batchSize, file.size - bytes.count)
                let count = (expected + partSize - 1) / partSize
                var fields: [String: Any] = ["key": item.key, "revision": item.revision, "part": part]
                if count > 1 { fields["count"] = count }
                let result: FilePart = try await send("memoryFile", fields)
                guard result.id == company.id, result.key == item.key, result.revision == item.revision,
                      result.part == part, (result.count ?? 1) == count,
                      result.data.utf8.count == (expected + 2) / 3 * 4,
                      let chunk = Data(base64Encoded: result.data), chunk.base64EncodedString() == result.data,
                      chunk.count == expected else { throw mismatch }
                bytes.append(chunk)
            }
            try Task.checkCancellation()
            return .file(try CompanyMemoryAttachment(file: file, bytes: bytes))
        }
    }
}
