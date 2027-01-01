import Foundation
import XCTest
@testable import CompanionCore

private final class PlusRequestStub: URLProtocol {
    static let origin = "https://mobile.example.invalid"
    static var state = ""
    static var account = "synthetic"
    static var stream = ""
    static var replaceAccountOnHandoff = false
    static var grantCode = 200
    static var timeoutNextStatus = false
    static var requests: [URLRequest] = []
    static var payloads: [[String: Any]] = []

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let url = request.url!
        XCTAssertEqual(url.absoluteString, Self.origin + url.path)
        XCTAssertNil(request.value(forHTTPHeaderField: "Cookie"))
        XCTAssertNil(request.value(forHTTPHeaderField: "Origin"))
        var mime = "application/json", status = 200
        let data: String
        if url.path == "/.well-known/openmausbot/environment" {
            XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"))
            data = #"{"environmentId":"startupbot-mobile:\#(Self.origin)","label":"Mobile"}"#
        } else if url.path == "/api/mobile-history" {
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer sb_mobile_fixture")
            data = #"{"account":"\#(Self.account)","historyGeneration":7}"#
        } else {
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-StartupBot-History-Generation"), "7")
            Self.requests.append(request)
            XCTAssertEqual(request.httpMethod, "POST")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer sb_mobile_fixture")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
            var payload = request.httpBody ?? Data()
            if payload.isEmpty, let stream = request.httpBodyStream {
                stream.open()
                defer { stream.close() }
                var buffer = [UInt8](repeating: 0, count: 1024)
                while stream.hasBytesAvailable {
                    let count = stream.read(&buffer, maxLength: buffer.count)
                    if count <= 0 { break }
                    payload.append(buffer, count: count)
                }
            }
            let body = (try? JSONSerialization.jsonObject(with: payload)) as? [String: Any]
            XCTAssertLessThanOrEqual(payload.count, body?["attachments"] == nil ? 64 * 1024 : 9_000_000)
            XCTAssertNotNil(body)
            Self.payloads.append(body ?? [:])
            switch url.path {
            case "/api/mobile-plan/handoff":
                XCTAssertEqual(request.value(forHTTPHeaderField: "Cache-Control"), "no-store")
                XCTAssertEqual(request.cachePolicy, .reloadIgnoringLocalCacheData)
                status = Self.grantCode
                data = Self.state
                if Self.replaceAccountOnHandoff { Self.account = "another" }
            case "/api/mobile-plan/status":
                XCTAssertEqual(payload, Data("{}".utf8))
                if Self.timeoutNextStatus {
                    Self.timeoutNextStatus = false
                    client?.urlProtocol(self, didFailWithError: URLError(.timedOut))
                    return
                }
                data = Self.state
                status = Self.grantCode
            case "/api/mobile-plan/draft":
                if body?["prepare"] as? Bool == true {
                    data = #"{"prepared":true}"#
                } else {
                    mime = "application/x-ndjson"
                    data = Self.stream
                }
            default:
                XCTFail("unexpected route")
                data = "{}"
            }
            XCTAssertEqual(request.value(forHTTPHeaderField: "Accept"), mime)
        }
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil,
                                      headerFields: ["Content-Type": mime + "; charset=utf-8"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        let bytes = Data(data.utf8)
        if let split = bytes.firstIndex(of: 0xf0) {
            client?.urlProtocol(self, didLoad: bytes.prefix(split + 1))
            client?.urlProtocol(self, didLoad: bytes.dropFirst(split + 1))
        } else { client?.urlProtocol(self, didLoad: bytes) }
        client?.urlProtocolDidFinishLoading(self)
    }
}

final class MobilePlusTests: XCTestCase {
    private func fixtureJPEG(edge: Int) -> Data {
        let hi = UInt8(edge >> 8)
        let lo = UInt8(edge & 255)
        return Data([255,216,255,192,0,11,8,hi,lo,hi,lo,1,1,17,0,255,218,0,8,1,1,0,0,63,0,192,255,217])
    }

    private let model = "deepseek/deepseek-v4-flash"
    private let available = #"{"ready":true,"plan":"plus","models":["openrouter/auto","deepseek/deepseek-v4-flash","openrouter/auto"],"ends":4102444800000,"next":4070908800000,"remaining":83.25,"reconciling":true,"receiptReview":false,"settling":false}"#
    private let answer = "{\"text\":\"Hi \"}\n{\"text\":\"🌿\"}\n{\"done\":true}\n"

    override func setUp() {
        super.setUp()
        PlusRequestStub.state = available
        PlusRequestStub.replaceAccountOnHandoff = false
        PlusRequestStub.account = "synthetic"
        PlusRequestStub.grantCode = 200
        PlusRequestStub.timeoutNextStatus = false
        PlusRequestStub.stream = answer
        PlusRequestStub.requests = []
        PlusRequestStub.payloads = []
    }

    private func makeClient(_ token: String = "sb_mobile_fixture", bound: Bool = true) throws -> CompanionClient {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [PlusRequestStub.self]
        var connection = try XCTUnwrap(Connection.parse(PlusRequestStub.origin))
        connection.serverEnvironmentId = "startupbot-mobile:" + (bound ? PlusRequestStub.origin : "https://other.example.invalid")
        return CompanionClient(connection: connection, token: token, session: URLSession(configuration: config))
    }

    private func grant(_ client: CompanionClient) async throws -> MobilePlusPlan {
        let status = try await client.mobilePlusStatus(beforeDispatch: {})
        return try XCTUnwrap(status)
    }

    func testPendingUpgradeKeepsOneTimePlusGrantUntilTheServerConfirmsPro() async throws {
        let client = try makeClient()
        let active = #"{"ready":true,"plan":"plus","autoRenew":false,"models":["openrouter/auto"],"remaining":75,"ends":4102444800000}"#
        PlusRequestStub.state = active
        let original = try await grant(client)
        PlusRequestStub.state = String(active.dropLast()) + #","pendingUpgrade":"pro"}"#
        guard case let .active(billing) = try await client.mobileBillingStatus(beforeDispatch: {}) else {
            return XCTFail("A pending purchase displaced the active plan")
        }
        XCTAssertEqual(billing.pendingUpgrade, .pro)
        XCTAssertEqual(billing.displayName, "Startup AI Plus")
        XCTAssertEqual(billing.remaining, 75)
        XCTAssertTrue(billing.canSend)
        XCTAssertTrue(billing.canPrepare)
        XCTAssertTrue(billing.sharesHistory(with: original))
        let chat = try await grant(client)
        XCTAssertEqual(chat, original)
        XCTAssertNil(chat.pendingUpgrade)
        XCTAssertTrue(chat.canSend)
        XCTAssertEqual(chat.models, original.models)
        let prepared = try await client.prepareMobilePlus(chat, model: "openrouter/auto", beforeDispatch: {})
        XCTAssertTrue(prepared)
        PlusRequestStub.state = active.replacingOccurrences(of: "plus", with: "pro")
        let paid = try await grant(client)
        XCTAssertEqual(paid.displayName, "Startup AI Pro")
        XCTAssertNil(paid.pendingUpgrade)
        XCTAssertFalse(paid.sharesHistory(with: original))
    }

