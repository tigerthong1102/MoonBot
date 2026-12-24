import XCTest
import Security
@testable import StartupBot

final class DirectChatTests: XCTestCase {
    private let client = DirectChatTransport()
    private let key = "fixture-fake-key"
    private let turn = DirectMessage(fromUser: true, text: "Hello")

    func testGuestAndAccountsHaveSeparateKeys() throws {
        let id = UUID().uuidString
        let first = DirectKeychain(connectionID: id)
        let second = DirectKeychain(connectionID: UUID().uuidString)
        XCTAssertNotEqual(first.service, DirectKeychain(connectionID: nil).service)
        XCTAssertFalse(first.service.contains(id))
        defer { try? first.delete() }
        try first.save(DirectCredential(provider: .claude, model: "claude-haiku-4-5", key: key))
        XCTAssertEqual(try DirectKeychain(connectionID: id).read()?.key, key)
        XCTAssertNil(try second.read())
    }

    func testFixedRoutingAndHeaders() throws {
        let hosts: [DirectProvider: String] = [
            .openAI: "api.openai.com", .claude: "api.anthropic.com",
            .gemini: "generativelanguage.googleapis.com",
            .openRouter: "openrouter.ai", .deepSeek: "api.deepseek.com"
        ]
        for provider in DirectProvider.allCases {
            let credential = try DirectCredential(provider: provider, model: provider.example, key: key)
            let request = try client.request(credential, messages: [turn])
            XCTAssertEqual(request.httpMethod, "POST")
            XCTAssertEqual(request.url?.host, hosts[provider])
            XCTAssertEqual(request.url?.scheme, "https")
            XCTAssertNil(request.url?.query)
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), provider == .claude ? nil : "Bearer " + key)
            XCTAssertEqual(request.value(forHTTPHeaderField: "x-api-key"), provider == .claude ? key : nil)
            let data = try XCTUnwrap(request.httpBody)
            XCTAssertFalse(String(decoding: data, as: UTF8.self).contains(key))
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
            XCTAssertEqual(body["model"] as? String, provider.example)
            XCTAssertEqual(body["messages"] as? [[String: String]], [["role": "user", "content": "Hello"]])
            let response = provider == .claude
                ? #"{"content":[{"type":"thinking","text":"hidden"},{"type":"text","text":"Hi"}],"stop_reason":"end_turn"}"#
                : #"{"choices":[{"message":{"content":"Hi"},"finish_reason":"stop"}]}"#
            XCTAssertEqual(try client.reply(Data(response.utf8), status: 200, credential: credential).text, "Hi")
        }
    }

    func testRejectInvalidOrLeakedCredentialsAndPartialReply() throws {
        XCTAssertThrowsError(try DirectCredential(provider: .openAI, model: "test", key: key + "\r\ninjected"))
        XCTAssertThrowsError(try DirectCredential(provider: .openAI, model: "https://example.org", key: key))
        for model in ["sk-other-key", "AIzaDifferentKey", "a/b", ":invalid", "a@b", String(repeating: "a", count: 161)] {
            XCTAssertThrowsError(try DirectCredential(provider: .openAI, model: model, key: key))
        }
        XCTAssertThrowsError(try DirectCredential(provider: .gemini, model: "a:b", key: key))
        XCTAssertNoThrow(try DirectCredential(provider: .openRouter, model: "a/b:free", key: key))
        let credential = try DirectCredential(provider: .openAI, model: "test", key: key)
        for text in [key, String(repeating: "a", count: 128_001)] {
            XCTAssertThrowsError(try client.request(credential, messages: [DirectMessage(fromUser: true, text: text)]))
        }
        for status in [302, 401, 429, 500] {
            XCTAssertThrowsError(try client.reply(Data(key.utf8), status: status, credential: credential)) {
                XCTAssertTrue($0 is DirectChatError)
                XCTAssertFalse(String(describing: $0).contains(self.key))
            }
        }
        let partial = #"{"choices":[{"message":{"content":"partial"},"finish_reason":"length"}]}"#
        let reply = try client.reply(Data(partial.utf8), status: 200, credential: credential)
        XCTAssertEqual(reply.text, "partial")
        XCTAssertTrue(reply.incomplete)
        for body in [
            #"{"choices":[{"message":{"content":"fixture-fake-key"},"finish_reason":"stop"}]}"#,
            #"{"choices":[{"message":{"content":"partial"},"finish_reason":"content_filter"}]}"#
        ] {
            XCTAssertThrowsError(try client.reply(Data(body.utf8), status: 200, credential: credential))
        }
    }

    func testNoRedirect() throws {
        let url = try XCTUnwrap(URL(string: "https://example.invalid/"))
        let response = try XCTUnwrap(HTTPURLResponse(url: url, statusCode: 307, httpVersion: nil, headerFields: nil))
        let task = URLSession.shared.dataTask(with: url)
        defer { task.cancel() }
        let checked = expectation(description: "Redirect denied")
        client.urlSession(.shared, task: task, willPerformHTTPRedirection: response, newRequest: URLRequest(url: url)) {
            XCTAssertNil($0)
            checked.fulfill()
        }
        wait(for: [checked], timeout: 1)
    }

    func testKeychainReplaceAndDelete() throws {
        let store = DirectKeychain(service: "test.direct." + UUID().uuidString)
        defer { try? store.delete() }
        XCTAssertNil(try store.read())
        for provider in [DirectProvider.gemini, .claude] {
            let credential = try DirectCredential(provider: provider, model: provider.example, key: key + provider.rawValue)
            try store.save(credential)
            XCTAssertEqual(try store.read()?.id, credential.id)
            XCTAssertEqual(try store.read()?.key, credential.key)
        }
        let lookup: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                     kSecAttrService as String: store.service, kSecReturnAttributes as String: true]
        var result: CFTypeRef?
        XCTAssertEqual(SecItemCopyMatching(lookup as CFDictionary, &result), errSecSuccess)
        let attrs = try XCTUnwrap(result as? [String: Any])
        XCTAssertEqual(attrs[kSecAttrAccessible as String] as? String, kSecAttrAccessibleWhenUnlockedThisDeviceOnly as String)
        XCTAssertNotEqual(attrs[kSecAttrSynchronizable as String] as? Bool, true)
        try store.delete()
        XCTAssertNil(try store.read())
    }
}
