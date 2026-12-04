import Foundation
import XCTest
@testable import CompanionCore

private final class BotModelRequestStub: URLProtocol {
    static var responseBody = Data()
    static var status = 200
    static var count = 0
    static var capturedRequest: URLRequest?
    static var capturedBody: Data?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.count += 1
        Self.capturedRequest = request
        Self.capturedBody = Self.readBody(from: request)
        let response = HTTPURLResponse(
            url: request.url!, statusCode: Self.status, httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "application/json"]
        )!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Self.responseBody)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    private static func readBody(from request: URLRequest) -> Data? {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return nil }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 1_024)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            guard count >= 0 else { return nil }
            if count == 0 { break }
            data.append(buffer, count: count)
        }
        return data
    }
}

final class BotModelClientTests: XCTestCase {
    private var session: URLSession!
    private var client: CompanionClient!

    override func setUp() {
        super.setUp()
        BotModelRequestStub.status = 200
        BotModelRequestStub.capturedRequest = nil
        BotModelRequestStub.capturedBody = nil
        BotModelRequestStub.responseBody = Self.botResponse(effort: "high")
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [BotModelRequestStub.self]
        session = URLSession(configuration: configuration)
        client = CompanionClient(
            connection: Connection(name: "Mac", host: "127.0.0.1", port: 8810),
            token: "paired-token",
            session: session
        )
    }

    override func tearDown() {
        session.invalidateAndCancel()
        session = nil
        client = nil
        super.tearDown()
    }

