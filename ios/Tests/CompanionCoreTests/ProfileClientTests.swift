import Foundation
import XCTest
@testable import CompanionCore

private final class ProfileRequestStub: URLProtocol {
    static var responseBody = Data()
    static var statusCode = 200
    static var transcriptPolicy: String?
    static var capturedRequest: URLRequest?
    static var capturedBody: Data?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.capturedRequest = request
        Self.capturedBody = Self.readBody(from: request)
        var headers = ["Content-Type": "application/json"]
        headers["X-StartupBot-Transcript"] = Self.transcriptPolicy
        let response = HTTPURLResponse(
            url: request.url!, statusCode: Self.statusCode, httpVersion: "HTTP/1.1",
            headerFields: headers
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

final class ProfileClientTests: XCTestCase {
    private var session: URLSession!
    private var client: CompanionClient!

    override func setUp() {
        super.setUp()
        ProfileRequestStub.statusCode = 200
        ProfileRequestStub.capturedRequest = nil
        ProfileRequestStub.capturedBody = nil
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ProfileRequestStub.self]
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

    func testPairedTranscriptRequiresProjectionBeforeSharing() async throws {
        defer { ProfileRequestStub.transcriptPolicy = nil }
        ProfileRequestStub.responseBody = Data("/api/published-pages/owner".utf8)
        for policy: String? in [nil, "unknown"] {
            ProfileRequestStub.transcriptPolicy = policy
            do {
                _ = try await client.export(threadId: "t1", format: "markdown")
                XCTFail("Legacy export escaped to share sheet")
            } catch let error as URLError { XCTAssertEqual(error.code, .cannotParseResponse) }
        }
        ProfileRequestStub.responseBody = Data("Safe transcript".utf8)
        ProfileRequestStub.transcriptPolicy = "published-page-v1"
        let result = try await client.export(threadId: "t1", format: "markdown")
        XCTAssertEqual(result.data, ProfileRequestStub.responseBody)
    }

    func testThreadFolderMoveWritesOnlyProjectIdAndExplicitNull() async throws {
        ProfileRequestStub.responseBody = Data(#"{"task":{"threadId":"t1","projectId":"folder-1"},"bot":{"id":"b1"},"folderMove":{"botId":"b1","threadId":"t1","projectId":"folder-1"}}"#.utf8)
        let moved = try await client.moveTaskFolder(botId: "b1", threadId: "t1", projectId: "folder-1")
        XCTAssertTrue(moved)
        XCTAssertEqual(ProfileRequestStub.capturedRequest?.httpMethod, "PATCH")
        XCTAssertEqual(ProfileRequestStub.capturedRequest?.url?.path, "/api/bots/b1/tasks/t1")
        let first = try XCTUnwrap(ProfileRequestStub.capturedBody)
        XCTAssertEqual(try JSONSerialization.jsonObject(with: first) as? [String: String], ["projectId": "folder-1"])
        ProfileRequestStub.responseBody = Data(#"{"task":{"threadId":"t1"},"bot":{"id":"b1"},"folderMove":{"botId":"b1","threadId":"t1","projectId":null}}"#.utf8)
        let unfiled = try await client.moveTaskFolder(botId: "b1", threadId: "t1", projectId: nil)
        XCTAssertTrue(unfiled)
        let second = try XCTUnwrap(ProfileRequestStub.capturedBody)
        let unfile = try XCTUnwrap(JSONSerialization.jsonObject(with: second) as? [String: Any])
        XCTAssertEqual(Set(unfile.keys), Set(["projectId"]))
        XCTAssertTrue(unfile["projectId"] is NSNull)
        ProfileRequestStub.responseBody = Data(#"{"task":{"threadId":"wrong","projectId":"folder-1"},"bot":{"id":"b1"}}"#.utf8)
        let mismatched = try await client.moveTaskFolder(botId: "b1", threadId: "t1", projectId: "folder-1")
        XCTAssertFalse(mismatched)
        for response in [
            #"{"task":{"threadId":"t1"},"bot":{"id":"b1"}}"#,
            #"{"task":{"threadId":"t1"},"bot":{"id":"wrong"},"folderMove":{"botId":"b1","threadId":"t1","projectId":null}}"#,
            #"{"task":{"threadId":"wrong"},"bot":{"id":"b1"},"folderMove":{"botId":"b1","threadId":"t1","projectId":null}}"#,
            #"{"task":{"threadId":"t1"},"bot":{"id":"b1"},"folderMove":{"botId":"b1","threadId":"wrong","projectId":null}}"#,
            #"{"task":{"threadId":"t1"},"bot":{"id":"b1"},"folderMove":{"botId":"wrong","threadId":"t1","projectId":null}}"#,
            #"{"task":{"threadId":"t1"},"bot":{"id":"b1"},"folderMove":{"botId":"b1","threadId":"t1","projectId":"still-filed"}}"#,
            #"{"task":{"threadId":"t1"},"bot":{"id":"b1"},"folderMove":{"botId":"b1","threadId":"t1"}}"#,
        ] {
            ProfileRequestStub.responseBody = Data(response.utf8)
            let result = try? await client.moveTaskFolder(botId: "b1", threadId: "t1", projectId: nil)
            XCTAssertNotEqual(result, true)
        }
        let standalone = CompanionClient(connection: Connection(name: "Mobile", host: "localhost", port: 8810,
            serverEnvironmentId: "startupbot-mobile:http://localhost:8810"), token: "fixture", session: session)
        ProfileRequestStub.capturedRequest = nil
        do {
            _ = try await standalone.moveTaskFolder(botId: "b1", threadId: "t1", projectId: "folder-1")
            XCTFail("Standalone move must be refused before transport")
        } catch {}
        XCTAssertNil(ProfileRequestStub.capturedRequest)
        let unpaired = CompanionClient(connection: Connection(name: "Mac", host: "localhost", port: 8810),
            token: nil, session: session)
        do {
            _ = try await unpaired.moveTaskFolder(botId: "b1", threadId: "t1", projectId: "folder-1")
            XCTFail("Unpaired move must be refused before transport")
        } catch {}
        XCTAssertNil(ProfileRequestStub.capturedRequest)
        do {
            _ = try await client.moveTaskFolder(botId: "../other", threadId: "t1", projectId: "folder-1")
            XCTFail("Unexpected route accepted")
        } catch {}
    }

    func testDraftBlockSaveUsesTheScopedChatEndpoint() async throws {
        ProfileRequestStub.responseBody = Data(#"{"ok":true}"#.utf8)
        let oldReceipt = try await client.saveDraftBlock(threadId: "t1", messageId: "m1", text: "Bản nháp mới\nسلام")
        XCTAssertTrue(oldReceipt.ok)
        XCTAssertNil(oldReceipt.draftBlock)
        let request = try XCTUnwrap(ProfileRequestStub.capturedRequest)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.url?.path, "/api/draft-block")
        XCTAssertEqual(request.value(forHTTPHeaderField: "If-Match"), #""draft-0""#)
        let body = try XCTUnwrap(ProfileRequestStub.capturedBody)
        XCTAssertEqual(try JSONSerialization.jsonObject(with: body) as? [String: String], [
            "threadId": "t1", "messageId": "m1", "text": "Bản nháp mới\nسلام",
        ])
    }

    func testDraftBlockAuthoritativeReceiptAndRevokedSession() async throws {
        ProfileRequestStub.responseBody = Data(#"{"ok":true,"draftBlock":{"botId":"b1","text":"Server redacted","editedAt":45}}"#.utf8)
        let receipt = try await client.saveDraftBlock(threadId: "t", messageId: "m", text: "Original", baseEditedAt: 43)
        XCTAssertEqual(ProfileRequestStub.capturedRequest?.value(forHTTPHeaderField: "If-Match"), #""draft-43""#)
        XCTAssertEqual(receipt.draftBlock?.text, "Server redacted")
        ProfileRequestStub.statusCode = 401
        ProfileRequestStub.responseBody = Data(#"{"error":"Unauthorized"}"#.utf8)
        do {
            _ = try await client.saveDraftBlock(threadId: "t", messageId: "m", text: "Original")
            XCTFail("Unauthorized save must throw")
        } catch let error as APIError {
            XCTAssertTrue(error.isUnauthorized)
        }
    }

    func testDraftBlockMalformedReceiptPreservesEdits() throws {
        for payload in ["null", #"{"botId":"b","text":"wrong"}"#, #"{"botId":"b","text":"wrong","editedAt":0.5}"#] {
            let body = Data(#"{"ok":true,"draftBlock":\#(payload)}"#.utf8)
            XCTAssertThrowsError(try JSONDecoder().decode(DraftBlockSaveReceipt.self, from: body))
        }
        for body in [#"{"ok":"true"}"#, #"{"ok":true,"draftBlock":{"botId":"b","text":"wrong","editedAt":"42"}}"#] {
            XCTAssertThrowsError(try JSONDecoder().decode(DraftBlockSaveReceipt.self, from: Data(body.utf8)))
        }
        let valid = Data(#"{"ok":true,"draftBlock":{"botId":"b","text":"Saved","editedAt":42}}"#.utf8)
        let result = try JSONDecoder().decode(DraftBlockSaveReceipt.self, from: valid)
        XCTAssertFalse(result.matches(botID: "other", after: 41))
        XCTAssertFalse(result.matches(botID: "b", after: 42))
        XCTAssertTrue(result.matches(botID: "b", after: 41))
        var edit = DraftBlockEditState("Old", editedAt: 40)
        edit.text = "My edit"
        edit.confirm(submitted: edit.text, receipt: DraftBlockCardData(botId: "b", title: nil, text: "bad", editedAt: nil))
        XCTAssertEqual(edit.text, "My edit")
        XCTAssertTrue(edit.isDirty)
    }

    func testDraftBlockPreservesVietnameseCodeUnits() {
        var edit = DraftBlockEditState("ế", editedAt: 10)
        edit.text = "e\u{302}\u{301}"
        XCTAssertTrue(edit.isDirty)
        XCTAssertNotEqual(edit, DraftBlockEditState("ế", editedAt: 10))
        let first = DraftBlockCardData(botId: "b", title: nil, text: "ế", editedAt: nil)
        XCTAssertNotEqual(first, DraftBlockCardData(botId: "b", title: nil, text: edit.text, editedAt: nil))
        edit.observe("Desktop", editedAt: 11)
        XCTAssertEqual(Array(edit.text.utf8), [101, 204, 130, 204, 129])
        edit.confirm(submitted: "ế", receipt: DraftBlockCardData(botId: "b", title: nil, text: "Updated", editedAt: 12))
        XCTAssertEqual(Array(edit.text.utf8), [101, 204, 130, 204, 129])
    }

    func testBrokenDraftCardDoesNotDropHistory() throws {
        let body = Data(#"{"messages":[{"id":"a","role":"user","kind":"text","at":1},{"id":"b","role":"bot","kind":"text","at":2,"text":"Article","draftBlock":{"botId":"b"}},{"id":"c","role":"bot","kind":"text","at":3}]}"#.utf8)
        let messages = try JSONDecoder().decode(ThreadPage.self, from: body).messages
        XCTAssertEqual(messages.map(\.id), ["a", "b", "c"])
        XCTAssertEqual(messages[1].text, "Article")
        XCTAssertNil(messages[1].draftBlock)
        for revision in ["9007199254740992", "0.5", "-1", #""42""#] {
            let row = Data(#"{"id":"m","role":"bot","kind":"text","at":1,"text":"Article","draftBlock":{"botId":"b","text":"draft","editedAt":\#(revision)}}"#.utf8)
            XCTAssertNil(try JSONDecoder().decode(Message.self, from: row).draftBlock)
        }
    }

    func testDraftGrantDistinguishesMissingFromInvalid() throws {
        let fields = #"{"id":"writer","name":"Writer","threadId":"t1","title":"Writer","description":"Test","notifications":false,"color":"purple","unread":true,"busy":false,"modelSelection":{"instanceId":"preview","model":"preview"},"createdAt":1798200000000"#
        func canEdit(_ grant: String?, directOwner: Bool = true) throws -> Bool {
            let suffix = grant.map { #","yourAccess":\#($0)"# } ?? ""
            let bot = try JSONDecoder().decode(Bot.self, from: Data((fields + suffix + "}").utf8))
            return bot.permitsDraftEdit(directOwner: directOwner)
        }
        XCTAssertTrue(try canEdit(nil))
        XCTAssertFalse(try canEdit(nil, directOwner: false))
        XCTAssertTrue(try canEdit(#""chat""#, directOwner: false))
        for grant in [#""chat""#, #""edit""#] {
            XCTAssertTrue(try canEdit(grant))
        }
        for grant in [#""view""#, #""unknown""#, "false", "null", "{}", "[]"] {
            XCTAssertFalse(try canEdit(grant), grant)
        }
    }

    func testDraftRevisionBoundaryAndLegacyPending() {
        for (revision, allowed): (Double, Bool) in [(9_007_199_254_740_990, true), (9_007_199_254_740_991, false)] {
            let block = DraftBlockCardData(botId: "b", title: nil, text: "Draft", editedAt: revision)
            XCTAssertEqual(block.editable(by: "b", pairedAndLive: true), allowed)
        }
        var last = DraftBlockEditState("Saved", editedAt: 9_007_199_254_740_990)
        last.text = "Final"
        let final = DraftBlockCardData(botId: "b", title: nil, text: "Final", editedAt: 9_007_199_254_740_991)
        var eventFirst = last
        eventFirst.observe(final.text, editedAt: final.editedAt)
        XCTAssertFalse(eventFirst.canAdvanceRevision)
        last.confirm(submitted: "Final", receipt: final)
        XCTAssertFalse(last.canAdvanceRevision)
        eventFirst.confirm(submitted: "Final", receipt: final)
        XCTAssertEqual(eventFirst, last)
        XCTAssertEqual(last.saved, "Final")
        var state = DraftBlockEditState("Original")
        state.text = "ế"
        state.confirmLegacy(submitted: "ế")
        state.observe("Other", editedAt: 3)
        XCTAssertTrue(state.awaitingConfirmation)
        state.text = "ế"
        XCTAssertTrue(state.awaitingConfirmation)
        state.text = "e\u{302}\u{301}"
        XCTAssertFalse(state.awaitingConfirmation)
        XCTAssertTrue(state.isDirty)
    }

    func testDraftBlockWireAndUtf16Bounds() throws {
        let message = try JSONDecoder().decode(Message.self, from: Data(#"{"id":"m1","role":"bot","kind":"text","at":1,"text":"Article","draftBlock":{"botId":"b1","title":"Article","text":"First draft","editedAt":42}}"#.utf8))
        XCTAssertEqual(message.draftBlock?.text, "First draft")
        XCTAssertEqual(message.draftBlock?.editedAt, 42)
        let block = try XCTUnwrap(message.draftBlock)
        XCTAssertTrue(block.editable(by: "b1", pairedAndLive: true))
        XCTAssertFalse(block.editable(by: nil, pairedAndLive: true))
        XCTAssertFalse(block.editable(by: "another", pairedAndLive: true))
        XCTAssertFalse(block.editable(by: "b1", pairedAndLive: false))
        let legacy = try JSONDecoder().decode(Message.self, from: Data(#"{"id":"m1","role":"bot","kind":"text","at":1,"text":"Article"}"#.utf8))
        XCTAssertNil(legacy.draftBlock)
        XCTAssertFalse(DraftBlockCardData.accepts(" \n"))
        XCTAssertFalse(DraftBlockCardData.accepts("\u{feff}\u{00a0}"))
        XCTAssertTrue(DraftBlockCardData.accepts("\u{0085}"))
        XCTAssertTrue(DraftBlockCardData.accepts(String(repeating: "😀", count: 50_000)))
        XCTAssertFalse(DraftBlockCardData.accepts(String(repeating: "😀", count: 50_001)))
    }

    func testRemoteEditRequiresReconciliation() {
        var edit = DraftBlockEditState("Initial")
        edit.text = "Local"
        edit.observe("Initial")
        XCTAssertFalse(edit.hasConflict)
        edit.observe("Desktop", editedAt: 42)
        XCTAssertTrue(edit.hasConflict)
        XCTAssertEqual(edit.text, "Local")
        edit.text = "Still local"
        XCTAssertTrue(edit.hasConflict)
        edit.cancel()
        XCTAssertEqual(edit.text, "Desktop")
        XCTAssertFalse(edit.hasConflict)
        edit.text = "Merged"
        edit.observe("Merged", editedAt: 43)
        XCTAssertFalse(edit.hasConflict)
    }

    func testDraftBlockEditStateFollowsCleanUpdatesAndKeepsDirtyEdits() {
        var edit = DraftBlockEditState("First")
        edit.observe("Desktop revision")
        XCTAssertEqual(edit.text, "Desktop revision")
        edit.text = "My unsaved revision"
        edit.observe("Another desktop revision")
        XCTAssertEqual(edit.text, "My unsaved revision")
        edit.cancel()
        XCTAssertEqual(edit.text, "Another desktop revision")
        edit.text = "Saved on phone"
        edit.observe("Saved on phone")
        XCTAssertEqual(edit.saved, edit.text)
    }

    func testDraftBlockReceiptClearsSubmittedRedactedTextButNeverNewerPatch() throws {
        func receipt(_ at: Int, _ text: String) throws -> DraftBlockCardData {
            try JSONDecoder().decode(DraftBlockCardData.self, from: JSONSerialization.data(withJSONObject:
                ["botId": "b1", "text": text, "editedAt": at]))
        }
        var edit = DraftBlockEditState("old", editedAt: 10)
        edit.text = "Submitted value"
        edit.confirm(submitted: "Submitted value", receipt: try receipt(20, "Server redacted"))
        XCTAssertEqual(edit.saved, "Server redacted")
        XCTAssertEqual(edit.text, edit.saved)
        edit.observe("old", editedAt: 10)
        XCTAssertEqual(edit.text, "Server redacted")
        edit.text = "Another submit"
        edit.observe("Newer desktop patch", editedAt: 30)
        edit.confirm(submitted: "Another submit", receipt: try receipt(25, "Older redacted response"))
        XCTAssertEqual(edit.saved, "Newer desktop patch")
        XCTAssertEqual(edit.text, edit.saved)
        edit.text = "Different unsaved edit"
        edit.confirm(submitted: "Prior submit", receipt: try receipt(31, "Saved elsewhere"))
        XCTAssertEqual(edit.text, "Different unsaved edit")
    }

    func testDraftReceiptCannotReplaceDifferentBytesAtSameRevision() throws {
        let data = try JSONSerialization.data(withJSONObject: ["botId": "b1", "text": "Cafe\u{301}", "editedAt": 31])
        let receipt = try JSONDecoder().decode(DraftBlockCardData.self, from: data)
        var edit = DraftBlockEditState("Original", editedAt: 30)
        edit.text = "Submitted"
        edit.observe("Café", editedAt: 31)
        edit.confirm(submitted: "Submitted", receipt: receipt)
        XCTAssertTrue(edit.saved.utf8.elementsEqual("Café".utf8))
        XCTAssertTrue(edit.text.utf8.elementsEqual(edit.saved.utf8))
        edit.text = "Unsaved"
        edit.confirm(submitted: "Submitted", receipt: receipt)
        XCTAssertEqual(edit.text, "Unsaved")
        XCTAssertTrue(edit.isDirty)
    }

    func testDraftBlockLegacyAcknowledgementWaitsForPatchAndDoesNotClearNewEdits() {
        var edit = DraftBlockEditState("Old", editedAt: 10)
        edit.text = "Submitted"
        edit.confirmLegacy(submitted: "Submitted")
        XCTAssertEqual(edit.text, "Submitted")
        edit.observe("Older replay", editedAt: 9)
        XCTAssertEqual(edit.text, "Submitted")
        edit.observe("Redacted committed", editedAt: 11)
        XCTAssertEqual(edit.saved, "Redacted committed")
        XCTAssertEqual(edit.text, "Submitted")
        XCTAssertTrue(edit.awaitingConfirmation)
        var cancelled = edit
        cancelled.cancel()
        XCTAssertEqual(cancelled.text, "Redacted committed")
        var confirmed = edit
        confirmed.observe("Submitted", editedAt: 12)
        XCTAssertFalse(confirmed.awaitingConfirmation)

        edit.text = "Next submitted"
        edit.observe("Redacted before HTTP reply", editedAt: 12)
        edit.confirmLegacy(submitted: "Next submitted")
        XCTAssertEqual(edit.saved, "Redacted before HTTP reply")
        XCTAssertEqual(edit.text, "Next submitted")
        XCTAssertTrue(edit.awaitingConfirmation)
        cancelled = edit
        cancelled.cancel()
        XCTAssertEqual(cancelled.text, "Redacted before HTTP reply")

        edit.text = "Third submitted"
        edit.confirmLegacy(submitted: "Third submitted")
        edit.text = "New unsaved edit"
        edit.observe("Third redacted", editedAt: 13)
        XCTAssertEqual(edit.text, "New unsaved edit")
    }

    func testDraftBlockRequestCannotCrossAccountOrConnectionRevision() {
        let revision = UUID()
        let scope = DraftBlockRequestScope(connectionID: "paired-A", revision: revision)
        XCTAssertTrue(scope.authorizes(scope))
        XCTAssertFalse(scope.authorizes(.init(connectionID: "paired-B", revision: revision)))
        XCTAssertFalse(scope.authorizes(.init(connectionID: "paired-A", revision: UUID())))
        let unpaired = DraftBlockRequestScope(connectionID: nil, revision: revision)
        XCTAssertFalse(unpaired.authorizes(unpaired))
        let editor = DraftBlockEditorIdentity(connectionID: "paired-A", generation: 1)
        XCTAssertEqual(editor, .init(connectionID: "paired-A", generation: 1))
        XCTAssertNotEqual(editor, .init(connectionID: "paired-A", generation: 2))
        XCTAssertNotEqual(editor, .init(connectionID: "paired-B", generation: 1))
    }

    func testProfilePatchPreservesServerLimitsWithoutClientTruncation() throws {
        let name = String(repeating: "n", count: 100)
        let title = String(repeating: "t", count: 200)
        let description = String(repeating: "d", count: 4_000)
        let data = try JSONEncoder().encode(BotProfilePatch(
            name: name, title: title, description: description, voice: ""
        ))
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])

        XCTAssertEqual(body["name"] as? String, name)
        XCTAssertEqual(body["title"] as? String, title)
        XCTAssertEqual(body["description"] as? String, description)
        XCTAssertEqual(body["voice"] as? String, "", "empty explicitly selects the workspace default")
    }

    func testProfileClientSendsOnlyFieldsOwnedByTheAction() async throws {
        ProfileRequestStub.responseBody = Self.botResponse

        _ = try await client.updateProfile(
            botId: "avatar-bot",
            patch: BotProfilePatch(avatarCrop: .rounded)
        )

        _ = try XCTUnwrap(ProfileRequestStub.capturedRequest)
        let data = try XCTUnwrap(ProfileRequestStub.capturedBody)
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(body.keys.sorted(), ["avatarCrop"])
        XCTAssertEqual(body["avatarCrop"] as? String, "rounded")
    }

    func testProfileClientEncodesAnExplicitAvatarClearAsNull() async throws {
        ProfileRequestStub.responseBody = Self.botResponse

        _ = try await client.updateProfile(
            botId: "avatar-bot",
            patch: BotProfilePatch(avatarUrl: .clear, avatarCrop: .mascot)
        )

        _ = try XCTUnwrap(ProfileRequestStub.capturedRequest)
        let data = try XCTUnwrap(ProfileRequestStub.capturedBody)
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(body.keys.sorted(), ["avatarCrop", "avatarUrl"])
        XCTAssertTrue(body["avatarUrl"] is NSNull)
        XCTAssertEqual(body["avatarCrop"] as? String, "mascot")
    }

    func testAvatarGenerationRequestOutlivesTheServersImageTimeout() async throws {
        ProfileRequestStub.responseBody = Self.generatedAvatarResponse

        _ = try await client.generateAvatar(botId: "avatar-bot", prompt: "Friendly researcher")

        let request = try XCTUnwrap(ProfileRequestStub.capturedRequest)
        XCTAssertGreaterThan(request.timeoutInterval, 120)
    }

    private static let botJSON = """
    {
      "id":"avatar-bot","threadId":"avatar-thread","name":"Scout","title":"Researcher",
      "description":"Finds evidence.","notifications":true,"color":"blue",
      "avatarUrl":"/api/attachments/123e4567-e89b-12d3-a456-426614174000.webp",
      "avatarCrop":"rounded","unread":false,
      "modelSelection":{"instanceId":"local","model":"default"},"createdAt":1786742441013
    }
    """

    private static let botResponse = Data("{\"bot\":\(botJSON)}".utf8)
    private static let generatedAvatarResponse = Data(
        "{\"avatarUrl\":\"/api/attachments/123e4567-e89b-12d3-a456-426614174000.webp\",\"bot\":\(botJSON)}".utf8
    )
}
