#if DEBUG && targetEnvironment(simulator)
import Combine
import Foundation
import XCTest
import CompanionCore
@testable import StartupBot

final class AccountWorkspaceFixture: URLProtocol {
    static let consentAccount = "qa-native-account"
    static let chief = "11111111-1111-4111-8111-111111111111"
    static let agent = "22222222-2222-4222-8222-222222222222"
    static let group = "33333333-3333-4333-8333-333333333333"
    static let otherGroup = "99999999-9999-4999-8999-999999999999"
    static let consentPath = "/api/account-groups/\(group)/consent"
    static let thread = "44444444-4444-4444-8444-444444444444"
    static let rotatedThread = "55555555-5555-4555-8555-555555555555"
    static let createdAgent = "66666666-6666-4666-8666-666666666666"
    struct Capture {
        let method: String
        let path: String
        let body: [String: Any]
        let authorized: Bool
    }
    private static let lock = NSLock()
    private static var calls: [Capture] = []
    private static var oldGateway = false
    private static var legacyGroupContract = false
    private static var legacyConsentContract = false
    private static var consentRevision = UUID().uuidString.lowercased()
    private static var consentGrant: String?
    private static var wrongConsentAccount = false
    private static var wrongConsentGroup = false
    private static var unboundConsent = false
    private static var holdIdentity = false
    private static var delayGreeting = false
    private static var heldGreeting: AccountWorkspaceFixture?
    private static var eventFeed: AccountWorkspaceFixture?
    private static var pagedReceiptStatus: Int?
    private static var receiptLookups = [String]()
    private static var heldIdentity: AccountWorkspaceFixture?
    private static var delayedReadPath: String?
    private static var delayedRead: AccountWorkspaceFixture?
    private static var holdConsentRead = false
    private static var heldConsentRead: (AccountWorkspaceFixture, [String: Any])?
    private static var deferRoster = false
    private static var deferred: AccountWorkspaceFixture?
    private static var rotate = false
    private static var agentFailures = 0
    private static var batchHistory = 0
    private static var eraseAfterHistoryRead = false
    private static var batchAccount = consentAccount
    private static var invalidBatchReceipt = false
    private static var groupFailures = 0
    private static var failRosterPath: String?
    private static var createdName: String?
    private static var sendFailures = 0
    private static var nextRefusal: (status: Int, evidence: Bool, wrongThread: Bool)?
    private static var admitted: [String: Any]?
    private static var busy = false
    private static var admitUnconfirmed = false
    private static var turnField = 0
    private static var handshakeCount = 0
    private static var handshakeLeakedBearer = false
    private static var deferRunningSend = false
    private static var runningOnSuccess = false
    private static var heldSend: AccountWorkspaceFixture?
    private static var holdErase = false
    private static var holdNextRead = false
    private static var omitTurnState = false
    private static var overrideTurnState: String?
    private static var heldRead: (AccountWorkspaceFixture, [String: Any])?
    static func reset(old: Bool = false, deferredRoster: Bool = false, failOnce: Bool = false, admitOnFailure: Bool = false,
                      delayedRunningFailure: Bool = false, oldGroup: Bool = false, oldConsent: Bool = false, unbound: Bool = false) {
        lock.lock(); defer { lock.unlock() }
        unboundConsent = unbound; wrongConsentGroup = false
        failRosterPath = nil; createdName = nil
        holdIdentity = false; heldIdentity = nil
        delayedReadPath = nil; delayedRead = nil
        delayGreeting = false; heldGreeting = nil
        eventFeed = nil; pagedReceiptStatus = nil; receiptLookups = []
        calls = []; oldGateway = old; legacyGroupContract = oldGroup; legacyConsentContract = oldConsent;
        consentRevision = UUID().uuidString.lowercased(); consentGrant = nil; wrongConsentAccount = false
        holdConsentRead = false; heldConsentRead = nil; deferRoster = deferredRoster; deferred = nil; rotate = false
        agentFailures = failOnce ? 1 : 0; groupFailures = failOnce ? 1 : 0; sendFailures = failOnce ? 1 : 0; admitted = nil
        nextRefusal = nil
        batchHistory = 0; batchAccount = consentAccount; invalidBatchReceipt = false; eraseAfterHistoryRead = false
        busy = false; admitUnconfirmed = admitOnFailure; turnField = 0
        handshakeCount = 0; handshakeLeakedBearer = false
        deferRunningSend = delayedRunningFailure; runningOnSuccess = delayedRunningFailure; heldSend = nil
        holdErase = false; holdNextRead = false; heldRead = nil; omitTurnState = false; overrideTurnState = nil
    }
    static func setWrongConsentGroup() { lock.lock(); wrongConsentGroup = true; lock.unlock() }
    static func refuseNextSend(_ status: Int, evidence: Bool = true, wrongThread: Bool = false) {
        lock.lock(); defer { lock.unlock() }
        nextRefusal = (status, evidence, wrongThread)
    }
    static func publishTurnChange() -> Bool {
        lock.lock()
        let stream = eventFeed
        lock.unlock()
        guard let stream else { return false }
        let frame = #"data: {"kind":"hello","cursor":"abc12345:1","resumed":false}"# + "\n\n"
        stream.client?.urlProtocol(stream, didLoad: Data(frame.utf8))
        return true
    }

    static func pageOutTurn(probeStatus: Int) {
        lock.lock(); pagedReceiptStatus = probeStatus; lock.unlock()
    }

    static func replaceTurnText(_ text: String) {
        lock.lock(); defer { lock.unlock() }
        admitted?["text"] = text
    }

    static func requestedReceipts() -> [String] {
        lock.lock(); defer { lock.unlock() }
        return receiptLookups
    }

    static func holdGreeting() {
        lock.lock(); delayGreeting = true; lock.unlock()
    }

    static func releaseGreeting() -> Bool {
        lock.lock()
        let held = heldGreeting
        heldGreeting = nil
        delayGreeting = false
        lock.unlock()
        guard let held else { return false }
        held.emitHello()
        return true
    }

    private func emitHello() {
        let hello = #"data: {"kind":"hello","cursor":"abc12345:0","resumed":true}"# + "\n\n"
        client?.urlProtocol(self, didLoad: Data(hello.utf8))
    }

    static func delayIdentityCheck() { lock.lock(); holdIdentity = true; lock.unlock() }
    static func delayRead(_ path: String) {
        lock.lock(); delayedReadPath = path; lock.unlock()
    }
    static func finishDelayedRead(_ status: Int, payload: [String: Any]) -> Bool {
        lock.lock(); let held = delayedRead; delayedRead = nil; lock.unlock()
        guard let held else { return false }
        held.respond(status, payload: payload)
        return true
    }
    static func identityPending() -> Bool { lock.lock(); defer { lock.unlock() }; return heldIdentity != nil }
    static func releaseIdentityCheck() -> Bool {
        lock.lock(); let item = heldIdentity; heldIdentity = nil; lock.unlock()
        guard let item else { return false }
        item.respond(200, payload: ["environmentId":"startupbot-mobile:https://account-workspace-fixture.example.invalid","label":"Fixture"])
        return true
    }
    static func setWrongConsentAccount() { lock.lock(); wrongConsentAccount = true; lock.unlock() }
    static func delayConsentRead() { lock.lock(); holdConsentRead = true; lock.unlock() }
    static func releaseConsentRead() -> Bool {
        lock.lock(); let held = heldConsentRead; heldConsentRead = nil; lock.unlock()
        guard let held else { return false }
        held.0.respond(200, payload: held.1); return true
    }
    private static func consent() -> [String: Any] {
        var result: [String: Any] = ["account":wrongConsentAccount ? "different-account" : consentAccount,
            "version":"group-managed-ai-v2","revision":consentRevision,"accepted":consentGrant != nil]
        result["groupId"] = wrongConsentGroup ? otherGroup : group
        result["grantId"] = consentGrant
        return result
    }
    static func captures() -> [Capture] { lock.lock(); defer { lock.unlock() }; return calls }
    static func failNextRoster(_ path: String) {
        lock.lock(); defer { lock.unlock() }
        failRosterPath = path
    }
    static func rotateAfterHistoryRead() {
        lock.lock(); eraseAfterHistoryRead = true; lock.unlock()
    }