    func testMonthlyPaymentOnlyResumesOneVerifiedUpgradeWhileChatWaits() async throws {
        let client = try makeClient()
        let scope = String(repeating: "c", count: 64)
        let base = #"{"ready":true,"models":["openrouter/auto"],"remaining":75,"ends":4102444800000,"plan":"plus","chatScope":"\#(scope)","autoRenew":true,"settling":true,"reconciling":true,"receiptReview":false,"resumeUpgrade":"pro","allowedTiers":["pro"]}"#
        for body in [base, base.replacingOccurrences(of: "[\"pro\"]", with: "[]"),
                     base.replacingOccurrences(of: "pro", with: "starter"),
                     base.replacingOccurrences(of: "false", with: "true")] {
            PlusRequestStub.state = body
            guard case let .active(view) = try await client.mobileBillingStatus(beforeDispatch: {}) else {
                return XCTFail("Missing current grant")
            }
            XCTAssertEqual(view.pendingUpgrade, body == base ? .pro : nil)
            XCTAssertEqual(view.displayName, "Startup AI Plus")
            XCTAssertTrue(view.settling)
        }
    }

    func testAllowedTiersNeverInvalidatePassOrSubscriptionChat() async throws {
        let client = try makeClient()
        let scope = String(repeating: "c", count: 64)
        let restrictions: [(String, [StartupBotPlanTier])] = [
            (#"["pro"]"#, [.pro]), ("[]", []), (#"["starter"]"#, [.starter]),
            (#"["starter","pro"]"#, []), (#"["Pro"]"#, []), (#"["billing"]"#, []),
            (#""pro""#, []), ("null", []), ("[1]", [])
        ]
        for fields in [#""plan":"plus","autoRenew":false"#, #""plan":"pro","autoRenew":false"#,
                       #""plan":"pro","autoRenew":true,"chatScope":"\#(scope)""#] {
            let base = #"{"ready":true,"models":["openrouter/auto"],"remaining":75,"ends":4102444800000,\#(fields)"#
            PlusRequestStub.state = base + "}"
            guard case let .active(unrestricted) = try await client.mobileBillingStatus(beforeDispatch: {}) else {
                return XCTFail("Missing paid grant")
            }
            XCTAssertNil(unrestricted.allowedTiers)
            let original = try await grant(client)
            for (raw, expected) in restrictions {
                PlusRequestStub.state = base + #","allowedTiers":\#(raw)}"#
                guard case let .active(billing) = try await client.mobileBillingStatus(beforeDispatch: {}) else {
                    return XCTFail("Tier restrictions removed a paid grant")
                }
                XCTAssertEqual(billing.allowedTiers, expected, raw)
                XCTAssertEqual(billing.autoRenew, original.autoRenew)
                XCTAssertTrue(billing.sharesHistory(with: original))
                XCTAssertTrue(billing.canSend)
                let chat = try await grant(client)
                XCTAssertEqual(chat, original)
            }
        }
    }

    func testOnlyHigherValidTiersOnOneTimeGrantsCanResumeAnUpgrade() async throws {
        let client = try makeClient()
        let base = #"{"ready":true,"plan":"plus","models":["openrouter/auto"],"remaining":75,"ends":4102444800000"#
        for tier in ["starter", "plus", "billing", "credits", "PRO", "invalid"] {
            PlusRequestStub.state = base + #","autoRenew":false,"pendingUpgrade":"\#(tier)"}"#
            guard case let .active(plan) = try await client.mobileBillingStatus(beforeDispatch: {}) else {
                return XCTFail("An invalid upgrade displaced Plus")
            }
            XCTAssertNil(plan.pendingUpgrade)
            XCTAssertTrue(plan.canSend)
        }
        let scope = String(repeating: "a", count: 64)
        for extra in ["", #","autoRenew":true"#, #","autoRenew":false,"chatScope":"\#(scope)""#] {
            PlusRequestStub.state = base + extra + #","pendingUpgrade":"pro"}"#
            guard case let .active(plan) = try await client.mobileBillingStatus(beforeDispatch: {}) else {
                return XCTFail("An invalid upgrade displaced the existing grant")
            }
            XCTAssertNil(plan.pendingUpgrade)
            XCTAssertTrue(plan.canSend)
        }
        for flag in ["settling", "reconciling", "receiptReview", "pending", "review"] {
            PlusRequestStub.state = base + #","autoRenew":false,"pendingUpgrade":"pro","\#(flag)":true}"#
            guard case let .active(plan) = try await client.mobileBillingStatus(beforeDispatch: {}) else {
                return XCTFail("An unverified upgrade displaced Plus")
            }
            XCTAssertNil(plan.pendingUpgrade)
        }
        PlusRequestStub.state = base.replacingOccurrences(of: "plus", with: "starter") + #","autoRenew":false,"pendingUpgrade":"pro"}"#
        guard case let .active(starter) = try await client.mobileBillingStatus(beforeDispatch: {}) else {
            return XCTFail("An invalid pass conversion displaced Starter")
        }
        XCTAssertNil(starter.pendingUpgrade)
    }

    func testResumableCheckoutUsesOneStatusRequestWithoutGrantingChat() async throws {
        let client = try makeClient()
        for tier in StartupBotPlanTier.allCases {
            PlusRequestStub.state = #"{"ready":false,"resumePlan":"\#(tier.rawValue)"}"#
            let count = PlusRequestStub.requests.count
            let billing = try await client.mobileBillingStatus(beforeDispatch: {})
            XCTAssertEqual(billing, .resume(tier))
            XCTAssertEqual(PlusRequestStub.requests.count, count + 1)
            let chat = try await client.mobilePlusStatus(beforeDispatch: {})
            XCTAssertNil(chat)
        }
        XCTAssertTrue(PlusRequestStub.requests.allSatisfy { $0.url?.path == "/api/mobile-plan/status" })
    }

    func testResumableCheckoutRejectsUnknownOrConflictingState() async throws {
        let client = try makeClient()
        for invalid in [
            #"{"ready":false,"resumePlan":"Starter"}"#, #"{"ready":false,"resumePlan":"billing"}"#,
            #"{"ready":false,"resumePlan":"credits"}"#, #"{"ready":false,"resumePlan":"plus","review":true}"#,
            #"{"ready":false,"resumePlan":"plus","paid":true}"#,
            String(available.dropLast()) + #","resumePlan":"plus"}"#
        ] {
            PlusRequestStub.state = invalid
            do { _ = try await client.mobileBillingStatus(beforeDispatch: {}); XCTFail("Unexpected checkout") }
            catch let error as URLError { XCTAssertEqual(error.code, .cannotParseResponse) }
        }
        PlusRequestStub.state = #"{"ready":false}"#
        let inactive = try await client.mobileBillingStatus(beforeDispatch: {})
        XCTAssertEqual(inactive, .inactive)
    }

    func testBillingHandoffOnlyUsesSignedInMobileSessionAndApprovedTargets() async throws {
        let client = try makeClient()
        let code = String(repeating: "0123456789abcdef", count: 4)
        PlusRequestStub.state = #"{"code":"\#(code)"}"#
        let tiers = StartupBotPlanTier.allCases
        XCTAssertEqual(tiers.map(\.monthlyUSD), [10, 20, 50, 100, 200, 500])
        XCTAssertEqual(tiers.map(\.rawValue), ["starter", "plus", "pro", "super", "max", "ultra"])
        for target in tiers.map(MobileBillingTarget.plan) + [.credits, .billing] {
            for (locale, language) in [("vi_VN", "vi"), ("en_US", "en"), ("de", "en")] {
                let url = try await client.mobileBillingHandoff(target, locale: Locale(identifier: locale), beforeDispatch: {})
                XCTAssertEqual(url.absoluteString, "https://app.startupbot.ai/billing/handoff#" + code)
                XCTAssertEqual(PlusRequestStub.payloads.last as? [String: String], ["target": target.identifier, "lang": language])
            }
        }
        XCTAssertEqual(PlusRequestStub.requests.count, 24)
        XCTAssertTrue(PlusRequestStub.requests.allSatisfy { $0.url?.path == "/api/mobile-plan/handoff" })
    }

    func testBillingHandoffRejectsInvalidResponsesAndAccountReplacement() async throws {
        let client = try makeClient()
        let code = String(repeating: "a", count: 64)
        for invalid in ["", String(code.dropFirst()), code + "a", code.uppercased(), code + "?token", String(repeating: "g", count: 64)] {
            PlusRequestStub.state = #"{"code":"\#(invalid)"}"#
            do { _ = try await client.mobileBillingHandoff(.billing, locale: .current, beforeDispatch: {}); XCTFail("Invalid code") }
            catch let error as URLError { XCTAssertEqual(error.code, .cannotParseResponse) }
        }
        PlusRequestStub.state = #"{"code":"\#(code)","url":"https://other.invalid/"}"#
        do { _ = try await client.mobileBillingHandoff(.credits, locale: .current, beforeDispatch: {}); XCTFail("Unexpected fields") }
        catch let error as URLError { XCTAssertEqual(error.code, .cannotParseResponse) }
        PlusRequestStub.state = #"{"code":"\#(code)"}"#
        PlusRequestStub.grantCode = 403
        do { _ = try await client.mobileBillingHandoff(.credits, locale: .current, beforeDispatch: {}); XCTFail("Rejected account") }
        catch let error as URLError { XCTAssertEqual(error.code, .badServerResponse) }
        PlusRequestStub.grantCode = 200
        PlusRequestStub.replaceAccountOnHandoff = true
        do { _ = try await client.mobileBillingHandoff(.plan(.plus), locale: .current, beforeDispatch: {}); XCTFail("Stale account") }
        catch is CancellationError {}
    }

    func testBillingHandoffDoesNotDispatchWithUnboundOrRevokedSession() async throws {
        for client in [try makeClient("paired"), try makeClient(bound: false)] {
            do { _ = try await client.mobileBillingHandoff(.billing, locale: .current, beforeDispatch: {}); XCTFail("Unbound session") }
            catch APIError.badURL {}
        }
        let client = try makeClient()
        do {
            _ = try await client.mobileBillingHandoff(.plan(.pro), locale: .current) { throw CancellationError() }
            XCTFail("Revoked session")
        } catch is CancellationError {}
        XCTAssertTrue(PlusRequestStub.requests.isEmpty)
    }

    func testScopedCreditAtZeroAllowsSendingOnlyWithoutAHold() async throws {
        let client = try makeClient()
        let scope = String(repeating: "a", count: 64)
        let base = #"{"ready":true,"plan":"plus","models":["openrouter/auto"],"ends":4102444800000,"remaining":0,"creditAvailable":true"#
        PlusRequestStub.state = base + "}"
        let unscoped = try await grant(client)
        XCTAssertFalse(unscoped.canSend)
        let scoped = base + #","chatScope":"\#(scope)""#
        PlusRequestStub.state = scoped + "}"
        let paid = try await grant(client)
        XCTAssertTrue(paid.canSend)
        XCTAssertEqual(paid.remaining, 0)
        for flag in ["settling", "pending", "review", "receiptReview", "reconciling", "exhausted"] {
            PlusRequestStub.state = scoped + #","\#(flag)":true}"#
            let held = try await grant(client)
            XCTAssertFalse(held.canSend, flag)
            XCTAssertFalse(held.hasConfirmedExhaustion(at: .now), flag)
        }
    }

    func testPositiveBalanceDoesNotOverridePaymentHolds() async throws {
        let client = try makeClient()
        let before = try await grant(client)
        let missing = available.replacingOccurrences(of: #""receiptReview":false,"#, with: "")
        for flag in ["pending", "review", "receiptReview", "missing"] {
            if flag == "receiptReview" {
                PlusRequestStub.state = String(missing.dropLast()) + #","receiptReview":true}"#
            } else {
                PlusRequestStub.state = flag == "missing" ? missing : String(available.dropLast()) + #","\#(flag)":true}"#
            }
            let status = try await grant(client)
            XCTAssertFalse(status.canSend, flag)
            XCTAssertEqual(status.receiptReview, flag == "receiptReview", flag)
            XCTAssertTrue(before.sharesHistory(with: status), flag)
            XCTAssertTrue(status.settling || status.receiptReview, flag)
        }
    }

    private func answered(_ response: MobilePlusResponse) throws -> MobilePlusTurn {
        guard case .answer(let turn) = response else {
            XCTFail("Expected an answer")
            throw URLError(.cannotParseResponse)
        }
        return turn
    }

    func testReplacementWithIdenticalTierAndEndDateCannotReuseHistoryOrDraft() async throws {
        let client = try makeClient()
        func offer(_ scope: String) {
            PlusRequestStub.state = String(available.dropLast()) + #","chatScope":"\#(scope)"}"#
        }
        let first = String(repeating: "a", count: 64)
        offer(first)
        let original = try await grant(client)
        let refreshed = try await grant(client)
        XCTAssertTrue(original.sharesHistory(with: refreshed))
        XCTAssertFalse(original.canPrepare)
        let count = PlusRequestStub.payloads.count
        let prepared = try await client.prepareMobilePlus(original, model: model, beforeDispatch: {})
        XCTAssertFalse(prepared)
        XCTAssertEqual(PlusRequestStub.payloads.count, count)
        let response = try await client.sendMobilePlus(original, model: model, text: "Hi", id: UUID(),
                                                        history: [], beforeDispatch: {}, onText: { _ in })
        let turn = try answered(response)
        XCTAssertEqual(PlusRequestStub.payloads.last?["chatScope"] as? String, first)
        let draft = try XCTUnwrap(MobilePlusDraft(owner: original, text: "Next", files: [], model: model,
            pending: nil, dispatched: false, turns: [turn], importFailed: false, limitNotice: nil))
        XCTAssertNotNil(draft.verified(for: refreshed))
        offer(String(repeating: "b", count: 64))
        let replacement = try await grant(client)
        XCTAssertFalse(original.sharesHistory(with: replacement))
        XCTAssertNil(draft.verified(for: replacement))
        let request = MobilePlusOperation.draft(replacement, model, "Next", UUID(), [turn], [])
        XCTAssertThrowsError(try request.body(sessionID: client.plusSessionID))
        offer(String(repeating: "A", count: 64))
        do { _ = try await grant(client); XCTFail("Accepted a malformed scope") }
        catch let error as URLError { XCTAssertEqual(error.code, .cannotParseResponse) }
        PlusRequestStub.state = available
        let legacy = try await grant(client)
        XCTAssertFalse(replacement.sharesHistory(with: legacy))
    }

    func testPaidHomeOpensOnlyOncePerLoginAndNeverOverridesAnotherSourceOrDraft() async throws {
        let client = try makeClient()
        var home = MobilePlusHomeChoice()
        XCTAssertFalse(home.shouldOpen(nil, idle: true, personalSource: false))
        let first = try await grant(client)
        XCTAssertTrue(home.shouldOpen(first, idle: true, personalSource: false))
        XCTAssertEqual(first.selectedModel(nil), "openrouter/auto")
        let refreshed = try await grant(client)
        XCTAssertFalse(home.shouldOpen(refreshed, idle: true, personalSource: false))
        let withDraft = try await grant(makeClient())
        XCTAssertFalse(home.shouldOpen(withDraft, idle: false, personalSource: false))
        XCTAssertFalse(home.shouldOpen(withDraft, idle: true, personalSource: false))
        let personal = try await grant(makeClient())
        XCTAssertFalse(home.shouldOpen(personal, idle: true, personalSource: true))
        XCTAssertFalse(home.shouldOpen(personal, idle: true, personalSource: false))
        PlusRequestStub.account = "second"
        let next = try await grant(makeClient())
        XCTAssertTrue(home.shouldOpen(next, idle: true, personalSource: false))
        XCTAssertTrue(PlusRequestStub.requests.allSatisfy { $0.url?.path == "/api/mobile-plan/status" })
    }

    func testFallbackExpiresExactlyAtTheNextResetEvenWhenThePlanIsStillLive() async throws {
        let client = try makeClient()
        let status = available.replacingOccurrences(of: "83.25", with: "0")
            .replacingOccurrences(of: #""reconciling":true"#, with: #""exhausted":true"#)
        PlusRequestStub.state = status
        let paid = try await grant(client)
        let reset = try XCTUnwrap(paid.next)
        XCTAssertTrue(paid.hasConfirmedExhaustion(at: reset.addingTimeInterval(-0.001)))
        XCTAssertFalse(paid.hasConfirmedExhaustion(at: reset))
        XCTAssertFalse(paid.hasConfirmedExhaustion(at: reset.addingTimeInterval(0.001)))
        for stale in ["-1", "0", "1"] {
            PlusRequestStub.state = status.replacingOccurrences(of: "4070908800000", with: stale)
            let old = try await grant(client)
            XCTAssertFalse(old.permitsFallback(from: paid, idle: true, dispatched: false, allowed: true))
        }
        PlusRequestStub.state = status.replacingOccurrences(of: "4070908800000", with: "null")
        let noReset = try await grant(client)
        XCTAssertTrue(noReset.hasConfirmedExhaustion(at: paid.ends.addingTimeInterval(-0.001)))
        XCTAssertFalse(noReset.hasConfirmedExhaustion(at: paid.ends))
    }

    func testFallbackRequiresExplicitExhaustionAndAnIdleAuthorizedNewRequest() async throws {
        let client = try makeClient()
        let original = try await grant(client)
        let zero = available.replacingOccurrences(of: "83.25", with: "0")
            .replacingOccurrences(of: #""reconciling":true"#, with: #""reconciling":false"#)
        let full = zero.replacingOccurrences(of: #""ready":true"#, with: #""ready":true,"exhausted":true"#)
        for state in [
            zero, full.replacingOccurrences(of: #""remaining":0"#, with: #""remaining":1"#),
            full.replacingOccurrences(of: #""settling":false"#, with: #""settling":true"#),
            full.replacingOccurrences(of: #""reconciling":false"#, with: #""reconciling":true"#),
            full.replacingOccurrences(of: #""plus""#, with: #""pro""#),
            full.replacingOccurrences(of: "4102444800000", with: "4102444800001")
        ] + [full.replacingOccurrences(of: #""receiptReview":false"#, with: #""receiptReview":true"#)] +
            ["pending", "review"].map({ String(full.dropLast()) + #","\#($0)":true}"# }) {
            PlusRequestStub.state = state
            let value = try await grant(client)
            XCTAssertFalse(value.permitsFallback(from: original, idle: true, dispatched: false, allowed: true))
        }
        PlusRequestStub.state = full
        let verified = try await grant(client)
        XCTAssertTrue(verified.permitsFallback(from: original, idle: true, dispatched: false, allowed: true))
        XCTAssertFalse(verified.permitsFallback(from: original, idle: false, dispatched: false, allowed: true))
        XCTAssertFalse(verified.permitsFallback(from: original, idle: true, dispatched: true, allowed: true))
        XCTAssertFalse(verified.permitsFallback(from: original, idle: true, dispatched: false, allowed: false))
        let anotherSession = try await grant(makeClient())
        XCTAssertFalse(anotherSession.permitsFallback(from: original, idle: true, dispatched: false, allowed: true))
        PlusRequestStub.account = "other"
        let anotherAccount = try await grant(client)
        XCTAssertFalse(anotherAccount.permitsFallback(from: original, idle: true, dispatched: false, allowed: true))
        XCTAssertTrue(PlusRequestStub.requests.allSatisfy { $0.url?.path == "/api/mobile-plan/status" })
    }

    func testImageAllowlistCanBlockAutoWithoutDroppingTheSelectedFile() async throws {
        let client = try makeClient()
        let image = PendingMessageAttachment(data: fixtureJPEG(edge: 512), name: "one.jpg", mime: "image/jpeg", kind: .image)
        PlusRequestStub.state = available.replacingOccurrences(of: "{", with: #"{"images":true,"imageModels":["\#(model)"],"#)
        let plan = try await grant(client)
        XCTAssertFalse(plan.supportsImages(PlanModelGroup.auto))
        XCTAssertTrue(plan.supportsImages(model))
        do {
            _ = try await client.sendMobilePlus(plan, model: PlanModelGroup.auto, text: "Photo", id: UUID(), history: [],
                                                attachments: [image], beforeDispatch: { XCTFail("Unlisted image model") }, onText: { _ in })
            XCTFail("Sent to text model")
        } catch {}
        _ = try await client.sendMobilePlus(plan, model: model, text: "Photo", id: UUID(), history: [],
                                           attachments: [image], beforeDispatch: {}, onText: { _ in })
        XCTAssertEqual(PlusRequestStub.requests.filter { $0.url?.path.hasSuffix("/draft") == true }.count, 1)
        XCTAssertNotNil(PlusRequestStub.payloads.last?["attachments"])
    }

    func testPlusFilesRequireVerifiedCapabilitiesAndAreNeverReplayed() async throws {
        let client = try makeClient()
        let bare = try await grant(client)
        func document(_ text: String) -> PendingMessageAttachment {
            .init(data: Data(text.utf8), name: "a.txt", mime: "text/plain", kind: .file)
        }
        let file = document("Nội dung")
        let image = PendingMessageAttachment(data: fixtureJPEG(edge: 512), name: "one.jpg", mime: "image/jpeg", kind: .image)
        do {
            _ = try await client.sendMobilePlus(bare, model: model, text: "Read", id: UUID(), history: [], attachments: [file],
                                                beforeDispatch: { XCTFail("Unverified send") }, onText: { _ in })
            XCTFail("Accepted file without capability")
        } catch {}
        XCTAssertFalse(PlusRequestStub.requests.contains { $0.url?.path.hasSuffix("/draft") == true })
        PlusRequestStub.state = available.replacingOccurrences(of: "{", with: #"{"attachments":true,"#)
        let docs = try await grant(client)
        XCTAssertTrue(PlusAttachments.accepts([file], plan: docs))
        XCTAssertFalse(PlusAttachments.accepts([file, image], plan: docs))
        XCTAssertFalse(PlusAttachments.accepts([document("a\0b")], plan: docs))
        XCTAssertFalse(PlusAttachments.accepts([document(String(repeating: "☃", count: 3400))], plan: docs))
        XCTAssertFalse(PlusAttachments.accepts(Array(repeating: file, count: 11), plan: docs))
        PlusRequestStub.state = available.replacingOccurrences(of: "{", with: #"{"attachments":true,"images":true,"#)
        let plan = try await grant(client)
        let large = PendingMessageAttachment(data: fixtureJPEG(edge: 1024), name: "large.jpg", mime: "image/jpeg", kind: .image)
        let invalid = PendingMessageAttachment(data: Data([255,216,255,1,255,217]), name: "invalid.jpg", mime: "image/jpeg", kind: .image)
        let three = Array(repeating: large, count: 3)
        XCTAssertFalse(PlusAttachments.accepts([invalid], plan: plan))
        XCTAssertTrue(PlusAttachments.accepts(Array(repeating: image, count: 10), plan: plan))
        XCTAssertFalse(PlusAttachments.accepts(Array(repeating: image, count: 11), plan: plan))
        XCTAssertTrue(PlusAttachments.accepts(three, plan: plan))
        XCTAssertFalse(PlusAttachments.accepts(three + [large], plan: plan))
        let mixed = three + [document(String(repeating: "界", count: 375) + "aa")]
        XCTAssertTrue(PlusAttachments.accepts(mixed, plan: plan, request: "Read"))
        XCTAssertNoThrow(try PlusAttachments.encode(mixed, plan: plan, request: "Read"))
        XCTAssertThrowsError(try PlusAttachments.encode(mixed, plan: plan, request: "Read!"))
        XCTAssertEqual(PlusAttachments.status(mixed, plan: plan, request: "Read!"), .tooLarge)
        XCTAssertEqual(PlusAttachments.status([document(String(repeating: "界", count: 3400))], plan: docs), .tooLarge)
        XCTAssertEqual(PlusAttachments.status(Array(repeating: document(String(repeating: "界", count: 1700)), count: 2), plan: docs), .tooLarge)
        XCTAssertEqual(PlusAttachments.status([invalid], plan: plan), .invalid)
        XCTAssertFalse(PlusAttachments.accepts(mixed, plan: plan, request: "Read!"))
        let quoted = document(String(repeating: "\"", count: 4901) + "a")
        XCTAssertFalse(PlusAttachments.accepts([quoted], plan: docs))
        let plain = document(String(repeating: "a", count: 9803))
        XCTAssertTrue(PlusAttachments.accepts([plain], plan: docs, request: "Read"))
        XCTAssertFalse(PlusAttachments.accepts([plain], plan: docs, request: String(repeating: "\"", count: 1000)))
        let before = PlusRequestStub.payloads.count
        do {
            _ = try await client.sendMobilePlus(plan, model: model, text: "Read", id: UUID(), history: [],
                                                attachments: three + [large], beforeDispatch: { XCTFail("Oversized batch dispatched") }, onText: { _ in })
            XCTFail("Oversized batch accepted")
        } catch { }
        XCTAssertEqual(PlusRequestStub.payloads.count, before)
        let result = try await client.sendMobilePlus(plan, model: model, text: "Read", id: UUID(), history: [],
                                                    attachments: [file, image], beforeDispatch: {}, onText: { _ in })
        XCTAssertEqual(try answered(result).attachmentNames, ["a.txt", "one.jpg"])
        let sent = try XCTUnwrap(PlusRequestStub.payloads.last?["attachments"] as? [String: [String]])
        XCTAssertEqual(sent["documents"], ["a.txt\nNội dung"])
        XCTAssertEqual(sent["images"]?.first?.hasPrefix("data:image/jpeg;base64,/9j/"), true)
        _ = try await client.sendMobilePlus(plan, model: model, text: "Next", id: UUID(),
                                           history: [try answered(result)], beforeDispatch: {}, onText: { _ in })
        XCTAssertNil(PlusRequestStub.payloads.last?["attachments"])
        XCTAssertEqual((PlusRequestStub.payloads.last?["history"] as? [[String: String]])?.first?.count, 2)
    }

    func testOnlyExplicitBillingStatusCanDetermineRenewal() async throws {
        let client = try makeClient()
        let unknown = try await grant(client)
        XCTAssertNil(unknown.autoRenew)
        for renew in [true, false] {
            PlusRequestStub.state = available.replacingOccurrences(of: "{", with: "{\"autoRenew\":\(renew),")
            let plan = try await grant(client)
            XCTAssertEqual(plan.autoRenew, renew)
            XCTAssertTrue(plan.sharesHistory(with: unknown))
        }
    }

    func testEveryPlanUsesItsVerifiedLabelAndOfferedAutoRoute() async throws {
        let client = try makeClient()
        for tier in ["starter", "plus", "pro", "super", "max", "ultra"] {
            PlusRequestStub.state = available.replacingOccurrences(of: "plus", with: tier)
            let plan = try await grant(client)
            XCTAssertEqual(plan.displayName, "Startup AI " + tier.capitalized)
            XCTAssertEqual(plan.selectedModel(nil), "openrouter/auto")
            XCTAssertEqual(plan.selectedModel(model), model)
            XCTAssertTrue(plan.canSend)
        }
    }

    func testSmartAutoDefaultTracksTheVerifiedOfferAndNeverReplacesAManualModel() async throws {
        let client = try makeClient()
        let plan = try await grant(client)
        XCTAssertEqual(plan.selectedModel(nil), PlanModelGroup.auto)
        XCTAssertEqual(plan.selectedModel(model), model)
        XCTAssertEqual(plan.selectedModel("retired/route"), "")
        _ = try await client.sendMobilePlus(plan, model: plan.selectedModel(nil), text: "Hi", id: UUID(),
                                           history: [], beforeDispatch: {}, onText: { _ in })
        XCTAssertEqual(PlusRequestStub.payloads.last?["model"] as? String, "openrouter/auto")
        PlusRequestStub.state = available.replacingOccurrences(of: "openrouter/auto", with: "openrouter/auto:free")
        let refreshed = try await grant(client)
        XCTAssertEqual(refreshed.selectedModel(nil), "")
        XCTAssertEqual(refreshed.selectedModel(model), model)
        XCTAssertEqual(refreshed.selectedModel(PlanModelGroup.auto), "")
    }

    @MainActor
    func testMobilePlanIsBoundToGatewayAndStreamsOnlySelectedModel() async throws {
        let client = try makeClient()
        let plan = try await grant(client)
        XCTAssertEqual(plan.remaining, 83.25)
        XCTAssertTrue(plan.canSend)
        XCTAssertEqual(plan.models, [PlanModelGroup.auto, model])
        XCTAssertEqual(PlanModelGroup.matching(plan.models, query: "v4 flash").flatMap(\.models), [model])
        let prepared = try await client.prepareMobilePlus(plan, model: model, beforeDispatch: {})
        XCTAssertTrue(prepared)
        XCTAssertEqual(Set(PlusRequestStub.payloads[1].keys), ["prepare", "model"])
        let id = UUID()
        var deltas: [String] = []
        let response = try await client.sendMobilePlus(plan, model: model, text: "Hello", id: id, history: [],
                                                    beforeDispatch: {}, onText: { deltas.append($0) })
        let reply = try answered(response)
        XCTAssertEqual(reply.answer, "Hi 🌿")
        XCTAssertEqual(reply.details.model, model)
        XCTAssertFalse(reply.details.truncated)
        XCTAssertFalse(reply.details.historyTruncated)
        XCTAssertEqual(deltas, ["Hi ", "🌿"])
        XCTAssertEqual(PlusRequestStub.requests.count, 3)
        let sent = PlusRequestStub.payloads[2]
        XCTAssertEqual(Set(sent.keys), ["id", "stream", "model", "text"])
        XCTAssertEqual(sent["id"] as? String, id.uuidString.lowercased())
        XCTAssertEqual(sent["model"] as? String, model)
        XCTAssertEqual(sent["text"] as? String, "Hello")
        XCTAssertEqual(sent["stream"] as? Bool, true)
        let followup = try await client.sendMobilePlus(plan, model: PlanModelGroup.auto, text: "Next", id: UUID(),
                                                        history: [reply], beforeDispatch: {}, onText: { _ in })
        XCTAssertEqual(try answered(followup).answer, reply.answer)
        XCTAssertEqual(PlusRequestStub.payloads[3]["history"] as? [[String: String]], [["question":"Hello", "answer":"Hi 🌿"]])
    }

    func testModelRoutesMatchTheDesktopOfferAndRoutedReplyContract() async throws {
        let client = try makeClient()
        let maximum = "test/" + String(repeating: "a", count: 251)
        let routes = ["~test/model-latest", "test/m+v:tee", maximum]
        func offer(_ models: [String]) throws {
            var status = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(available.utf8)) as? [String: Any])
            status["models"] = [PlanModelGroup.auto] + models
            PlusRequestStub.state = String(decoding: try JSONSerialization.data(withJSONObject: status), as: UTF8.self)
        }
        try offer(routes)
        let plan = try await grant(client)
        XCTAssertEqual(plan.models, [PlanModelGroup.auto] + routes)
        for route in routes {
            let prepared = try await client.prepareMobilePlus(plan, model: route, beforeDispatch: {})
            XCTAssertTrue(prepared)
            XCTAssertEqual(PlusRequestStub.payloads.last?["model"] as? String, route)
            PlusRequestStub.stream = "{\"text\":\"Hi\"}\n{\"done\":true,\"model\":\"\(route)\"}\n"
            let response = try await client.sendMobilePlus(plan, model: PlanModelGroup.auto, text: "Demo", id: UUID(),
                                                           history: [], beforeDispatch: {}, onText: { _ in })
            let details = try answered(response).details
            XCTAssertEqual(details.model, route)
            XCTAssertTrue(details.routedByAuto)
        }
        for invalid in [maximum + "a", "~~test/m", "test/m/other", "test/+m", "test/m:", "test/m:v:tee",
                        "test/m:v.1", "test/文字", "test/m\n"] {
            try offer([invalid])
            do {
                _ = try await grant(client)
                XCTFail("Accepted invalid route \(invalid)")
            } catch let error as URLError {
                XCTAssertEqual(error.code, .cannotParseResponse)
            }
        }
    }

    func testFirstStatusTimeoutCanRetryAndOnlyAbsentOffersUseTrial() async throws {
        let client = try makeClient()
        PlusRequestStub.timeoutNextStatus = true
        do {
            _ = try await client.mobilePlusStatus(beforeDispatch: {})
            XCTFail("A timeout must not be interpreted as an inactive account")
        } catch let error as URLError { XCTAssertEqual(error.code, .timedOut) }
        XCTAssertEqual(PlusRequestStub.requests.count, 1)
        let active = try await grant(client)
        XCTAssertEqual(active.selectedModel(nil), "openrouter/auto")
        for code in [403, 404] {
            PlusRequestStub.grantCode = code
            let billing = try await client.mobileBillingStatus(beforeDispatch: {})
            XCTAssertEqual(billing, .unavailable)
            let status = try await client.mobilePlusStatus(beforeDispatch: {})
            XCTAssertNil(status)
        }
        PlusRequestStub.grantCode = 503
        let degraded = try await client.mobileBillingStatus(beforeDispatch: {})
        XCTAssertEqual(degraded, .invoicesOnly)
        for code in [401, 409, 429, 503] {
            PlusRequestStub.grantCode = code
            do { _ = try await client.mobilePlusStatus(beforeDispatch: {}); XCTFail() } catch {}
        }
        XCTAssertTrue(PlusRequestStub.requests.allSatisfy { $0.url?.path == "/api/mobile-plan/status" })
    }

    func testUnpaidExpiredAndInvalidPlansCannotSend() async throws {
        let client = try makeClient()
        for body in [#"{"ready":false}"#, available.replacingOccurrences(of: "4102444800000", with: "100")] {
            PlusRequestStub.state = body
            let value = try await client.mobilePlusStatus(beforeDispatch: {})
            XCTAssertNil(value)
        }
        for (needle, replacement) in [("plus", "trial"), ("plus", "Plus"), ("plus", "pro "),
                                      ("83.25", "111"), ("openrouter/auto", "bad\nmodel")] {
            PlusRequestStub.state = available.replacingOccurrences(of: needle, with: replacement)
            do { _ = try await grant(client); XCTFail("Invalid plan accepted") } catch {}
        }
        for body in [available.replacingOccurrences(of: "83.25", with: "0"),
                     available.replacingOccurrences(of: "false", with: "true")] {
            PlusRequestStub.state = body
            let plan = try await grant(client)
            XCTAssertFalse(plan.canSend)
            do { _ = try await client.prepareMobilePlus(plan, model: model, beforeDispatch: {}); XCTFail() } catch {}
        }
        XCTAssertTrue(PlusRequestStub.requests.allSatisfy { $0.url?.path == "/api/mobile-plan/status" })
    }

    func testDraftAndHistoryStayHiddenUntilSameAccountAndPeriodAreVerified() async throws {
        let client = try makeClient()
        let original = try await grant(client)
        let file = PendingMessageAttachment(data: Data("fixture".utf8), name: "test.txt", mime: "text/plain", kind: .file)
        let pending = UUID()
        let held = try XCTUnwrap(MobilePlusDraft(owner: original, text: "Draft", files: [file], model: model,
            pending: pending, dispatched: true, turns: [], importFailed: false, limitNotice: nil))
        let anotherSession = try await grant(makeClient())
        XCTAssertTrue(held.hasUnsentContent)
        XCTAssertNil(held.verified(for: anotherSession))
        XCTAssertNil(held.verified(for: nil))
        XCTAssertNil(original.verifiedForDisplay(nil))
        for flag in ["paid", "pending", "review"] {
            PlusRequestStub.state = #"{"ready":false,"\#(flag)":true}"#
            do {
                _ = try await client.mobilePlusStatus(beforeDispatch: {})
                XCTFail("A temporary plan hold must not erase the parked draft")
            } catch let error as URLError { XCTAssertEqual(error.code, .resourceUnavailable) }
        }
        PlusRequestStub.state = #"{"ready":false}"#
        let inactive = try await client.mobilePlusStatus(beforeDispatch: {})
        XCTAssertNil(original.verifiedForDisplay(inactive))
        PlusRequestStub.state = available.replacingOccurrences(of: "4102444800000", with: "4102444800001")
        let nextPeriod = try await grant(client)
        XCTAssertNil(held.verified(for: nextPeriod))
        XCTAssertNil(original.verifiedForDisplay(nextPeriod))
        PlusRequestStub.state = available
        PlusRequestStub.account = "another"
        let changed = try await grant(client)
        XCTAssertNil(held.verified(for: changed))
        XCTAssertNil(original.verifiedForDisplay(changed))
        PlusRequestStub.account = "synthetic"
        let restored = try await grant(client)
        let resumed = try XCTUnwrap(held.verified(for: restored))
        XCTAssertEqual(resumed.text, "Draft")
        XCTAssertEqual(resumed.model, model)
        XCTAssertEqual(resumed.files, [file])
        XCTAssertEqual(resumed.pending, pending)
        XCTAssertTrue(resumed.dispatched)
        XCTAssertTrue(PlusRequestStub.requests.allSatisfy { $0.url?.path == "/api/mobile-plan/status" })
        XCTAssertEqual(original.verifiedForDisplay(restored), restored)
        XCTAssertNil(original.verifiedForDisplay(restored, at: restored.ends))
    }

    func testPreparedAndEncodedDraftAreRejectedIfIdentityValidationCrossesExpiry() async throws {
        let client = try makeClient()
        let plan = try await grant(client)
        let draft = MobilePlusOperation.draft(plan, model, "Hello", UUID(), [], [])
        for request in [draft, .prepare(plan, model)] {
            XCTAssertNoThrow(try request.body(sessionID: client.plusSessionID))
            XCTAssertNoThrow(try request.requireUnexpired(at: plan.ends.addingTimeInterval(-0.001)))
            XCTAssertThrowsError(try request.requireUnexpired(at: plan.ends)) { error in
                XCTAssertTrue(error is MobilePlusDispatchError)
            }
            XCTAssertThrowsError(try request.requireUnexpired(at: plan.ends.addingTimeInterval(0.001)))
        }
        XCTAssertTrue(PlusRequestStub.requests.allSatisfy { $0.url?.path == "/api/mobile-plan/status" })
    }

    func testNoDispatchAfterRevocationOrAcrossClients() async throws {
        for client in [try makeClient("omb_sess_fixture"), try makeClient("paired"), try makeClient(bound: false)] {
            do { _ = try await grant(client); XCTFail("Invalid origin or credential") } catch {}
        }
        XCTAssertTrue(PlusRequestStub.requests.isEmpty)
        let client = try makeClient(), other = try makeClient()
        let plan = try await grant(client)
        for (api, route, question) in [(other, model, "hi"), (client, "fake/model", "hi"),
                                      (client, model, String(repeating: "🌿", count: 501)), (client, model, " ")] {
            do {
                _ = try await api.sendMobilePlus(plan, model: route, text: question, id: UUID(), history: [],
                                                 beforeDispatch: { XCTFail() }, onText: { _ in XCTFail() })
                XCTFail()
            } catch {}
        }
        do {
            _ = try await client.sendMobilePlus(plan, model: model, text: "hi", id: UUID(), history: [],
                                                 beforeDispatch: { throw CancellationError() }, onText: { _ in XCTFail() })
            XCTFail()
        } catch is CancellationError {}
        XCTAssertEqual(PlusRequestStub.requests.count, 1)
    }

    func testConfirmedLengthLimitReturnsNoTurnOrRetry() async throws {
        let client = try makeClient(), plan = try await grant(client)
        let limit = #"{"done":true,"truncated":true,"historyTruncated":true,"model":"openai/gpt-6.3-astra"}"#
        for stream in [limit, "{\"text\":\"  \"}\n" + limit + "\n"] {
            PlusRequestStub.stream = stream
            let prior = PlusRequestStub.requests.count
            let response = try await client.sendMobilePlus(plan, model: PlanModelGroup.auto, text: "Demo", id: UUID(),
                                                           history: [], beforeDispatch: {}, onText: { _ in })
            guard case .lengthLimit(let details) = response else { return XCTFail("Unexpected blank turn") }
            XCTAssertEqual(PlusRequestStub.requests.count, prior + 1)
            XCTAssertEqual(details.model, "openai/gpt-6.3-astra")
            XCTAssertTrue(details.routedByAuto)
            XCTAssertTrue(details.truncated)
            XCTAssertTrue(details.historyTruncated)
        }
    }

    func testResponseMetadataIsVisibleButNeverSentBackAsHistory() async throws {
        let client = try makeClient(), plan = try await grant(client)
        let final = #"{"done":true,"truncated":true,"historyTruncated":true,"model":"deepseek/deepseek-v4.1-flash-1214"}"#
        PlusRequestStub.stream = "{\"text\":\"Partial\"}\n" + final + "\n"
        let response = try await client.sendMobilePlus(plan, model: PlanModelGroup.auto, text: "Example", id: UUID(),
                                                       history: [], beforeDispatch: {}, onText: { _ in })
        let turn = try answered(response)
        XCTAssertEqual(turn.answer, "Partial")
        let parked = try XCTUnwrap(MobilePlusDraft(owner: plan, text: "", files: [], model: model,
            pending: nil, dispatched: true, turns: [turn], importFailed: false, limitNotice: nil))
        XCTAssertFalse(parked.hasUnsentContent)
        XCTAssertEqual(parked.verified(for: plan)?.turns, [turn])
        XCTAssertEqual(parked.verified(for: plan)?.model, model)
        XCTAssertNil(parked.verified(for: nil))
        XCTAssertEqual(turn.details.model, "deepseek/deepseek-v4.1-flash-1214")
        XCTAssertTrue(turn.details.routedByAuto)
        XCTAssertTrue(turn.details.truncated)
        XCTAssertTrue(turn.details.historyTruncated)
        PlusRequestStub.stream = answer
        _ = try await client.sendMobilePlus(plan, model: model, text: "Continue", id: UUID(),
                                           history: [turn], beforeDispatch: {}, onText: { _ in })
        XCTAssertEqual(PlusRequestStub.payloads.last?["history"] as? [[String: String]],
                       [["question":"Example", "answer":"Partial"]])
    }

    func testIncompleteOrCorruptFramesNeverCompleteOrReplay() async throws {
        let client = try makeClient()
        let plan = try await grant(client)
        let tooLarge = #"{"error":"too_large"}"#
        PlusRequestStub.stream = "\n" + tooLarge + "\n"
        let before = PlusRequestStub.requests.count
        do {
            _ = try await client.sendMobilePlus(plan, model: model, text: "Keep", id: UUID(), history: [],
                                                beforeDispatch: {}, onText: { _ in XCTFail() })
            XCTFail("The oversized request did not fail")
        } catch MobilePlusDispatchError.tooLarge {}
        XCTAssertEqual(PlusRequestStub.requests.count, before + 1)
        for stream in ["", "{\"done\":true}\n", "{\"text\":\"Reply\"}\n", answer + "{\"done\":true}\n",
                       "{\"text\":\"Partial\"}\n" + tooLarge, "{\"text\":\" \"}\n" + tooLarge,
                       tooLarge + "\n{\"done\":true}\n", answer + tooLarge,
                       #"{"error":"too_large","text":"mixed"}"#, #"{"error":"too_large","done":false}"#,
                       "{\"error\":\"pending\"}\n", "{\"done\":true,\"text\":\"Invalid\"}\n", answer + "bad",
                       "{\"done\":true,\"truncated\":true}\n{\"done\":true}\n", "{\"truncated\":true}\n"] {
            let prior = PlusRequestStub.requests.count
            PlusRequestStub.stream = stream
            do {
                _ = try await client.sendMobilePlus(plan, model: model, text: "hi", id: UUID(), history: [],
                                                    beforeDispatch: {}, onText: { _ in })
                XCTFail()
            } catch MobilePlusDispatchError.tooLarge {
                XCTFail("Ambiguous stream offered an editable retry")
            } catch {}
            XCTAssertEqual(PlusRequestStub.requests.count, prior + 1)
        }
    }

    func testHistoryBoundedAndCannotMigrateToAnotherSession() async throws {
        let client = try makeClient()
        let grant1 = try await grant(client)
        let text = String(repeating: "界", count: 1000)
        PlusRequestStub.stream = "{\"text\":\"\(text)\"}\n{\"done\":true}\n"
        var history: [MobilePlusTurn] = []
        for index in 0..<5 {
            let route = index.isMultiple(of: 2) ? model : PlanModelGroup.auto
            let result = try await client.sendMobilePlus(grant1, model: route, text: text, id: UUID(), history: history,
                                                         beforeDispatch: {}, onText: { _ in })
            history.append(try answered(result))
        }
        let sent = try XCTUnwrap(PlusRequestStub.payloads.last?["history"] as? [[String: String]])
        XCTAssertEqual(sent.count, 4)
        XCTAssertEqual(sent[0]["question"], text)
        XCTAssertEqual(sent[0]["answer"], text)
        let final = try await client.sendMobilePlus(grant1, model: model, text: "latest", id: UUID(), history: [],
                                                    beforeDispatch: {}, onText: { _ in })
        let trimmed = try await client.sendMobilePlus(grant1, model: PlanModelGroup.auto, text: text, id: UUID(),
                                                       history: Array(repeating: history[0], count: 40) + [try answered(final)],
                                                       beforeDispatch: {}, onText: { _ in })
        XCTAssertTrue(try answered(trimmed).details.historyTruncated)
        let retained = try XCTUnwrap(PlusRequestStub.payloads.last?["history"] as? [[String: String]])
        XCTAssertEqual(retained.count, 10)
        XCTAssertEqual(retained.last?["question"], "latest")
        XCTAssertTrue(retained.allSatisfy { $0["answer"] == text })
        PlusRequestStub.account = "another-synthetic-owner"
        let changed = try await grant(client)
        XCTAssertFalse(changed.sharesHistory(with: grant1))
        do {
            _ = try await client.sendMobilePlus(changed, model: model, text: "next", id: UUID(), history: history,
                                                 beforeDispatch: { XCTFail() }, onText: { _ in XCTFail() })
            XCTFail()
        } catch {}
        PlusRequestStub.account = "synthetic"
        let other = try makeClient(), grant2 = try await grant(other)
        do {
            _ = try await other.sendMobilePlus(grant2, model: model, text: "next", id: UUID(), history: history,
                                                beforeDispatch: { XCTFail() }, onText: { _ in XCTFail() })
            XCTFail()
        } catch {}
    }
}
