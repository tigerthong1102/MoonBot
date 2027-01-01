import XCTest
import CompanionCore
import Security
@testable import StartupBot

final class DirectChatTests: XCTestCase {
    private let client = DirectChatTransport()
    private let key = "fixture-fake-key"
    private let turn = DirectMessage(fromUser: true, text: "Hello")

    func testPlanPhotoDistinguishesOversizedSourceFromUnreadableData() async throws {
        let limit = AttachmentPolicy.maximumImageBytes
        do {
            _ = try await plusPhoto(Data(count: limit + 1), name: "large.jpg")
            XCTFail("Expected a size rejection")
        } catch AttachmentImportError.tooLarge(let name, let bytes) {
            XCTAssertEqual(name, "large.jpg")
            XCTAssertEqual(bytes, limit)
        }
        do {
            _ = try await plusPhoto(Data("invalid".utf8), name: "invalid.jpg")
            XCTFail("Expected an unreadable photo")
        } catch AttachmentImportError.unreadable(let name) {
            XCTAssertEqual(name, "invalid.jpg")
        }
    }

    func testNewThreadDoesNotReplayEarlierMessagesAndOnlyCommitsAfterAReply() {
        var log = DirectTranscript()
        log.accept(turn, reply: "Older answer", newThread: false)
        let fresh = DirectMessage(fromUser: true, text: "Fresh question")
        XCTAssertEqual(log.request(fresh, newThread: true).map(\.text), ["Fresh question"])
        XCTAssertEqual(log.nextCount, 3)
        XCTAssertEqual(log.request(fresh, newThread: false).map(\.text), ["Hello", "Older answer", "Fresh question"])
        log.accept(fresh, reply: "Fresh answer", newThread: true)
        XCTAssertTrue(log.boundaries.contains(fresh.id))
        XCTAssertEqual(log.visible.count, 4)
        XCTAssertEqual(log.nextCount, 3)
        XCTAssertEqual(log.request(turn, newThread: false).map(\.text), ["Fresh question", "Fresh answer", "Hello"])
    }

    func testRetryAfterFailedSplitNeverReattachesOldTurns() {
        var log = DirectTranscript()
        log.accept(turn, reply: "☕", newThread: false)
        XCTAssertEqual(log.historyBytes, 8)
        XCTAssertTrue(log.canIncludeHistory(String(repeating: "a", count: 127_992)))
        XCTAssertFalse(log.canIncludeHistory(String(repeating: "a", count: 127_993)))
        log.begin(newThread: true)
        log.begin(newThread: false)
        XCTAssertEqual(log.visible.count, 2)
        XCTAssertEqual(log.historyBytes, 0)
        XCTAssertEqual(log.nextCount, 1)
        let fresh = DirectMessage(fromUser: true, text: "Fresh")
        XCTAssertEqual(log.request(fresh, newThread: false).map(\.text), ["Fresh"])
        log.accept(fresh, reply: "New", newThread: false)
        XCTAssertTrue(log.boundaries.contains(fresh.id))
        XCTAssertTrue(log.canIncludeHistory("Follow up"))
        XCTAssertEqual(log.historyBytes, 8)
    }

    func testSavingSameSourcePreservesConversationIdentity() throws {
        let original = try DirectCredential(provider: .openAI, model: "gpt-5.4-mini", key: key)
        XCTAssertTrue(original.matches(try DirectCredential(provider: .openAI, model: " gpt-5.4-mini ", key: key + " ")))
        XCTAssertFalse(original.matches(try DirectCredential(provider: .openAI, model: "gpt-5.4-nano", key: key)))
        XCTAssertFalse(original.matches(try DirectCredential(provider: .openAI, model: original.model, key: key + "2")))
        XCTAssertFalse(original.matches(try DirectCredential(provider: .mistral, model: original.model, key: key)))
    }

    func testDeviceRecognisesSpecificFormatsWithoutGuessingSharedPrefixes() throws {
        let prefixes: [String: DirectProvider] = [
            "sk-or-": .openRouter, "sk-ant-": .claude, "sk-proj-": .openAI, "sk-svcacct-": .openAI,
            "sk-api-": .minimax, "xai-": .grok, "AIza": .gemini, "gsk_": .groq
        ]
        for (prefix, source) in prefixes {
            let sample = " " + prefix + "local-fixture-only "
            XCTAssertEqual(DirectProvider.detected(in: sample), source)
            for other in DirectProvider.allCases where other != source {
                XCTAssertThrowsError(try DirectCredential(provider: other, model: other.example, key: sample))
            }
        }
        for ambiguous in ["", "sk-", "sk-local-only", "unknown"] {
            XCTAssertNil(DirectProvider.detected(in: ambiguous))
        }
    }

