import Foundation
import CryptoKit
import CompanionCore

struct LocalChatDrafts: Hashable {
    private struct Entry: Codable {
        let scope: CompanionClient.DraftScope
        let text: String
        let saved: Date
    }

    private let directory: URL
    private let preference: String

    private static func digest(_ value: String) -> String {
        SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    init(connection: String, origin: String, session: String,
         root: URL = URL.applicationSupportDirectory) {
        let owner = Self.digest(connection)
        let identity = Self.digest("local-chat-drafts-v1\0" + origin + "\0" + session)
        directory = root.appending(path: "LocalChatDrafts/\(owner)/\(identity)", directoryHint: .isDirectory)
        preference = "localChatDrafts." + owner
    }

    var enabled: Bool { UserDefaults.standard.string(forKey: preference) == directory.lastPathComponent }

    static func forget(_ connection: String, root: URL = URL.applicationSupportDirectory) {
        let owner = digest(connection)
        UserDefaults.standard.removeObject(forKey: "localChatDrafts." + owner)
        try? FileManager.default.removeItem(at: root.appending(path: "LocalChatDrafts/" + owner))
    }

    static func sweep(root: URL = URL.applicationSupportDirectory, now: Date = Date()) {
        let fm = FileManager.default
        let base = root.appending(path: "LocalChatDrafts")
        guard let owners = try? fm.contentsOfDirectory(at: base, includingPropertiesForKeys: nil) else { return }
        for owner in owners {
            let selected = UserDefaults.standard.string(forKey: "localChatDrafts." + owner.lastPathComponent)
            guard let sessions = try? fm.contentsOfDirectory(at: owner, includingPropertiesForKeys: nil) else { continue }
            for folder in sessions {
                guard folder.lastPathComponent == selected else {
                    try? fm.removeItem(at: folder)
                    continue
                }
                guard let files = try? fm.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey]) else { continue }
                for file in files {
                    if let date = try? file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate,
                       now.timeIntervalSince(date) >= 86400 {
                        try? fm.removeItem(at: file)
                    }
                }
            }
        }
    }

    func setEnabled(_ value: Bool) throws {
        UserDefaults.standard.removeObject(forKey: preference)
        let fm = FileManager.default
        let owner = directory.deletingLastPathComponent()
        if fm.fileExists(atPath: owner.path) { try fm.removeItem(at: owner) }
        guard value else { return }
        var folder = directory
        try fm.createDirectory(at: folder, withIntermediateDirectories: true,
                               attributes: [.protectionKey: FileProtectionType.complete])
        var flags = URLResourceValues()
        flags.isExcludedFromBackup = true
        try folder.setResourceValues(flags)
        UserDefaults.standard.set(directory.lastPathComponent, forKey: preference)
    }

    private func file(_ thread: String, _ scope: CompanionClient.DraftScope) -> URL {
        let identity = "\(scope.account)\0\(scope.historyGeneration)\0\(scope.threadInstance)"
        return directory.appending(path: Self.digest(thread) + "." + Self.digest(identity))
    }

    func pendingThreadRemoval(_ thread: String) -> () -> Void {
        let prefix = Self.digest(thread) + "."
        let files = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
        let captured = files.filter { $0.lastPathComponent.hasPrefix(prefix) }
        return { for file in captured { try? FileManager.default.removeItem(at: file) } }
    }

    func removeHistory(account: String, generation: Int) {
        let files = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
        for file in files {
            guard let data = try? Data(contentsOf: file),
                  let entry = try? JSONDecoder().decode(Entry.self, from: data),
                  entry.scope.account == account, entry.scope.historyGeneration == generation else { continue }
            try? FileManager.default.removeItem(at: file)
        }
    }

    func clear(_ thread: String, scope: CompanionClient.DraftScope) throws {
        do { try FileManager.default.removeItem(at: file(thread, scope)) }
        catch CocoaError.fileNoSuchFile {}
    }

    func save(_ text: String, thread: String, scope: CompanionClient.DraftScope, now: Date = Date()) throws {
        guard enabled else { throw CancellationError() }
        guard !text.isEmpty else { return try clear(thread, scope: scope) }
        guard text.utf8.count <= 32768 else {
            try clear(thread, scope: scope)
            throw CocoaError(.fileWriteOutOfSpace)
        }
        let data = try JSONEncoder().encode(Entry(scope: scope, text: text, saved: now))
        do { try data.write(to: file(thread, scope), options: [.atomic, .completeFileProtection]) }
        catch {
            try clear(thread, scope: scope)
            throw error
        }
    }

    func restore(_ thread: String, scope: CompanionClient.DraftScope, now: Date = Date()) throws -> String? {
        guard enabled else { return nil }
        let data: Data
        do { data = try Data(contentsOf: file(thread, scope)) }
        catch CocoaError.fileReadNoSuchFile { return nil }
        let entry = try JSONDecoder().decode(Entry.self, from: data)
        guard entry.scope == scope, entry.saved <= now, now.timeIntervalSince(entry.saved) < 86400 else {
            try clear(thread, scope: scope)
            return nil
        }
        return entry.text
    }
}

