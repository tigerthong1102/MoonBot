// Modified for StartupBot; original copyright and license retained.
// SSE frames contain an id and data separated by a blank line; colon-prefixed lines are keepalives.
import Foundation
import OSLog

private let log = Logger(subsystem: "ai.startupbot.companion", category: "stream")

public struct SSEEvent: Equatable, Sendable {
    public var id: String?
    public var data: String

    public init(id: String? = nil, data: String) {
        self.id = id
        self.data = data
    }
}

public struct SSEParser: Sendable {
    private var fields: [(name: String, value: String)] = []

    public init() {}

    public mutating func line(_ raw: String) -> SSEEvent? {
        let line = raw.hasSuffix("\r") ? String(raw.dropLast()) : raw

        guard !line.isEmpty else {
            let event = Self.event(from: fields)
            fields.removeAll()
            return event
        }
        guard !line.hasPrefix(":") else { return nil }
        guard let colon = line.firstIndex(of: ":") else {
            return nil
        }
        var value = String(line[line.index(after: colon)...])
        if value.hasPrefix(" ") { value.removeFirst() }
        fields.append((name: String(line[line.startIndex..<colon]), value: value))
        return nil
    }

    public mutating func reset() {
        fields.removeAll()
    }

    static func event(from fields: [(name: String, value: String)]) -> SSEEvent? {
        var id: String?
        var dataLines: [String] = []
        for field in fields {
            switch field.name {
            case "data": dataLines.append(field.value)
            case "id": id = field.value
            default: break
            }
        }
        guard !dataLines.isEmpty else { return nil }
        return SSEEvent(id: id, data: dataLines.joined(separator: "\n"))
    }
}

struct SSEReadBudget {
    let maximumBytes: Int
    private var eventBytes = 0

    init(maximumBytes: Int = 8 * 1024 * 1024) { self.maximumBytes = maximumBytes }

    mutating func accept(_ line: String) throws {
        let count = line.utf8.count
        guard count <= maximumBytes else { throw APIError.transport("The event stream exceeds this phone's safety limit.") }
        if line.isEmpty { eventBytes = 0 }
        else if !line.hasPrefix(":") {
            guard count < maximumBytes - eventBytes else { throw APIError.transport("The event stream exceeds this phone's safety limit.") }
            eventBytes += count + 1
        }
    }
}

public func eventStream(
    request: URLRequest,
    session: URLSession = .shared,
    beforeConnect: @escaping @Sendable () async throws -> Void = {}
) -> AsyncThrowingStream<StreamFrame, Error> {
    AsyncThrowingStream(bufferingPolicy: .bufferingOldest(64)) { continuation in
        let task = Task {
            do {
                var next = request
                let supportsBatches = request.url?.scheme == "https" && request.url?.path == "/api/events"
                if supportsBatches { next.setValue("1", forHTTPHeaderField: "X-StartupBot-Event-Batches") }
                var followingBatch = false
                while !Task.isCancelled {
                    try await beforeConnect()
                    let (bytes, response) = try await session.bytes(for: next, delegate: CompanionRedirectPolicy.shared)
                    defer { bytes.task.cancel() }
                    if let http = response as? HTTPURLResponse, http.statusCode != 200 {
                        throw APIError.status(code: http.statusCode, message: nil)
                    }
                    if response.mimeType == EventBatch.mediaType {
                        guard supportsBatches else { throw EventBatch.invalid }
                        var body = Data()
                        for try await byte in bytes {
                            guard body.count < EventBatch.maxBytes else { throw EventBatch.invalid }
                            body.append(byte)
                        }
                        let batch = try EventBatch(body, request: next)
                        // Let the session apply its normal reconnect policy if a batch host loses history.
                        if followingBatch && !batch.resumed { throw EventBatch.invalid }
                        for frame in batch.frames.dropFirst(followingBatch ? 1 : 0) {
                            guard case .enqueued = continuation.yield(frame) else { throw EventBatch.invalid }
                        }
                        next = batch.next
                        followingBatch = true
                        try await Task.sleep(nanoseconds: batch.frames.count == 1 ? 500_000_000 : 100_000_000)
                        continue
                    }
                    try await readStream(bytes, into: continuation)
                    break
                }
                continuation.finish()
            } catch {
                continuation.finish(throwing: error)
            }
        }
        continuation.onTermination = { _ in task.cancel() }
    }
}