    func testProviderMenusAndSavedModels() throws {
        for provider in DirectProvider.allCases {
            let models = provider.models
            XCTAssertGreaterThan(models.count, 1)
            XCTAssertEqual(models.count, Set(models).count)
            XCTAssertEqual(DirectModelSelection(provider).value, provider.example)
            for id in models {
                let selection = DirectModelSelection(provider, saved: id)
                XCTAssertEqual(selection.preset, id)
                let credential = try DirectCredential(provider: provider, model: selection.value, key: key)
                let data = try XCTUnwrap(client.request(credential, messages: [turn]).httpBody)
                let body = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
                XCTAssertEqual(body["model"] as? String, id)
            }
            var other = DirectModelSelection(provider, saved: "custom-model")
            XCTAssertEqual(other.preset, "")
            XCTAssertEqual(other.value, "custom-model")
            other.select(provider.example)
            XCTAssertEqual(other.value, provider.example)
            other.select("")
            XCTAssertEqual(other.value, "custom-model")
        }
    }

    func testNewConnectionUsesNewestAvailableChatAcrossPagesWithoutChangingUserChoices() async throws {
        let account = try DirectCredential(provider: .openAI, model: "gpt-5.4-mini", key: key)
        let listing = try await DirectModelCatalog.listing(account) { request in
            if request.url?.query == nil {
                return Data(#"{"data":[{"id":"gpt-5.4-mini","created":1720000000},{"id":"gpt-6.3-astra","created":"1740000000000"}],"has_more":true,"last_id":"gpt-6.3-astra"}"#.utf8)
            }
            return Data(#"{"data":[{"id":"new-chat","created_at":"2026-12-26T19:03:01.567Z"},{"id":"later-pro","created":1893456000},{"id":"dall-e-3","created":1893456001},{"id":"archived","archived":true,"created":1893456000},{"id":"unknown","created":{}}]}"#.utf8)
        }
        XCTAssertEqual(listing.recommended, "new-chat")
        XCTAssertEqual(Set(listing.models), ["gpt-5.4-mini", "gpt-6.3-astra", "new-chat", "unknown"])
        var fresh = DirectModelSelection(.openAI)
        XCTAssertEqual(fresh.value, "gpt-6.3-astra")
        fresh.apply(listing)
        XCTAssertEqual(fresh.value, "new-chat")
        fresh.select("gpt-5.4-mini")
        fresh.apply(listing)
        XCTAssertEqual(fresh.value, "gpt-5.4-mini")
        fresh.select("")
        fresh.custom = "chosen-preview"
        fresh.apply(listing)
        XCTAssertEqual(fresh.value, "chosen-preview")
        var saved = DirectModelSelection(.openAI, saved: account.model)
        saved.apply(listing)
        XCTAssertEqual(saved.value, account.model)
    }

    func testNewerDeniedModelsAndContradictoryAliasesStayOutOfThePicker() async throws {
        let account = try DirectCredential(provider: .mistral, model: "chat", key: key)
        let listing = try await DirectModelCatalog.listing(account) { request in
            if request.url?.query == nil {
                return Data(#"{"data":[{"id":"old","aliases":["old-latest"],"created":1800000000}],"has_more":true,"last_id":"old"}"#.utf8)
            }
            return Data(#"{"data":[{"id":"old","status":"retired"},{"id":"hidden","status":"forbidden"},{"id":"other","status":"UNAUTHORIZED"},{"id":"active"}]}"#.utf8)
        }
        XCTAssertEqual(listing.models, ["active"])
        XCTAssertEqual(listing.recommended, "active")
    }

    func testUndatedAccountCatalogHonorsBundledRankingAndProviderOrder() async throws {
        let account = try DirectCredential(provider: .openAI, model: "gpt-5.4-mini", key: key)
        let known = try await DirectModelCatalog.listing(account) { _ in
            Data(#"{"data":[{"id":"gpt-5.4-mini"},{"id":"gpt-6.3-astra","created_at":"unknown"}]}"#.utf8)
        }
        XCTAssertEqual(known.recommended, "gpt-6.3-astra")
        let unknown = try await DirectModelCatalog.listing(account) { _ in
            Data(#"{"data":[{"id":"z-chat"},{"id":"a-chat","created":null}]}"#.utf8)
        }
        XCTAssertEqual(unknown.models, ["a-chat", "z-chat"])
        XCTAssertEqual(unknown.recommended, "z-chat")
        let empty = try await DirectModelCatalog.listing(account) { _ in
            Data(#"{"data":[{"id":"whisper-1"}]}"#.utf8)
        }
        XCTAssertNil(empty.recommended)
    }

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
            .grok: "api.x.ai",
            .mistral: "api.mistral.ai",
            .qwen: "dashscope-intl.aliyuncs.com",
            .kimi: "api.moonshot.ai",
            .minimax: "api.minimax.io",
            .groq: "api.groq.com",
            .glm: "api.z.ai",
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

    func testOpenAIUsageBelongsToOneReplyAndIsNeverSentBack() throws {
        let credential = try DirectCredential(provider: .openAI, model: "gpt-4o-mini", key: key)
        func reply(_ usage: String) throws -> DirectMessage {
            let json = #"{"choices":[{"message":{"content":"OK"},"finish_reason":"stop"}],"usage":\#(usage)}"#
            let answer = try client.reply(Data(json.utf8), status: 200, credential: credential)
            XCTAssertEqual(answer.text, "OK")
            return DirectMessage(fromUser: false, text: answer.text, usage: answer.usage)
        }
        let answer = try reply(#"{"prompt_tokens":19,"completion_tokens":2,"total_tokens":21}"#)
        XCTAssertEqual(answer.usage?.input, 19)
        XCTAssertEqual(answer.usage?.output, 2)
        XCTAssertEqual(try reply(#"{"prompt_tokens":0,"completion_tokens":0}"#).usage?.input, 0)
        let request = try client.request(credential, messages: [turn, answer, turn])
        let body = String(decoding: try XCTUnwrap(request.httpBody), as: UTF8.self)
        XCTAssertFalse(body.contains("usage"))
        XCTAssertFalse(body.contains("prompt_tokens"))
        for bad in ["null", "{}", #"{"prompt_tokens":10}"#, #"{"prompt_tokens":true,"completion_tokens":2}"#,
                    #"{"prompt_tokens":2,"completion_tokens":-1}"#, #"{"prompt_tokens":2,"completion_tokens":3,"total_tokens":8}"#,
                    #"{"prompt_tokens":9223372036854775807,"completion_tokens":1}"#] {
            XCTAssertNil(try reply(bad).usage)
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

    @MainActor
    func testProviderHomeRestoresOnlyTheChosenCredentialForEachAccount() throws {
        let suite = "test.ai." + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        let one = ProviderHome.Scope(connectionID: UUID().uuidString, revision: UUID(), historyRevision: UUID())
        let two = ProviderHome.Scope(connectionID: UUID().uuidString, revision: UUID(), historyRevision: UUID())
        let first = DirectKeychain(connectionID: one.connectionID)
        let second = DirectKeychain(connectionID: two.connectionID)
        defer {
            try? first.delete()
            try? second.delete()
            defaults.removePersistentDomain(forName: suite)
        }
        let openAI = try DirectCredential(provider: .openAI, model: DirectProvider.openAI.example, key: key)
        let claude = try DirectCredential(provider: .claude, model: DirectProvider.claude.example, key: key)
        try first.save(openAI)
        try second.save(claude)
        let picker = ProviderHome(defaults: defaults)
        picker.update(one)
        let original = try XCTUnwrap(picker.available)
        picker.enter(original, draft: "Not for another account")
        picker.update(two, restore: true)
        XCTAssertNil(picker.active)
        picker.enter(try XCTUnwrap(picker.available))
        picker.setDraft("Late edit", for: original)
        XCTAssertFalse(picker.hasUnsavedChanges(in: two))
        XCTAssertEqual(picker.draft(for: original), "")
        let reopened = ProviderHome(defaults: defaults)
        reopened.update(.init(connectionID: one.connectionID, revision: UUID(), historyRevision: UUID()), restore: true)
        let restored = try XCTUnwrap(reopened.active)
        XCTAssertEqual(restored.credentialID, openAI.id)
        XCTAssertEqual(reopened.draft(for: restored), "")
        reopened.update(nil)
        XCTAssertNil(reopened.available)
        XCTAssertNil(reopened.active)
        reopened.update(two, restore: true)
        XCTAssertEqual(reopened.active?.credentialID, claude.id)
        reopened.leave()
        reopened.update(two, restore: true)
        XCTAssertNil(reopened.active)
        try first.save(claude)
        reopened.update(one, restore: true)
        XCTAssertNil(reopened.active)
        try first.delete()
        reopened.update(one, restore: true)
        XCTAssertNil(reopened.available)
    }

    @MainActor
    func testPaidFallbackDefersPairingAndRefreshesTheSharedProviderOnDismissal() throws {
        let id = UUID().uuidString
        let scope = ProviderHome.Scope(connectionID: id, revision: UUID(), historyRevision: UUID())
        let store = DirectKeychain(connectionID: id)
        defer { try? store.delete() }
        try store.save(DirectCredential(provider: .openAI, model: DirectProvider.openAI.example, key: key))
        let root = ProviderHome()
        let api = ProviderHome(transient: true)
        root.update(scope)
        api.update(scope)
        let source = try XCTUnwrap(api.available)
        api.enter(source, draft: "Unsent")
        root.presentFallback(api, in: scope)
        XCTAssertTrue(root.hasUnsavedChanges(in: scope))
        let url = try XCTUnwrap(URL(string: "startupbot://pair?address=mac.local&code=123456"))
        let invite = try XCTUnwrap(PairingInvite.parse(url))
        XCTAssertTrue(root.deferPairing(invite, in: scope))
        XCTAssertNil(root.pairingPrompt)
        let prompt = try XCTUnwrap(api.pairingPrompt)
        XCTAssertNil(api.resolvePairing(prompt, discard: false, in: scope))
        XCTAssertEqual(api.draft(for: source), "Unsent")
        api.setDraft("", for: source)
        api.setLocalChanges(true, for: source)
        XCTAssertTrue(root.deferPairing(invite, in: scope))
        XCTAssertEqual(api.resolvePairing(try XCTUnwrap(api.pairingPrompt), discard: true, in: scope), invite)
        api.leave()
        try store.delete()
        root.dismissFallback(api, in: scope)
        XCTAssertNil(root.available)
        XCTAssertFalse(root.hasUnsavedChanges(in: scope))
    }

    @MainActor
    func testLateFallbackDismissalNeverRestoresAnotherAccountOrRemovesNewWarning() throws {
        let id = UUID().uuidString
        let first = ProviderHome.Scope(connectionID: id, revision: UUID(), historyRevision: UUID())
        let second = ProviderHome.Scope(connectionID: id, revision: UUID(), historyRevision: UUID())
        let store = DirectKeychain(connectionID: id)
        defer { try? store.delete() }
        try store.save(DirectCredential(provider: .openAI, model: DirectProvider.openAI.example, key: key))
        let root = ProviderHome()
        let previous = ProviderHome(transient: true)
        root.update(first)
        previous.update(first)
        previous.enter(try XCTUnwrap(previous.available))
        root.presentFallback(previous, in: first)
        let replacement = try DirectCredential(provider: .openAI, model: DirectProvider.openAI.example, key: key + "-2")
        try store.save(replacement)
        root.dismissFallback(previous, in: first)
        XCTAssertEqual(root.available?.credentialID, replacement.id)
        XCTAssertNil(root.active)
        root.update(second)
        let current = ProviderHome(transient: true)
        current.update(second)
        current.enter(try XCTUnwrap(current.available), draft: "New")
        root.presentFallback(current, in: second)
        root.dismissFallback(previous, in: second)
        XCTAssertEqual(root.available?.scope, second)
        XCTAssertTrue(root.hasUnsavedChanges(in: second))
        XCTAssertFalse(root.hasUnsavedChanges(in: first))
    }

    @MainActor
    func testOldFallbackDoesNotReadTheNextAccountsKeyBeforeHomeRefreshes() throws {
        let oldID = UUID().uuidString, nextID = UUID().uuidString
        let old = ProviderHome.Scope(connectionID: oldID, revision: UUID(), historyRevision: UUID())
        let next = ProviderHome.Scope(connectionID: nextID, revision: UUID(), historyRevision: UUID())
        let oldStore = DirectKeychain(connectionID: oldID)
        let nextStore = DirectKeychain(connectionID: nextID)
        defer { try? oldStore.delete(); try? nextStore.delete() }
        try oldStore.save(DirectCredential(provider: .openAI, model: DirectProvider.openAI.example, key: key))
        let nextKey = try DirectCredential(provider: .openAI, model: DirectProvider.openAI.example, key: key + "-next")
        try nextStore.save(nextKey)
        let root = ProviderHome()
        let sheet = ProviderHome(transient: true)
        root.update(old)
        sheet.update(old)
        sheet.enter(try XCTUnwrap(sheet.available), draft: "Old")
        root.presentFallback(sheet, in: old)
        root.update(nil)
        root.dismissFallback(sheet, in: next)
        XCTAssertNil(root.available)
        XCTAssertFalse(root.hasUnsavedChanges(in: next))
        root.update(next)
        XCTAssertEqual(root.available?.credentialID, nextKey.id)
        XCTAssertNil(root.active)
    }

    @MainActor
    func testProviderDraftSurvivesReopeningOnlyForTheActiveSource() throws {
        let suite = UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        let id = UUID().uuidString
        let scope = ProviderHome.Scope(connectionID: id, revision: UUID(), historyRevision: UUID())
        let store = DirectKeychain(connectionID: id)
        defer {
            try? store.delete()
            defaults.removePersistentDomain(forName: suite)
        }
        try store.save(DirectCredential(provider: .openAI, model: DirectProvider.openAI.example, key: key))
        let home = ProviderHome(defaults: defaults)
        home.update(scope)
        let source = try XCTUnwrap(home.available)
        home.enter(source)
        home.setDraft("Unsent", for: source)
        XCTAssertTrue(home.hasUnsavedChanges(in: scope))
        XCTAssertFalse(home.pairingWouldDiscardChanges(in: scope))
        XCTAssertEqual(home.draft(for: source), "Unsent")
        home.update(scope)
        home.enter(source)
        XCTAssertEqual(home.draft(for: source), "Unsent")
        home.setDraft("", for: source)
        XCTAssertFalse(home.hasUnsavedChanges(in: scope))
        home.setLocalChanges(true, for: source)
        XCTAssertTrue(home.hasUnsavedChanges(in: scope))
        XCTAssertTrue(home.pairingWouldDiscardChanges(in: scope))
        XCTAssertFalse(home.pairingWouldDiscardChanges(in: nil))
        let url = try XCTUnwrap(URL(string: "startupbot://pair?address=mac.local&code=123456"))
        let invite = try XCTUnwrap(PairingInvite.parse(url))
        XCTAssertTrue(home.deferPairing(invite, in: scope))
        let cancelled = try XCTUnwrap(home.pairingPrompt)
        XCTAssertNil(home.resolvePairing(cancelled, discard: false, in: scope))
        XCTAssertNil(home.pairingPrompt)
        XCTAssertTrue(home.hasUnsavedChanges(in: scope))
        XCTAssertTrue(home.deferPairing(invite, in: scope))
        let accepted = try XCTUnwrap(home.pairingPrompt)
        XCTAssertNil(home.resolvePairing(cancelled, discard: true, in: scope))
        let otherURL = try XCTUnwrap(URL(string: "startupbot://pair?address=other.local&code=654321"))
        let newer = try XCTUnwrap(PairingInvite.parse(otherURL))
        XCTAssertTrue(home.deferPairing(newer, in: scope))
        XCTAssertEqual(home.resolvePairing(accepted, discard: true, in: scope), newer)
        XCTAssertNil(home.resolvePairing(accepted, discard: true, in: scope))
        home.setDraft("Discard", for: source)
        home.leave()
        home.enter(source)
        XCTAssertFalse(home.hasUnsavedChanges(in: scope))
        XCTAssertFalse(home.pairingWouldDiscardChanges(in: scope))
        XCTAssertFalse(home.deferPairing(invite, in: scope))
        for changed in [
            ProviderHome.Scope(connectionID: id, revision: UUID(), historyRevision: scope.historyRevision),
            ProviderHome.Scope(connectionID: id, revision: scope.revision, historyRevision: UUID())
        ] {
            home.setDraft("Private", for: source)
            XCTAssertFalse(home.hasUnsavedChanges(in: changed))
            home.update(changed, restore: true)
            let current = try XCTUnwrap(home.active)
            home.setDraft("Late edit", for: source)
            XCTAssertEqual(home.draft(for: current), "")
            XCTAssertFalse(home.hasUnsavedChanges(in: changed))
            home.update(scope, restore: true)
            XCTAssertEqual(home.draft(for: source), "")
        }
        home.setDraft("Private", for: source)
        home.update(nil)
        home.update(scope, restore: true)
        XCTAssertFalse(home.hasUnsavedChanges(in: scope))
        home.setDraft("Old key", for: source)
        try store.save(DirectCredential(provider: .openAI, model: DirectProvider.openAI.example, key: key + "2"))
        home.update(scope)
        home.enter(try XCTUnwrap(home.available))
        home.setDraft("Old key", for: source)
        XCTAssertFalse(home.hasUnsavedChanges(in: scope))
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

final class DirectCatalogTests: XCTestCase {
    private let key = "fixture-fake-key"
    private let client = DirectChatTransport()
    private let turn = DirectMessage(fromUser: true, text: "Hello")

    func testAllProviderListsKeepKeysOnTheirFixedOriginAndRejectOtherModes() async throws {
        for provider in DirectProvider.allCases {
            let secret = "fixture-only-secret"
            let credential = try DirectCredential(provider: provider, model: provider.example, key: secret)
            let items = try await DirectModelCatalog.collect(credential) { request in
                XCTAssertEqual(request.httpMethod, "GET")
                XCTAssertNil(request.httpBody)
                let url = try XCTUnwrap(request.url)
                XCTAssertEqual(url.host, URL(string: provider.endpoint)?.host)
                XCTAssertEqual(url.scheme, "https")
                XCTAssertNil(url.query)
                XCTAssertTrue(url.path.hasSuffix(provider == .openRouter ? "/models/user" : provider == .grok ? "/language-models" : "/models"))
                XCTAssertFalse(url.absoluteString.contains(secret))
                XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), provider == .claude ? nil : "Bearer " + secret)
                return Data(#"{"data":[{"id":"text-fast"},{"id":"speech-only"},{"id":"text-fast"},{"id":"foreign","output_modalities":["audio"]},{"id":"fixture-only-secret"},{"id":"https://example.org"}]}"#.utf8)
            }
            XCTAssertEqual(items, ["text-fast"])
        }
    }

    func testListedChatIDsSurviveARefreshIncludingInstructModels() async throws {
        for provider in DirectProvider.allCases {
            let credential = try DirectCredential(provider: provider, model: provider.example, key: "fixture-only-secret")
            let models = try await DirectModelCatalog.collect(credential) { _ in
                try JSONSerialization.data(withJSONObject: ["data": provider.models.map { ["id": $0] }])
            }
            XCTAssertEqual(Set(models), Set(provider.models))
        }
    }

    func testResponsesOnlyModelsStayEditableButCannotReceiveChatCompletions() async throws {
        let saved = try DirectCredential(provider: .openAI, model: "gpt-5.4-pro", key: key)
        let ids = try await DirectModelCatalog.collect(saved) { _ in
            Data(#"{"data":[{"id":"gpt-5.4-pro"},{"id":"o3-pro-2025-06-10"},{"id":"gpt-5.4-mini"}]}"#.utf8)
        }
        XCTAssertEqual(ids, ["gpt-5.4-mini"])
        XCTAssertFalse(DirectProvider.openAI.models.contains(saved.model))
        for id in ["gpt-5.2-pro", "gpt-5.4-PRO-2026-01-01", "ft:gpt-5.4-pro:org:custom"] {
            let credential = try DirectCredential(provider: .openAI, model: id, key: key)
            XCTAssertFalse(credential.provider.supportsChat(id))
            XCTAssertThrowsError(try client.request(credential, messages: [turn]))
        }
        XCTAssertTrue(DirectProvider.openAI.supportsChat("ft:gpt-5.4-mini:some-pro:custom"))
        XCTAssertTrue(DirectProvider.gemini.supportsChat("gemini-3-pro"))
        XCTAssertTrue(DirectProvider.openRouter.supportsChat("openai/gpt-5.4-pro"))
    }

    func testEveryProviderAppliesTheSamePolicyOfflineAndAfterRefresh() async throws {
        struct Cases: Decodable { let keep: [String]; let drop: [String] }
        let url = try XCTUnwrap(Bundle(for: DirectCatalogTests.self).url(forResource: "direct-chat-cases", withExtension: "json"))
        let cases = try JSONDecoder().decode([String: Cases].self, from: Data(contentsOf: url))
        XCTAssertEqual(cases.count, DirectProvider.allCases.count)
        for provider in DirectProvider.allCases {
            let sample = try XCTUnwrap(cases[provider == .claude ? "anthropic" : provider.rawValue.lowercased()])
            let keep = sample.keep + ["future-chat"]
            let credential = try DirectCredential(provider: provider, model: provider.example, key: key)
            let result = try await DirectModelCatalog.collect(credential) { _ in
                try JSONSerialization.data(withJSONObject: ["data": (keep + sample.drop).map { ["id": $0] }])
            }
            XCTAssertEqual(Set(result), Set(keep), provider.rawValue)
            for id in keep + sample.drop {
                let stored = try DirectCredential(provider: provider, model: id, key: key)
                if keep.contains(id) {
                    XCTAssertNoThrow(try client.request(stored, messages: [turn]), id)
                } else {
                    XCTAssertThrowsError(try client.request(stored, messages: [turn]), id)
                }
            }
        }
    }

    func testCatalogRoutesAliasesAndNonChatMetadata() async throws {
        func read(_ provider: DirectProvider, _ data: String) async throws -> [String] {
            let credential = try DirectCredential(provider: provider, model: provider.example, key: key)
            return try await DirectModelCatalog.collect(credential) { _ in Data(data.utf8) }
        }
        let rows = #"[{"id":"small","aliases":["latest","latest"]},{"id":"old","archived":true,"aliases":["v1"]},{"id":"embedder","capabilities":{"completion_chat":false}},{"id":"speech-only","aliases":["bad"]}]"#
        for data in [rows, #"{"data":\#(rows)}"#] {
            let models = try await read(.mistral, data)
            XCTAssertEqual(models, ["latest", "small"])
        }
        let mistral = try DirectCredential(provider: .mistral, model: "small", key: key)
        let body = #"{"choices":[{"message":{"content":[{"type":"thinking","text":"private"},{"type":"text","text":"OK"}]},"finish_reason":"stop"}]}"#
        XCTAssertEqual(try client.reply(Data(body.utf8), status: 200, credential: mistral).text, "OK")
        let grok = try await read(.grok, #"{"models":[{"id":"one","aliases":["a","a","conflict"],"input_modalities":["PROMPT_MODALITY_TEXT"],"output_modalities":["SAMPLER_MODALITY_TEXT"]},{"id":"two","aliases":["conflict"]}]}"#)
        XCTAssertEqual(grok, ["a", "one", "two"])
        let gemini = try await read(.gemini, #"{"models":[{"name":"models/flash","supportedGenerationMethods":["generateContent"]},{"name":"models/not-chat","supportedGenerationMethods":["embedContent"]}]}"#)
        XCTAssertEqual(gemini, ["flash"])
        let routed = try await read(.openRouter, #"{"data":[{"id":"a/pro","supported_endpoints":["/v1/chat/completions"]},{"id":"a/b","supported_endpoints":["/v1/responses"]},{"id":"a/c","architecture":{"output_modalities":["audio"]}}]}"#)
        XCTAssertEqual(routed, ["a/pro"])
    }

    func testMalformedCatalogDoesNotReplaceTheLastGoodList() async throws {
        let credential = try DirectCredential(provider: .openAI, model: "good", key: key)
        var catalog = DirectModelCatalog(list: ["good"])
        for row in [#"{"id":null}"#, #"{"id":4}"#, #"{"name":"not-an-id"}"#, #"{"id":""}"#,
                    #"{"id":"bad id"}"#, #"{"id":"new-chat","supported_endpoints":"responses"}"#] {
            do {
                let result = try await DirectModelCatalog.collect(credential) { _ in Data(#"{"data":[\#(row)]}"#.utf8) }
                catalog.replace(result)
                XCTFail("Accepted malformed model")
            } catch {
                XCTAssertEqual(catalog.list, ["good"])
            }
        }
    }

    func testModelRejectionTriggersDiscoveryWithoutResendingTheMessage() throws {
        let credential = try DirectCredential(provider: .openAI, model: "good", key: key)
        for status in [400, 401, 403, 404, 410, 422] {
            XCTAssertThrowsError(try client.reply(Data(), status: status, credential: credential)) {
                XCTAssertEqual($0 as? DirectChatError, status == 401 ? .rejected : .refreshModels)
            }
        }
    }


    func testCatalogUpdatesReplaceRetiredSelectionsAndPreserveOnlyCurrentModels() async throws {
        let saved = try DirectCredential(provider: .openAI, model: "old-chat", key: "fixture-only-secret")
        let now = Date(timeIntervalSince1970: 10000)
        var catalog = DirectModelCatalog()
        XCTAssertTrue(catalog.needsRefresh(at: now))
        catalog.replace(["old-chat"], at: now)
        XCTAssertFalse(catalog.needsRefresh(at: now.addingTimeInterval(899)))
        XCTAssertTrue(catalog.needsRefresh(at: now.addingTimeInterval(900)))
        catalog.invalidate()
        XCTAssertTrue(catalog.needsRefresh(at: now))
        XCTAssertEqual(catalog.list, ["old-chat"])
        let updated = try await DirectModelCatalog.collect(saved) { _ in
            Data(#"{"data":[{"id":"old-chat","status":"retired"},{"id":"new-chat"},{"id":"closed","active":false}]}"#.utf8)
        }
        catalog.replace(updated)
        XCTAssertEqual(catalog.options(.openAI), ["new-chat"])
        XCTAssertFalse(catalog.canChoose(saved.model))
        XCTAssertTrue(catalog.canChoose("new-chat"))
        XCTAssertEqual(saved.model, "old-chat")
        let empty = try await DirectModelCatalog.collect(saved) { _ in Data(#"{"data":[]}"#.utf8) }
        catalog.replace(empty)
        XCTAssertTrue(catalog.options(.openAI).isEmpty)
        XCTAssertFalse(catalog.canChoose("new-chat"))
    }

    func testEveryPageIsIncludedAndAnInvalidCursorStopsLoading() async throws {
        let credential = try DirectCredential(provider: .openAI, model: "chat", key: "fixture-only-secret")
        var calls = 0
        let ids = try await DirectModelCatalog.collect(credential) { request in
            calls += 1
            if calls == 1 { return Data(#"{"data":[{"id":"fast"}],"has_more":true,"last_id":"fast"}"#.utf8) }
            XCTAssertEqual(request.url?.absoluteString, "https://api.openai.com/v1/models?after=fast")
            return Data(#"{"data":[{"id":"quick"},{"id":"fast"}]}"#.utf8)
        }
        XCTAssertEqual(ids, ["fast", "quick"])
        let catalog = DirectModelCatalog(list: ids)
        XCTAssertEqual(catalog.options(.openAI), ["fast","quick"])
        XCTAssertFalse(DirectModelCatalog(list: []).canChoose(""))
        XCTAssertFalse(DirectModelCatalog(list: []).canChoose("fast"))
        XCTAssertFalse(catalog.canChoose("old"))
        XCTAssertFalse(catalog.canChoose(""))
        XCTAssertFalse(catalog.canChoose(" retired "))
        XCTAssertTrue(catalog.canChoose(" fast "))
        XCTAssertTrue(catalog.canChoose("fast"))
        XCTAssertFalse(DirectModelCatalog(list: []).canChoose("fast"))
        do {
            _ = try await DirectModelCatalog.collect(credential) { _ in
                Data(#"{"data":[{"id":"loop"}],"has_more":true,"last_id":"loop"}"#.utf8)
            }
            XCTFail("Cursor repeated")
        } catch DirectChatError.failed {}
    }
}

extension DirectChatTests {
    @MainActor
    func testOpenRouterHintNeedsConfirmationForEachLogin() async throws {
        let suite = UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let previous = ProviderHome.Scope(connectionID: UUID().uuidString, revision: UUID(), historyRevision: UUID())
        let login = ProviderHome.Scope(connectionID: previous.connectionID, revision: UUID(), historyRevision: previous.historyRevision)
        let other = ProviderHome.Scope(connectionID: UUID().uuidString, revision: UUID(), historyRevision: UUID())
        let home = ProviderHome(defaults: defaults)
        home.setRouterConnected(true, for: previous)
        XCTAssertTrue(home.routerConnected(for: previous))
        XCTAssertFalse(home.routerConnected(for: login))
        let reopened = ProviderHome(defaults: defaults)
        XCTAssertFalse(reopened.routerConnected(for: previous))
        await reopened.refreshRouterIfNeeded(for: other, isCurrent: { true }, account: {
            XCTFail("No hint for this account")
            return ""
        }, status: { _ in false })
        await reopened.refreshRouterIfNeeded(for: login, isCurrent: { true }, account: { "owner" },
                                             status: { _ in throw URLError(.notConnectedToInternet) })
        XCTAssertFalse(reopened.routerConnected(for: login))
        await reopened.refreshRouterIfNeeded(for: login, isCurrent: { true }, account: { "owner" }) { owner in
            XCTAssertEqual(owner, "owner")
            return true
        }
        XCTAssertTrue(reopened.routerConnected(for: login))
        await reopened.refreshRouterIfNeeded(for: login, isCurrent: { true }, account: {
            XCTFail("Already confirmed for this login")
            return ""
        }, status: { _ in false })
        reopened.update(nil)
        XCTAssertFalse(reopened.routerConnected(for: login))
    }

    @MainActor
    func testLateOpenRouterResultsCannotOverrideAChangedSessionOrManualChoice() async throws {
        let suite = UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let login = ProviderHome.Scope(connectionID: UUID().uuidString, revision: UUID(), historyRevision: UUID())
        let home = ProviderHome(defaults: defaults)
        home.setRouterConnected(true, for: login)
        home.update(nil)
        var current = true
        await home.refreshRouterIfNeeded(for: login, isCurrent: { current }, account: {
            current = false
            return "owner"
        }, status: { _ in XCTFail("Account changed before status request"); return true })
        XCTAssertFalse(home.routerConnected(for: login))
        await home.refreshRouterIfNeeded(for: login, isCurrent: { true }, account: { "owner" }) { _ in
            home.update(nil)
            return true
        }
        XCTAssertFalse(home.routerConnected(for: login))
        await home.refreshRouterIfNeeded(for: login, isCurrent: { true }, account: { "owner" }) { _ in
            home.setRouterConnected(false, for: login)
            return true
        }
        XCTAssertFalse(home.routerConnected(for: login))
        await home.refreshRouterIfNeeded(for: login, isCurrent: { true }, account: {
            XCTFail("Disconnection should clear the hint")
            return ""
        }, status: { _ in false })
    }
}