    func testVariantsBelongToOneInstanceAndModel() throws {
        let json = #"{"instanceId":"a","driverKind":"customAcp","snapshot":{"state":"available"},"models":{"default":"m","options":[{"id":"m","label":"M","variants":[{"id":"max","label":"Max"}]}]},"capabilities":{"modelVariants":true,"strictModelVariants":true}}"#
        func decode(_ value: String) throws -> Instance {
            try JSONDecoder().decode(Instance.self, from: Data(value.utf8))
        }
        let instance = try decode(json)
        XCTAssertEqual(instance.offeredVariants(for: "m").map(\.id), ["max"])
        XCTAssertTrue(instance.offeredVariants(for: "other").isEmpty)
        XCTAssertTrue(try decode(json.replacingOccurrences(of: "modelVariants", with: "old")).offeredVariants(for: "m").isEmpty)
        XCTAssertTrue(try decode(json.replacingOccurrences(of: "strictModelVariants", with: "old")).offeredVariants(for: "m").isEmpty)
        XCTAssertTrue(try decode(json.replacingOccurrences(of: #""snapshot":"#, with: #""modelsUnconfirmed":true,"snapshot":"#)).offeredVariants(for: "m").isEmpty)
        for field in [#""orgBlocked":true"#, #""needsCliUpdate":"2.0""#] {
            let blocked = json.replacingOccurrences(of: #""variants":"#, with: field + #","variants":"#)
            XCTAssertTrue(try decode(blocked).offeredVariants(for: "m").isEmpty)
        }
        for field in [#""authenticated":false"#, #""notEngineCli":true"#] {
            let blocked = json.replacingOccurrences(of: #""state":"#, with: field + #","state":"#)
            XCTAssertTrue(try decode(blocked).offeredVariants(for: "m").isEmpty)
        }
        let saved = ModelSelection(instanceId: "a", model: "m", variant: "no-longer-listed")
        XCTAssertEqual(try JSONDecoder().decode(ModelSelection.self, from: JSONEncoder().encode(saved)), saved)
        XCTAssertNil(saved.switching(to: "a", model: "other", saved: saved).variant)
        let other = saved.switching(to: "b", model: "m", saved: saved)
        XCTAssertNil(other.variant)
        XCTAssertEqual(other.switching(to: "a", model: "m", saved: saved), saved)
    }

    func testClearingOrMovingFromVariantRequiresTheExactThreadEvenWithoutVariant() async throws {
        let selection = ModelSelection(instanceId: "codex", model: "gpt-5")
        let reply = #"""
        {"bot":{"id":"bot-1","threadId":"other","name":"Scout","title":"Researcher",
        "description":"Fixture","notifications":true,"color":"blue","unread":false,"createdAt":1,
        "modelSelection":{"instanceId":"codex","model":"gpt-5"},
        "tasks":[{"threadId":"target","title":"A","createdAt":1,"modelSelection":{"instanceId":"codex","model":"gpt-5"}}]}}
        """#
        for invalid in [reply.replacingOccurrences(of: "target", with: "other"),
                        reply.replacingOccurrences(of: #""model":"gpt-5""#, with: #""model":"gpt-5","variant":"max""#),
                        reply.replacingOccurrences(of: "codex", with: "other-instance"),
                        reply.replacingOccurrences(of: "bot-1", with: "bot-2")] {
            BotModelRequestStub.responseBody = Data(invalid.utf8)
            do {
                _ = try await client.updateModel(botId: "bot-1", selection: selection, threadId: "target", confirmThread: true)
                XCTFail("An unrelated or stale selection cannot confirm the change")
            } catch is DecodingError {}
        }
        BotModelRequestStub.responseBody = Data(reply.utf8)
        _ = try await client.updateModel(botId: "bot-1", selection: selection, threadId: "target", confirmThread: true)
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(BotModelRequestStub.capturedBody)) as? [String: Any])
        XCTAssertEqual(body["requireAvailableModel"] as? Bool, true)
        XCTAssertEqual(body["modelSelection"] as? [String: String], ["instanceId":"codex","model":"gpt-5"])
    }

    func testOrdinaryModelReplyPreservesMatchingStreamAndRejectsConflicts() throws {
        let json = #"""
        {"id":"bot","threadId":"other","name":"Scout","title":"Fixture","description":"Fixture",
         "messages":[],"notifications":true,"color":"blue","unread":false,"createdAt":1,
         "modelSelection":{"instanceId":"a","model":"m"},
         "tasks":[{"threadId":"target","title":"A","createdAt":1,"followsBotModel":false,
                   "modelSelection":{"instanceId":"b","model":"m"}}]}
        """#
        let reply = try JSONDecoder().decode(Bot.self, from: Data(json.utf8))
        var original = reply
        original.tasks?[0].modelSelection = original.modelSelection
        let previous = try XCTUnwrap(original.projected(forThread: "target"))
        let requested = try XCTUnwrap(reply.tasks?[0].modelSelection)
        var state = CompanionState()
        state.hydrate(Fleet(bots: [original], groups: []))
        let snapshot = state.botSnapshotIDs["bot"]
        var direct = state
        XCTAssertEqual(direct.acceptOrdinaryModelReply(reply, previous: previous, snapshotID: snapshot, requested: requested), reply)
        var streamed = reply
        streamed.title = "Newer title"
        state.apply(.bot(streamed))
        XCTAssertFalse(streamed.stillShowsSelection(from: previous))
        XCTAssertEqual(state.acceptOrdinaryModelReply(reply, previous: previous, snapshotID: snapshot, requested: requested), streamed)
        XCTAssertEqual(state.bot("bot"), streamed)
        state.apply(.bot(original))
        XCTAssertNil(state.acceptOrdinaryModelReply(reply, previous: previous, snapshotID: snapshot, requested: requested))
        XCTAssertNil(state.acceptOrdinaryModelReply(original, previous: previous, snapshotID: snapshot, requested: requested))
        XCTAssertEqual(state.bot("bot"), original)
    }

    func testCheckedReplyPreservesNewerStreamState() throws {
        let json = #"""
        {"id":"bot","threadId":"other","name":"Scout","title":"Fixture","description":"Fixture",
         "notifications":true,"color":"blue","unread":false,"createdAt":1,
         "modelSelection":{"instanceId":"a","model":"m"},
         "tasks":[{"threadId":"target","title":"A","createdAt":1,"followsBotModel":false,
                   "strictModelVariant":true,"modelSelection":{"instanceId":"a","model":"m","variant":"max"}}]}
        """#
        let reply = try JSONDecoder().decode(Bot.self, from: Data(json.utf8))
        var previous = reply
        previous.tasks?[0].modelSelection?.variant = "low"
        var state = CompanionState()
        state.hydrate(Fleet(bots: [previous], groups: []))
        let snapshot = try XCTUnwrap(state.botSnapshotIDs["bot"])
        var unchanged = state
        XCTAssertEqual(unchanged.acceptCheckedModelReply(reply, previous: previous, snapshotID: snapshot, threadId: "target"), reply)

        var streamed = reply
        streamed.messages = []
        streamed.title = "Newer title"
        state.apply(.bot(streamed))
        XCTAssertEqual(state.acceptCheckedModelReply(reply, previous: previous, snapshotID: snapshot, threadId: "target"), streamed)
        XCTAssertEqual(state.bot("bot"), streamed)

        var inherited = streamed
        inherited.modelSelection = try XCTUnwrap(streamed.tasks?[0].modelSelection)
        inherited.tasks?[0].modelSelection = nil
        state.apply(.bot(inherited))
        let fallback = try XCTUnwrap(state.bot("bot")?.projected(forThread: "target"))
        XCTAssertEqual(fallback.currentTaskModelSelection, reply.tasks?[0].modelSelection)
        XCTAssertFalse(fallback.stillShowsSelection(from: try XCTUnwrap(reply.projected(forThread: "target"))))
        XCTAssertNil(state.acceptCheckedModelReply(reply, previous: previous, snapshotID: snapshot, threadId: "target"))
        XCTAssertEqual(state.bot("bot"), inherited)
        XCTAssertFalse(inherited.stillShowsSelection(from: fallback))
        inherited.tasks?[0].strictModelVariant = nil
        inherited.tasks?[0].followsBotModel = nil
        let legacy = try XCTUnwrap(inherited.projected(forThread: "target"))
        XCTAssertTrue(inherited.stillShowsSelection(from: legacy))
        XCTAssertEqual(legacy.currentTaskModelSelection, inherited.modelSelection)

        var accentedReply = reply
        accentedReply.tasks?[0].modelSelection?.variant = "é"
        var differentBytes = streamed
        differentBytes.tasks?[0].modelSelection?.variant = "e\u{301}"
        state.apply(.bot(differentBytes))
        XCTAssertNil(state.acceptCheckedModelReply(accentedReply, previous: previous, snapshotID: snapshot, threadId: "target"))
        XCTAssertEqual(state.bot("bot")?.title, "Newer title")

        streamed.tasks?[0].strictModelVariant = nil
        state.apply(.bot(streamed))
        XCTAssertNil(state.acceptCheckedModelReply(reply, previous: previous, snapshotID: snapshot, threadId: "target"))
        XCTAssertEqual(state.bot("bot"), streamed)

        streamed = previous
        streamed.messages = []
        streamed.title = "A separate change while saving"
        state.apply(.bot(streamed))
        XCTAssertNil(state.acceptCheckedModelReply(reply, previous: previous, snapshotID: snapshot, threadId: "target"))
        XCTAssertEqual(state.bot("bot"), streamed)
        state.hydrate(Fleet(bots: [previous], groups: []))
        XCTAssertNil(state.acceptCheckedModelReply(reply, previous: previous, snapshotID: snapshot, threadId: "target"))
        XCTAssertEqual(state.bot("bot"), previous)
    }

    func testVariantRequiresStrictThreadCheckAndMatchingReply() async throws {
        let selection = ModelSelection(instanceId: "a", model: "m", variant: "max")
        let reply = #"""
        {"bot":{"id":"bot-1","threadId":"other","name":"Scout","title":"Researcher",
        "description":"Fixture","notifications":true,"color":"blue","unread":false,"createdAt":1,
        "modelSelection":{"instanceId":"a","model":"m","variant":"max"},
        "tasks":[{"threadId":"other","title":"B","createdAt":1},{"threadId":"target","title":"A","createdAt":1,"followsBotModel":false,"strictModelVariant":true,"modelSelection":{"instanceId":"a","model":"m","variant":"max"}}]}}
        """#
        BotModelRequestStub.responseBody = Data(reply.utf8)
        let bot = try await client.updateModel(botId: "bot-1", selection: selection, threadId: "target")
        XCTAssertEqual(bot.projected(forThread: "target")?.currentTaskModelSelection, selection)
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(BotModelRequestStub.capturedBody)) as? [String: Any])
        XCTAssertEqual(body["requireAvailableModel"] as? String, "variant")
        XCTAssertEqual(body["modelSelection"] as? [String: String], ["instanceId":"a","model":"m","variant":"max"])
        let saved = try XCTUnwrap(bot.projected(forThread: "target"))
        XCTAssertTrue(bot.stillShowsSelection(from: saved))
        var peer = bot
        peer.tasks?[1].modelSelection?.variant = "different"
        XCTAssertFalse(peer.stillShowsSelection(from: saved))
        peer = bot
        peer.tasks?[1].strictModelVariant = nil
        XCTAssertFalse(peer.stillShowsSelection(from: saved))
        peer = bot
        peer.tasks?[1].followsBotModel = true
        XCTAssertFalse(peer.stillShowsSelection(from: saved))
        peer = bot
        peer.tasks?.removeLast()
        XCTAssertFalse(peer.stillShowsSelection(from: saved))
        XCTAssertTrue(try XCTUnwrap(bot.tasks?.last).hasIndependentVariant)
        for invalid in [reply.replacingOccurrences(of: #""strictModelVariant":true"#, with: #""strictModelVariant":false"#),
                        reply.replacingOccurrences(of: #""strictModelVariant":true,"#, with: ""),
                        reply.replacingOccurrences(of: #""followsBotModel":false"#, with: #""followsBotModel":true"#),
                        reply.replacingOccurrences(of: #""followsBotModel":false,"#, with: ""),
                        reply.replacingOccurrences(of: #""threadId":"other","title":"B""#, with: #""threadId":"target","title":"B""#)] {
            BotModelRequestStub.responseBody = Data(invalid.utf8)
            do {
                _ = try await client.updateModel(botId: "bot-1", selection: selection, threadId: "target")
                XCTFail("Only one independent thread can confirm an explicit variant")
            } catch is DecodingError {}
        }
        var accented = selection
        accented.variant = "é"
        BotModelRequestStub.responseBody = Data(reply.replacingOccurrences(of: "max", with: "e\u{301}").utf8)
        do {
            _ = try await client.updateModel(botId: "bot-1", selection: accented, threadId: "target")
            XCTFail("Opaque variant IDs must match byte for byte")
        } catch is DecodingError {}
        BotModelRequestStub.responseBody = Data(reply.replacingOccurrences(of: "target", with: "different").utf8)
        do {
            _ = try await client.updateModel(botId: "bot-1", selection: selection, threadId: "target")
            XCTFail("A matching profile default cannot confirm another thread")
        } catch is DecodingError {}
        for status in [400, 403, 409] {
            BotModelRequestStub.status = status
            BotModelRequestStub.count = 0
            do {
                _ = try await client.updateModel(botId: "bot-1", selection: selection, threadId: "target")
                XCTFail("Do not downgrade a rejected request")
            } catch APIError.status(let code, _) { XCTAssertEqual(code, status) }
            XCTAssertEqual(BotModelRequestStub.count, 1)
        }
        BotModelRequestStub.count = 0
        var mixed = selection
        mixed.effort = "high"
        for (choice, thread) in [(mixed, Optional("target")), (selection, nil)] {
            do {
                _ = try await client.updateModel(botId: "bot-1", selection: choice, threadId: thread)
                XCTFail("Reject unsupported combinations locally")
            } catch APIError.badURL {}
        }
        XCTAssertEqual(BotModelRequestStub.count, 0)
    }

    func testPairedInstancesWithMatchingNamesAndModelsRemainDistinct() async throws {
        let instances = [("codex-work", "codex", "Codex"), ("codex-home", "codex", " codex "),
                         ("custom", "customAcp", "Custom")].map { id, driver, name in
            """
            {"instanceId":"\(id)","driverKind":"\(driver)","displayName":"\(name)",
             "snapshot":{"state":"available"},"models":{"default":"gpt-5","options":[{"id":"gpt-5","label":"GPT-5"}]}}
            """
        }
        BotModelRequestStub.responseBody = Data("{\"instances\":[\(instances.joined(separator: ","))]}".utf8)
        let choices = try await client.instances()
        XCTAssertEqual(BotModelRequestStub.capturedRequest?.url?.path, "/api/instances")
        XCTAssertEqual(choices.map { $0.pickerName(in: choices) }, ["codex-work · Codex", "codex-home · codex", "Custom"])
        XCTAssertEqual(choices[0].pickerName(in: [choices[0]]), "Codex")
        for choice in choices {
            let selection = ModelSelection(instanceId: choice.id, model: choice.models.default)
            BotModelRequestStub.responseBody = Data(String(decoding: Self.botResponse(effort: nil), as: UTF8.self)
                .replacingOccurrences(of: "\"codex\"", with: "\"\(choice.id)\"").utf8)
            let bot = try await client.updateModel(botId: "bot-1", selection: selection, threadId: "thread-1")
            let request = try XCTUnwrap(BotModelRequestStub.capturedRequest)
            XCTAssertEqual(request.httpMethod, "PATCH")
            XCTAssertEqual(request.url?.path, "/api/bots/bot-1/tasks/thread-1")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer paired-token")
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(BotModelRequestStub.capturedBody)) as? [String: Any])
            XCTAssertEqual(body["modelSelection"] as? [String: String], ["instanceId": choice.id, "model": "gpt-5"])
            XCTAssertEqual(body["requireAvailableModel"] as? Bool, true)
            XCTAssertEqual(bot.modelSelection, selection)
        }
        BotModelRequestStub.status = 403
        do {
            _ = try await client.updateModel(botId: "bot-1", selection: .init(instanceId: "custom", model: "gpt-5"), threadId: "thread-1")
            XCTFail("A denied change must not appear successful")
        } catch APIError.status(let code, _) { XCTAssertEqual(code, 403) }
    }

    func testUpdatesModelAndReasoningThroughTheNarrowRoute() async throws {
        let updated = try await client.updateModel(
            botId: "bot-1",
            selection: ModelSelection(instanceId: "codex", model: "gpt-5", effort: "high")
        )

        let request = try XCTUnwrap(BotModelRequestStub.capturedRequest)
        XCTAssertEqual(request.httpMethod, "PATCH")
        XCTAssertEqual(request.url?.path, "/api/bots/bot-1/model")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer paired-token")
        let data = try XCTUnwrap(BotModelRequestStub.capturedBody)
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: String])
        XCTAssertEqual(body, ["instanceId": "codex", "model": "gpt-5", "effort": "high"])
        XCTAssertEqual(updated.modelSelection.effort, "high")
    }

    func testEngineDefaultOmitsEffortRatherThanSendingNull() async throws {
        BotModelRequestStub.responseBody = Self.botResponse(effort: nil)

        let updated = try await client.updateModel(
            botId: "bot-1",
            selection: ModelSelection(instanceId: "codex", model: "gpt-5")
        )

        let data = try XCTUnwrap(BotModelRequestStub.capturedBody)
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: String])
        XCTAssertEqual(body, ["instanceId": "codex", "model": "gpt-5"])
        XCTAssertNil(updated.modelSelection.effort)
    }

    func testThreadModelWriteStaysPinnedWhenTheServerSelectsAnotherThread() async throws {
        BotModelRequestStub.responseBody = Data(#"""
        {"bot":{
          "id":"bot-1","threadId":"thread-b","name":"Scout","title":"Researcher",
          "description":"Finds evidence.","notifications":true,"color":"blue","unread":true,
          "modelSelection":{"instanceId":"codex","model":"profile-default"},"createdAt":1,
          "projects":[{"id":"project-1","name":"Website"}],
          "tasks":[
            {"threadId":"thread-a","title":"A","createdAt":1,"projectId":"project-1",
             "modelSelection":{"instanceId":"codex","model":"gpt-5","effort":"high"},"busy":false},
            {"threadId":"thread-b","title":"B","createdAt":2,"busy":true}
          ]
        }}
        """#.utf8)
        let updated = try await client.updateModel(
            botId: "bot-1",
            selection: ModelSelection(instanceId: "codex", model: "gpt-5", effort: "high"),
            threadId: "thread-a"
        )
        XCTAssertEqual(BotModelRequestStub.capturedRequest?.url?.path, "/api/bots/bot-1/tasks/thread-a")
        let data = try XCTUnwrap(BotModelRequestStub.capturedBody)
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(body["requireAvailableModel"] as? Bool, true)
        XCTAssertEqual(body["modelSelection"] as? [String: String], ["instanceId": "codex", "model": "gpt-5", "effort": "high"])
        XCTAssertEqual(updated.threadId, "thread-b", "the response is still the canonical profile")
        XCTAssertEqual(updated.modelSelection.model, "profile-default")
        XCTAssertEqual(updated.projected(forThread: "thread-a")?.currentTaskModelSelection.effort, "high")
        XCTAssertEqual(updated.projected(forThread: "thread-a")?.busy, false)
        XCTAssertEqual(updated.tasks?.first?.projectId, "project-1")
    }

    func testThreadModelWriteRejectsUnsafeThreadBeforeNetworking() async throws {
        do {
            _ = try await client.updateModel(botId: "bot-1", selection: ModelSelection(instanceId: "codex", model: "gpt-5"), threadId: "../other")
            XCTFail("expected unsafe route rejection")
        } catch APIError.badURL {
            XCTAssertNil(BotModelRequestStub.capturedRequest)
        }
    }

    func testRejectsUnsafeBotIDsBeforeNetworking() async throws {
        do {
            _ = try await client.updateModel(
                botId: "../another-bot",
                selection: ModelSelection(instanceId: "codex", model: "gpt-5")
            )
            XCTFail("expected unsafe route rejection")
        } catch APIError.badURL {
            XCTAssertNil(BotModelRequestStub.capturedRequest)
        } catch {
            XCTFail("unexpected error: \(error)")
        }
    }

    func testDecodesOptionalEffortAndInstanceEffortLevels() throws {
        let data = Data(#"""
        {"instances":[{
          "instanceId":"codex","driverKind":"codexAgent","displayName":"Codex",
          "snapshot":{"state":"available"},
          "models":{"default":"gpt-5","options":[{"id":"gpt-5","label":"GPT-5"}]},
          "capabilities":{"effortLevels":["low","medium","high"]}
        }]}
        """#.utf8)

        let instance = try XCTUnwrap(JSONDecoder().decode(InstanceList.self, from: data).instances.first)
        XCTAssertEqual(instance.capabilities?.effortLevels, ["low", "medium", "high"])

        let old = try JSONDecoder().decode(
            ModelSelection.self,
            from: Data(#"{"instanceId":"claude","model":"sonnet"}"#.utf8)
        )
        XCTAssertNil(old.effort)
    }

    private static func botResponse(effort: String?) -> Data {
        let effortField = effort.map { ",\"effort\":\"\($0)\"" } ?? ""
        return Data("""
        {"bot":{
          "id":"bot-1","threadId":"thread-1","name":"Scout","title":"Researcher",
          "description":"Finds evidence.","notifications":true,"color":"blue","unread":false,
          "modelSelection":{"instanceId":"codex","model":"gpt-5"\(effortField)},"createdAt":1
        }}
        """.utf8)
    }
}
