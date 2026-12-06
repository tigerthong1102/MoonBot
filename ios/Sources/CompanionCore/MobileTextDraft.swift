import Foundation

public enum MobileTextDraft {
    public static let maximumBytes = 8192

    public enum Problem: Error {
        case invalidFile, tooLarge
    }

    // Only cancel crosses threads. Foundation explicitly permits calling it from any thread.
    private struct ReadCancellation: @unchecked Sendable {
        let coordinator: NSFileCoordinator
        func cancel() { coordinator.cancel() }
    }

    public static func read(_ url: URL) async throws -> String {
        guard url.isFileURL, ["txt", "md", "csv"].contains(url.pathExtension.lowercased()) else {
            throw Problem.invalidFile
        }
        try Task.checkCancellation()
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let coordinator = NSFileCoordinator()
        let cancellation = ReadCancellation(coordinator: coordinator)
        return try await withTaskCancellationHandler {
            try Task.checkCancellation()
            var error: NSError?
            var result: Result<String, Error>?
            coordinator.coordinate(readingItemAt: url, options: [], error: &error) { readableURL in
                result = Result { try readContents(at: readableURL) }
            }
            try Task.checkCancellation()
            if let error { throw error }
            guard let result else { throw Problem.invalidFile }
            return try result.get()
        } onCancel: {
            cancellation.cancel()
        }
    }

    private static func readContents(at url: URL) throws -> String {
        try Task.checkCancellation()
        let values = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
        guard values.isRegularFile == true, values.isSymbolicLink != true else { throw Problem.invalidFile }
        guard (values.fileSize ?? 0) <= maximumBytes else { throw Problem.tooLarge }
        let file = try FileHandle(forReadingFrom: url)
        defer { try? file.close() }
        var data = Data()
        while data.count <= maximumBytes {
            try Task.checkCancellation()
            guard let chunk = try file.read(upToCount: maximumBytes + 1 - data.count),
                  !chunk.isEmpty else { break }
            data.append(chunk)
        }
        guard data.count <= maximumBytes else { throw Problem.tooLarge }
        if data.starts(with: [0xef, 0xbb, 0xbf]) { data.removeFirst(3) }
        guard let text = String(data: data, encoding: .utf8),
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              text.unicodeScalars.allSatisfy({ scalar in
                  let value = scalar.value
                  return [9, 10, 13].contains(value) || (value >= 32 && !(127...159).contains(value))
              }) else { throw Problem.invalidFile }
        return text
    }

    public static func appending(_ text: String, to draft: String) throws -> String {
        let separator = draft.isEmpty || draft.utf8.last == 10 ? "" : "\n"
        guard draft.utf8.count + separator.utf8.count + text.utf8.count <= maximumBytes else {
            throw Problem.tooLarge
        }
        return draft + separator + text
    }
}
