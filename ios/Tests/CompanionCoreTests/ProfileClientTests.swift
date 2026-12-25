import Foundation
import XCTest
@testable import CompanionCore

private final class ProfileRequestStub: URLProtocol {
    static var responseBody = Data()
    static var statusCode = 200
    static var capturedRequest: URLRequest?
    static var capturedBody: Data?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.capturedRequest = request
        Self.capturedBody = Self.readBody(from: request)
        let response = HTTPURLResponse(
            url: request.url!, statusCode: Self.statusCode, httpVersion: "HTTP/1.1",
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

    func testDraftBlockSaveUsesTheScopedChatEndpoint() async throws {
        ProfileRequestStub.responseBody = Data(#"{"ok":true}"#.utf8)
        let oldReceipt = try await client.saveDraftBlock(threadId: "t1", messageId: "m1", text: "Bản nháp mới\nسلام")
        XCTAssertTrue(oldReceipt.ok)
        XCTAssertNil(oldReceipt.draftBlock)
        let request = try XCTUnwrap(ProfileRequestStub.capturedRequest)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.url?.path, "/api/draft-block")
        let body = try XCTUnwrap(ProfileRequestStub.capturedBody)
        XCTAssertEqual(try JSONSerialization.jsonObject(with: body) as? [String: String], [
            "threadId": "t1", "messageId": "m1", "text": "Bản nháp mới\nسلام",
        ])
    }

    func testDraftBlockAuthoritativeReceiptAndRevokedSession() async throws {
        ProfileRequestStub.responseBody = Data(#"{"ok":true,"draftBlock":{"botId":"b1","text":"Server redacted","editedAt":45}}"#.utf8)
        let receipt = try await client.saveDraftBlock(threadId: "t", messageId: "m", text: "Original")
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

    func testDraftBlockLegacyAcknowledgementWaitsForPatchAndDoesNotClearNewEdits() {
        var edit = DraftBlockEditState("Old", editedAt: 10)
        edit.text = "Submitted"
        let baseline = edit
        edit.confirmLegacy(submitted: "Submitted", baseline: baseline)
        XCTAssertEqual(edit.text, "Submitted")
        edit.observe("Older replay", editedAt: 9)
        XCTAssertEqual(edit.text, "Submitted")
        edit.observe("Redacted committed", editedAt: 11)
        XCTAssertEqual(edit.text, "Redacted committed")

        edit.text = "Next submitted"
        let nextBaseline = edit
        edit.observe("Redacted before HTTP reply", editedAt: 12)
        edit.confirmLegacy(submitted: "Next submitted", baseline: nextBaseline)
        XCTAssertEqual(edit.text, "Redacted before HTTP reply")

        edit.text = "Third submitted"
        let thirdBaseline = edit
        edit.confirmLegacy(submitted: "Third submitted", baseline: thirdBaseline)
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
