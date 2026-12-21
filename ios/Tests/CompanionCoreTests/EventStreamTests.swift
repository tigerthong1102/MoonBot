// Modified for StartupBot; original copyright and license retained.
// URLSession.AsyncBytes cancels its data task when released.
import XCTest
@testable import CompanionCore


final class StreamingStub: URLProtocol {
    static var chunks: [String] = []
    static var status = 200
    static var stopCount = 0

    private let stopped = Stopped()

    final class Stopped {
        private let lock = NSLock()
        private var value = false
        var isSet: Bool {
            lock.lock(); defer { lock.unlock() }
            return value
        }
        func set() {
            lock.lock(); defer { lock.unlock() }
            value = true
        }
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let response = HTTPURLResponse(
            url: request.url!,
            statusCode: Self.status,
            httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "text/event-stream"]
        )!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)


        let stopped = self.stopped
        DispatchQueue.global().async {
            for chunk in Self.chunks {
                if stopped.isSet { return }
                self.client?.urlProtocol(self, didLoad: Data(chunk.utf8))
                Thread.sleep(forTimeInterval: 0.03)
            }
            if !stopped.isSet { self.client?.urlProtocolDidFinishLoading(self) }
        }
    }

    override func stopLoading() {
        stopped.set()
        Self.stopCount += 1
    }
}

final class EventStreamTests: XCTestCase {
    var session: URLSession!

    override func setUp() {
        super.setUp()
        StreamingStub.chunks = []
        StreamingStub.status = 200
        StreamingStub.stopCount = 0
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StreamingStub.self]
        session = URLSession(configuration: configuration)
    }

    override func tearDown() {
        session?.invalidateAndCancel()
        session = nil
        super.tearDown()
    }

    private var request: URLRequest {
        URLRequest(url: URL(string: "http://127.0.0.1:8800/api/events")!)
    }

    private func collect(limit: Int) async throws -> [StreamFrame] {
        var frames: [StreamFrame] = []
        for try await frame in eventStream(request: request, session: session) {
            frames.append(frame)
            if frames.count >= limit { break }
        }
        return frames
    }

    func testDeliversEveryFrameAsItArrives() async throws {
        StreamingStub.chunks = [
            "data: {\"kind\":\"hello\",\"cursor\":\"abc12345:0\",\"resumed\":false}\n\n",
            ": keepalive\n\n",
            "id: abc12345:1\ndata: {\"kind\":\"bot\",\"seq\":1,\"bot\":{\"id\":\"b1\",\"threadId\":\"t1\",\"name\":\"Scout\",\"title\":\"\",\"description\":\"\",\"notifications\":true,\"color\":\"green\",\"unread\":false,\"modelSelection\":{\"instanceId\":\"i\",\"model\":\"m\"},\"createdAt\":1}}\n\n",
            "id: abc12345:2\ndata: {\"kind\":\"message\",\"seq\":2,\"threadId\":\"t1\",\"message\":{\"id\":\"m1\",\"role\":\"user\",\"kind\":\"text\",\"at\":1,\"text\":\"hi\"}}\n\n",
        ]

        let frames = try await collect(limit: 3)

        guard frames.count == 3 else {
            return XCTFail("expected 3 frames, got \(frames.count) — the stream stopped early")
        }
        guard case .hello = frames[0].frame else { return XCTFail("expected hello first") }
        guard case .bot = frames[1].frame else { return XCTFail("expected bot") }
        guard case .message = frames[2].frame else { return XCTFail("expected message") }
        XCTAssertEqual(frames[2].seq, 2)
    }

    func testSurvivesAFrameSplitAcrossReads() async throws {
        StreamingStub.chunks = [
            "data: {\"kind\":\"hel",
            "lo\",\"cursor\":\"abc12345:0\",\"resumed\":true}",
            "\n\n",
        ]
        let frames = try await collect(limit: 1)
        guard case let .hello(cursor, resumed) = frames.first?.frame else {
            return XCTFail("expected a hello reassembled from three reads")
        }
        XCTAssertEqual(cursor, "abc12345:0")
        XCTAssertTrue(resumed)
    }

    func testReportsAnUnauthorizedStreamRatherThanEndingQuietly() async {
        StreamingStub.status = 401
        StreamingStub.chunks = ["{\"error\":\"pair this device\"}"]
        do {
            _ = try await collect(limit: 1)
            XCTFail("a 401 must surface, not look like an empty stream")
        } catch let error as APIError {
            XCTAssertTrue(error.isUnauthorized)
        } catch {
            XCTFail("expected an APIError, got \(error)")
        }
    }

    func testCancellingTheConsumerTearsDownTheRequest() async throws {
        StreamingStub.chunks = [
            "data: {\"kind\":\"hello\",\"cursor\":\"abc12345:0\",\"resumed\":false}\n\n",
            "data: {\"kind\":\"config\",\"seq\":1}\n\n",
            "data: {\"kind\":\"config\",\"seq\":2}\n\n",
        ]
        let frames = try await collect(limit: 1)
        XCTAssertEqual(frames.count, 1, "the stream should have delivered its first frame")
        try await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertGreaterThan(StreamingStub.stopCount, 0, "leaving the stream should cancel the request")
    }
}