    static func changeBatchOwner(account: String = AccountWorkspaceFixture.consentAccount, history: Int = 0, invalidReceipt: Bool = false) {
        lock.lock(); defer { lock.unlock() }
        batchHistory = history
        batchAccount = account
        invalidBatchReceipt = invalidReceipt
    }
    static func batchFleet() throws -> Fleet {
        lock.lock(); defer { lock.unlock() }
        return try JSONDecoder().decode(Fleet.self, from: JSONSerialization.data(withJSONObject: agents()))
    }
    static func rotateThread() { lock.lock(); rotate = true; admitted = nil; busy = false; lock.unlock() }
    static func setTurnField(_ mode: Int) { lock.lock(); turnField = mode; lock.unlock() }
    static func dropAcknowledgedRunningTurn() {
        lock.lock(); busy = false; admitted = nil; runningOnSuccess = false; turnField = 0; omitTurnState = false; overrideTurnState = nil; lock.unlock()
    }
    static func identityChecks() -> (Int, Bool) { lock.lock(); defer { lock.unlock() }; return (handshakeCount, handshakeLeakedBearer) }
    static func delayErase() { lock.lock(); holdErase = true; lock.unlock() }
    static func hasHeldReply() -> Bool { lock.lock(); defer { lock.unlock() }; return heldRead != nil }
    static func holdNextGroupRead() { lock.lock(); holdNextRead = true; lock.unlock() }
    static func exposeIdlePersistedRow(state: String?) {
        lock.lock(); busy = false; overrideTurnState = state; omitTurnState = state == nil; lock.unlock()
    }
    static func exposeBusyPersistedRow(state: String?) {
        lock.lock(); busy = true; overrideTurnState = state; omitTurnState = state == nil; lock.unlock()
    }
    static func releaseDelayedRead() -> Bool {
        lock.lock(); let held = heldRead; heldRead = nil; lock.unlock()
        guard let held else { return false }
        held.0.respond(200, payload: held.1); return true
    }
    static func failRunningSend() -> Bool {
        lock.lock(); let held = heldSend; heldSend = nil; deferRunningSend = false
        busy = false; admitted = nil; lock.unlock()
        guard let held else { return false }
        held.respond(503, payload: ["error":"fixture_retryable_no_charge"]); return true
    }
    static func releaseRoster() -> Bool {
        lock.lock(); let pending = deferred; deferred = nil; deferRoster = false; lock.unlock()
        guard let pending else { return false }
        pending.respond(200, payload: agents()); return true
    }
    private static func bot(_ id: String, _ name: String, chief: Bool = false) -> [String: Any] {
        ["id":id,"threadId":id,"name":name,"title":chief ? "CEO" : "","description":"","notifications":false,
         "color":"cyan","unread":false,"createdAt":1,"chiefOfStaff":chief,
         "modelSelection":["instanceId":"managed-fixture","model":"fixture"]]
    }
    private static func agents() -> [String: Any] {
        var result: [String: Any] = ["contractVersion":1,"historyGeneration":batchHistory,"bots":[bot(chief,"Ken",chief:true),bot(agent,"Research")],"separateAgentCreation":true,
         "groupConversationSupported":true,"groupResponderModes":["member"],"legacyFleetGroups":false]
        if !legacyGroupContract { result["durableGroupTurnState"] = true }
        if !unboundConsent { result["groupConsentScope"] = "group" }
        if !legacyConsentContract { result["groupConsentVersion"] = "group-managed-ai-v2" }
        return result
    }
    private static func descriptor() -> [String: Any] {
        var result: [String: Any] = ["id":group,"name":"Fixture group","createdAt":1,"memberIds":[chief,agent],"threadId":rotate ? rotatedThread : thread,
         "defaultResponder":["kind":"member","botId":chief],"conversationSupported":true,"responderModes":["member"],"durableGroupTurnState":true,"groupConsentVersion":"group-managed-ai-v2","groupConsentScope":"group","busy":busy]
        if busy {
            result["busyBotId"] = admitted?["responderId"]
            if turnField == 1 { result["mobileTurnId"] = "77777777-7777-4777-8777-777777777777" }
            else if turnField == 2 { result["mobileTurnId"] = admitted?["sendId"] }
        }
        return result
    }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let url = request.url, url.host == "account-workspace-fixture.example.invalid" else {
            client?.urlProtocol(self, didFailWithError: URLError(.unsupportedURL)); return
        }
        let method = request.httpMethod ?? "?"
        if method == "GET", url.path == "/.well-known/openmausbot/environment" {
            let leaked = request.value(forHTTPHeaderField: "Authorization") != nil
            Self.lock.lock(); Self.handshakeCount += 1; Self.handshakeLeakedBearer = Self.handshakeLeakedBearer || leaked
            if Self.holdIdentity && !leaked {
                Self.holdIdentity = false; Self.heldIdentity = self; Self.lock.unlock(); return
            }
            Self.lock.unlock()
            respond(leaked ? 401 : 200, payload: leaked ? ["error":"unexpected_auth"] :
                ["environmentId":"startupbot-mobile:https://account-workspace-fixture.example.invalid","label":"Fixture"])
            return
        }
        let raw: Data? = {
            if let body = request.httpBody { return body }
            guard let stream = request.httpBodyStream else { return nil }
            stream.open(); defer { stream.close() }
            var data = Data(); var buffer = [UInt8](repeating: 0, count: 1024)
            while stream.hasBytesAvailable {
                let count = stream.read(&buffer, maxLength: buffer.count)
                if count <= 0 { break }
                data.append(buffer, count: count)
            }
            return data
        }()
        let body = raw.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
        let authorized = request.value(forHTTPHeaderField: "Authorization")?.hasPrefix("Bearer sb_mobile_fixture_") == true
        Self.lock.lock()
        Self.calls.append(.init(method:method,path:url.path,body:body,authorized:authorized))
        guard authorized else { Self.lock.unlock(); respond(401,payload:["error":"signed_out"]); return }
        if url.path == Self.delayedReadPath {
            Self.delayedReadPath = nil
            Self.delayedRead = self
            Self.lock.unlock()
            return
        }
        if method=="GET",url.path=="/api/events" {
            Self.lock.unlock()
            let response=HTTPURLResponse(url:url,statusCode:200,httpVersion:"HTTP/1.1",headerFields:["Content-Type":"text/event-stream"])!
            client?.urlProtocol(self,didReceive:response,cacheStoragePolicy:.notAllowed)
            Self.lock.lock()
            let paused = Self.delayGreeting
            Self.eventFeed = self
            if paused { Self.heldGreeting = self }
            Self.lock.unlock()
            if !paused { emitHello() }
            return
        }
        var status = 200; var payload: [String: Any] = [:]
        switch (method,url.path) {
        case ("POST","/api/opc"):
            if Self.oldGateway { status = 404; payload = ["error":"not_found"] }
            else if request.value(forHTTPHeaderField: "X-StartupBot-History-Generation") != String(Self.batchHistory) {
                status = 409; payload = ["error":"history_changed"]
            }
            else if body["account"] as? String != Self.consentAccount { status = 409; payload = ["error":"account_changed"] }
            else if body["action"] as? String == "registrationRead", body["id"] as? String == "one", body.count == 3 {
                payload = ["id": "one", "revision": 0, "registration": NSNull()]
            }
            else if body["action"] as? String == "registrationSave", body["id"] as? String == "one",
                    let details = body["registration"] as? [String: String], details["legalName"] == "Wrong revision" {
                payload = ["id": "one", "revision": 2, "registration": details]
            }
            else if body["action"] as? String == "memoryFile", body["id"] as? String == "one",
                    let key = body["key"] as? String, body["part"] as? Int == 0 {
                payload = ["id": "one", "key": key, "revision": 1, "part": 0, "data": "YQ=="]
            }
            else if body["action"] as? String == "memoryList", body["id"] as? String == "one", body.count == 3 {
                payload = ["id":"one","companies":[["id":"one","name":"Studio","paused":false,
                                                    "work":[["id":"goal:one","title":"Launch"]]]],"items":[]]
            }
            else if body["action"] as? String == "memoryPart", body["id"] as? String == "one",
                    let upload = body["upload"] as? String {
                if body["discard"] as? Bool == true, body.count == 5 {
                    payload = ["id":"one","upload":upload,"discarded":true]
                } else if let part = body["part"] as? Int, body["data"] is String, body.count == 6 {
                    payload = ["id":"one","upload":upload,"part":part]
                } else { status = 400; payload = ["error":"opc_invalid"] }
            }
            else if body["action"] as? String != "list" || body.count != 2 { status = 400; payload = ["error":"opc_invalid"] }
            else { payload = ["version": 0, "companies": []] }
        case ("GET","/api/bots"):
            payload = ["bots": [], "groups": [], "planOnly": Self.delayGreeting]
        case ("GET","/api/account-agents"):
            if Self.failRosterPath == "/api/account-agents" {
                Self.failRosterPath = nil; status = 503; payload = ["error":"busy"]
            } else if Self.oldGateway { status=404; payload=["error":"not_found"] }
            else if Self.deferRoster { Self.deferred = self; Self.lock.unlock(); return }
            else {
                payload=Self.agents()
                if let name = Self.createdName, var bots = payload["bots"] as? [[String: Any]] {
                    bots.append(Self.bot(Self.createdAgent, name))
                    payload["bots"] = bots
                }
            }
        case ("POST","/api/account-agents"):
            if Self.agentFailures > 0 { Self.agentFailures -= 1;status=500;payload=["error":"fixture_failure"] }
            else if let count = body["count"] as? Int {
                payload = ["createdCount": count, "requestId": Self.invalidBatchReceipt ? "wrong" : (body["requestId"] as? String ?? "")]
            }
            else {
                Self.createdName = body["name"] as? String
                status=201;payload=["bot":Self.bot(Self.createdAgent, Self.createdName ?? "") ]
            }
        case ("POST","/api/bots"):
            status=201;payload=["bot":Self.bot(Self.chief,"Ken",chief:true)]
        case ("GET","/api/account-groups"):
            payload=["contractVersion":1,"groups":[Self.descriptor()],"conversationSupported":true,"responderModes":["member"],"legacyFleetGroups":false,"durableGroupTurnState":true,"groupConsentVersion":"group-managed-ai-v2","groupConsentScope":"group"]
            if Self.failRosterPath == "/api/account-groups" {
                Self.failRosterPath = nil; status = 503; payload = ["error":"busy"]
            }
        case ("POST","/api/account-groups"):
            if Self.groupFailures > 0 { Self.groupFailures -= 1;status=500;payload=["error":"fixture_failure"] }
            else { status=201;payload=["group":Self.descriptor()] }
        case ("GET","/api/account-groups/\(Self.group)/messages"):
            var rows: [[String: Any]] = []
            if let admitted=Self.admitted, let id=admitted["sendId"] as? String, let text=admitted["text"] as? String {
                var user: [String: Any] = ["id":id,"role":"user","kind":"text","at":1,"text":text]
                if !Self.omitTurnState { user["mobileTurnState"] = Self.overrideTurnState ?? (Self.busy ? "running" : "complete") }
                rows=[user]
                let replyAvailable = !Self.busy && !Self.omitTurnState && (Self.overrideTurnState == nil || Self.overrideTurnState == "complete")
                if replyAvailable { rows.append(["id":id+"-answer","role":"bot","kind":"text","at":1,"text":"Fixture reply",
                        "from":["botId":Self.agent,"name":"Research","color":"cyan"]]) }
            }
            if let probeStatus = Self.pagedReceiptStatus {
                let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
                if let around = query.first(where: { $0.name == "around" })?.value {
                    Self.receiptLookups.append(around)
                    guard query.first(where: { $0.name == "limit" })?.value == "1" else {
                        Self.lock.unlock(); respond(400, payload: ["error": "invalid_limit"]); return
                    }
                    if probeStatus != 200 || (Self.admitted?["sendId"] as? String) != around {
                        let code = probeStatus == 200 ? 404 : probeStatus
                        Self.lock.unlock()
                        respond(code, payload: ["error": code == 404 ? "message_not_found" : "fixture_failure"])
                        return
                    }
                    rows = Array(rows.prefix(1))
                } else {
                    rows = (0..<50).map { index -> [String: Any] in
                        ["id": "later-\(index)", "role": "user", "kind": "text", "at": index + 2, "text": "Later"]
                    }
                }
            }
            payload=["group":Self.descriptor(),"messages":rows,"hasMore":Self.pagedReceiptStatus != nil]
            if Self.holdNextRead { Self.holdNextRead = false; Self.heldRead = (self,payload); Self.lock.unlock(); return }
        case ("GET","/api/mobile-history"):
            payload=["account":Self.batchAccount,"historyGeneration":Self.batchHistory]
            if Self.eraseAfterHistoryRead {
                Self.eraseAfterHistoryRead = false
                Self.batchHistory += 1
            }
        case ("POST","/api/mobile-history/erase"):
            if body["account"] as? String == Self.batchAccount,
               body["historyGeneration"] as? Int == Self.batchHistory,
               body["confirm"] as? String == "erase-standalone-history" {
                Self.batchHistory += 1
                payload = ["ok": true]
                if Self.holdErase { Self.holdErase = false; Self.heldRead = (self, payload); Self.lock.unlock(); return }
            } else {
                status = 409
                payload = ["error": "history_changed"]
            }
        case ("POST","/api/mobile-plan/status"):
            payload = ["ready": true, "plan": "plus", "models": ["openrouter/auto"],
                       "ends": 4_102_444_800_000, "remaining": 50]
        case ("GET",AccountWorkspaceFixture.consentPath):
            payload=Self.consent()
            if Self.holdConsentRead { Self.holdConsentRead = false; Self.heldConsentRead = (self,payload); Self.lock.unlock(); return }
        case ("POST",AccountWorkspaceFixture.consentPath):
            if Set(body.keys) != ["account","version","revision","accepted"] ||
               body["account"] as? String != Self.consentAccount || body["version"] as? String != "group-managed-ai-v2" {
                status=400;payload=["error":"invalid_group_consent"]
            } else if body["revision"] as? String != Self.consentRevision {
                status=409;payload=["error":"group_consent_changed"]
            } else if let accepted=body["accepted"] as? Bool {
                Self.consentRevision=UUID().uuidString.lowercased()
                Self.consentGrant=accepted ? UUID().uuidString.lowercased() : nil
                payload=Self.consent()
            } else { status=400;payload=["error":"invalid_group_consent"] }
        case ("POST","/api/account-groups/\(Self.group)/messages"):
            let consent=body["consent"] as? [String: Any]
            guard let grant=Self.consentGrant, consent?["version"] as? String == "group-managed-ai-v2", consent?["grantId"] as? String == grant else {
                Self.lock.unlock();respond(403,payload:["error":"group_consent_required"]);return
            }
            if let refusal = Self.nextRefusal {
                Self.nextRefusal = nil
                status = refusal.status
                payload = ["error": "Fixture refusal"]
                if refusal.evidence {
                    payload["unadmitted"] = ["sendId": body["sendId"] as? String ?? "",
                                             "threadId": refusal.wrongThread ? Self.rotatedThread : Self.thread]
                }
            } else if Self.deferRunningSend { Self.admitted=body;Self.busy=true;Self.turnField=2;Self.heldSend=self;Self.lock.unlock();return }
            else if Self.admitUnconfirmed { Self.admitted=body;Self.busy=true;status=500;payload=["error":"fixture_lost_response"] }
            else if Self.sendFailures > 0 { Self.sendFailures -= 1;status=500;payload=["error":"fixture_failure"] }
            else {
                Self.admitted=body
                if Self.runningOnSuccess { Self.busy=true;Self.turnField=2 }
                payload=["ok":true,"threadId":body["threadId"] ?? ""]
            }
        case ("POST","/api/account-groups/\(Self.group)/interrupt"):
            if Self.busy && Self.turnField == 2 && body["turnId"] as? String == Self.admitted?["sendId"] as? String && body["threadId"] as? String == Self.thread {
                Self.busy=false;Self.overrideTurnState="stopped";payload=["ok":true]
            } else { status=409;payload=["error":"turn_changed"] }
        default: status=404;payload=["error":"not_found"]
        }
        Self.lock.unlock(); respond(status,payload:payload)
    }
    private func respond(_ status: Int, payload: [String: Any]) {
        let response = HTTPURLResponse(url: request.url!,statusCode:status,httpVersion:"HTTP/1.1",headerFields:["Content-Type":"application/json"])!
        let body = try! JSONSerialization.data(withJSONObject: payload)
        client?.urlProtocol(self,didReceive:response,cacheStoragePolicy:.notAllowed)
        client?.urlProtocol(self,didLoad:body);client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

@MainActor
final class AccountWorkspaceSessionTests: XCTestCase {
    private let origin="https://account-workspace-fixture.example.invalid"
    func newClient() throws -> (Connection, URLSession, CompanionClient) {
        let cfg=URLSessionConfiguration.ephemeral;cfg.protocolClasses=[AccountWorkspaceFixture.self]
        let transport=URLSession(configuration:cfg)
        var connection=try XCTUnwrap(Connection.parse(origin));connection.id=UUID().uuidString
        connection.serverEnvironmentId="startupbot-mobile:"+origin
        return (connection,transport,CompanionClient(connection:connection,token:"sb_mobile_fixture_synthetic",session:transport))
    }
    private func acceptGroupConsent(_ session: Session, _ scope: AccountWorkspaceScope) async throws -> ScopedAccountGroupConsent {
        let snapshot = try await session.readGroupConsent(scope, groupID: AccountWorkspaceFixture.group)
        return try await session.decideGroupConsent(snapshot, accepted: true, scope: scope, groupID: AccountWorkspaceFixture.group)
    }

    func testInactiveBalanceReadPreservesDraftUntilPlanAccessIsChecked() async throws {
        AccountWorkspaceFixture.reset()
        let (connection, transport, client) = try newClient()
        let session = Session(fixtureClient: client)
        addTeardownBlock {
            await session.disconnectFixtureAndWait()
            transport.invalidateAndCancel()
            AccountSharingPreference.forget(connection.id)
            AccountWorkspaceFixture.reset()
        }
        let scope = try XCTUnwrap(session.accountWorkspaceScope)
        let status = try await client.mobilePlusStatus(beforeDispatch: {})
        let plan = try XCTUnwrap(status)
        try session.verifyRosterGeneration(plan.historyGeneration, scope: scope)
        let file = PendingMessageAttachment(data: Data([1]), name: "draft.txt", mime: "text/plain", kind: .file)
        let pending = UUID()
        session.mobilePlusDraft = MobilePlusDraft(owner: plan, text: "Draft", files: [file], model: nil,
            pending: pending, dispatched: true, turns: [], importFailed: false, limitNotice: nil)

        XCTAssertFalse(AIPlanLink.matchesGateway(connection, origin: MobileChatButton.connection?.activeEndpoint?.url))
        guard case .inactive = await session.readMobilePlus(scope) else {
            return XCTFail("The fixture is outside the managed gateway")
        }
        let saved = try XCTUnwrap(session.mobilePlusDraft?.verified(for: plan))
        XCTAssertEqual(saved.text, "Draft")
        XCTAssertEqual(saved.files, [file])
        XCTAssertEqual(saved.pending, pending)
        XCTAssertTrue(saved.dispatched)
        XCTAssertTrue(session.hasUnsavedHomeChanges(text: "", provider: ProviderHome()))

        guard case .inactive = await session.checkMobilePlus(scope) else {
            return XCTFail("The plan must still be inactive")
        }
        XCTAssertNil(session.mobilePlusDraft)
    }

    func testParkedPlanDraftRequiresConfirmationUntilClearedOrWorkspaceReplaced() async throws {
        AccountWorkspaceFixture.reset()
        let (_, transport, client) = try newClient()
        defer { transport.invalidateAndCancel() }
        let session = Session(fixtureClient: client)
        let provider = ProviderHome()
        let status = try await client.mobilePlusStatus(beforeDispatch: {})
        let plan = try XCTUnwrap(status)
        let scope = try XCTUnwrap(session.accountWorkspaceScope)
        try session.verifyRosterGeneration(plan.historyGeneration, scope: scope)
        func unsaved() -> Bool { session.hasUnsavedHomeChanges(text: "", provider: provider) }
        func draft(_ text: String = "", files: [PendingMessageAttachment] = [], pending: UUID? = nil,
                   importFailed: Bool = false) -> MobilePlusDraft? {
            MobilePlusDraft(owner: plan, text: text, files: files, model: nil, pending: pending,
                            dispatched: pending != nil, turns: [], importFailed: importFailed, limitNotice: nil)
        }
        XCTAssertNil(draft())
        XCTAssertFalse(unsaved())
        XCTAssertTrue(session.hasUnsavedHomeChanges(text: "Home", provider: provider))
        let first = UUID(), second = UUID()
        session.setPaidEditor(first, owner: scope.identity, dirty: true)
        XCTAssertTrue(unsaved())
        session.setPaidEditor(second, owner: scope.identity, dirty: true)
        session.setPaidEditor(first, owner: scope.identity, dirty: false)
        XCTAssertTrue(unsaved(), "Closing a different composer must not erase the warning")
        session.setPaidEditor(second, owner: scope.identity, dirty: false)
        XCTAssertFalse(unsaved())
        let missing = PaidBalanceLookup(scope: scope, result: .inactive)
        let failed = PaidBalanceLookup(scope: scope, result: .unavailable)
        let recovered = PaidBalanceLookup(scope: scope, result: .active(.init(scope: scope, plan: plan)))
        XCTAssertFalse(missing.unavailable(in: scope))
        XCTAssertTrue(failed.unavailable(in: scope))
        XCTAssertNil(failed.plan(in: scope))
        XCTAssertFalse(recovered.unavailable(in: scope))
        XCTAssertEqual(recovered.plan(in: scope), plan)
        let file = PendingMessageAttachment(data: Data([1]), name: "one.txt", mime: "text/plain", kind: .file)
        let pending = UUID()
        var changes = 0
        let observation = session.objectWillChange.sink { _ in changes += 1 }
        defer { observation.cancel() }
        for saved in [draft("Hello"), draft(files: [file]), draft(pending: pending), draft(importFailed: true)] {
            changes = 0
            session.mobilePlusDraft = try XCTUnwrap(saved)
            XCTAssertGreaterThan(changes, 0)
            XCTAssertTrue(unsaved())
            session.switchComputer(to: "missing-fixture")
            XCTAssertNotNil(session.mobilePlusDraft?.verified(for: plan))
            changes = 0
            session.mobilePlusDraft = nil
            XCTAssertGreaterThan(changes, 0)
            XCTAssertFalse(unsaved())
        }
        session.mobilePlusDraft = draft(pending: pending)
        try session.verifyRosterGeneration(plan.historyGeneration, scope: scope)
        XCTAssertEqual(session.mobilePlusDraft?.verified(for: plan)?.pending, pending)
        let (_, replacementTransport, replacement) = try newClient()
        defer { replacementTransport.invalidateAndCancel() }
        session.setPaidEditor(second, owner: scope.identity, dirty: true)
        session.replaceFixtureClient(replacement, restartRuntime: false)
        session.setPaidEditor(first, owner: scope.identity, dirty: true)
        XCTAssertFalse(failed.unavailable(in: session.accountWorkspaceScope))
        XCTAssertNil(recovered.plan(in: session.accountWorkspaceScope))
        XCTAssertNil(session.mobilePlusDraft)
        XCTAssertFalse(unsaved())
        let newStatus = try await replacement.mobilePlusStatus(beforeDispatch: {})
        let newPlan = try XCTUnwrap(newStatus)
        XCTAssertNil(draft("Hello")?.verified(for: newPlan))
        let newScope = try XCTUnwrap(session.accountWorkspaceScope)
        try session.verifyRosterGeneration(newPlan.historyGeneration, scope: newScope)
        session.mobilePlusDraft = MobilePlusDraft(owner: newPlan, text: "New", files: [], model: nil,
            pending: nil, dispatched: false, turns: [], importFailed: false, limitNotice: nil)
        XCTAssertTrue(unsaved())
        try session.verifyRosterGeneration(newPlan.historyGeneration + 1, scope: newScope)
        XCTAssertNil(session.mobilePlusDraft)
        XCTAssertFalse(unsaved())
    }

    func testPaidEditorAndParkedFileRequirePairingConfirmationWithoutAnAPIProvider() async throws {
        AccountWorkspaceFixture.reset()
        let (_, transport, client) = try newClient()
        defer { transport.invalidateAndCancel() }
        let session = Session(fixtureClient: client)
        let home = ProviderHome()
        let owner = try XCTUnwrap(session.accountWorkspaceIdentity)
        let editor = UUID()
        let url = try XCTUnwrap(URL(string: "startupbot://pair?address=mac.local&code=123456"))
        func cancelPairing() throws {
            let warning = try XCTUnwrap(home.pairingWarning(for: session))
            XCTAssertEqual(warning.scope, session.providerHomeScope)
            XCTAssertNil(warning.source)
            session.receivePairingURL(url, home: home)
            let prompt = try XCTUnwrap(home.pairingPrompt)
            XCTAssertNil(prompt.editorID)
            XCTAssertNil(home.resolvePairing(prompt, discard: false, in: session.providerHomeScope))
            XCTAssertFalse(session.pairingRequested)
            XCTAssertNil(session.pairingInvite)
            XCTAssertEqual(home.pairingWarning(for: session), warning)
        }
        XCTAssertNil(home.pairingWarning(for: session))
        var commercial: PlanVerification? = PlanVerification()
        session.trackPlanEditor(try XCTUnwrap(commercial), owner: owner)
        XCTAssertNil(home.pairingWarning(for: session))
        commercial?.editor.message = "Not yet sent"
        try cancelPairing()
        commercial?.invalidate()
        try cancelPairing()
        XCTAssertEqual(commercial?.editor.message, "Not yet sent")
        commercial?.editor.startNewThread()
        XCTAssertNil(home.pairingWarning(for: session))
        commercial?.editor.message = "Exit chat"
        try cancelPairing()
        commercial = nil
        XCTAssertNil(home.pairingWarning(for: session))
        session.setPaidEditor(editor, owner: owner, dirty: true)
        try cancelPairing()
        session.setPaidEditor(editor, owner: owner, dirty: false)
        XCTAssertNil(home.pairingWarning(for: session))

        let status = try await client.mobilePlusStatus(beforeDispatch: {})
        let plan = try XCTUnwrap(status)
        let file = PendingMessageAttachment(data: Data([1]), name: "one.txt", mime: "text/plain", kind: .file)
        session.mobilePlusDraft = MobilePlusDraft(owner: plan, text: "", files: [file], model: nil,
            pending: nil, dispatched: false, turns: [], importFailed: false, limitNotice: nil)
        try cancelPairing()
        XCTAssertEqual(session.mobilePlusDraft?.verified(for: plan)?.files, [file])

        let oldWarning = try XCTUnwrap(home.pairingWarning(for: session))
        session.receivePairingURL(url, home: home)
        let oldPrompt = try XCTUnwrap(home.pairingPrompt)
        session.replaceFixtureClient(client, restartRuntime: false)
        let replacement = try XCTUnwrap(session.accountWorkspaceIdentity)
        session.setPaidEditor(editor, owner: replacement, dirty: true)
        session.setPaidEditor(editor, owner: owner, dirty: false)
        let newWarning = try XCTUnwrap(home.pairingWarning(for: session))
        XCTAssertNotEqual(oldWarning, newWarning)
        XCTAssertNil(home.resolvePairing(oldPrompt, discard: true, in: session.providerHomeScope))
        XCTAssertFalse(session.pairingRequested)
    }

    func testLateEraseReplyCleansOnlyOldLocalDraftsAfterRosterHasAdvanced() async throws {
        try await checkEraseRace(alreadyAdvanced: true)
    }

    func testEraseReplyInvalidatesDelayedRosterForTheGenerationBeingErased() async throws {
        try await checkEraseRace(alreadyAdvanced: false)
    }

    private func checkEraseRace(alreadyAdvanced: Bool) async throws {
        AccountWorkspaceFixture.reset()
        let (connection, transport, client) = try newClient()
        let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture_synthetic", streamingSession: transport)
        addTeardownBlock {
            _ = AccountWorkspaceFixture.releaseDelayedRead()
            await session.disconnectFixtureAndWait()
            transport.invalidateAndCancel()
            LocalChatDrafts.forget(connection.id)
            AccountSharingPreference.forget(connection.id)
            AccountWorkspaceFixture.reset()
        }
        session.disconnect()
        session.connect()
        for _ in 0..<150 where session.accountWorkspaceScope == nil { try await Task.sleep(for: .milliseconds(20)) }
        let drafts = try XCTUnwrap(session.localDrafts)
        try drafts.setEnabled(true)
        let scope = try XCTUnwrap(session.accountWorkspaceScope)
        try session.verifyRosterGeneration(0, scope: scope)
        AccountWorkspaceFixture.changeBatchOwner(history: 1)
        let history = try await client.mobileHistoryScope()
        func draft(_ generation: Int) throws -> CompanionClient.DraftScope {
            let data = try JSONSerialization.data(withJSONObject: [
                "account": history.account, "historyGeneration": generation, "threadInstance": UUID().uuidString
            ] as [String: Any])
            return try JSONDecoder().decode(CompanionClient.DraftScope.self, from: data)
        }
        let old = try draft(history.historyGeneration), new = try draft(history.historyGeneration + 1)
        try drafts.save("old", thread: "chat", scope: old)
        let prepared = await session.prepareMobileHistoryErasure(language: "en")
        let erase = try XCTUnwrap(prepared)
        AccountWorkspaceFixture.delayErase()
        let pending = Task { @MainActor in await erase() }
        defer { pending.cancel() }
        for _ in 0..<150 where !AccountWorkspaceFixture.hasHeldReply() {
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertTrue(AccountWorkspaceFixture.hasHeldReply())
        try session.verifyRosterGeneration(alreadyAdvanced ? new.historyGeneration : old.historyGeneration, scope: scope)
        let advanced = try XCTUnwrap(session.accountWorkspaceScope)
        try drafts.save("new", thread: "chat", scope: new)
        XCTAssertEqual(try drafts.restore("chat", scope: old), "old")
        guard AccountWorkspaceFixture.releaseDelayedRead() else { return XCTFail("Missing erase reply") }
        await pending.value
        if alreadyAdvanced {
            XCTAssertEqual(session.accountWorkspaceScope, advanced, "A late reply must not interrupt a newer chat")
        } else {
            for _ in 0..<150 where session.accountWorkspaceScope == nil { try await Task.sleep(for: .milliseconds(20)) }
            XCTAssertNotEqual(session.accountWorkspaceIdentity, advanced.identity)
        }
        let final = try XCTUnwrap(session.accountWorkspaceScope)
        XCTAssertThrowsError(try session.verifyRosterGeneration(old.historyGeneration, scope: final))
        try session.verifyRosterGeneration(new.historyGeneration, scope: final)
        XCTAssertEqual(session.accountWorkspaceScope, final)
        XCTAssertNil(try drafts.restore("chat", scope: old))
        XCTAssertEqual(try drafts.restore("chat", scope: new), "new")
    }

    func testLocalHistoryErasureClearsPaidDraftOnlyOnSuccessForTheCurrentHistory() async throws {
        AccountWorkspaceFixture.reset()
        let (connection, transport, client) = try newClient()
        let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture_synthetic", streamingSession: transport)
        addTeardownBlock {
            await session.disconnectFixtureAndWait()
            transport.invalidateAndCancel()
            AccountSharingPreference.forget(connection.id)
            AccountWorkspaceFixture.reset()
        }
        let home = ProviderHome()
        let scope = try XCTUnwrap(session.accountWorkspaceScope)
        let status = try await client.mobilePlusStatus(beforeDispatch: {})
        let plan = try XCTUnwrap(status)
        try session.verifyRosterGeneration(plan.historyGeneration, scope: scope)
        let file = PendingMessageAttachment(data: Data([1]), name: "one.txt", mime: "text/plain", kind: .file)
        func park(_ owner: MobilePlusPlan) {
            session.mobilePlusDraft = MobilePlusDraft(owner: owner, text: "", files: [file], model: nil,
                pending: nil, dispatched: false, turns: [], importFailed: false, limitNotice: nil)
        }
        park(plan)
        let prepared = await session.prepareMobileHistoryErasure(language: "en")
        let eraseOld = try XCTUnwrap(prepared)
        XCTAssertNotNil(home.pairingWarning(for: session))
        AccountWorkspaceFixture.changeBatchOwner(history: plan.historyGeneration + 1)
        await eraseOld()
        XCTAssertNotNil(session.actionError)
        XCTAssertEqual(session.mobilePlusDraft?.verified(for: plan)?.files, [file])
        XCTAssertEqual(scope.identity, session.accountWorkspaceIdentity)

        let nextStatus = try await client.mobilePlusStatus(beforeDispatch: {})
        let next = try XCTUnwrap(nextStatus)
        try session.verifyRosterGeneration(next.historyGeneration, scope: scope)
        park(next)
        await eraseOld()
        XCTAssertEqual(AccountWorkspaceFixture.captures().filter { $0.path == "/api/mobile-history/erase" }.count, 1)
        XCTAssertEqual(session.mobilePlusDraft?.verified(for: next)?.files, [file])
        let revision = session.accountWorkspaceHistoryRevision
        let fresh = await session.prepareMobileHistoryErasure(language: "en")
        let erase = try XCTUnwrap(fresh)
        await erase()
        XCTAssertNotEqual(session.accountWorkspaceHistoryRevision, revision)
        XCTAssertNil(session.mobilePlusDraft)
        XCTAssertNil(home.pairingWarning(for: session))
        XCTAssertFalse(session.hasUnsavedHomeChanges(text: "", provider: home))
    }

    func testPairingLinkCannotReplaceAnUnsavedProviderSetupBeforeConfirmation() throws {
        let (_, transport, client) = try newClient()
        defer { transport.invalidateAndCancel() }
        let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture_synthetic")
        let home = ProviderHome()
        let editorID = UUID()
        home.setEditorDirty(true, editorID: editorID)
        let url = try XCTUnwrap(URL(string: "startupbot://pair?address=mac.local&code=123456"))
        session.receivePairingURL(url, home: home)
        let prompt = try XCTUnwrap(home.pairingPrompt)
        XCTAssertEqual(prompt.editorID, editorID)
        XCTAssertFalse(session.pairingRequested)
        XCTAssertNil(session.pairingInvite)
        session.replaceFixtureClient(client, restartRuntime: false)
        XCTAssertNil(home.resolvePairing(prompt, discard: true, in: session.providerHomeScope))
        XCTAssertFalse(session.pairingRequested)
        home.setEditorDirty(false, editorID: editorID)
        session.receivePairingURL(url, home: home)
        XCTAssertTrue(session.pairingRequested)
        XCTAssertNotNil(session.pairingInvite)
    }

    func testPairingWhileAChildEditorIsCleanStillProtectsOtherCompanyDrafts() throws {
        let (_, transport, client) = try newClient()
        defer { transport.invalidateAndCancel() }
        let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture_synthetic")
        let home = ProviderHome()
        let parent = UUID(), child = UUID()
        let url = try XCTUnwrap(URL(string: "startupbot://pair?address=mac.local&code=123456"))
        home.setEditorPresented(true, editorID: parent)
        home.setEditorDirty(true, editorID: parent)
        home.setEditorPresented(true, editorID: child)
        home.setEditorDirty(true, editorID: child)
        home.setEditorDirty(false, editorID: child)
        XCTAssertTrue(session.hasUnsavedHomeChanges(text: "", provider: home))
        XCTAssertNotNil(home.pairingWarning(for: session))
        session.receivePairingURL(url, home: home)
        let prompt = try XCTUnwrap(home.pairingPrompt)
        XCTAssertEqual(prompt.editorID, child)
        XCTAssertFalse(session.pairingRequested)
        XCTAssertNil(session.pairingInvite)
        home.setEditorPresented(false, editorID: child)
        XCTAssertNil(home.resolvePairing(prompt, discard: true, in: session.providerHomeScope))
        session.receivePairingURL(url, home: home)
        let again = try XCTUnwrap(home.pairingPrompt)
        XCTAssertEqual(again.editorID, parent)
        XCTAssertNil(home.resolvePairing(again, discard: false, in: session.providerHomeScope))
        XCTAssertFalse(session.pairingRequested)
        home.setEditorDirty(false, editorID: parent)
        home.setEditorPresented(false, editorID: parent)
        XCTAssertFalse(session.hasUnsavedHomeChanges(text: "", provider: home))
        XCTAssertNil(home.pairingWarning(for: session))
        session.receivePairingURL(url, home: home)
        XCTAssertTrue(session.pairingRequested)
    }

    func testCompanyDraftSurvivesReconnectOnlyForSameVerifiedOwnerAndHistory() throws {
        let identity = AccountWorkspaceIdentity(connectionID: "one", clientRevision: UUID(), historyRevision: UUID())
        let first = AccountWorkspaceScope(identity: identity, liveRevision: UUID())
        let owner = CompanyOwner(account: "owner", historyGeneration: 1)
        var draft = CompanyCreationDraft()
        draft.bind(to: first, owner: owner, canCreate: true)
        draft.begin(in: Locale(identifier: "en-US"))
        XCTAssertFalse(draft.needsDiscardConfirmation)
        draft.resumeEditing = false
        XCTAssertFalse(draft.needsDiscardConfirmation)
        draft.setup.name = "Studio"
        XCTAssertTrue(draft.needsDiscardConfirmation)
        draft.begin(in: Locale(identifier: "en-US"))
        let reconnected = AccountWorkspaceScope(identity: identity, liveRevision: UUID())
        draft.bind(to: reconnected, owner: owner, canCreate: true)
        XCTAssertEqual(draft.setup.name, "Studio")
        XCTAssertTrue(draft.resumeEditing)
        for changed in [
            AccountWorkspaceIdentity(connectionID: "two", clientRevision: identity.clientRevision, historyRevision: identity.historyRevision),
            AccountWorkspaceIdentity(connectionID: "one", clientRevision: UUID(), historyRevision: identity.historyRevision),
            AccountWorkspaceIdentity(connectionID: "one", clientRevision: identity.clientRevision, historyRevision: UUID())
        ] {
            var replacement = draft
            replacement.bind(to: .init(identity: changed, liveRevision: UUID()), owner: owner, canCreate: true)
            XCTAssertTrue(replacement.setup.name.isEmpty)
            XCTAssertFalse(replacement.resumeEditing)
        }
        var restricted = draft
        restricted.bind(to: first, owner: owner, canCreate: false)
        XCTAssertFalse(restricted.needsDiscardConfirmation)
        XCTAssertTrue(restricted.setup.name.isEmpty)
        XCTAssertFalse(restricted.resumeEditing)
        var erased = draft
        erased.bind(to: reconnected, owner: .init(account: "owner", historyGeneration: 2), canCreate: true)
        XCTAssertFalse(erased.needsDiscardConfirmation)
        XCTAssertTrue(erased.setup.name.isEmpty)
        draft.bind(to: reconnected, owner: .init(account: "another", historyGeneration: 1), canCreate: true)
        XCTAssertFalse(draft.needsDiscardConfirmation)
        XCTAssertTrue(draft.setup.name.isEmpty)
        XCTAssertFalse(draft.resumeEditing)
    }

    func testSettingsCompanyScopeRejectsStaleAndUnsupportedSessions() async throws {
        AccountWorkspaceFixture.reset()
        let (connection, transport, client) = try newClient()
        defer {
            transport.invalidateAndCancel()
            AccountSharingPreference.forget(connection.id)
            AccountWorkspaceFixture.reset()
        }
        let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture_synthetic")
        let scope = try XCTUnwrap(session.companyWorkspaceScope)
        XCTAssertTrue(session.state.bots.isEmpty)
        XCTAssertTrue(AccountWorkspaceFixture.captures().isEmpty)
        let (owner, index) = try await session.verifiedCompanyDirectory(in: scope)
        XCTAssertEqual(owner.account, AccountWorkspaceFixture.consentAccount)
        XCTAssertEqual(owner.historyGeneration, 0)
        XCTAssertEqual(index.version, 0)
        XCTAssertTrue(index.companies.isEmpty)
        XCTAssertEqual(AccountWorkspaceFixture.captures().map(\.path), ["/api/mobile-history", "/api/opc"])
        for (account, generation) in [("different", 0), (owner.account, 1), (" ", 0), (owner.account, -1)] {
            AccountWorkspaceFixture.changeBatchOwner(account: account, history: generation)
            do {
                _ = try await session.verifiedCompanyDirectory(in: scope, expecting: owner)
                XCTFail("A changed or invalid owner must not open the directory")
            } catch let error as URLError { XCTAssertEqual(error.code, .cannotParseResponse) }
            do {
                _ = try await session.performCompanyAction(.read("one"), in: scope, owner: owner, whilePresented: { true })
                XCTFail("A profile selected before an account or history change must not open")
            } catch let error as URLError { XCTAssertEqual(error.code, .cannotParseResponse) }
        }
        XCTAssertEqual(AccountWorkspaceFixture.captures().filter { $0.path == "/api/opc" }.count, 1)
        AccountWorkspaceFixture.changeBatchOwner(account: "different")
        do {
            _ = try await session.verifiedCompanyDirectory(in: scope)
            XCTFail("The server must confirm the account on the list request")
        } catch APIError.status(code: 409, message: "account_changed") {}
        AccountWorkspaceFixture.reset(old: true)
        do {
            _ = try await session.verifiedCompanyDirectory(in: scope)
            XCTFail("An unsupported gateway must not return an empty profile list")
        } catch APIError.status(code: 404, message: "not_found") {}
        let priorRequests = AccountWorkspaceFixture.captures().count
        session.replaceFixtureClient(client, restartRuntime: false)
        XCTAssertNotEqual(session.companyWorkspaceScope, scope)
        do {
            _ = try await session.verifiedCompanyDirectory(in: scope)
            XCTFail("A replaced session must not authorize an old route")
        } catch is CancellationError {}
        XCTAssertEqual(AccountWorkspaceFixture.captures().count, priorRequests)
        let identity = try XCTUnwrap(session.companyWorkspaceIdentity)
        session.disconnect()
        XCTAssertNil(session.companyWorkspaceScope)
        XCTAssertEqual(session.companyWorkspaceIdentity, identity)
        let plan = try JSONDecoder().decode(Fleet.self, from: Data(#"{"bots":[],"groups":[],"planOnly":true}"#.utf8))
        let planSession = Session(fixtureClient: client, fleet: plan, fixtureToken: "sb_mobile_fixture_synthetic")
        XCTAssertNil(planSession.companyWorkspaceScope)
        var computer = connection
        computer.serverEnvironmentId = nil
        let paired = Session(fixtureClient: CompanionClient(connection: computer, token: "fixture", session: transport))
        XCTAssertNil(paired.companyWorkspaceScope)
    }

    func testOldGatewayKeepsLegacyNewThreadAndDoesNotAdvertiseOrWriteNewRoutes() async throws {
        AccountWorkspaceFixture.reset(old:true)
        let (connection,transport,client)=try newClient()
        defer { transport.invalidateAndCancel(); AccountSharingPreference.forget(connection.id) }
        let session=Session(fixtureClient:client,fixtureToken:"sb_mobile_fixture_synthetic")
        let directory=AccountAgentDirectory();let scope=try XCTUnwrap(session.accountWorkspaceScope)
        await directory.refresh(session,scope:scope)
        XCTAssertNil(directory.current(session))
        do { _ = try await directory.createAgent(name:"Research",session,scope:scope);XCTFail("Unsupported mutation") }
        catch { XCTAssertTrue(error is CancellationError) }
        XCTAssertEqual(AccountWorkspaceFixture.captures().map(\.path),["/api/account-agents"])
        let legacy = await session.createBot()
        XCTAssertEqual(legacy?.name,"Ken")
        XCTAssertEqual(AccountWorkspaceFixture.captures().last?.path,"/api/bots")
    }
    func testOnlyExplicitLedgerTerminalStatesAreDurable() throws {
        let id="88888888-8888-4888-8888-888888888888"
        let descriptor: [String: Any] = ["id":AccountWorkspaceFixture.group,"name":"Fixture group","createdAt":1,
            "memberIds":[AccountWorkspaceFixture.chief,AccountWorkspaceFixture.agent],"threadId":AccountWorkspaceFixture.thread,
            "defaultResponder":["kind":"member","botId":AccountWorkspaceFixture.chief],"conversationSupported":true,
            "responderModes":["member"],"durableGroupTurnState":true,"busy":false]
        for state in ["complete","limited","stopped","interrupted","running","stopping","future-state",nil] as [String?] {
            var row: [String: Any] = ["id":id,"role":"user","kind":"text","at":1,"text":"Fixture"]
            row["mobileTurnState"] = state
            let raw = try JSONSerialization.data(withJSONObject:["group":descriptor,"messages":[row],"hasMore":false])
            let page = try JSONDecoder().decode(AccountGroupPage.self,from:raw)
            XCTAssertEqual(page.isTerminalUserTurn(id),state.map { ["complete","limited","stopped","interrupted"].contains($0) } == true)
            XCTAssertFalse(page.isTerminalUserTurn("different"))
        }
    }
    func testRemoteEraseInvalidatesGroupDraftAndRejectsOlderRoster() async throws {
        AccountWorkspaceFixture.reset()
        let (connection, transport, client) = try newClient()
        defer { transport.invalidateAndCancel(); AccountSharingPreference.forget(connection.id) }
        let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture_synthetic")
        let directory = AccountAgentDirectory()
        let initial = try XCTUnwrap(session.accountWorkspaceScope)
        await directory.refresh(session, scope: initial)
        let chat = directory.conversation(AccountWorkspaceFixture.group)
        chat.draft = "Before deletion"
        let route = AccountGroupRoute(scope: initial, id: AccountWorkspaceFixture.group, threadID: AccountWorkspaceFixture.thread)
        await directory.refresh(session, scope: initial)
        XCTAssertEqual(directory.conversation(AccountWorkspaceFixture.group).draft, "Before deletion")
        XCTAssertFalse(route.historyWasErased(for: session.accountWorkspaceIdentity))
        AccountWorkspaceFixture.changeBatchOwner(history: 1)
        await directory.refresh(session, scope: initial)
        let updated = try XCTUnwrap(session.accountWorkspaceScope)
        XCTAssertNotEqual(initial.identity, updated.identity)
        XCTAssertTrue(route.historyWasErased(for: session.accountWorkspaceIdentity))
        XCTAssertFalse(route.historyWasErased(for: nil))
        XCTAssertFalse(route.historyWasErased(for: .init(connectionID: updated.identity.connectionID,
                                                        clientRevision: UUID(), historyRevision: updated.identity.historyRevision)))
        XCTAssertNil(directory.current(session, for: initial))
        XCTAssertTrue(directory.conversation(AccountWorkspaceFixture.group).draft.isEmpty)
        await directory.refresh(session, scope: updated)
        XCTAssertNotNil(directory.current(session))
        XCTAssertNil(route.rebound(in: directory.current(session)))
        XCTAssertTrue(route.historyWasErased(for: session.accountWorkspaceIdentity))
        XCTAssertThrowsError(try session.verifyRosterGeneration(nil, scope: updated))
        AccountWorkspaceFixture.changeBatchOwner(history: 0)
        await directory.refresh(session, scope: updated)
        XCTAssertNil(directory.current(session))
        XCTAssertEqual(session.accountWorkspaceScope, updated)
    }

    func testLocalGroupMatchesRequireCurrentAccountRoster() async throws {
        AccountWorkspaceFixture.reset()
        let (connection, transport, client) = try newClient()
        defer { transport.invalidateAndCancel(); AccountSharingPreference.forget(connection.id) }
        let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture_synthetic")
        let directory = AccountAgentDirectory()
        await directory.refresh(session, scope: session.accountWorkspaceScope)
        let roster = try XCTUnwrap(directory.current(session))
        let requests = AccountWorkspaceFixture.captures().count
        let exact = AgentDirectory.accountGroups(roster, matching: "  FIXTURE GROUP ")
        XCTAssertEqual(exact.map(\.id), [AccountWorkspaceFixture.group])
        XCTAssertEqual(exact.first?.item.threadId, AccountWorkspaceFixture.thread)
        XCTAssertEqual(AgentDirectory.accountGroups(roster, matching: "ture").first?.title, "Fixture group")
        XCTAssertTrue(AgentDirectory.accountGroups(roster, matching: " @Fixture").isEmpty)
        XCTAssertTrue(AgentDirectory.accountGroups(roster, matching: "missing").isEmpty)
        XCTAssertEqual(AccountWorkspaceFixture.captures().count, requests)
        await session.disconnectFixtureAndWait()
        XCTAssertTrue(AgentDirectory.accountGroups(directory.current(session), matching: "Fixture").isEmpty)
    }

    func testOlderAgentContractCannotAdvertiseGroupConversationWithoutDurableStateCapability() async throws {
        AccountWorkspaceFixture.reset(oldGroup:true)
        let (connection,transport,client)=try newClient()
        defer { transport.invalidateAndCancel(); AccountSharingPreference.forget(connection.id) }
        let session=Session(fixtureClient:client,fixtureToken:"sb_mobile_fixture_synthetic")
        let directory=AccountAgentDirectory();let scope=try XCTUnwrap(session.accountWorkspaceScope)
        await directory.refresh(session,scope:scope)
        XCTAssertEqual(directory.current(session)?.agents.separateAgentCreation,true)
        XCTAssertNil(directory.current(session)?.groups)
        XCTAssertTrue(AgentDirectory.accountGroups(directory.current(session), matching: "Fixture").isEmpty)
        XCTAssertEqual(AccountWorkspaceFixture.captures().map(\.path),["/api/account-agents"],"Do not discover or advertise the unsafe older group contract")
    }
    func testGroupRosterRecoveryNeverRepeatsSuccessfulAgentCreation() async throws {
        for path in ["/api/account-agents", "/api/account-groups"] {
            AccountWorkspaceFixture.reset()
            let (connection, transport, client) = try newClient()
            defer { transport.invalidateAndCancel(); AccountSharingPreference.forget(connection.id) }
            let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture_synthetic")
            let scope = try XCTUnwrap(session.accountWorkspaceScope)
            let directory = AccountAgentDirectory()
            await directory.refresh(session, scope: scope)
            let member = try await directory.createAgent(name: "Planner", session, scope: scope)
            AccountWorkspaceFixture.failNextRoster(path)
            await directory.refresh(session, scope: scope)
            XCTAssertNil(directory.current(session)?.groups)
            await directory.retryGroupRoster(session, for: scope)
            let restored = try XCTUnwrap(directory.current(session))
            XCTAssertEqual(restored.groups?.supported, true)
            XCTAssertTrue(restored.agents.bots.contains { $0.id == member.id })
            XCTAssertEqual(AccountWorkspaceFixture.captures().filter { $0.method == "POST" && $0.path == "/api/account-agents" }.count, 1)
        }
    }

    func testScopedCreationAndGroupChatRetryConsentAndThreadRotation() async throws {
        AccountWorkspaceFixture.reset(failOnce:true)
        let (connection,transport,client)=try newClient()
        defer { transport.invalidateAndCancel(); AccountSharingPreference.forget(connection.id) }
        let session=Session(fixtureClient:client,fixtureToken:"sb_mobile_fixture_synthetic")
        let scope=try XCTUnwrap(session.accountWorkspaceScope);let directory=AccountAgentDirectory()
        await directory.refresh(session,scope:scope)
        XCTAssertEqual(directory.current(session)?.agents.separateAgentCreation,true)
        XCTAssertEqual(directory.current(session)?.groups?.groups.first?.id,AccountWorkspaceFixture.group)
        do { _ = try await directory.createAgent(name:"New Research",session,scope:scope);XCTFail("Expected uncertain response") } catch {}
        let agentIntent=try XCTUnwrap(directory.pendingAgent)
        let bot=try await directory.createAgent(name:"New Research",session,scope:scope)
        XCTAssertEqual(bot.id,AccountWorkspaceFixture.createdAgent);XCTAssertNil(directory.pendingAgent)
        let agentWrites=AccountWorkspaceFixture.captures().filter { $0.method=="POST" && $0.path=="/api/account-agents" }
        XCTAssertEqual(agentWrites.count,2)
        XCTAssertTrue(agentWrites.allSatisfy { $0.body["requestId"] as? String == agentIntent.requestID.uuidString.lowercased() })
        let members=[AccountWorkspaceFixture.chief,AccountWorkspaceFixture.agent]
        do { _ = try await directory.createGroup(name:"Fixture group",members:members,responder:members[0],session,scope:scope);XCTFail("Expected uncertain response") } catch {}
        let groupIntent=try XCTUnwrap(directory.pendingGroup)
        let group=try await directory.createGroup(name:"Fixture group",members:members,responder:members[0],session,scope:scope)
        XCTAssertNil(directory.pendingGroup)
        let groupWrites=AccountWorkspaceFixture.captures().filter { $0.method=="POST" && $0.path=="/api/account-groups" }
        XCTAssertEqual(groupWrites.count,2)
        XCTAssertTrue(groupWrites.allSatisfy { $0.body["requestId"] as? String == groupIntent.requestID.uuidString.lowercased() && $0.body["memberIds"] as? [String] == members })
        let chat=directory.conversation(group.id)
        await chat.refresh(session,scope:scope)
        chat.draft="Synthetic test message";chat.responder=members[1]
        let intent=try XCTUnwrap(chat.prepare(session,scope:scope));XCTAssertFalse(session.allowsAI)
        let prior=AccountWorkspaceFixture.captures().count
        await chat.send(intent,session,scope:scope,consent:nil)
        XCTAssertEqual(AccountWorkspaceFixture.captures().count,prior,"A denied AI sharing scope cannot POST")
        session.allowAI(true,for:scope.identity.clientRevision)
        await chat.send(intent,session,scope:scope,consent:nil)
        XCTAssertEqual(AccountWorkspaceFixture.captures().count,prior,"Ordinary local AI consent alone cannot POST a group message")
        session.allowAI(false,for:scope.identity.clientRevision)
        let consent = try await acceptGroupConsent(session,scope)
        XCTAssertFalse(session.allowsAI,"Granting group sharing alone cannot implicitly enable general AI permission")
        let afterConsent=AccountWorkspaceFixture.captures().count
        await chat.send(intent,session,scope:scope,consent:consent)
        XCTAssertEqual(AccountWorkspaceFixture.captures().count,afterConsent)
        session.allowAI(true,for:scope.identity.clientRevision)
        await chat.send(intent,session,scope:scope,consent:consent)
        XCTAssertEqual(chat.pending,intent);XCTAssertEqual(chat.draft,intent.text)
        let retry=try XCTUnwrap(chat.prepare(session,scope:scope));XCTAssertEqual(retry,intent)
        await chat.send(retry,session,scope:scope,consent:consent)
        XCTAssertNil(chat.pending);XCTAssertTrue(chat.draft.isEmpty)
        XCTAssertEqual(chat.messages.last?.from?.botId,members[1])
        XCTAssertEqual(chat.messages.last?.text,"Fixture reply")
        let sends=AccountWorkspaceFixture.captures().filter { $0.method=="POST" && $0.path.hasSuffix("/messages") }
        XCTAssertEqual(sends.count,2)
        XCTAssertTrue(sends.allSatisfy { $0.body["sendId"] as? String == intent.sendID.uuidString.lowercased() &&
            $0.body["threadId"] as? String == group.threadId && $0.body["responderId"] as? String == members[1] &&
            $0.body["text"] as? String == intent.text &&
            ($0.body["consent"] as? [String: String])?["version"] == "group-managed-ai-v2" &&
            ($0.body["consent"] as? [String: String])?["grantId"] == consent.receipt.grantId })
        XCTAssertTrue(AccountWorkspaceFixture.captures().allSatisfy(\.authorized))
        let checks = AccountWorkspaceFixture.identityChecks()
        XCTAssertGreaterThanOrEqual(checks.0, AccountWorkspaceFixture.captures().count)
        XCTAssertFalse(checks.1,"Bearer must not be sent to issuer identity discovery")
        XCTAssertFalse(AccountWorkspaceFixture.captures().contains { $0.path.hasPrefix("/api/threads/") })
        chat.draft="Unsaved local group text"
        chat.invalidatePresentation()
        XCTAssertNil(chat.verifiedScope)
        XCTAssertNil(chat.prepare(session,scope:scope),"A cached thread cannot send before a fresh owner-scoped read")
        await chat.refresh(session,scope:scope)
        XCTAssertEqual(chat.verifiedScope,scope)
        XCTAssertEqual(chat.draft,"Unsaved local group text")
        chat.draft="Must not replay into a rotated history"
        chat.invalidatePresentation()
        AccountWorkspaceFixture.rotateThread();await chat.refresh(session,scope:scope)
        XCTAssertEqual(chat.group?.threadId,AccountWorkspaceFixture.rotatedThread)
        XCTAssertTrue(chat.draft.isEmpty);XCTAssertTrue(chat.messages.isEmpty);XCTAssertTrue(chat.threadChanged)
        let before=AccountWorkspaceFixture.captures().count
        await chat.send(intent,session,scope:scope,consent:consent);await chat.stop(session,scope:scope)
        XCTAssertEqual(AccountWorkspaceFixture.captures().count,before,"Stale intent or unknown turn must not write")
    }
    func testStopRequiresOwnAdmittedTurnAndAuthoritativeMatchingActiveID() async throws {
        AccountWorkspaceFixture.reset(admitOnFailure:true)
        let (connection,transport,client)=try newClient()
        defer { transport.invalidateAndCancel();AccountSharingPreference.forget(connection.id) }
        let session=Session(fixtureClient:client,fixtureToken:"sb_mobile_fixture_synthetic")
        let scope=try XCTUnwrap(session.accountWorkspaceScope);let directory=AccountAgentDirectory()
        await directory.refresh(session,scope:scope)
        let chat=directory.conversation(AccountWorkspaceFixture.group)
        await chat.refresh(session,scope:scope)
        chat.draft="Synthetic admitted turn";chat.responder=AccountWorkspaceFixture.agent
        let intent=try XCTUnwrap(chat.prepare(session,scope:scope))
        session.allowAI(true,for:scope.identity.clientRevision)
        let consent = try await acceptGroupConsent(session,scope)
        await chat.send(intent,session,scope:scope,consent:consent)
        XCTAssertEqual(chat.pending,intent,"A running history row is not a durable send receipt")
        XCTAssertEqual(chat.draft,intent.text)
        XCTAssertEqual(chat.confirmedOwnTurn,intent)
        XCTAssertTrue(chat.group?.busy == true)
        XCTAssertNil(chat.group?.mobileTurnId)
        await chat.stop(session,scope:scope)
        XCTAssertFalse(AccountWorkspaceFixture.captures().contains { $0.path.hasSuffix("/interrupt") })
        AccountWorkspaceFixture.setTurnField(1);await chat.refresh(session,scope:scope)
        await chat.stop(session,scope:scope)
        XCTAssertFalse(AccountWorkspaceFixture.captures().contains { $0.path.hasSuffix("/interrupt") })
        AccountWorkspaceFixture.setTurnField(2)
        for state in [nil, "future-state", "complete", "limited", "stopped", "interrupted"] as [String?] {
            AccountWorkspaceFixture.exposeBusyPersistedRow(state:state);await chat.refresh(session,scope:scope)
            XCTAssertFalse(chat.canStop(session,scope:scope),"Matching active descriptor alone is insufficient without running/stopping ledger evidence")
            await chat.stop(session,scope:scope)
            XCTAssertFalse(AccountWorkspaceFixture.captures().contains { $0.path.hasSuffix("/interrupt") })
        }
        AccountWorkspaceFixture.exposeBusyPersistedRow(state:"running");await chat.refresh(session,scope:scope)
        XCTAssertTrue(chat.canStop(session,scope:scope))
        AccountWorkspaceFixture.exposeBusyPersistedRow(state:"stopping");await chat.refresh(session,scope:scope)
        XCTAssertTrue(chat.canStop(session,scope:scope))
        chat.invalidatePresentation()
        XCTAssertFalse(chat.canStop(session,scope:scope),"A previous presentation's row cannot authorize Stop")
        await chat.refresh(session,scope:scope)
        XCTAssertTrue(chat.canStop(session,scope:scope))
        await chat.stop(session,scope:scope)
        let stop=try XCTUnwrap(AccountWorkspaceFixture.captures().last(where:{ $0.path.hasSuffix("/interrupt") }))
        XCTAssertEqual(stop.body["turnId"] as? String,intent.sendID.uuidString.lowercased())
        XCTAssertEqual(stop.body["threadId"] as? String,intent.threadID)
        XCTAssertFalse(chat.group?.busy == true)
        XCTAssertNil(chat.confirmedOwnTurn)
        XCTAssertNil(chat.pending,"An authenticated nonbusy row settles the stopped turn")
        XCTAssertTrue(chat.draft.isEmpty)
    }
    func testProvenGroupRefusalUnlocksOnlyTheFreshDraftWithoutResending() async throws {
        AccountWorkspaceFixture.reset()
        let (connection, transport, client) = try newClient()
        defer { transport.invalidateAndCancel(); AccountSharingPreference.forget(connection.id) }
        let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture_synthetic")
        let scope = try XCTUnwrap(session.accountWorkspaceScope)
        session.allowAI(true, for: scope.identity.clientRevision)
        let consent = try await acceptGroupConsent(session, scope)
        let chat = AccountGroupConversation(groupID: AccountWorkspaceFixture.group)
        await chat.refresh(session, scope: scope)
        chat.draft = "Keep this draft"
        chat.responder = AccountWorkspaceFixture.agent
        for status in [400, 402, 409] {
            let intent = try XCTUnwrap(chat.prepare(session, scope: scope))
            AccountWorkspaceFixture.refuseNextSend(status)
            await chat.send(intent, session, scope: scope, consent: consent)
            XCTAssertNil(chat.pending)
            XCTAssertEqual(chat.draft, intent.text)
            XCTAssertEqual(chat.responder, intent.responder)
            XCTAssertEqual(session.actionError, "Fixture refusal")
            let next = try XCTUnwrap(chat.prepare(session, scope: scope))
            XCTAssertNotEqual(next.sendID, intent.sendID)
        }
        chat.draft = "Edited draft"
        chat.responder = AccountWorkspaceFixture.chief
        let edited = try XCTUnwrap(chat.prepare(session, scope: scope))
        XCTAssertEqual(edited.text, chat.draft)
        XCTAssertEqual(edited.responder, chat.responder)
        XCTAssertEqual(AccountWorkspaceFixture.captures().filter { $0.method == "POST" && $0.path.hasSuffix("/messages") }.count, 3)
    }

    func testGroupRefusalCannotUnlockAnUncertainPaymentOrRetry() async throws {
        for (status, evidence, wrongThread) in [(402, false, false), (409, true, true), (503, true, false)] {
            AccountWorkspaceFixture.reset()
            let (connection, transport, client) = try newClient()
            defer { transport.invalidateAndCancel(); AccountSharingPreference.forget(connection.id) }
            let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture_synthetic")
            let scope = try XCTUnwrap(session.accountWorkspaceScope)
            session.allowAI(true, for: scope.identity.clientRevision)
            let consent = try await acceptGroupConsent(session, scope)
            let chat = AccountGroupConversation(groupID: AccountWorkspaceFixture.group)
            await chat.refresh(session, scope: scope)
            chat.draft = "Preserve the original request"
            let intent = try XCTUnwrap(chat.prepare(session, scope: scope))
            AccountWorkspaceFixture.refuseNextSend(status, evidence: evidence, wrongThread: wrongThread)
            await chat.send(intent, session, scope: scope, consent: consent)
            XCTAssertEqual(chat.pending, intent)
            let retry = try XCTUnwrap(chat.prepare(session, scope: scope))
            XCTAssertEqual(retry, intent)
            AccountWorkspaceFixture.refuseNextSend(409)
            await chat.send(retry, session, scope: scope, consent: consent)
            XCTAssertEqual(chat.pending, intent)
            XCTAssertEqual(chat.draft, intent.text)
            let sends = AccountWorkspaceFixture.captures().filter { $0.method == "POST" && $0.path.hasSuffix("/messages") }
            XCTAssertEqual(sends.count, 2)
            XCTAssertTrue(sends.allSatisfy { $0.body["sendId"] as? String == intent.sendID.uuidString.lowercased() })
        }
    }

    func testRunningRowThenRetryableFailureKeepsDraftAndLateIdleReadCannotEraseAcknowledgedTurn() async throws {
        AccountWorkspaceFixture.reset(delayedRunningFailure:true)
        let (connection,transport,client)=try newClient()
        defer { transport.invalidateAndCancel();AccountSharingPreference.forget(connection.id) }
        let session=Session(fixtureClient:client,fixtureToken:"sb_mobile_fixture_synthetic")
        let scope=try XCTUnwrap(session.accountWorkspaceScope);let directory=AccountAgentDirectory()
        await directory.refresh(session,scope:scope)
        let chat=directory.conversation(AccountWorkspaceFixture.group)
        await chat.refresh(session,scope:scope)
        chat.draft="Synthetic request that can be retried";chat.responder=AccountWorkspaceFixture.agent
        let intent=try XCTUnwrap(chat.prepare(session,scope:scope))
        session.allowAI(true,for:scope.identity.clientRevision)
        let consent = try await acceptGroupConsent(session,scope)
        let running=Task { await chat.send(intent,session,scope:scope,consent:consent) }
        for _ in 0..<100 {
            if AccountWorkspaceFixture.captures().contains(where: { $0.method=="POST" && $0.path.hasSuffix("/messages") }) { break }
            try await Task.sleep(for:.milliseconds(20))
        }
        await chat.refresh(session,scope:scope)
        XCTAssertEqual(chat.confirmedOwnTurn,intent)
        XCTAssertEqual(chat.pending,intent)
        XCTAssertEqual(chat.draft,intent.text)
        XCTAssertTrue(chat.group?.busy == true)
        XCTAssertTrue(AccountWorkspaceFixture.failRunningSend())
        await running.value
        XCTAssertEqual(chat.pending,intent,"A retryable failed running row must not lose its immutable message/id")
        XCTAssertEqual(chat.draft,intent.text)
        XCTAssertTrue(chat.messages.isEmpty)
        XCTAssertNil(chat.confirmedOwnTurn)
        XCTAssertTrue(chat.failedSend)
        let retry=try XCTUnwrap(chat.prepare(session,scope:scope));XCTAssertEqual(retry,intent)
        let readsBefore=AccountWorkspaceFixture.captures().filter { $0.method=="GET" && $0.path.hasSuffix("/messages") }.count
        AccountWorkspaceFixture.holdNextGroupRead()
        let oldRead=Task { await chat.refresh(session,scope:scope) }
        for _ in 0..<100 {
            if AccountWorkspaceFixture.captures().filter({ $0.method=="GET" && $0.path.hasSuffix("/messages") }).count > readsBefore { break }
            try await Task.sleep(for:.milliseconds(20))
        }
        await chat.send(retry,session,scope:scope,consent:consent)
        XCTAssertEqual(chat.pending,intent,"HTTP 200 with an active own turn is not a durable send receipt")
        XCTAssertEqual(chat.draft,intent.text)
        XCTAssertEqual(chat.confirmedOwnTurn,intent)
        XCTAssertEqual(chat.group?.mobileTurnId,intent.sendID.uuidString.lowercased())
        XCTAssertTrue(AccountWorkspaceFixture.releaseDelayedRead());await oldRead.value
        XCTAssertTrue(chat.group?.busy == true,"Late idle response must not overwrite the newer active state")
        XCTAssertEqual(chat.confirmedOwnTurn,intent)
        XCTAssertNil(chat.prepare(session,scope:scope),"Do not retry an acknowledged but still running turn")
        for state in ["running", "stopping", "future-state", nil] as [String?] {
            AccountWorkspaceFixture.exposeIdlePersistedRow(state:state)
            await chat.refresh(session,scope:scope)
            XCTAssertFalse(chat.group?.busy == true)
            XCTAssertEqual(chat.pending,intent,"Only an explicitly terminal ledger row is durable")
            XCTAssertEqual(chat.draft,intent.text)
            XCTAssertTrue(chat.pendingAwaitingLedger)
            XCTAssertFalse(chat.failedSend,"Present unresolved ledger row is waiting, not a failed send")
            XCTAssertNil(chat.prepare(session,scope:scope),"Do not offer Retry while the exact own unresolved row still exists")
            let requests = AccountWorkspaceFixture.captures().count
            await chat.send(intent,session,scope:scope,consent:consent)
            XCTAssertEqual(AccountWorkspaceFixture.captures().count,requests,"Direct model dispatch must enforce the same waiting guard")
        }
        AccountWorkspaceFixture.dropAcknowledgedRunningTurn()
        await chat.refresh(session,scope:scope)
        XCTAssertEqual(chat.pending,intent,"A successful duplicate-running receipt can still disappear without charge")
        XCTAssertEqual(chat.draft,intent.text)
        XCTAssertTrue(chat.failedSend)
        XCTAssertFalse(chat.pendingAwaitingLedger,"A fresh page with the missing own row permits exact-id Retry")
        XCTAssertTrue(chat.messages.isEmpty)
        XCTAssertNil(chat.confirmedOwnTurn)
        let finalRetry=try XCTUnwrap(chat.prepare(session,scope:scope));XCTAssertEqual(finalRetry,intent)
        await chat.send(finalRetry,session,scope:scope,consent:consent)
        XCTAssertNil(chat.pending,"Only durable idle exact history settles the pending group message")
        XCTAssertTrue(chat.draft.isEmpty)
        XCTAssertEqual(chat.messages.last?.text,"Fixture reply")
        let writes=AccountWorkspaceFixture.captures().filter { $0.method=="POST" && $0.path.hasSuffix("/messages") }
        XCTAssertEqual(writes.count,3)
        XCTAssertTrue(writes.allSatisfy { $0.body["sendId"] as? String == intent.sendID.uuidString.lowercased() && $0.body["text"] as? String == intent.text })
    }
    func testMissingConsentVersionKeepsGroupUnsupportedEvenWithDurableLedger() async throws {
        AccountWorkspaceFixture.reset(oldConsent:true)
        let (connection,transport,client)=try newClient()
        defer { transport.invalidateAndCancel(); AccountSharingPreference.forget(connection.id) }
        let session=Session(fixtureClient:client,fixtureToken:"sb_mobile_fixture_synthetic")
        let directory=AccountAgentDirectory();let scope=try XCTUnwrap(session.accountWorkspaceScope)
        await directory.refresh(session,scope:scope)
        XCTAssertEqual(directory.current(session)?.agents.durableGroupTurnState,true)
        XCTAssertNil(directory.current(session)?.groups)
        XCTAssertEqual(AccountWorkspaceFixture.captures().map(\.path),["/api/account-agents"])
    }

    func testSessionWideV2DoesNotExposeGroupsOrBlockIndependentAgentCreation() async throws {
        AccountWorkspaceFixture.reset(unbound: true)
        let (connection, transport, client) = try newClient()
        defer { transport.invalidateAndCancel(); AccountSharingPreference.forget(connection.id) }
        let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture_synthetic")
        let scope = try XCTUnwrap(session.accountWorkspaceScope)
        let directory = AccountAgentDirectory()
        await directory.refresh(session, scope: scope)
        let visible = try XCTUnwrap(directory.current(session))
        XCTAssertTrue(visible.agents.separateAgentCreation)
        XCTAssertFalse(visible.agents.supportsGroups)
        XCTAssertNil(visible.groups)
        XCTAssertEqual(AccountWorkspaceFixture.captures().map(\.path), ["/api/account-agents"])
    }

    func testConsentRejectsWrongGroupOnReadAndWriteAndCannotCrossRooms() async throws {
        AccountWorkspaceFixture.reset()
        let (connection, transport, client) = try newClient()
        defer { transport.invalidateAndCancel(); AccountSharingPreference.forget(connection.id) }
        let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture_synthetic")
        let scope = try XCTUnwrap(session.accountWorkspaceScope)
        let target = AccountWorkspaceFixture.group
        let other = AccountWorkspaceFixture.otherGroup
        do { _ = try await session.readGroupConsent(scope, groupID: "../consent"); XCTFail("Invalid group path") }
        catch { XCTAssertTrue(error is APIError) }
        XCTAssertTrue(AccountWorkspaceFixture.captures().isEmpty)
        let prior = try await session.readGroupConsent(scope, groupID: target)
        AccountWorkspaceFixture.setWrongConsentGroup()
        do { _ = try await session.readGroupConsent(scope, groupID: target); XCTFail("GET for another group") }
        catch { XCTAssertTrue(error is APIError) }
        do {
            _ = try await session.decideGroupConsent(prior, accepted: true, scope: scope, groupID: target)
            XCTFail("POST receipt for another group")
        } catch { XCTAssertTrue(error is APIError) }
        AccountWorkspaceFixture.reset()
        let accepted = try await acceptGroupConsent(session, scope)
        XCTAssertEqual(accepted.receipt.groupId, target)
        let page = try await client.accountGroupMessages(groupID: target, beforeDispatch: {})
        let encoded = try JSONEncoder().encode(page.group)
        var copy = try XCTUnwrap(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        copy["id"] = other
        copy["threadId"] = AccountWorkspaceFixture.rotatedThread
        let room = try JSONDecoder().decode(AccountGroupDescriptor.self, from: JSONSerialization.data(withJSONObject: copy))
        XCTAssertTrue(room.supported)
        let priorCalls = AccountWorkspaceFixture.captures()
        XCTAssertEqual(priorCalls.filter { $0.path == AccountWorkspaceFixture.consentPath }.map(\.method), ["GET", "POST"])
        do {
            _ = try await session.decideGroupConsent(accepted, accepted: false, scope: scope, groupID: other)
            XCTFail("Another group cannot revoke this one")
        } catch { XCTAssertTrue(error is CancellationError) }
        do {
            _ = try await client.setAccountGroupConsent(accepted.receipt, accepted: true, groupID: other, beforeDispatch: {})
            XCTFail("Another group cannot rotate this grant")
        } catch { XCTAssertTrue(error is APIError) }
        do {
            _ = try await client.sendAccountGroupMessage(group: room, text: "Synthetic message", responder: AccountWorkspaceFixture.agent,
                                                       sendID: UUID(), consent: accepted.receipt, beforeDispatch: {})
            XCTFail("Another group cannot use this grant")
        } catch { XCTAssertTrue(error is APIError) }
        XCTAssertEqual(AccountWorkspaceFixture.captures().count, priorCalls.count, "Reject before authenticated dispatch")
    }

    func testReplacingCredentialWhileIssuerChecksConsentStopsThePost() async throws {
        AccountWorkspaceFixture.reset()
        let (connection, transport, client) = try newClient()
        defer { transport.invalidateAndCancel(); AccountSharingPreference.forget(connection.id) }
        let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture_synthetic")
        let scope = try XCTUnwrap(session.accountWorkspaceScope)
        let group = AccountWorkspaceFixture.group
        let prior = try await session.readGroupConsent(scope, groupID: group)
        AccountWorkspaceFixture.delayIdentityCheck()
        let decision = Task { try await session.decideGroupConsent(prior, accepted: true, scope: scope, groupID: group) }
        for _ in 0..<100 where !AccountWorkspaceFixture.identityPending() {
            try await Task.sleep(for: .milliseconds(20))
        }
        guard AccountWorkspaceFixture.identityPending() else {
            decision.cancel()
            return XCTFail("Issuer verification was not performed")
        }
        session.replaceFixtureClient(CompanionClient(connection: connection, token: "sb_mobile_fixture_other", session: transport),
                                     restartRuntime: false, fixtureToken: "sb_mobile_fixture_other")
        XCTAssertTrue(AccountWorkspaceFixture.releaseIdentityCheck())
        do { _ = try await decision.value; XCTFail("Old permission must expire before POST") }
        catch { XCTAssertTrue(error is CancellationError) }
        XCTAssertFalse(AccountWorkspaceFixture.captures().contains { $0.method == "POST" })
        XCTAssertFalse(AccountWorkspaceFixture.identityChecks().1)
    }

    func testConsentCASDeclineRotationAndExactDraftWithoutAutomaticReplay() async throws {
        AccountWorkspaceFixture.reset()
        let (connection,transport,client)=try newClient()
        defer { transport.invalidateAndCancel(); AccountSharingPreference.forget(connection.id) }
        let session=Session(fixtureClient:client,fixtureToken:"sb_mobile_fixture_synthetic")
        let directory=AccountAgentDirectory();let scope=try XCTUnwrap(session.accountWorkspaceScope)
        await directory.refresh(session,scope:scope)
        let chat=directory.conversation(AccountWorkspaceFixture.group)
        await chat.refresh(session,scope:scope)
        chat.draft="Keep this exact synthetic draft";chat.responder=AccountWorkspaceFixture.agent
        let intent=try XCTUnwrap(chat.prepare(session,scope:scope))
        let before=try await session.readGroupConsent(scope, groupID: AccountWorkspaceFixture.group)
        XCTAssertFalse(before.receipt.accepted)
        let declined=try await session.decideGroupConsent(before,accepted:false,scope:scope, groupID: AccountWorkspaceFixture.group)
        XCTAssertNotEqual(before.receipt.revision,declined.receipt.revision)
        XCTAssertNil(declined.receipt.grantId)
        session.allowAI(true,for:scope.identity.clientRevision)
        await chat.send(intent,session,scope:scope,consent:declined)
        do {
            _ = try await session.decideGroupConsent(before,accepted:true,scope:scope, groupID: AccountWorkspaceFixture.group)
            XCTFail("Stale approval must not resurrect a declined grant")
        } catch let error as APIError {
            guard case .status(409,_) = error else { return XCTFail("Expected CAS conflict") }
        }
        XCTAssertEqual(chat.prepare(session,scope:scope),intent,"Consent conflict preserves the unsent immutable request")
        let calls=AccountWorkspaceFixture.captures()
        let mutations=calls.filter { $0.method=="POST" && $0.path==AccountWorkspaceFixture.consentPath }
        XCTAssertEqual(mutations.count,2,"Do not automatically replay a stale approval")
        XCTAssertEqual(mutations[0].body["revision"] as? String,before.receipt.revision)
        XCTAssertEqual(mutations[1].body["revision"] as? String,before.receipt.revision)
        XCTAssertFalse(calls.contains{ $0.method=="POST" && $0.path.hasSuffix("/messages") })
        let fresh=try await session.readGroupConsent(scope, groupID: AccountWorkspaceFixture.group)
        XCTAssertFalse(fresh.receipt.accepted)
        let accepted=try await session.decideGroupConsent(fresh,accepted:true,scope:scope, groupID: AccountWorkspaceFixture.group)
        XCTAssertTrue(accepted.receipt.accepted)
        do {
            _ = try await session.decideGroupConsent(declined,accepted:false,scope:scope, groupID: AccountWorkspaceFixture.group)
            XCTFail("Stale revoke must not clear a rotated grant")
        } catch let error as APIError {
            guard case .status(409,_) = error else { return XCTFail("Expected CAS conflict") }
        }
        let current=try await session.readGroupConsent(scope, groupID: AccountWorkspaceFixture.group)
        XCTAssertEqual(current,accepted)
        let revoked=try await session.decideGroupConsent(current,accepted:false,scope:scope, groupID: AccountWorkspaceFixture.group)
        XCTAssertFalse(revoked.receipt.accepted)
        // An earlier grant cannot authorize a send after server revocation.
        await chat.send(intent,session,scope:scope,consent:accepted)
        XCTAssertEqual(chat.pending,intent);XCTAssertEqual(chat.draft,intent.text)
        XCTAssertTrue(chat.failedSend)
        let newState=try await session.readGroupConsent(scope, groupID: AccountWorkspaceFixture.group)
        XCTAssertFalse(newState.receipt.accepted)
        let regrant=try await session.decideGroupConsent(newState,accepted:true,scope:scope, groupID: AccountWorkspaceFixture.group)
        XCTAssertNotEqual(regrant.receipt.grantId,accepted.receipt.grantId)
        await chat.send(intent,session,scope:scope,consent:regrant)
        XCTAssertNil(chat.pending);XCTAssertTrue(chat.draft.isEmpty)
        let sends=AccountWorkspaceFixture.captures().filter { $0.method=="POST" && $0.path.hasSuffix("/messages") }
        XCTAssertEqual(sends.count,2)
        XCTAssertTrue(sends.allSatisfy {$0.body["sendId"] as? String==intent.sendID.uuidString.lowercased()})
        XCTAssertEqual((sends.last?.body["consent"] as? [String: String])?["grantId"],regrant.receipt.grantId)
    }

    func testConsentAccountMismatchAndDelayedOldScopeCannotBeUsed() async throws {
        AccountWorkspaceFixture.reset()
        let (connection,transport,client)=try newClient()
        defer { transport.invalidateAndCancel(); AccountSharingPreference.forget(connection.id) }
        let session=Session(fixtureClient:client,fixtureToken:"sb_mobile_fixture_synthetic")
        let old=try XCTUnwrap(session.accountWorkspaceScope)
        AccountWorkspaceFixture.setWrongConsentAccount()
        do { _ = try await session.readGroupConsent(old, groupID: AccountWorkspaceFixture.group); XCTFail("Wrong account") }
        catch { XCTAssertTrue(error is APIError) }
        XCTAssertFalse(AccountWorkspaceFixture.captures().contains { $0.method=="POST" })
        AccountWorkspaceFixture.reset()
        let prior=try await session.readGroupConsent(old, groupID: AccountWorkspaceFixture.group)
        AccountWorkspaceFixture.delayConsentRead()
        let pending=Task { try await session.readGroupConsent(old, groupID: AccountWorkspaceFixture.group) }
        for _ in 0..<100 {
            if AccountWorkspaceFixture.captures().filter({$0.path==AccountWorkspaceFixture.consentPath}).count>=2 { break }
            try await Task.sleep(for:.milliseconds(20))
        }
        session.replaceFixtureClient(CompanionClient(connection:connection,token:"sb_mobile_fixture_replaced",session:transport),restartRuntime:false,fixtureToken:"sb_mobile_fixture_replaced")
        let fresh=try XCTUnwrap(session.accountWorkspaceScope)
        XCTAssertNotEqual(old,fresh)
        XCTAssertTrue(AccountWorkspaceFixture.releaseConsentRead())
        do { _ = try await pending.value; XCTFail("Late receipt from previous scope") } catch {}
        do { _ = try await session.decideGroupConsent(prior,accepted:true,scope:fresh, groupID: AccountWorkspaceFixture.group); XCTFail("Old revision cannot be posted by new client") }
        catch { XCTAssertTrue(error is CancellationError) }
        XCTAssertFalse(AccountWorkspaceFixture.captures().contains { $0.method=="POST" })
    }

    func testSecondHelloDuringManagedTurnRebindsChatAndStopWithoutReusingApproval() async throws {
        AccountWorkspaceFixture.reset(admitOnFailure: true)
        let (connection, transport, client) = try newClient()
        let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture_synthetic", streamingSession: transport)
        addTeardownBlock {
            await session.disconnectFixtureAndWait()
            transport.invalidateAndCancel()
            AccountSharingPreference.forget(connection.id)
            AccountWorkspaceFixture.reset()
        }
        session.disconnect()
        session.connect()
        for _ in 0..<150 where session.accountWorkspaceScope == nil { try await Task.sleep(for: .milliseconds(20)) }
        let first = try XCTUnwrap(session.accountWorkspaceScope)
        let oldEntry = try XCTUnwrap(session.apiEntryScope)
        let directory = AccountAgentDirectory()
        await directory.refresh(session, scope: first)
        let route = AccountGroupRoute(scope: first, id: AccountWorkspaceFixture.group, threadID: AccountWorkspaceFixture.thread)
        let chat = directory.conversation(route.id)
        await chat.refresh(session, scope: first)
        session.allowAI(true, for: first.identity.clientRevision)
        let consent = try await acceptGroupConsent(session, first)
        AccountWorkspaceFixture.setTurnField(2)
        chat.draft = "A managed turn"
        chat.responder = AccountWorkspaceFixture.agent
        let intent = try XCTUnwrap(chat.prepare(session, scope: first))
        await chat.send(intent, session, scope: first, consent: consent)
        XCTAssertTrue(chat.canStop(session, scope: first))
        XCTAssertTrue(AccountWorkspaceFixture.publishTurnChange())
        for _ in 0..<150 where session.accountWorkspaceScope == first || session.accountWorkspaceScope == nil {
            try await Task.sleep(for: .milliseconds(20))
        }
        let fresh = try XCTUnwrap(session.accountWorkspaceScope)
        XCTAssertNotEqual(oldEntry, try XCTUnwrap(session.apiEntryScope))
        XCTAssertNotEqual(first, fresh)
        XCTAssertNil(route.rebound(in: directory.current(session)))
        XCTAssertTrue(AgentDirectory.accountGroups(directory.current(session), matching: "Fixture").isEmpty)
        await directory.refresh(session, scope: fresh)
        let current = try XCTUnwrap(route.rebound(in: directory.current(session)))
        XCTAssertEqual(AgentDirectory.accountGroups(directory.current(session), matching: "Fixture").map(\.id), [current.id])
        XCTAssertEqual(current.scope, fresh)
        XCTAssertEqual(current.threadID, route.threadID)
        XCTAssertFalse(route.historyChanged(in: directory.current(session)))
        XCTAssertFalse(route.historyChanged(in: nil))
        XCTAssertTrue(chat === directory.conversation(current.id))
        XCTAssertFalse(chat.canStop(session, scope: first))
        do {
            _ = try await session.decideGroupConsent(consent, accepted: false, scope: fresh, groupID: current.id)
            XCTFail("A rebinding cannot revive the old approval")
        } catch is CancellationError {}
        await chat.refresh(session, scope: fresh)
        XCTAssertTrue(chat.canStop(session, scope: fresh))
        await chat.stop(session, scope: fresh)
        XCTAssertNil(chat.pending)
        XCTAssertEqual(AccountWorkspaceFixture.captures().filter { $0.method == "POST" && $0.path.hasSuffix("/messages") }.count, 1)
        AccountWorkspaceFixture.rotateThread()
        await directory.refresh(session, scope: fresh)
        XCTAssertTrue(route.historyChanged(in: directory.current(session)))
        XCTAssertNil(route.rebound(in: directory.current(session)))
    }

    func testAgedOutReceiptNeedsAnExplicitProbeAndNeverPollutesVisibleHistory() async throws {
        AccountWorkspaceFixture.reset(admitOnFailure: true)
        let (connection, transport, client) = try newClient()
        defer { transport.invalidateAndCancel(); AccountSharingPreference.forget(connection.id) }
        let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture_synthetic")
        let scope = try XCTUnwrap(session.accountWorkspaceScope)
        let chat = AccountGroupConversation(groupID: AccountWorkspaceFixture.group)
        await chat.refresh(session, scope: scope)
        session.allowAI(true, for: scope.identity.clientRevision)
        let consent = try await acceptGroupConsent(session, scope)
        chat.draft = "This turn is older than one page"
        chat.responder = AccountWorkspaceFixture.agent
        let intent = try XCTUnwrap(chat.prepare(session, scope: scope))
        await chat.send(intent, session, scope: scope, consent: consent)
        XCTAssertEqual(chat.pending, intent)
        AccountWorkspaceFixture.exposeIdlePersistedRow(state: "running")
        AccountWorkspaceFixture.replaceTurnText("Conflicting short-page receipt")
        await chat.refresh(session, scope: scope)
        XCTAssertTrue(chat.failedRead)
        XCTAssertNil(chat.prepare(session, scope: scope))
        XCTAssertEqual(chat.pending, intent)
        XCTAssertTrue(AccountWorkspaceFixture.requestedReceipts().isEmpty)
        AccountWorkspaceFixture.replaceTurnText(intent.text)
        AccountWorkspaceFixture.pageOutTurn(probeStatus: 503)
        await chat.refresh(session, scope: scope)
        XCTAssertTrue(chat.failedRead)
        XCTAssertNil(chat.prepare(session, scope: scope))
        XCTAssertEqual(chat.pending, intent)
        AccountWorkspaceFixture.pageOutTurn(probeStatus: 200)
        await chat.refresh(session, scope: scope)
        XCTAssertTrue(chat.pendingAwaitingLedger)
        XCTAssertFalse(chat.canStop(session, scope: scope))
        XCTAssertNil(chat.prepare(session, scope: scope))
        AccountWorkspaceFixture.exposeIdlePersistedRow(state: "complete")
        await chat.refresh(session, scope: scope)
        XCTAssertNil(chat.pending)
        XCTAssertTrue(chat.draft.isEmpty)
        XCTAssertEqual(chat.messages.count, 50)
        XCTAssertTrue(chat.messages.allSatisfy { $0.id.hasPrefix("later-") })
        XCTAssertEqual(AccountWorkspaceFixture.requestedReceipts(), Array(repeating: intent.sendID.uuidString.lowercased(), count: 3))
        XCTAssertEqual(AccountWorkspaceFixture.captures().filter { $0.method == "POST" && $0.path.hasSuffix("/messages") }.count, 1)
    }

    func testSuccessfulChatSnapshotNeedsAStreamGreetingBeforeGrantingGroupAccess() async throws {
        AccountWorkspaceFixture.reset()
        let (connection, transport, client) = try newClient()
        let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture_synthetic", streamingSession: transport)
        addTeardownBlock {
            await session.disconnectFixtureAndWait()
            transport.invalidateAndCancel()
            AccountSharingPreference.forget(connection.id)
            AccountWorkspaceFixture.reset()
        }
        let old = try XCTUnwrap(session.accountWorkspaceScope)
        session.disconnect()
        AccountWorkspaceFixture.holdGreeting()
        session.connect()
        for _ in 0..<300 where session.status != .live { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertTrue(AccountWorkspaceFixture.captures().contains { $0.method == "GET" && $0.path == "/api/bots" })
        XCTAssertEqual(session.status, .live, "Standalone chat should recover from its authenticated snapshot")
        XCTAssertNil(session.accountWorkspaceScope, "A snapshot cannot authorize managed group operations")
        XCTAssertEqual(session.managedSnapshotIdentity(for: connection.id), old.identity)
        XCTAssertNil(session.managedSnapshotIdentity(for: "another-account"))
        XCTAssertFalse(AccountWorkspaceFixture.captures().contains { $0.path == "/api/mobile-plan/status" })
        XCTAssertTrue(AccountWorkspaceFixture.releaseGreeting())
        for _ in 0..<100 where session.accountWorkspaceScope == nil { try await Task.sleep(for: .milliseconds(20)) }
        let current = try XCTUnwrap(session.accountWorkspaceScope)
        XCTAssertEqual(old.identity, current.identity)
        XCTAssertNil(session.managedSnapshotIdentity(for: connection.id))
        XCTAssertNotEqual(old.liveRevision, current.liveRevision)
    }

    func testIssuerDelayDoesNotFreezeOrDispatchAnUnsentGroupDraftAfterRevocation() async throws {
        AccountWorkspaceFixture.reset()
        let (connection, transport, client) = try newClient()
        defer { transport.invalidateAndCancel(); AccountSharingPreference.forget(connection.id) }
        let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture_synthetic")
        let scope = try XCTUnwrap(session.accountWorkspaceScope)
        session.allowAI(true, for: scope.identity.clientRevision)
        let consent = try await acceptGroupConsent(session, scope)
        let chat = AccountGroupConversation(groupID: AccountWorkspaceFixture.group)
        await chat.refresh(session, scope: scope)
        chat.draft = "A message whose permission changes during preflight"
        chat.responder = AccountWorkspaceFixture.agent
        let intent = try XCTUnwrap(chat.prepare(session, scope: scope))
        AccountWorkspaceFixture.delayIdentityCheck()
        let send = Task { await chat.send(intent, session, scope: scope, consent: consent) }
        for _ in 0..<100 where !AccountWorkspaceFixture.identityPending() {
            try await Task.sleep(for: .milliseconds(20))
        }
        guard AccountWorkspaceFixture.identityPending() else {
            send.cancel()
            return XCTFail("Expected the issuer check to precede the message POST")
        }
        XCTAssertNil(chat.pending)
        session.allowAI(false, for: scope.identity.clientRevision)
        XCTAssertTrue(AccountWorkspaceFixture.releaseIdentityCheck())
        await send.value
        XCTAssertFalse(AccountWorkspaceFixture.captures().contains { $0.method == "POST" && $0.path.hasSuffix("/messages") })
        XCTAssertFalse(chat.sending)
        XCTAssertNil(chat.pending)
        XCTAssertEqual(chat.draft, intent.text)
        XCTAssertEqual(chat.prepare(session, scope: scope), intent)
        chat.draft = "An allowed edit before any dispatch"
        let edit = try XCTUnwrap(chat.prepare(session, scope: scope))
        XCTAssertNotEqual(edit.sendID, intent.sendID)
        XCTAssertEqual(edit.text, chat.draft)
    }

    func testDisconnectInvalidatesGroupConsentBeforeSameClientActualReconnect() async throws {
        AccountWorkspaceFixture.reset()
        let (connection,transport,client)=try newClient()
        let session=Session(fixtureClient:client,fixtureToken:"sb_mobile_fixture_synthetic",streamingSession:transport)
        addTeardownBlock {
            await session.disconnectFixtureAndWait()
            transport.invalidateAndCancel();AccountSharingPreference.forget(connection.id)
        }
        let old=try XCTUnwrap(session.accountWorkspaceScope)
        let directory=AccountAgentDirectory();await directory.refresh(session,scope:old)
        let chat=directory.conversation(AccountWorkspaceFixture.group)
        await chat.refresh(session,scope:old)
        chat.draft="Keep the exact disconnected draft";chat.responder=AccountWorkspaceFixture.agent
        let intent=try XCTUnwrap(chat.prepare(session,scope:old))
        session.allowAI(true,for:old.identity.clientRevision)
        let consent=try await acceptGroupConsent(session,old)
        let before=AccountWorkspaceFixture.captures().filter{$0.method=="POST"}.count
        session.disconnect()
        XCTAssertNil(session.accountWorkspaceScope,"Disconnect revokes live scope synchronously")
        XCTAssertNil(directory.current(session, for: old))
        XCTAssertEqual(chat.draft,intent.text)
        do { _ = try await session.readGroupConsent(old, groupID: AccountWorkspaceFixture.group); XCTFail("Disconnected scope cannot GET consent") }
        catch { XCTAssertTrue(error is CancellationError) }
        do { _ = try await session.decideGroupConsent(consent,accepted:false,scope:old, groupID: AccountWorkspaceFixture.group); XCTFail("Disconnected scope cannot POST consent") }
        catch { XCTAssertTrue(error is CancellationError) }
        await chat.send(intent,session,scope:old,consent:consent)
        XCTAssertEqual(AccountWorkspaceFixture.captures().filter{$0.method=="POST"}.count,before)
        session.connect()
        for _ in 0..<100 where session.accountWorkspaceScope == nil { try await Task.sleep(for:.milliseconds(20)) }
        let fresh=try XCTUnwrap(session.accountWorkspaceScope)
        XCTAssertEqual(fresh.identity,old.identity,"Same client and account, new live epoch")
        XCTAssertNotEqual(fresh.liveRevision,old.liveRevision)
        XCTAssertNil(directory.current(session, for: old))
        await directory.refresh(session, scope: fresh)
        XCTAssertEqual(directory.current(session, for: old)?.scope, fresh)
        await chat.refresh(session,scope:fresh)
        XCTAssertEqual(chat.draft,intent.text);XCTAssertEqual(chat.prepare(session,scope:fresh),intent)
        await chat.send(intent,session,scope:fresh,consent:consent)
        do { _ = try await session.decideGroupConsent(consent,accepted:false,scope:fresh, groupID: AccountWorkspaceFixture.group); XCTFail("Old receipt cannot bind the new live epoch") }
        catch { XCTAssertTrue(error is CancellationError) }
        XCTAssertEqual(AccountWorkspaceFixture.captures().filter{$0.method=="POST"}.count,before)
        let freshConsent=try await session.readGroupConsent(fresh, groupID: AccountWorkspaceFixture.group)
        XCTAssertEqual(freshConsent.receipt.grantId,consent.receipt.grantId,"Fresh verified GET, not a cached old receipt")
        await chat.send(intent,session,scope:fresh,consent:freshConsent)
        XCTAssertNil(chat.pending);XCTAssertTrue(chat.draft.isEmpty)
        XCTAssertEqual(AccountWorkspaceFixture.captures().filter{$0.method=="POST"}.count,before+1)
    }

    func testSameIDReplacementDiscardsOldCapabilityAndCannotDispatchOldIntent() async throws {
        AccountWorkspaceFixture.reset(deferredRoster:true)
        let (connection,transport,client)=try newClient()
        defer { transport.invalidateAndCancel();AccountSharingPreference.forget(connection.id) }
        let session=Session(fixtureClient:client,fixtureToken:"sb_mobile_fixture_synthetic")
        let directory=AccountAgentDirectory();let old=try XCTUnwrap(session.accountWorkspaceScope)
        let waiting=Task { await directory.refresh(session,scope:old) }
        for _ in 0..<100 {
            if !AccountWorkspaceFixture.captures().isEmpty { break }
            try await Task.sleep(for:.milliseconds(20))
        }
        XCTAssertEqual(AccountWorkspaceFixture.captures().count,1)
        session.replaceFixtureClient(CompanionClient(connection:connection,token:"sb_mobile_fixture_replaced",session:transport),restartRuntime:false,fixtureToken:"sb_mobile_fixture_replaced")
        let fresh=try XCTUnwrap(session.accountWorkspaceScope);XCTAssertNotEqual(old,fresh)
        XCTAssertTrue(AccountWorkspaceFixture.releaseRoster());await waiting.value
        XCTAssertNil(directory.current(session))
        do { _ = try await directory.createAgent(name:"Stale",session,scope:old);XCTFail("Old scope must not POST") } catch {}
        XCTAssertEqual(AccountWorkspaceFixture.captures().count,1)
        await directory.refresh(session,scope:fresh)
        XCTAssertEqual(directory.current(session)?.agents.separateAgentCreation,true)
        XCTAssertNil(directory.current(session, for: old))
    }

    private func companyWithRegistration() throws -> CompanyRecord {
        try JSONDecoder().decode(CompanyRecord.self, from: Data("""
        {"id":"one","revision":7,"name":"Studio","paused":false,"revoked":false,
         "stale":false,"available":[],"tasks":[],"registrationAvailable":true}
        """.utf8))
    }

    func testInvalidFileAndRegistrationRepliesDoNotInvalidateOtherVerifiedDrafts() async throws {
        AccountWorkspaceFixture.reset()
        let (connection, transport, client) = try newClient()
        defer {
            transport.invalidateAndCancel()
            AccountSharingPreference.forget(connection.id)
            AccountWorkspaceFixture.reset()
        }
        let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture_synthetic")
        let scope = try XCTUnwrap(session.companyWorkspaceScope)
        let owner = CompanyOwner(account: AccountWorkspaceFixture.consentAccount, historyGeneration: 0)
        let company = try companyWithRegistration()
        let list = try JSONDecoder().decode(CompanyMemoryIndex.self, from: Data("""
        {"id":"one","companies":[{"id":"one","name":"Studio","paused":false,"work":[]}],
         "items":[{"key":"11111111-1111-4111-8111-111111111111","revision":1,"kind":"file","title":"Hours",
           "note":"","location":"","approved":false,"companyIds":["one"],"workIds":[],
           "file":{"name":"hours.txt","type":"text/plain","size":2}}]}
        """.utf8))
        do {
            _ = try await session.performCompanyMemory(.file(list, list.items[0]), company: company, in: scope,
                                                        owner: owner, whilePresented: { true })
            XCTFail("An incomplete file must not be exported")
        } catch let error as URLError {
            XCTAssertEqual(error.code, .cannotParseResponse)
            XCTAssertFalse(CompanyOwner.requiresVerification(after: error))
        }
        let prior = try await session.performCompanyRegistration(.read, company: company, in: scope,
                                                                  owner: owner, whilePresented: { true })
        let action = CompanyRegistrationRequest.save(prior, .init(legalName: "Wrong revision"))
        do {
            _ = try await session.performCompanyRegistration(action, company: company, in: scope,
                                                             owner: owner, whilePresented: { true })
            XCTFail("A revision gap is not a save receipt")
        } catch let error as URLError {
            XCTAssertEqual(error.code, .cannotParseResponse)
            XCTAssertFalse(CompanyOwner.requiresVerification(after: error))
        }
        XCTAssertEqual(AccountWorkspaceFixture.captures().compactMap { $0.body["action"] as? String },
                       ["memoryFile", "registrationRead", "registrationSave"])
        AccountWorkspaceFixture.changeBatchOwner(account: "different")
        do {
            _ = try await session.verifiedCompanyDirectory(in: scope, expecting: owner)
            XCTFail("A different account must invalidate the drafts")
        } catch let error as URLError {
            XCTAssertTrue(CompanyOwner.requiresVerification(after: error))
        }
        XCTAssertEqual(AccountWorkspaceFixture.captures().filter { $0.path == "/api/opc" }.count, 3)
    }

    func testCompanyMemoryRechecksDraftOwnershipAndHistoryBeforeSaving() async throws {
        AccountWorkspaceFixture.reset()
        let (connection, transport, client) = try newClient()
        defer {
            transport.invalidateAndCancel()
            AccountSharingPreference.forget(connection.id)
            AccountWorkspaceFixture.reset()
        }
        let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture_synthetic")
        let scope = try XCTUnwrap(session.companyWorkspaceScope)
        let owner = CompanyOwner(account: AccountWorkspaceFixture.consentAccount, historyGeneration: 0)
        let company = try companyWithRegistration()
        let result = try await session.performCompanyMemory(.list, company: company, in: scope, owner: owner,
                                                             whilePresented: { true })
        guard case let .list(index) = result else { return XCTFail() }
        var draft = CompanyMemoryDraft(scope: scope, owner: owner, companyID: "one")
        draft.value.title = "Opening hours"
        draft.value.note = "Weekdays"
        draft.allWork = false
        XCTAssertFalse(draft.ready(in: index))
        draft.value.workIds = ["removed"]
        XCTAssertFalse(draft.ready(in: index))
        draft.value.workIds = ["goal:one"]
        XCTAssertTrue(draft.ready(in: index))
        XCTAssertFalse(draft.value.approved)
        XCTAssertFalse(draft.belongs(to: scope, owner: owner, companyID: "another"))
        let rotated = CompanyOwner(account: owner.account, historyGeneration: 1)
        XCTAssertFalse(draft.belongs(to: scope, owner: rotated, companyID: "one"))
        let save = CompanyMemoryRequest.save(index, draft.value, nil)
        AccountWorkspaceFixture.rotateAfterHistoryRead()
        do {
            _ = try await session.performCompanyMemory(save, company: company, in: scope, owner: owner,
                                                       whilePresented: { true })
            XCTFail("A stale memory save cannot cross a history reset")
        } catch APIError.status(code: 409, message: "history_changed") {}
        do {
            _ = try await session.performCompanyMemory(save, company: company, in: scope, owner: owner,
                                                       whilePresented: { true })
            XCTFail("An old draft cannot be submitted to a newer history")
        } catch let error as URLError { XCTAssertEqual(error.code, .cannotParseResponse) }
        XCTAssertEqual(AccountWorkspaceFixture.captures().compactMap { $0.body["action"] as? String },
                       ["memoryList", "memorySave"])
    }

    func testCompanyMemoryDiscardAfterDismissalRequiresUnchangedSessionOwnerAndHistory() async throws {
        enum Change: Equatable, Sendable { case dismiss, switchClient, owner, history }
        let company = try companyWithRegistration()
        let index = try JSONDecoder().decode(CompanyMemoryIndex.self, from: Data("""
        {"id":"one","companies":[{"id":"one","name":"Studio","paused":false,"work":[]}],"items":[]}
        """.utf8))
        var item = CompanyMemoryItem(companyID: "one")
        item.kind = .file
        item.title = "Hours"
        let attachment = try CompanyMemoryAttachment(name: "hours.txt", bytes: Data("Weekdays".utf8))
        for change in [Change.dismiss, .switchClient, .owner, .history] {
            AccountWorkspaceFixture.reset()
            let (connection, transport, client) = try newClient()
            defer {
                transport.invalidateAndCancel()
                AccountSharingPreference.forget(connection.id)
                AccountWorkspaceFixture.reset()
            }
            let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture_synthetic")
            let scope = try XCTUnwrap(session.companyWorkspaceScope)
            let owner = CompanyOwner(account: AccountWorkspaceFixture.consentAccount, historyGeneration: 0)
            let presentation = CompanyPresentation()
            let ticket = presentation.ticket
            do {
                _ = try await session.performCompanyMemory(.save(index, item, attachment), company: company,
                    in: scope, owner: owner, beforeSave: {
                        presentation.ticket = UUID()
                        switch change {
                        case .dismiss: break
                        case .switchClient: session.replaceFixtureClient(client, restartRuntime: false)
                        case .owner: AccountWorkspaceFixture.changeBatchOwner(account: "another")
                        case .history: AccountWorkspaceFixture.changeBatchOwner(history: 1)
                        }
                        throw CancellationError()
                    }, whilePresented: { presentation.ticket == ticket })
                XCTFail("Dismissal must not commit the attachment")
            } catch is CancellationError {}
            let posts = AccountWorkspaceFixture.captures().filter { $0.path == "/api/opc" }.map(\.body)
            XCTAssertEqual(posts.compactMap { $0["action"] as? String },
                           change == .dismiss ? ["memoryPart", "memoryPart"] : ["memoryPart"])
            if change == .dismiss {
                let discard = try XCTUnwrap(posts.last)
                XCTAssertEqual(discard["discard"] as? Bool, true)
                XCTAssertEqual(discard["upload"] as? String, posts.first?["upload"] as? String)
                XCTAssertEqual(discard["account"] as? String, owner.account)
                XCTAssertNil(discard["data"])
            }
        }
    }

    func testCompanyMemoryReconcilesLostCreateResponsesBeforeEnablingRetry() throws {
        let identity = AccountWorkspaceIdentity(connectionID: "one", clientRevision: UUID(), historyRevision: UUID())
        let scope = AccountWorkspaceScope(identity: identity, liveRevision: UUID())
        let owner = CompanyOwner(account: "owner", historyGeneration: 4)
        func index(_ titles: [String]) throws -> CompanyMemoryIndex {
            let items = titles.enumerated().map { position, title in
                """
                {"key":"11111111-1111-4111-8111-11111111111\(position)","revision":1,"kind":"note",
                 "title":"\(title)","note":"Weekdays","location":"","companyIds":["one"],"workIds":[],"approved":true}
                """
            }.joined(separator: ",")
            return try JSONDecoder().decode(CompanyMemoryIndex.self, from: Data("""
            {"id":"one","companies":[{"id":"one","name":"Studio","paused":false,"work":[]}],"items":[\(items)]}
            """.utf8))
        }
        let before = try index(["Hours"])
        let committed = try index(["Hours", "Hours"])
        var attempt = CompanyMemoryDraft(scope: scope, owner: owner, companyID: "one")
        attempt.value.title = " Hours "
        attempt.value.note = "Weekdays"
        attempt.value.approved = true
        let ticket = UUID()
        try attempt.beginSave(in: before, scope: scope, ticket: ticket)
        XCTAssertFalse(attempt.ready(in: before))
        var rejected = attempt
        rejected.recordFailure(APIError.status(code: 409, message: "opc_changed"), ticket: ticket)
        XCTAssertEqual(rejected.reconcile(in: committed, scope: scope), .conflict)
        XCTAssertFalse(rejected.ready(in: committed))
        var recognized = attempt
        XCTAssertEqual(recognized.reconcile(in: committed, scope: scope), .saved)
        XCTAssertFalse(recognized.ready(in: committed))
        var unknown = attempt
        let concurrent = try index(["Hours", "Another"])
        XCTAssertEqual(unknown.reconcile(in: concurrent, scope: scope), .conflict)
        XCTAssertFalse(unknown.ready(in: concurrent))
        XCTAssertThrowsError(try unknown.beginSave(in: concurrent, scope: scope))
        XCTAssertEqual(attempt.reconcile(in: before, scope: scope), .editable)
        XCTAssertTrue(attempt.ready(in: before))
        attempt.attach(try CompanyMemoryAttachment(name: "hours.txt", bytes: Data("Weekdays".utf8)))
        try attempt.beginSave(in: before, scope: scope)
        XCTAssertEqual(attempt.reconcile(in: committed, scope: scope), .conflict)
        XCTAssertFalse(attempt.ready(in: committed))
        attempt.rejectSave()
        XCTAssertTrue(attempt.ready(in: before))
    }

    func testLostCompanyCreateReconcilesOnlyNewMatchesForTheSameOwner() throws {
        let identity = AccountWorkspaceIdentity(connectionID: "one", clientRevision: UUID(), historyRevision: UUID())
        let scope = AccountWorkspaceScope(identity: identity, liveRevision: UUID())
        let owner = CompanyOwner(account: "owner", historyGeneration: 1)
        var draft = CompanyCreationDraft()
        draft.bind(to: scope, owner: owner, canCreate: true)
        draft.setup.name = " Aster Lab "
        draft.setup.stage = "new"
        draft.setup.goal = "Launch"
        draft.setup.product = "Software"
        draft.setup.audience = "Designers"
        draft.setup.source = "Notes"
        let first = try JSONDecoder().decode(CompanyIndex.self, from: Data("""
        {"version":1,"companies":[{"id":"one","name":"Aster Lab"}]}
        """.utf8))
        let after = try JSONDecoder().decode(CompanyIndex.self, from: Data("""
        {"version":2,"companies":[{"id":"one","name":"Aster Lab"},{"id":"two","name":"ASTER LAB"}]}
        """.utf8))
        XCTAssertFalse(draft.prepareCreation(in: first, confirmedDuplicate: true))
        XCTAssertTrue(draft.prepareCreation(in: first))
        XCTAssertFalse(draft.possibleDuplicate(in: first))
        draft.bind(to: .init(identity: identity, liveRevision: UUID()), owner: owner, canCreate: true)
        XCTAssertTrue(draft.possibleDuplicate(in: after))
        XCTAssertFalse(draft.prepareCreation(in: after))
        draft.begin(in: Locale(identifier: "en_US"))
        draft.resumeEditing = false
        XCTAssertTrue(draft.needsDiscardConfirmation)
        draft.begin(in: Locale(identifier: "en_US"))
        XCTAssertEqual(draft.setup.name, " Aster Lab ")
        XCTAssertEqual(draft.setup.source, "Notes")
        XCTAssertTrue(draft.possibleDuplicate(in: after))
        XCTAssertFalse(draft.prepareCreation(in: after))
        draft.setup.name = "Aster Films"
        XCTAssertFalse(draft.possibleDuplicate(in: after))
        XCTAssertFalse(draft.prepareCreation(in: after, confirmedDuplicate: true))
        draft.setup.name = "aster lab"
        XCTAssertFalse(draft.prepareCreation(in: after))
        var authorized = draft
        XCTAssertTrue(authorized.prepareCreation(in: after, confirmedDuplicate: true))
        XCTAssertFalse(authorized.possibleDuplicate(in: after))
        XCTAssertFalse(authorized.prepareCreation(in: after, confirmedDuplicate: true))
        draft.bind(to: scope, owner: .init(account: "owner", historyGeneration: 2), canCreate: true)
        draft.setup.name = "aster lab"
        XCTAssertFalse(draft.possibleDuplicate(in: after))
    }

    func testCompanyRenameDraftRequiresFreshAuthorityAndOriginalRevision() throws {
        func company(_ id: String = "one", _ revision: Int = 7, allowed: Bool = true) throws -> CompanyRecord {
            try JSONDecoder().decode(CompanyRecord.self, from: Data("""
            {"id":"\(id)","revision":\(revision),"name":"Studio","paused":false,"revoked":false,
             "stale":false,"available":[],"tasks":[],"renameAvailable":\(allowed)}
            """.utf8))
        }
        let identity = AccountWorkspaceIdentity(connectionID: "one", clientRevision: UUID(), historyRevision: UUID())
        let initial = AccountWorkspaceScope(identity: identity, liveRevision: UUID())
        let reconnect = AccountWorkspaceScope(identity: identity, liveRevision: UUID())
        let owner = CompanyOwner(account: "owner", historyGeneration: 4)
        var draft = CompanyRenameDraft(scope: initial, owner: owner, company: try company())
        XCTAssertFalse(draft.changed)
        draft.proposedName = "Studio Ltd"
        XCTAssertTrue(draft.changed)
        XCTAssertTrue(draft.canResume(in: reconnect, owner: owner, company: try company()))
        XCTAssertFalse(draft.canResume(in: reconnect, owner: owner, company: try company("one", 8)))
        let newer = try company("one", 8)
        let updated = try XCTUnwrap(draft.reapplying(in: reconnect, owner: owner, company: newer))
        XCTAssertEqual(updated.proposedName, "Studio Ltd")
        XCTAssertTrue(updated.canResume(in: reconnect, owner: owner, company: newer))
        XCTAssertFalse(draft.canResume(in: reconnect, owner: owner, company: newer))
        XCTAssertNil(draft.reapplying(in: reconnect, owner: owner, company: try company("another")))
        XCTAssertNil(draft.reapplying(in: reconnect, owner: owner, company: try company(allowed: false)))
        XCTAssertFalse(draft.canResume(in: reconnect, owner: owner, company: try company("another")))
        XCTAssertFalse(draft.canResume(in: reconnect, owner: owner, company: try company(allowed: false)))
        for other in [CompanyOwner(account: "other", historyGeneration: 4), .init(account: "owner", historyGeneration: 5)] {
            XCTAssertFalse(draft.canResume(in: reconnect, owner: other, company: try company()))
            XCTAssertNil(draft.reapplying(in: reconnect, owner: other, company: newer))
        }
        let changed = AccountWorkspaceIdentity(connectionID: "one", clientRevision: UUID(), historyRevision: identity.historyRevision)
        XCTAssertFalse(draft.canResume(in: .init(identity: changed, liveRevision: UUID()), owner: owner, company: try company()))
    }

    func testInterruptedRegistrationDraftIsBoundToCompanyAccountAndHistory() throws {
        let identity = AccountWorkspaceIdentity(connectionID: "one", clientRevision: UUID(), historyRevision: UUID())
        let reconnected = AccountWorkspaceScope(identity: identity, liveRevision: UUID())
        let owner = CompanyOwner(account: "owner", historyGeneration: 4)
        let prior = try JSONDecoder().decode(CompanyRegistrationSnapshot.self, from:
            Data(#"{"id":"two","revision":9,"registration":null}"#.utf8))
        let draft = CompanyRegistrationDraft(identity: identity, owner: owner, snapshot: prior,
                                              value: CompanyRegistration(legalName: "Fixture"))
        XCTAssertTrue(draft.belongs(to: reconnected, owner: owner, companyID: "two"))
        XCTAssertFalse(draft.belongs(to: reconnected, owner: owner, companyID: "one"))
        for other in [CompanyOwner(account: "other", historyGeneration: 4), .init(account: "owner", historyGeneration: 5)] {
            XCTAssertFalse(draft.belongs(to: reconnected, owner: other, companyID: "two"))
        }
        let replacement = AccountWorkspaceIdentity(connectionID: "one", clientRevision: UUID(),
                                                    historyRevision: identity.historyRevision)
        XCTAssertFalse(draft.belongs(to: .init(identity: replacement, liveRevision: UUID()), owner: owner, companyID: "two"))
    }

    func testCompanyRegistrationRechecksAccountHistoryAndPresentationBeforeSaving() async throws {
        AccountWorkspaceFixture.reset()
        let (connection, transport, client) = try newClient()
        defer {
            transport.invalidateAndCancel()
            AccountSharingPreference.forget(connection.id)
            AccountWorkspaceFixture.reset()
        }
        let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture_synthetic")
        let scope = try XCTUnwrap(session.companyWorkspaceScope)
        let owner = CompanyOwner(account: AccountWorkspaceFixture.consentAccount, historyGeneration: 0)
        let company = try companyWithRegistration()
        let unexpected: @MainActor @Sendable () -> Void = { XCTFail("No write should have been dispatched") }
        let prior = try await session.performCompanyRegistration(.read, company: company, in: scope, owner: owner,
                                                                 beforeSave: unexpected, whilePresented: { true })
        XCTAssertEqual(prior.id, company.id)
        XCTAssertNil(prior.registration)
        let save = CompanyRegistrationRequest.save(prior, CompanyRegistration(legalName: "Fixture", number: "012"))
        for (account, history) in [("other", 0), (owner.account, 1)] {
            AccountWorkspaceFixture.changeBatchOwner(account: account, history: history)
            for action in [CompanyRegistrationRequest.read, save] {
                do {
                    _ = try await session.performCompanyRegistration(action, company: company, in: scope, owner: owner,
                                                                     beforeSave: unexpected, whilePresented: { true })
                    XCTFail("Private data must stay in its verified account and history")
                } catch let error as URLError { XCTAssertEqual(error.code, .cannotParseResponse) }
            }
        }
        AccountWorkspaceFixture.changeBatchOwner(account: owner.account, history: 0)
        let before = AccountWorkspaceFixture.captures().count
        do {
            _ = try await session.performCompanyRegistration(save, company: company, in: scope, owner: owner,
                                                             beforeSave: unexpected, whilePresented: { false })
            XCTFail("A dismissed sheet cannot save")
        } catch is CancellationError {}
        session.replaceFixtureClient(client, restartRuntime: false)
        do {
            _ = try await session.performCompanyRegistration(save, company: company, in: scope, owner: owner,
                                                             beforeSave: unexpected, whilePresented: { true })
            XCTFail("Replacing the client must invalidate the editor")
        } catch is CancellationError {}
        let captures = AccountWorkspaceFixture.captures()
        XCTAssertEqual(captures.count, before)
        XCTAssertEqual(captures.filter { $0.path == "/api/opc" }.count, 1)
        XCTAssertEqual(captures.compactMap { $0.body["action"] as? String }, ["registrationRead"])
        XCTAssertFalse(captures.contains { $0.body["registration"] != nil })
    }

    func testCompanyRegistrationCannotWriteIfHistoryChangesAfterVerification() async throws {
        AccountWorkspaceFixture.reset()
        let (connection, transport, client) = try newClient()
        defer {
            transport.invalidateAndCancel()
            AccountSharingPreference.forget(connection.id)
            AccountWorkspaceFixture.reset()
        }
        let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture_synthetic")
        let scope = try XCTUnwrap(session.companyWorkspaceScope)
        AccountWorkspaceFixture.changeBatchOwner(history: 13)
        let owner = CompanyOwner(account: AccountWorkspaceFixture.consentAccount, historyGeneration: 13)
        let company = try companyWithRegistration()
        let prior = try await session.performCompanyRegistration(.read, company: company, in: scope, owner: owner,
                                                                 whilePresented: { true })
        AccountWorkspaceFixture.rotateAfterHistoryRead()
        let dispatch = CompanyPresentation()
        let initial = dispatch.ticket
        do {
            let save = CompanyRegistrationRequest.save(prior, CompanyRegistration(legalName: "Fixture"))
            _ = try await session.performCompanyRegistration(save, company: company, in: scope, owner: owner,
                beforeSave: {
                    XCTAssertEqual(dispatch.ticket, initial)
                    dispatch.ticket = UUID()
                }, whilePresented: { true })
            XCTFail("A generation change after GET must reject the POST")
        } catch {
            guard case APIError.status(code: 409, message: "history_changed") = error else { throw error }
            XCTAssertTrue(CompanyOwner.requiresVerification(after: error))
        }
        XCTAssertNotEqual(dispatch.ticket, initial)
        do {
            _ = try await session.verifiedCompanyDirectory(in: scope, expecting: owner)
            XCTFail("The old history generation must no longer open the directory")
        } catch let error as URLError {
            XCTAssertEqual(error.code, .cannotParseResponse)
            XCTAssertTrue(CompanyOwner.requiresVerification(after: error))
        }
        let refreshed = try await session.verifiedCompanyDirectory(in: scope)
        XCTAssertEqual(refreshed.owner, CompanyOwner(account: owner.account, historyGeneration: 14))
        XCTAssertTrue(refreshed.index.companies.isEmpty)
        XCTAssertEqual(AccountWorkspaceFixture.captures().compactMap { $0.body["action"] as? String },
                       ["registrationRead", "registrationSave", "list"])
        XCTAssertFalse(CompanyOwner.requiresVerification(after: APIError.status(code: 409, message: "opc_changed")))
    }

    func testCompanyPreflightUnauthorizedOnlyRejectsTheRequestingSession() async throws {
        for path in ["/api/mobile-history", "/api/opc"] {
            for replace in [false, true] {
                AccountWorkspaceFixture.reset()
                let (connection, transport, client) = try newClient()
                defer {
                    transport.invalidateAndCancel()
                    AccountSharingPreference.forget(connection.id)
                    AccountWorkspaceFixture.reset()
                }
                let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture_synthetic")
                let scope = try XCTUnwrap(session.companyWorkspaceScope)
                AccountWorkspaceFixture.delayRead(path)
                let check = Task { try await session.verifiedCompanyDirectory(in: scope) }
                let expected = path == "/api/opc" ? ["/api/mobile-history", "/api/opc"] : ["/api/mobile-history"]
                for _ in 0..<150 where AccountWorkspaceFixture.captures().count < expected.count {
                    try await Task.sleep(for: .milliseconds(20))
                }
                guard AccountWorkspaceFixture.captures().map(\.path) == expected else {
                    check.cancel()
                    return XCTFail("Expected the exact account and directory reads up to the suspended request")
                }
                if replace { session.replaceFixtureClient(client, restartRuntime: false) }
                let active = try XCTUnwrap(session.companyWorkspaceScope)
                XCTAssertEqual(active == scope, !replace)
                XCTAssertTrue(AccountWorkspaceFixture.finishDelayedRead(401, payload: ["error":"signed_out"]))
                do {
                    _ = try await check.value
                    XCTFail("An unauthorized account must not open business profiles")
                } catch let error as APIError {
                    XCTAssertTrue(error.isUnauthorized)
                } catch is CancellationError {
                    XCTAssertNotEqual(session.companyWorkspaceScope, scope)
                }
                XCTAssertEqual(session.status, replace ? .live : .unauthorized, path)
                XCTAssertEqual(session.companyWorkspaceScope, replace ? active : nil, path)
            }
        }
    }

    @MainActor private final class CompanyPresentation {
        var ticket = UUID()
    }

    func testCompanyDispatchRechecksPresentationAndSessionAfterIssuerValidation() async throws {
        var setup = CompanySetup()
        setup.name = "Studio"
        setup.goal = "Launch"
        setup.product = "Books"
        setup.audience = "Readers"
        setup.source = "Fixture"
        setup.stage = "new"
        let create = CompanyAction.create(setup, version: 1, language: "en")
        AccountWorkspaceFixture.reset()
        do {
            let (connection, transport, client) = try newClient()
            defer {
                transport.invalidateAndCancel()
                AccountSharingPreference.forget(connection.id)
                AccountWorkspaceFixture.reset()
            }
            let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture_synthetic")
            let scope = try XCTUnwrap(session.companyWorkspaceScope)
            let owner = CompanyOwner(account: AccountWorkspaceFixture.consentAccount, historyGeneration: 0)
            AccountWorkspaceFixture.changeBatchOwner(history: 1)
            do {
                _ = try await session.performCompanyAction(create, in: scope, owner: owner, whilePresented: { true })
                XCTFail("A changed history must not receive an earlier create request")
            } catch let error as URLError { XCTAssertEqual(error.code, .cannotParseResponse) }
            XCTAssertEqual(AccountWorkspaceFixture.captures().map(\.path), ["/api/mobile-history"])
        }
        let company = try companyWithRegistration()
        let prior = try JSONDecoder().decode(CompanyRegistrationSnapshot.self, from:
            Data(#"{"id":"one","revision":0,"registration":null}"#.utf8))
        let save = CompanyRegistrationRequest.save(prior, CompanyRegistration(legalName: "Fixture"))
        enum Operation { case owner, list, create, registration }
        for operation in [Operation.owner, .list, .create, .registration] {
            for replace in [false, true] {
                AccountWorkspaceFixture.reset()
                let (connection, transport, client) = try newClient()
                defer {
                    transport.invalidateAndCancel()
                    AccountSharingPreference.forget(connection.id)
                    AccountWorkspaceFixture.reset()
                }
                let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture_synthetic")
                let scope = try XCTUnwrap(session.companyWorkspaceScope)
                let presentation = CompanyPresentation()
                let ticket = presentation.ticket
                let account = AccountWorkspaceFixture.consentAccount
                AccountWorkspaceFixture.delayIdentityCheck()
                let request = Task {
                    try await session.companyWorkspaceRequest(in: scope, whilePresented: { presentation.ticket == ticket }) { client, confirm in
                        switch operation {
                        case .owner:
                            _ = try await client.mobileHistoryScope(beforeDispatch: confirm)
                        case .list:
                            _ = try await client.companies(account: account, historyGeneration: 7, beforeDispatch: confirm)
                        case .create:
                            _ = try await client.company(account: account, historyGeneration: 7, action: create, beforeDispatch: confirm)
                        case .registration:
                            _ = try await client.companyRegistration(account: account, historyGeneration: 7, company: company, action: save,
                                                                     beforeDispatch: confirm)
                        }
                    }
                }
                for _ in 0..<150 where !AccountWorkspaceFixture.identityPending() {
                    try await Task.sleep(for: .milliseconds(20))
                }
                guard AccountWorkspaceFixture.identityPending() else {
                    request.cancel()
                    return XCTFail("Expected issuer validation before the account or company request")
                }
                if replace { session.replaceFixtureClient(client, restartRuntime: false) }
                else { presentation.ticket = UUID() }
                XCTAssertTrue(AccountWorkspaceFixture.releaseIdentityCheck())
                do {
                    try await request.value
                    XCTFail("An expired presentation or session cannot dispatch")
                } catch is CancellationError {}
                XCTAssertTrue(AccountWorkspaceFixture.captures().isEmpty)
                XCTAssertFalse(AccountWorkspaceFixture.identityChecks().1)
                XCTAssertEqual(session.status, .live)
            }
        }
    }

    func testRegistrationLostResponseRequiresExactNextSaveForVerifiedOwner() throws {
        let identity = AccountWorkspaceIdentity(connectionID: "one", clientRevision: UUID(), historyRevision: UUID())
        let scope = AccountWorkspaceScope(identity: identity, liveRevision: UUID())
        let owner = CompanyOwner(account: "owner", historyGeneration: 4)
        func record(_ revision: Int, _ name: String, id: String = "one") throws -> CompanyRegistrationSnapshot {
            try JSONDecoder().decode(CompanyRegistrationSnapshot.self, from: Data("""
            {"id":"\(id)","revision":\(revision),"registration":{"legalName":"\(name)","number":"123","authority":"Office","issuedOn":""}}
            """.utf8))
        }
        let prior = try record(2, "Old")
        let matching = try record(3, "Local")
        XCTAssertNil(CompanyRegistrationDraft.Submission(.read, ticket: UUID(), scope: scope, owner: owner))
        for name in ["Local", "  Local  "] {
            let value = CompanyRegistration(legalName: name, number: " 123 ", authority: " Office ")
            var draft = CompanyRegistrationDraft(identity: identity, owner: owner, snapshot: prior, value: value)
            func review(_ result: CompanyRegistrationSnapshot, paused: Bool = false, rejected: Bool = false,
                        newScope: AccountWorkspaceScope? = nil, newOwner: CompanyOwner? = nil) -> CompanyRegistrationDraft.Recovery {
                draft.reconcile(result, in: newScope ?? scope, owner: newOwner ?? owner, companyID: "one",
                                paused: paused, rejected: rejected)
            }
            XCTAssertEqual(review(matching), .conflict, "A matching edit alone is not evidence of a submitted save")
            let save = CompanyRegistrationRequest.save(prior, try XCTUnwrap(value.normalized))
            draft.submission = try XCTUnwrap(CompanyRegistrationDraft.Submission(save, ticket: UUID(), scope: scope, owner: owner))
            XCTAssertEqual(review(prior), .unchanged)
            XCTAssertEqual(review(matching), .saved)
            XCTAssertEqual(review(try record(3, "Remote")), .conflict)
            XCTAssertEqual(review(try record(4, "Local")), .conflict)
            XCTAssertEqual(review(try record(3, "Local", id: "other")), .conflict)
            XCTAssertEqual(review(matching, paused: true), .conflict)
            XCTAssertEqual(review(matching, rejected: true), .conflict)
            XCTAssertEqual(review(matching, newOwner: .init(account: "other", historyGeneration: 4)), .conflict)
            XCTAssertEqual(review(matching, newOwner: .init(account: "owner", historyGeneration: 5)), .conflict)
            XCTAssertEqual(review(matching, newScope: .init(identity: identity, liveRevision: UUID())), .conflict)
            XCTAssertEqual(draft.value, value)
        }
    }

    func testRegistrationResponseClassificationIsBoundToTheOriginalRequest() throws {
        let identity = AccountWorkspaceIdentity(connectionID: "one", clientRevision: UUID(), historyRevision: UUID())
        let scope = AccountWorkspaceScope(identity: identity, liveRevision: UUID())
        let owner = CompanyOwner(account: "owner", historyGeneration: 4)
        let prior = try JSONDecoder().decode(CompanyRegistrationSnapshot.self, from: Data("""
        {"id":"one","revision":2,"registration":{"legalName":"Old","number":"123","authority":"","issuedOn":""}}
        """.utf8))
        let result = try JSONDecoder().decode(CompanyRegistrationSnapshot.self, from: Data("""
        {"id":"one","revision":3,"registration":{"legalName":"New","number":"123","authority":"","issuedOn":""}}
        """.utf8))
        let value = try XCTUnwrap(result.registration)
        let ticket = UUID()
        let change = try XCTUnwrap(CompanyRegistrationDraft.Submission(.save(prior, value), ticket: ticket,
                                                                       scope: scope, owner: owner))
        func refreshed(after error: Error, for request: UUID) -> CompanyRegistrationDraft.Recovery {
            let draft = CompanyRegistrationDraft(identity: identity, owner: owner, snapshot: prior, value: value,
                                                 submission: change.retained(after: error, ticket: request))
            return draft.reconcile(result, in: scope, owner: owner, companyID: "one", paused: false, rejected: false)
        }
        for status in [408, 500, 502, 503, 504] {
            XCTAssertEqual(refreshed(after: APIError.status(code: status, message: ""), for: ticket), .saved, "\(status)")
        }
        XCTAssertEqual(refreshed(after: URLError(.timedOut), for: ticket), .saved)
        for status in [400, 401, 403, 404, 409, 422, 429] {
            XCTAssertEqual(refreshed(after: APIError.status(code: status, message: ""), for: ticket), .conflict, "\(status)")
        }
        XCTAssertEqual(refreshed(after: APIError.status(code: 409, message: "opc_changed"), for: UUID()), .saved)
    }

    func testRegistrationLostClearRequiresExplicitDeletionAndMatchingRevision() throws {
        let identity = AccountWorkspaceIdentity(connectionID: "one", clientRevision: UUID(), historyRevision: UUID())
        let scope = AccountWorkspaceScope(identity: identity, liveRevision: UUID())
        let owner = CompanyOwner(account: "owner", historyGeneration: 4)
        let prior = try JSONDecoder().decode(CompanyRegistrationSnapshot.self, from: Data("""
        {"id":"one","revision":2,"registration":{"legalName":"Old","number":"123","authority":"","issuedOn":""}}
        """.utf8))
        func cleared(_ revision: Int) throws -> CompanyRegistrationSnapshot {
            try JSONDecoder().decode(CompanyRegistrationSnapshot.self, from:
                Data(#"{"id":"one","revision":\#(revision),"registration":null}"#.utf8))
        }
        let result = try cleared(3)
        let value = try XCTUnwrap(prior.registration)
        var draft = CompanyRegistrationDraft(identity: identity, owner: owner, snapshot: prior, value: value)
        func review(_ latest: CompanyRegistrationSnapshot, paused: Bool = false, rejected: Bool = false) -> CompanyRegistrationDraft.Recovery {
            draft.reconcile(latest, in: scope, owner: owner, companyID: "one", paused: paused, rejected: rejected)
        }
        XCTAssertEqual(review(result), .conflict)
        let clear = CompanyRegistrationRequest.save(prior, nil)
        draft.submission = try XCTUnwrap(CompanyRegistrationDraft.Submission(clear, ticket: UUID(), scope: scope, owner: owner))
        XCTAssertEqual(review(prior), .unchanged)
        XCTAssertEqual(review(result), .saved)
        XCTAssertEqual(review(try cleared(4)), .conflict)
        XCTAssertEqual(review(result, paused: true), .conflict)
        XCTAssertEqual(review(result, rejected: true), .conflict)
        draft = .init(identity: identity, owner: owner, snapshot: prior, value: .init(), submission: draft.submission)
        XCTAssertEqual(review(result), .conflict, "An incomplete draft must never be interpreted as a clear")
    }

    func testRegistrationConflictComparesOnlyEditedFieldsWithVerifiedNewValues() throws {
        let identity = AccountWorkspaceIdentity(connectionID: "one", clientRevision: UUID(), historyRevision: UUID())
        let scope = AccountWorkspaceScope(identity: identity, liveRevision: UUID())
        let owner = CompanyOwner(account: "owner", historyGeneration: 4)
        let prior = try JSONDecoder().decode(CompanyRegistrationSnapshot.self, from: Data("""
        {"id":"one","revision":2,"registration":{"legalName":"Old","number":"Private","authority":"Issuer","issuedOn":""}}
        """.utf8))
        let refreshed = try JSONDecoder().decode(CompanyRegistrationSnapshot.self, from: Data("""
        {"id":"one","revision":3,"registration":{"legalName":"New","number":"","authority":"New issuer","issuedOn":"2026-04-30"}}
        """.utf8))
        let value = CompanyRegistration(legalName: " Local ", number: "Private", authority: "", issuedOn: "2026-")
        let draft = CompanyRegistrationDraft(identity: identity, owner: owner, snapshot: prior, value: value)
        func review(_ latest: CompanyRegistrationSnapshot, paused: Bool = false) -> CompanyRegistrationConflict? {
            CompanyRegistrationConflict(draft: draft, refreshed: latest, in: scope, owner: owner, companyID: "one", paused: paused)
        }
        let conflict = try XCTUnwrap(review(refreshed))
        XCTAssertEqual(conflict.legalName?.local, " Local ")
        XCTAssertEqual(conflict.legalName?.saved, "New")
        XCTAssertNil(conflict.number, "Never redisplay a private field removed remotely and untouched locally")
        XCTAssertEqual(conflict.authority?.local, "")
        XCTAssertEqual(conflict.authority?.saved, "New issuer")
        XCTAssertEqual(conflict.issuedOn?.local, "2026-")
        XCTAssertEqual(conflict.issuedOn?.saved, "2026-04-30")
        XCTAssertNil(review(prior))
        XCTAssertEqual(review(prior, paused: true)?.legalName?.local, " Local ")
        let cleared = try JSONDecoder().decode(CompanyRegistrationSnapshot.self, from:
            Data(#"{"id":"one","revision":4,"registration":null}"#.utf8))
        XCTAssertEqual(review(cleared)?.legalName?.saved, "")
        XCTAssertNil(review(cleared)?.number)
        XCTAssertEqual(draft.snapshot, prior)
        XCTAssertEqual(draft.value, value)
        let padded = CompanyRegistration(legalName: " Old ", number: " Private ", authority: " Issuer ")
        let unchanged = CompanyRegistrationDraft(identity: identity, owner: owner, snapshot: prior, value: padded)
        XCTAssertNil(CompanyRegistrationConflict(draft: unchanged, refreshed: cleared, in: scope, owner: owner,
                                                 companyID: "one", paused: false))
        let partial = CompanyRegistration(legalName: " Local ", number: " Private ", authority: " Issuer ", issuedOn: "2026-")
        let incomplete = CompanyRegistrationDraft(identity: identity, owner: owner, snapshot: prior, value: partial)
        let changed = try XCTUnwrap(CompanyRegistrationConflict(draft: incomplete, refreshed: cleared, in: scope,
                                                               owner: owner, companyID: "one", paused: false))
        XCTAssertEqual(changed.issuedOn?.local, "2026-")
        XCTAssertNil(changed.number)
        XCTAssertNil(changed.authority)
    }

    func testRegistrationConflictCannotCrossOwnerHistoryCompanyOrLiveScope() throws {
        let identity = AccountWorkspaceIdentity(connectionID: "one", clientRevision: UUID(), historyRevision: UUID())
        let scope = AccountWorkspaceScope(identity: identity, liveRevision: UUID())
        let owner = CompanyOwner(account: "owner", historyGeneration: 4)
        let company = try companyWithRegistration()
        func record(_ id: String, _ revision: Int) throws -> CompanyRegistrationSnapshot {
            try JSONDecoder().decode(CompanyRegistrationSnapshot.self, from:
                Data(#"{"id":"\#(id)","revision":\#(revision),"registration":null}"#.utf8))
        }
        let prior = try record(company.id, 2)
        let draft = CompanyRegistrationDraft(identity: identity, owner: owner, snapshot: prior,
                                             value: CompanyRegistration(legalName: "Local"))
        let refreshed = try record(company.id, 3)
        func review(_ result: CompanyRegistrationSnapshot, _ scope: AccountWorkspaceScope,
                    _ owner: CompanyOwner) -> CompanyRegistrationConflict? {
            CompanyRegistrationConflict(draft: draft, refreshed: result, in: scope, owner: owner,
                                        companyID: company.id, paused: false)
        }
        let conflict = try XCTUnwrap(review(refreshed, scope, owner))
        XCTAssertTrue(conflict.canReview(in: scope, owner: owner, company: company))
        XCTAssertNil(review(try record("other", 3), scope, owner))
        XCTAssertNil(review(try record(company.id, 1), scope, owner))
        for (id, revoked, allowed) in [("other", false, true), ("one", true, true), ("one", false, false)] {
            let unavailable = try JSONDecoder().decode(CompanyRecord.self, from: Data("""
            {"id":"\(id)","revision":8,"name":"Studio","paused":false,"revoked":\(revoked),
             "stale":false,"available":[],"tasks":[],"registrationAvailable":\(allowed)}
            """.utf8))
            XCTAssertFalse(conflict.canReview(in: scope, owner: owner, company: unavailable))
        }
        for other in [CompanyOwner(account: "other", historyGeneration: 4), .init(account: "owner", historyGeneration: 5)] {
            XCTAssertNil(review(refreshed, scope, other))
            XCTAssertFalse(conflict.canReview(in: scope, owner: other, company: company))
        }
        let otherIdentity = AccountWorkspaceIdentity(connectionID: "one", clientRevision: UUID(), historyRevision: identity.historyRevision)
        XCTAssertNil(review(refreshed, .init(identity: otherIdentity, liveRevision: UUID()), owner))
        let reconnected = AccountWorkspaceScope(identity: identity, liveRevision: UUID())
        XCTAssertFalse(conflict.canReview(in: reconnected, owner: owner, company: company))
        XCTAssertNotNil(review(try record(company.id, 4), reconnected, owner))
    }
}
#endif