private func readStream(_ bytes: URLSession.AsyncBytes,
                        into continuation: AsyncThrowingStream<StreamFrame, Error>.Continuation) async throws {
    var parser = SSEParser()
    var budget = SSEReadBudget()
    let decoder = JSONDecoder()
    var line = [UInt8]()

    // SSE requires the empty line between frames; AsyncLineSequence skips empty lines.
    for try await byte in bytes {
        guard byte == 0x0A else {
            guard line.count < budget.maximumBytes else { throw APIError.transport("The event stream exceeds this phone's safety limit.") }
            line.append(byte)
            continue
        }
        if line.last == 0x0D { line.removeLast() }
        let text = String(decoding: line, as: UTF8.self)
        line.removeAll(keepingCapacity: true)

        try budget.accept(text)
        guard let event = parser.line(text) else { continue }
        guard let data = event.data.data(using: .utf8) else { continue }
        guard let frame = try? decoder.decode(StreamFrame.self, from: data) else {
            var kind = "unknown"
            if let object = try? JSONSerialization.jsonObject(with: data),
               let fields = object as? [String: Any],
               let named = fields["kind"] as? String {
                kind = named
            }
            log.error("dropped an undecodable frame (kind: \(kind, privacy: .public))")
            continue
        }
        switch continuation.yield(frame) {
        case .enqueued: break
        case .dropped: throw APIError.transport("The event stream consumer fell behind. Reconnecting from the last received event.")
        case .terminated: return
        @unknown default: return
        }
    }
}

struct EventBatch {
    static var invalid: APIError { .transport("Invalid event response.") }
    static let mediaType = "application/vnd.startupbot.events+json"
    static let maxBytes = 8 * 1024 * 1024
    let frames: [StreamFrame]
    let resumed: Bool
    let next: URLRequest

    init(_ data: Data, request: URLRequest) throws {
        guard data.count <= Self.maxBytes, let url = request.url, url.scheme == "https", url.path == "/api/events",
              var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { throw EventBatch.invalid }
        let frames = try JSONDecoder().decode([StreamFrame].self, from: data)
        guard frames.count <= 48, case let .hello(cursor, resumed)? = frames.first?.frame,
              let split = cursor.lastIndex(of: ":"), split != cursor.startIndex, cursor.utf8.count <= 160,
              let checkpoint = Int(cursor[cursor.index(after: split)...]), checkpoint >= 0 else { throw EventBatch.invalid }
        let stream = cursor[..<split]
        guard !stream.contains(":") else { throw EventBatch.invalid }
        var items = components.queryItems ?? []
        var sequence = checkpoint
        if resumed {
            guard let previous = items.first(where: { $0.name == "since" })?.value,
                  previous.hasPrefix(stream + ":"), let offset = Int(previous.dropFirst(stream.count + 1)),
                  offset >= 0, offset <= checkpoint else { throw EventBatch.invalid }
            // The greeting describes the server high water mark, not the last replayed event in this batch.
            sequence = offset
        }
        for item in frames.dropFirst() {
            if case .hello = item.frame { throw EventBatch.invalid }
            guard let seq = item.seq, seq > sequence else { throw EventBatch.invalid }
            sequence = seq
        }
        items.removeAll { $0.name == "since" }
        items.append(URLQueryItem(name: "since", value: "\(stream):\(sequence)"))
        components.queryItems = items
        guard let nextURL = components.url else { throw EventBatch.invalid }
        var next = request
        next.url = nextURL
        self.next = next
        self.frames = frames
        self.resumed = resumed
    }
}
