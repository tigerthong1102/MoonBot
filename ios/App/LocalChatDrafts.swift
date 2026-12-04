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

    func setEnabled(_ value: Bool) throws {
        UserDefaults.standard.removeObject(forKey: preference)
        let fm = FileManager.default
        if fm.fileExists(atPath: directory.path) { try fm.removeItem(at: directory) }
        guard value else { return }
        var folder = directory
        try fm.createDirectory(at: folder, withIntermediateDirectories: true,
                               attributes: [.protectionKey: FileProtectionType.complete])
        var flags = URLResourceValues()
        flags.isExcludedFromBackup = true
        try folder.setResourceValues(flags)
        UserDefaults.standard.set(directory.lastPathComponent, forKey: preference)
    }

    private func file(_ thread: String) -> URL { directory.appending(path: Self.digest(thread)) }

    func clear(_ thread: String) throws {
        do { try FileManager.default.removeItem(at: file(thread)) }
        catch CocoaError.fileNoSuchFile {}
    }

    func save(_ text: String, thread: String, scope: CompanionClient.DraftScope, now: Date = Date()) throws {
        guard enabled else { throw CancellationError() }
        guard !text.isEmpty else { return try clear(thread) }
        guard text.utf8.count <= 32768 else {
            try clear(thread)
            throw CocoaError(.fileWriteOutOfSpace)
        }
        let data = try JSONEncoder().encode(Entry(scope: scope, text: text, saved: now))
        do { try data.write(to: file(thread), options: [.atomic, .completeFileProtection]) }
        catch {
            try clear(thread)
            throw error
        }
    }

    func restore(_ thread: String, scope: CompanionClient.DraftScope, now: Date = Date()) throws -> String? {
        guard enabled else { return nil }
        let fm = FileManager.default
        for url in try fm.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.contentModificationDateKey]) {
            if let date = try url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate,
               now.timeIntervalSince(date) >= 86400 {
                try fm.removeItem(at: url)
            }
        }
        let data: Data
        do { data = try Data(contentsOf: file(thread)) }
        catch CocoaError.fileReadNoSuchFile { return nil }
        let entry = try JSONDecoder().decode(Entry.self, from: data)
        guard entry.scope == scope, entry.saved <= now, now.timeIntervalSince(entry.saved) < 86400 else {
            try clear(thread)
            return nil
        }
        return entry.text
    }
}

struct TemporaryChatText {
    private struct Entry {
        let original: CompanionClient.DraftScope?
        var text: String
    }

    private var entries: [String: Entry] = [:]

    func text(for thread: String) -> String { entries[thread]?.text ?? "" }

    mutating func edit(_ text: String, thread: String, original: CompanionClient.DraftScope?) {
        if text.isEmpty { entries[thread] = nil }
        else if entries[thread] != nil { entries[thread]?.text = text }
        else { entries[thread] = Entry(original: original, text: text) }
    }

    func canUse(thread: String, verified: CompanionClient.DraftScope?, composer: String) -> Bool {
        guard let entry = entries[thread], let verified, composer.isEmpty else { return false }
        return entry.original == nil || entry.original == verified
    }

    mutating func take(thread: String, verified: CompanionClient.DraftScope?, composer: String) -> String? {
        guard canUse(thread: thread, verified: verified, composer: composer) else { return nil }
        return entries.removeValue(forKey: thread)?.text
    }
}
