import Foundation
import CryptoKit
import CompanionCore

struct LocalChatDrafts: Hashable {
    static let maxBytes = 32_768

    static func accepts(_ text: String, limit: Int? = maxBytes) -> Bool {
        guard let limit else { return true }
        return text.utf8.count <= limit
    }

    private struct Entry: Codable {
        let scope: CompanionClient.DraftScope
        let text: String
        let saved: Date
        var submission: UUID?
    }

    private let directory: URL
    private let preference: String
    private static let recoveryPrefix = ".recover-"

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
                    if file.lastPathComponent.hasPrefix(recoveryPrefix) {
                        try? fm.removeItem(at: file)
                        continue
                    }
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

    private func entry(_ thread: String, scope: CompanionClient.DraftScope) throws -> Entry? {
        let data: Data
        do { data = try Data(contentsOf: file(thread, scope)) }
        catch CocoaError.fileReadNoSuchFile { return nil }
        return try JSONDecoder().decode(Entry.self, from: data)
    }

    func excludeForSend(_ text: String, thread: String, scope: CompanionClient.DraftScope,
                        now: Date = Date()) throws -> UUID? {
        guard enabled else { throw CancellationError() }
        guard let previous = try entry(thread, scope: scope), previous.scope == scope else { return nil }
        if previous.submission != nil {
            try clear(thread, scope: scope)
            return nil
        }
        guard previous.text.utf8.elementsEqual(text.utf8) else { return nil }
        guard (0..<86400).contains(now.timeIntervalSince(previous.saved)) else {
            try clear(thread, scope: scope)
            return nil
        }
        let submission = UUID()
        let marker = Entry(scope: scope, text: "", saved: previous.saved, submission: submission)
        try JSONEncoder().encode(marker).write(to: file(thread, scope), options: [.atomic, .completeFileProtection])
        return submission
    }

    func restoreUnadmitted(_ text: String, thread: String, scope: CompanionClient.DraftScope,
                           submission: UUID, now: Date = Date()) throws {
        guard enabled, let marker = try entry(thread, scope: scope), marker.scope == scope,
              marker.submission == submission, marker.text.isEmpty,
              (0..<86400).contains(now.timeIntervalSince(marker.saved)) else { return }
        guard !text.isEmpty, text.utf8.count <= Self.maxBytes else { return }
        let fm = FileManager.default
        let staged = directory.appending(path: Self.recoveryPrefix + UUID().uuidString)
        defer { try? fm.removeItem(at: staged) }
        let recovered = Entry(scope: scope, text: text, saved: marker.saved)
        try JSONEncoder().encode(recovered).write(to: staged, options: [.withoutOverwriting, .completeFileProtection])
        try fm.setAttributes([.modificationDate: marker.saved], ofItemAtPath: staged.path)
        _ = try fm.replaceItemAt(file(thread, scope), withItemAt: staged, options: .usingNewMetadataOnly)
    }

    func save(_ text: String, thread: String, scope: CompanionClient.DraftScope, now: Date = Date()) throws {
        guard enabled else { throw CancellationError() }
        guard !text.isEmpty else { return try clear(thread, scope: scope) }
        guard Self.accepts(text) else { throw CocoaError(.fileWriteOutOfSpace) }
        let data = try JSONEncoder().encode(Entry(scope: scope, text: text, saved: now))
        do { try data.write(to: file(thread, scope), options: [.atomic, .completeFileProtection]) }
        catch {
            try clear(thread, scope: scope)
            throw error
        }
    }

    func restore(_ thread: String, scope: CompanionClient.DraftScope, now: Date = Date()) throws -> String? {
        guard enabled, let entry = try entry(thread, scope: scope) else { return nil }
        guard entry.scope == scope, entry.saved <= now, now.timeIntervalSince(entry.saved) < 86400 else {
            try clear(thread, scope: scope)
            return nil
        }
        return entry.submission == nil ? entry.text : nil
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
        guard let verified, composer.isEmpty, let entry = entries[key] else { return false }
        return entry.original == verified && LocalChatDrafts.accepts(entry.text)
    }