final class EventBatchTests: XCTestCase {
    private let requestURL = "https://phone.example/api/events?screens=off&since=abc:2"
    private let hello = #"{"kind":"hello","cursor":"abc:70","resumed":true}"#
    private let change = #"{"kind":"config","seq":3}"#

    func testPartialReplayAdvancesOnlyToDeliveredSequence() throws {
        var request = URLRequest(url: URL(string: requestURL)!)
        request.setValue("1", forHTTPHeaderField: "X-StartupBot-Event-Batches")
        let batch = try EventBatch(Data("[\(hello),\(change)]".utf8), request: request)
        XCTAssertTrue(batch.resumed)
        XCTAssertEqual(batch.frames.last?.seq, 3)
        XCTAssertEqual(batch.next.url?.absoluteString, requestURL.replacingOccurrences(of: "abc:2", with: "abc:3"))
        XCTAssertEqual(batch.next.value(forHTTPHeaderField: "X-StartupBot-Event-Batches"), "1")
        let idle = try EventBatch(Data("[\(hello)]".utf8), request: batch.next)
        XCTAssertEqual(idle.next.url, batch.next.url)
    }

    func testEventHeartbeatDoesNotAdvanceOrDiscardReplayedChanges() throws {
        let request = URLRequest(url: URL(string: requestURL)!)
        let ping = #"{"kind":"ping"}"#
        let idle = try EventBatch(Data("[\(hello),\(ping)]".utf8), request: request)
        XCTAssertEqual(idle.next.url, request.url)
        let replay = try EventBatch(Data("[\(hello),\(ping),\(change),\(ping)]".utf8), request: request)
        XCTAssertEqual(replay.frames[2].seq, 3)
        XCTAssertEqual(replay.next.url?.absoluteString, requestURL.replacingOccurrences(of: "abc:2", with: "abc:3"))
        let missing = #"{"kind":"config"}"#
        XCTAssertThrowsError(try EventBatch(Data("[\(hello),\(missing)]".utf8), request: request))
    }

    func testRejectsInvalidOrUnboundedBatches() {
        let request = URLRequest(url: URL(string: requestURL)!)
        let many = ([hello] + (3...50).map { #"{"kind":"config","seq":\#($0)}"# }).joined(separator: ",")
        for body in ["", "[]", "[\(hello)", "[\(change)]", "[\(hello),\(hello)]", "[\(hello),\(change),\(change)]",
                     "[\(hello),{}]", "[\(many)]", "[\(hello.replacingOccurrences(of: "abc", with: "def"))]"] {
            XCTAssertThrowsError(try EventBatch(Data(body.utf8), request: request))
        }
        XCTAssertThrowsError(try EventBatch(Data(count: EventBatch.maxBytes + 1), request: request))
        for endpoint in ["http://phone.example/api/events?since=abc:2", "https://phone.example/api/events",
                         "https://phone.example/api/bots?since=abc:2"] {
            XCTAssertThrowsError(try EventBatch(Data("[\(hello)]".utf8), request: URLRequest(url: URL(string: endpoint)!)))
        }
    }
}