struct TemporaryChatText {
    struct Key: Hashable {
        let store: LocalChatDrafts?
        let revision: UUID
        let thread: String
    }

    private struct Entry {
        let original: CompanionClient.DraftScope?
        var text: String
    }

    private var entries: [Key: Entry] = [:]
    private(set) var blocked: Set<Key> = []
    private(set) var copies: [Key: [String]] = [:]

    mutating func reject(_ key: Key, text: String) {
        blocked.insert(key)
        if !text.isEmpty && copies[key]?.last != text { copies[key, default: []].append(text) }
    }

    mutating func retry(_ key: Key) { blocked.remove(key) }
    mutating func dismissCopies(_ key: Key) { copies[key] = nil }


    func text(for key: Key) -> String { entries[key]?.text ?? "" }

    mutating func retainSession(of key: Key) {
        blocked = blocked.filter { $0.store == key.store && $0.revision == key.revision }
        copies = copies.filter { $0.key.store == key.store && $0.key.revision == key.revision }
        entries = entries.filter { $0.key.store == key.store && $0.key.revision == key.revision }
    }

    mutating func revalidate(_ key: Key, scope: CompanionClient.DraftScope) {
        if let entry = entries[key], let original = entry.original, original != scope {
            reject(key, text: entry.text)
            entries[key] = nil
        }
    }

    mutating func edit(_ text: String, key: Key, original: CompanionClient.DraftScope?) {
        guard key.store != nil else { return }
        if text.isEmpty { entries[key] = nil }
        else if entries[key] != nil { entries[key]?.text = text }
        else { entries[key] = Entry(original: original, text: text) }
    }

    func canUse(key: Key, verified: CompanionClient.DraftScope?, composer: String) -> Bool {
        guard let verified, composer.isEmpty else { return false }
        return entries[key]?.original == verified
    }

    mutating func take(key: Key, verified: CompanionClient.DraftScope?, composer: String) -> String? {
        guard canUse(key: key, verified: verified, composer: composer) else { return nil }
        return entries.removeValue(forKey: key)?.text
    }
}

struct MobileSendIDs<Message: Hashable> {
    private struct Key: Hashable {
        let revision: UUID
        let scope: CompanionClient.DraftScope?
        let message: Message
    }

    private var pending: [Key: String] = [:]

    var needsModeConfirmation: Bool {
        !pending.isEmpty
    }

    enum Admission { case oversized, full, ready }

    func admission(text: String, message: Message, scope: CompanionClient.DraftScope?, revision: UUID) -> Admission {
        guard text.utf8.count <= 8192 else { return .oversized }
        return canReserve(message, scope: scope, revision: revision) ? .ready : .full
    }

    func canReserve(_ message: Message, scope: CompanionClient.DraftScope?, revision: UUID) -> Bool {
        pending.count < 20 || pending[Key(revision: revision, scope: scope, message: message)] != nil
    }

    mutating func reserve(_ message: Message, scope: CompanionClient.DraftScope?, revision: UUID) -> String? {
        let key = Key(revision: revision, scope: scope, message: message)
        if let existing = pending[key] { return existing }
        guard pending.count < 20 else { return nil }
        let id = UUID().uuidString
        pending[key] = id
        return id
    }

    mutating func acknowledge(_ id: String, message: Message, scope: CompanionClient.DraftScope?, revision: UUID) {
        let key = Key(revision: revision, scope: scope, message: message)
        if pending[key] == id { pending[key] = nil }
    }
}