    mutating func take(key: Key, verified: CompanionClient.DraftScope?, composer: String) -> String? {
        guard canUse(key: key, verified: verified, composer: composer) else { return nil }
        return entries.removeValue(forKey: key)?.text
    }
}

struct PairedSendIDs<Message: Hashable> {
    private let pairing = UUID()
    private var ledger = MobileSendIDs<Message>()

    mutating func reserve(_ message: Message, attempt: UUID) -> String? {
        ledger.reserve(message, scope: nil, revision: pairing, attempt: attempt)?.id
    }

    mutating func confirmUnadmitted(_ message: Message, attempt: UUID) {
        _ = ledger.confirmUnadmitted(message, scope: nil, revision: pairing, attempt: attempt)
    }

    mutating func acknowledge(_ id: String, message: Message) {
        ledger.acknowledge(id, message: message, scope: nil, revision: pairing)
    }
}

struct MobileSendIDs<Message: Hashable> {
    private struct Key: Hashable {
        let revision: UUID
        let scope: CompanionClient.DraftScope?
        let message: Message
    }

    struct Reservation: Equatable {
        let id: String
        let approvedModel: String?
    }

    private struct Pending {
        let reservation: Reservation
        var state: State
        enum State: Equatable {
            case unadmitted
            case attempting(UUID)
            case uncertain
        }
    }

    private var pending: [Key: Pending] = [:]

    var needsModeConfirmation: Bool {
        pending.values.contains { $0.state != .unadmitted }
    }

    enum Admission { case oversized, full, ready }

    func admission(text: String, message: Message, scope: CompanionClient.DraftScope?, revision: UUID) -> Admission {
        guard text.utf8.count <= 8192 else { return .oversized }
        return canReserve(message, scope: scope, revision: revision) ? .ready : .full
    }

    func canReserve(_ message: Message, scope: CompanionClient.DraftScope?, revision: UUID) -> Bool {
        pending.count < 20 || pending[Key(revision: revision, scope: scope, message: message)] != nil
            || pending.values.contains { $0.state == .unadmitted }
    }

    func isRetry(_ message: Message, scope: CompanionClient.DraftScope?, revision: UUID) -> Bool {
        guard let entry = pending[Key(revision: revision, scope: scope, message: message)] else { return false }
        return entry.state != .unadmitted
    }

    func permitsModel(_ model: String?, message: Message, scope: CompanionClient.DraftScope?, revision: UUID) -> Bool {
        guard let previous = pending[Key(revision: revision, scope: scope, message: message)],
              previous.state != .unadmitted else { return true }
        return previous.reservation.approvedModel == model
    }

    mutating func reserve(_ message: Message, scope: CompanionClient.DraftScope?, revision: UUID,
                          attempt: UUID = UUID(), approvedModel: String? = nil) -> Reservation? {
        let key = Key(revision: revision, scope: scope, message: message)
        if pending[key] == nil, pending.count >= 20 {
            guard let available = pending.first(where: { $0.value.state == .unadmitted }) else { return nil }
            pending.removeValue(forKey: available.key)
        }
        if var existing = pending[key], existing.state != .unadmitted {
            guard existing.reservation.approvedModel == approvedModel else { return nil }
            existing.state = .uncertain
            pending[key] = existing
            return existing.reservation
        }
        let reservation = Reservation(id: pending[key]?.reservation.id ?? UUID().uuidString, approvedModel: approvedModel)
        pending[key] = Pending(reservation: reservation, state: .attempting(attempt))
        return reservation
    }

    mutating func confirmUnadmitted(_ message: Message, scope: CompanionClient.DraftScope?, revision: UUID,
                                    attempt: UUID) -> Bool {
        let key = Key(revision: revision, scope: scope, message: message)
        guard pending[key]?.state == .attempting(attempt) else { return false }
        pending[key]?.state = .unadmitted
        return true
    }

    mutating func acknowledge(_ id: String, message: Message, scope: CompanionClient.DraftScope?, revision: UUID) {
        let key = Key(revision: revision, scope: scope, message: message)
        if pending[key]?.reservation.id == id { pending[key] = nil }
    }
}
