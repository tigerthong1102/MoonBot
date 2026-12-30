import Foundation

enum ChatExportFiles {
    static let root = FileManager.default.temporaryDirectory.appendingPathComponent("ChatExports", isDirectory: true)

    static func write(_ data: Data, name: String, in directory: URL = root) throws -> URL {
        guard !name.isEmpty, ![".", ".."].contains(name), !name.contains("/"), !name.utf8.contains(0) else {
            throw URLError(.badURL)
        }
        let folder = directory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let url = folder.appendingPathComponent(name)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        do {
            try data.write(to: url, options: [.atomic, .completeFileProtection])
            return url
        } catch {
            remove(url, in: directory)
            throw error
        }
    }

    static func remove(_ url: URL, in directory: URL = root) {
        let folder = url.deletingLastPathComponent()
        guard UUID(uuidString: folder.lastPathComponent) != nil,
              folder.deletingLastPathComponent().standardizedFileURL.path == directory.standardizedFileURL.path else { return }
        try? FileManager.default.removeItem(at: folder)
    }

    static func purgeExpired(in directory: URL = root, now: Date = Date()) {
        let keys: Set<URLResourceKey> = [.creationDateKey, .isSymbolicLinkKey, .isDirectoryKey]
        guard let folders = try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: Array(keys)) else { return }
        for folder in folders where UUID(uuidString: folder.lastPathComponent) != nil {
            guard let values = try? folder.resourceValues(forKeys: keys),
                  values.isDirectory == true, values.isSymbolicLink == false, let created = values.creationDate,
                  now.timeIntervalSince(created) > 86_400 else { continue }
            try? FileManager.default.removeItem(at: folder)
        }
    }
}
