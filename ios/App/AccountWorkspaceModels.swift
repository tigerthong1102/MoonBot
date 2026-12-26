import Foundation
import SwiftUI
import CompanionCore

struct AccountWorkspaceIdentity: Hashable {
    let connectionID: String
    let clientRevision: UUID
    let historyRevision: UUID
}

struct AccountWorkspaceScope: Hashable, Identifiable {
    var id: Self { self }
    let identity: AccountWorkspaceIdentity
    let liveRevision: UUID
}

struct AccountGroupRoute: Hashable {
    let scope: AccountWorkspaceScope
    let id: String
    let threadID: String

    @MainActor func historyChanged(in snapshot: AccountAgentDirectory.Snapshot?) -> Bool {
        guard let snapshot, snapshot.scope.identity == scope.identity, snapshot.agents.supportsGroups,
              let roster = snapshot.groups, roster.supported,
              let room = roster.groups.first(where: { $0.id == id }) else { return false }
        return room.threadId != threadID
    }

    /// Native turns cause another Hello. A fresh directory must certify the same destination.
    @MainActor func rebound(in snapshot: AccountAgentDirectory.Snapshot?) -> Self? {
        guard let snapshot, snapshot.scope.identity == scope.identity, snapshot.agents.supportsGroups,
              let roster = snapshot.groups, roster.supported,
              let room = roster.groups.first(where: { $0.id == id && $0.threadId == threadID }),
              Set(room.memberIds).isSubset(of: Set(snapshot.agents.bots.filter { $0.hidden != true }.map(\.id)))
        else { return nil }
        return Self(scope: snapshot.scope, id: id, threadID: threadID)
    }
}

/// A receipt is never global or persisted. It belongs to the exact current
/// connection/client/history/live scope and comes from the verified account.
struct ScopedAccountGroupConsent: Equatable {
    let scope: AccountWorkspaceScope
    let receipt: AccountGroupConsentReceipt

    fileprivate init(scope: AccountWorkspaceScope, receipt: AccountGroupConsentReceipt) {
        self.scope = scope
        self.receipt = receipt
    }
}

extension Session {
    // Issuer validation awaits a network response. Recheck authority after it,
    // immediately before the authenticated request can leave the phone.
    fileprivate func workspaceDispatch(_ scope: AccountWorkspaceScope, requiresAI: Bool = false) -> @Sendable () async throws -> Void {
        { [weak self] in
            guard let self else { throw CancellationError() }
            try await self.checkWorkspaceDispatch(scope, requiresAI: requiresAI)
        }
    }

    private func checkWorkspaceDispatch(_ scope: AccountWorkspaceScope, requiresAI: Bool) throws {
        guard !Task.isCancelled, accountWorkspaceScope == scope, !requiresAI || allowsAI else { throw CancellationError() }
    }

    func readGroupConsent(_ scope: AccountWorkspaceScope, groupID: String) async throws -> ScopedAccountGroupConsent {
        guard AccountWorkspaceContract.validID(groupID) else { throw APIError.badURL }
        let account = try await accountWorkspaceRequest(scope) { try await $0.mobileHistoryScope() }.account
        try Task.checkCancellation()
        let receipt = try await accountWorkspaceRequest(scope) {
            try await $0.accountGroupConsent(account: account, groupID: groupID, beforeDispatch: workspaceDispatch(scope))
        }
        return .init(scope: scope, receipt: receipt)
    }

    func decideGroupConsent(_ prior: ScopedAccountGroupConsent, accepted: Bool,
                            scope: AccountWorkspaceScope, groupID: String) async throws -> ScopedAccountGroupConsent {
        guard prior.scope == scope, scope == accountWorkspaceScope,
              prior.receipt.valid(for: prior.receipt.account, groupID: groupID) else { throw CancellationError() }
        try Task.checkCancellation()
        // Consume only the revision displayed before user confirmation. Never
        // refresh it and replay the user's prior answer after a CAS conflict.
        let receipt = try await accountWorkspaceRequest(scope) {
            try await $0.setAccountGroupConsent(prior.receipt, accepted: accepted, groupID: groupID,
                                                beforeDispatch: workspaceDispatch(scope))
        }
        return .init(scope: scope, receipt: receipt)
    }
}

struct AccountAgentIntent: Equatable {
    let name: String
    let requestID: UUID
}

struct AccountGroupIntent: Equatable {
    let name: String
    let members: [String]
    let responder: String
    let requestID: UUID
}

struct AccountGroupTurnIntent: Equatable {
    let groupID: String
    let threadID: String
    let text: String
    let responder: String
    let sendID: UUID
}

/// No capability or group data gets displayed from a prior live session.
/// Unconfirmed creation requests remain available for an exact-id retry while
/// the authenticated account identity is unchanged; nothing is saved to disk.
@MainActor
final class AccountAgentDirectory: ObservableObject {
    struct Snapshot {
        let scope: AccountWorkspaceScope
        let agents: AccountAgentRoster
        let groups: AccountGroupRoster?
    }
    @Published private(set) var refreshingScope: AccountWorkspaceScope?
    @Published private(set) var snapshot: Snapshot?
    @Published private(set) var pendingAgent: AccountAgentIntent?
    @Published private(set) var pendingGroup: AccountGroupIntent?
    private var owner: AccountWorkspaceIdentity?
    private var refreshNonce = UUID()
    private var conversations: [String: AccountGroupConversation] = [:]
    private var creatingAgent = false
    private var creatingGroup = false

    /// Clear only when v1 explicitly rejected before creating anything. Other
    /// failures (including lost response, conflict and server outage) retain
    /// the immutable request UUID for retry rather than duplicate creation.
    private func definitelyRejected(_ error: Error, codes: Set<String>) -> Bool {
        guard let failure = error as? APIError, case let .status(code, message) = failure, [400, 404, 409].contains(code),
              let message else { return false }
        return codes.contains(message)
    }

    func updateIdentity(_ identity: AccountWorkspaceIdentity?) {
        guard owner != identity else { return }
        owner = identity; snapshot = nil; pendingAgent = nil; pendingGroup = nil
        conversations.removeAll(); refreshNonce = UUID()
        refreshingScope = nil
        creatingAgent = false; creatingGroup = false
    }

    func current(_ session: Session) -> Snapshot? {
        guard let snapshot, snapshot.scope == session.accountWorkspaceScope else { return nil }
        return snapshot
    }

    func refresh(_ session: Session, scope: AccountWorkspaceScope?) async {
        updateIdentity(session.accountWorkspaceIdentity)
        guard let scope, scope == session.accountWorkspaceScope else { snapshot = nil; return }
        // Clear on scope transition; a refresh in the same scope can keep the
        // last certified directory until its new authenticated response returns.
        if snapshot?.scope != scope { snapshot = nil }
        let nonce = UUID(); refreshNonce = nonce
        refreshingScope = scope
        defer { if nonce == refreshNonce { refreshingScope = nil } }
        do {
            let agents = try await session.accountWorkspaceRequest(scope) { try await $0.accountAgentRoster(beforeDispatch: session.workspaceDispatch(scope)) }
            guard !Task.isCancelled, nonce == refreshNonce, scope == session.accountWorkspaceScope else { return }
            var groups: AccountGroupRoster?
            if agents.supportsGroups {
                groups = try? await session.accountWorkspaceRequest(scope) { try await $0.accountGroupRoster(beforeDispatch: session.workspaceDispatch(scope)) }
            }
            guard !Task.isCancelled, nonce == refreshNonce, scope == session.accountWorkspaceScope else { return }
            snapshot = .init(scope: scope, agents: agents, groups: groups)
        } catch {
            if nonce == refreshNonce, scope == session.accountWorkspaceScope { snapshot = nil }
        }
    }

    func conversation(_ groupID: String) -> AccountGroupConversation {
        if let existing = conversations[groupID] { return existing }
        let next = AccountGroupConversation(groupID: groupID)
        conversations[groupID] = next
        return next
    }

    func createAgent(name raw: String, _ session: Session, scope: AccountWorkspaceScope) async throws -> Bot {
        guard !creatingAgent, current(session)?.agents.separateAgentCreation == true, scope == session.accountWorkspaceScope,
              let name = AccountWorkspaceContract.validName(raw) else { throw CancellationError() }
        let attempt = pendingAgent ?? .init(name: name, requestID: UUID())
        guard attempt.name == name else { throw CancellationError() }
        pendingAgent = attempt; creatingAgent = true
        defer { if owner == scope.identity { creatingAgent = false } }
        do {
            let result = try await session.accountWorkspaceRequest(scope) { try await $0.createAccountAgent(name: attempt.name, requestID: attempt.requestID, beforeDispatch: session.workspaceDispatch(scope)) }
            try session.acceptAccountAgent(result, scope: scope)
            guard owner == scope.identity, pendingAgent == attempt else { throw CancellationError() }
            pendingAgent = nil
            // Prevent a late pre-creation inventory from overwriting the next refresh.
            refreshNonce = UUID(); refreshingScope = nil
            return result
        } catch {
            if owner == scope.identity, pendingAgent == attempt,
               definitelyRejected(error, codes: ["invalid_agent", "invalid_name", "chief_unverified", "agent_limit"]) { pendingAgent = nil }
            if scope == session.accountWorkspaceScope, let failure = error as? APIError, case .status(404, _) = failure {
                snapshot = nil; refreshNonce = UUID(); refreshingScope = nil
            }
            throw error
        }
    }

    func createGroup(name raw: String, members: [String], responder: String, _ session: Session,
                     scope: AccountWorkspaceScope) async throws -> AccountGroupDescriptor {
        guard !creatingGroup, let certified = current(session), certified.groups?.supported == true,
              scope == session.accountWorkspaceScope, let name = AccountWorkspaceContract.validName(raw),
              (2...12).contains(members.count), Set(members).count == members.count, members.contains(responder),
              pendingGroup != nil || Set(members).isSubset(of: Set(certified.agents.bots.filter { $0.hidden != true }.map(\.id))) else { throw CancellationError() }
        let attempt = pendingGroup ?? .init(name: name, members: members, responder: responder, requestID: UUID())
        guard attempt.name == name, attempt.members == members, attempt.responder == responder else { throw CancellationError() }
        pendingGroup = attempt; creatingGroup = true
        defer { if owner == scope.identity { creatingGroup = false } }
        do {
            let result = try await session.accountWorkspaceRequest(scope) {
                try await $0.createAccountGroup(name: attempt.name, members: attempt.members, responder: attempt.responder,
                                                  requestID: attempt.requestID, beforeDispatch: session.workspaceDispatch(scope))
            }
            guard owner == scope.identity, pendingGroup == attempt else { throw CancellationError() }
            pendingGroup = nil; refreshNonce = UUID(); refreshingScope = nil
            return result
        } catch {
            if owner == scope.identity, pendingGroup == attempt,
               definitelyRejected(error, codes: ["invalid_group", "invalid_name", "invalid_responder", "group_limit", "not_found"]) { pendingGroup = nil }
            throw error
        }
    }
}

/// Text and request IDs are held only in memory for the current account. A
/// fresh scoped read is required before displaying or sending after reconnect.
@MainActor
final class AccountGroupConversation: ObservableObject {
    let groupID: String
    @Published var draft = ""
    @Published var responder = ""
    @Published private(set) var group: AccountGroupDescriptor?
    @Published private(set) var messages: [Message] = []
    @Published private(set) var hasMore = false
    @Published private(set) var verifiedScope: AccountWorkspaceScope?
    @Published private(set) var pending: AccountGroupTurnIntent?
    @Published private(set) var confirmedOwnTurn: AccountGroupTurnIntent?
    @Published private(set) var loading = false
    @Published private(set) var sending = false
    @Published private(set) var stopping = false
    @Published private(set) var failedRead = false
    @Published private(set) var failedSend = false
    @Published private(set) var failedStop = false
    @Published private(set) var threadChanged = false
    private struct OwnRowEvidence: Equatable {
        let intent: AccountGroupTurnIntent
        let present: Bool
        let state: String?
    }
    @Published private var ownRowEvidence: OwnRowEvidence?
    private var readNonce = UUID()
    private var activeSend: UUID?
    private var preparedConsentIntent: AccountGroupTurnIntent?

    /// A present but nonterminal/unknown ledger row is not an invitation to
    /// retry. Only a fresh latest page without the exact own row permits it.
    var pendingAwaitingLedger: Bool {
        guard let pending else { return false }
        guard let evidence = ownRowEvidence, evidence.intent == pending else { return true }
        return evidence.present
    }
    init(groupID: String) { self.groupID = groupID }

    /// A new presentation or foreground session must perform a fresh owner-
    /// scoped read. Keep unconfirmed outbound intents in memory, but do not
    /// display cached server history or permit sends while verification is nil.
    func invalidatePresentation() {
        invalidatePendingRead(); failedRead = false; verifiedScope = nil
    }

    /// A read begun before a send/stop acknowledgement must never replace the
    /// server's newer turn state, nor block an immediate post-action refresh.
    private func invalidatePendingRead() { readNonce = UUID(); loading = false; ownRowEvidence = nil }

    private func exactUserRow(_ row: Message, for intent: AccountGroupTurnIntent) -> Bool {
        row.id == intent.sendID.uuidString.lowercased() && row.role == .user &&
        row.text?.utf8.elementsEqual(intent.text.utf8) == true
    }

    private func acknowledge(_ intent: AccountGroupTurnIntent) {
        if draft.utf8.elementsEqual(intent.text.utf8) { draft = "" }
        if pending == intent { pending = nil }
        confirmedOwnTurn = intent; failedSend = false; preparedConsentIntent = nil
    }

    private func verified(_ session: Session, _ scope: AccountWorkspaceScope) -> Bool {
        scope == session.accountWorkspaceScope && verifiedScope == scope && group?.id == groupID
    }

    func refresh(_ session: Session, scope: AccountWorkspaceScope, earlier: Bool = false) async {
        guard scope == session.accountWorkspaceScope, !loading else { return }
        let before = earlier && verified(session, scope) ? messages.first?.id : nil
        guard !earlier || before != nil else { return }
        // An earlier page does not certify the latest own turn. The next
        // latest-page read re-enables Stop or Retry only with fresh evidence.
        if earlier { ownRowEvidence = nil }
        let nonce = UUID(); readNonce = nonce; loading = true
        defer { if readNonce == nonce { loading = false } }
        do {
            let page = try await session.accountWorkspaceRequest(scope) { try await $0.accountGroupMessages(groupID: groupID, before: before, beforeDispatch: session.workspaceDispatch(scope)) }
            guard !Task.isCancelled, nonce == readNonce, scope == session.accountWorkspaceScope else { return }
            // An exact receipt can fall outside the latest 50 messages. Keep its proof out of the visible page.
            var ledger = page
            if !earlier, let intent = pending, intent.threadID == page.group.threadId {
                let id = intent.sendID.uuidString.lowercased()
                let receipts = page.messages.filter { $0.id == id }
                if let row = receipts.first {
                    guard receipts.count == 1, exactUserRow(row, for: intent) else { throw APIError.badURL }
                } else if page.hasMore && !page.group.busy {
                    do {
                        let older = try await session.accountWorkspaceRequest(scope) {
                            try await $0.accountGroupMessages(groupID: groupID, around: id, beforeDispatch: session.workspaceDispatch(scope))
                        }
                        guard older.group == page.group, older.messages.filter({ $0.id == id }).count == 1,
                              older.messages.contains(where: { exactUserRow($0, for: intent) })
                        else { throw APIError.badURL }
                        ledger = older
                    } catch APIError.status(404, "message_not_found") {
                        // A failed, uncharged attempt can disappear. An explicit missing receipt permits same-ID retry.
                    }
                    guard !Task.isCancelled, nonce == readNonce, scope == session.accountWorkspaceScope, pending == intent else { return }
                }
            }
            let changed = group.map { $0.threadId != page.group.threadId } == true
            let sameThread = group?.threadId == page.group.threadId
            let priorVerifiedScope = verifiedScope
            if changed {
                // Erasure rotates the private server thread; old text or an
                // unconfirmed turn must never be replayed into the new thread.
                draft = ""; pending = nil; confirmedOwnTurn = nil; ownRowEvidence = nil; activeSend = nil; preparedConsentIntent = nil; sending = false
                messages = []; responder = ""; threadChanged = true; failedSend = false; failedStop = false
            }
            group = page.group; verifiedScope = scope; failedRead = false
            if !page.group.memberIds.contains(responder) { responder = page.group.defaultResponder.botId ?? "" }
            let batch = page.messages.filter { $0.kind == .text }
            // Preserve explicitly paged older rows; refresh replaces the latest
            // page, never trusting a stale page from a rotated thread.
            if earlier && !changed {
                var seen = Set<String>()
                messages = (batch + messages).filter { seen.insert($0.id).inserted }
                hasMore = page.hasMore
            } else {
                let previous = sameThread && priorVerifiedScope == scope ? messages : []
                if let first = batch.first, let overlap = previous.firstIndex(where: { $0.id == first.id }) {
                    let retained = Array(previous.prefix(overlap))
                    var seen = Set<String>()
                    messages = (retained + batch).filter { seen.insert($0.id).inserted }
                    if retained.isEmpty { hasMore = page.hasMore }
                } else {
                    var seen = Set<String>()
                    messages = batch.filter { seen.insert($0.id).inserted }; hasMore = page.hasMore
                }
            }
            if !earlier {
                if let own = pending ?? confirmedOwnTurn, own.threadID == page.group.threadId {
                    let present = ledger.messages.contains { exactUserRow($0, for: own) }
                    ownRowEvidence = .init(intent: own, present: present,
                        state: present ? ledger.userTurnStates[own.sendID.uuidString.lowercased()] : nil)
                } else { ownRowEvidence = nil }
                // Admission while running is enough to identify our own Stop
                // target, NOT a durable send receipt: the gateway can remove
                // a no-charge failed running row. Preserve exact text and ID.
                if let intent = pending, intent.threadID == page.group.threadId {
                    if ownRowEvidence?.present == true {
                        confirmedOwnTurn = intent; failedSend = false
                        if !page.group.busy, ledger.isTerminalUserTurn(intent.sendID.uuidString.lowercased()) { acknowledge(intent) }
                    } else if !page.group.busy, !sending || confirmedOwnTurn == intent {
                        // The fresh page no longer contains our earlier row.
                        // A retry preserves the immutable ID; never infer success.
                        failedSend = true
                    }
                }
                if let own = confirmedOwnTurn {
                    if page.group.busy, let turn = page.group.mobileTurnId, turn != own.sendID.uuidString.lowercased() {
                        // The authenticated server names a different current turn.
                        confirmedOwnTurn = nil
                    } else if !page.group.busy {
                        let ownsDurableRow = ledger.isTerminalUserTurn(own.sendID.uuidString.lowercased()) &&
                            ledger.messages.contains(where: { exactUserRow($0, for: own) })
                        if pending == own || ownsDurableRow {
                            // A failed running row (including a duplicate 200
                            // receipt) can disappear without a durable reply.
                            // Keep that exact immutable request and text for an
                            // explicit retry; only a durable idle row settles it.
                            if pending == own && !ownsDurableRow && ownRowEvidence?.present != true { failedSend = true }
                            confirmedOwnTurn = nil
                        }
                        // A late/empty idle snapshot is not proof that an
                        // acknowledged turn is finished; preserve its receipt.
                    }
                }
            }
        } catch {
            if nonce == readNonce, scope == session.accountWorkspaceScope {
                // Retain unsent text/request id, but withhold server history
                // and all sends until the current thread is verified again.
                failedRead = true; verifiedScope = nil; ownRowEvidence = nil
            }
        }
    }

    func canPrepare(_ session: Session, scope: AccountWorkspaceScope) -> Bool {
        guard verified(session, scope), !sending, let group, !failedRead else { return false }
        if let pending {
            return !group.busy && !pendingAwaitingLedger && pending.groupID == group.id && pending.threadID == group.threadId && group.memberIds.contains(pending.responder)
        }
        return !group.busy && group.memberIds.contains(responder) && AccountWorkspaceContract.validText(draft)
    }

    func prepare(_ session: Session, scope: AccountWorkspaceScope) -> AccountGroupTurnIntent? {
        guard canPrepare(session, scope: scope), let group else { return nil }
        if let pending { return pending }
        // Failed consent verification or a CAS conflict has not sent the
        // message. Preserve the candidate ID for this same text and responder.
        if let preparedConsentIntent, matches(preparedConsentIntent, session, scope: scope) { return preparedConsentIntent }
        let intent = AccountGroupTurnIntent(groupID: group.id, threadID: group.threadId, text: draft, responder: responder, sendID: UUID())
        preparedConsentIntent = intent
        return intent
    }

    func matches(_ intent: AccountGroupTurnIntent, _ session: Session, scope: AccountWorkspaceScope) -> Bool {
        guard canPrepare(session, scope: scope), let group,
              intent.groupID == group.id, intent.threadID == group.threadId,
              group.memberIds.contains(intent.responder) else { return false }
        if let pending { return pending == intent }
        return responder == intent.responder && draft.utf8.elementsEqual(intent.text.utf8)
    }

    /// Only a request that made it past the issuer check needs immutable ledger reconciliation.
    private func admitSend(_ intent: AccountGroupTurnIntent, _ session: Session, scope: AccountWorkspaceScope,
                           group expected: AccountGroupDescriptor, consent: ScopedAccountGroupConsent) throws {
        guard !Task.isCancelled, verified(session, scope), !failedRead, session.allowsAI,
              activeSend == intent.sendID, sending, group == expected, !expected.busy,
              consent.scope == scope, consent.receipt.accepted,
              consent.receipt.valid(for: consent.receipt.account, groupID: expected.id),
              pending == nil ? (draft.utf8.elementsEqual(intent.text.utf8) && responder == intent.responder)
                             : (pending == intent && !pendingAwaitingLedger) else { throw CancellationError() }
        invalidatePendingRead()
        pending = intent
    }

    func send(_ intent: AccountGroupTurnIntent, _ session: Session, scope: AccountWorkspaceScope,
              consent: ScopedAccountGroupConsent?) async {
        guard let consent, consent.scope == scope, consent.receipt.accepted,
              consent.receipt.valid(for: consent.receipt.account, groupID: groupID),
              verified(session, scope), session.allowsAI, !sending, let group,
              group.id == intent.groupID, group.threadId == intent.threadID, group.memberIds.contains(intent.responder),
              AccountWorkspaceContract.validText(intent.text),
              !group.busy, pending == nil ? (draft.utf8.elementsEqual(intent.text.utf8) && responder == intent.responder) : (pending == intent && !pendingAwaitingLedger) else { return }
        activeSend = intent.sendID; sending = true; failedSend = false; threadChanged = false
        defer { if activeSend == intent.sendID { activeSend = nil; sending = false } }
        do {
            _ = try await session.accountWorkspaceRequest(scope, requiresAI: true) {
                try await $0.sendAccountGroupMessage(group: group, text: intent.text, responder: intent.responder,
                                                     sendID: intent.sendID, consent: consent.receipt) {
                    try await self.admitSend(intent, session, scope: scope, group: group, consent: consent)
                }
            }
            guard scope == session.accountWorkspaceScope, activeSend == intent.sendID,
                  self.group?.threadId == intent.threadID else { return }
            // An idempotent duplicate can answer HTTP 200 while the supplier
            // is still running and later remove its failed, no-charge row.
            // Keep the immutable pending request and draft until a fresh,
            // non-busy exact own history row with explicit terminal ledger
            // state proves durable admission.
            confirmedOwnTurn = intent; failedSend = false
            invalidatePendingRead()
            await refresh(session, scope: scope)
        } catch {
            guard scope.identity == session.accountWorkspaceIdentity else { return }
            guard pending == intent else {
                if !(error is CancellationError), verified(session, scope), activeSend == intent.sendID {
                    session.actionError = AppLanguage.message(LocalizedStringResource("Unable to verify group sharing. Choose again.", table: "AccountWorkspace"))
                }
                return
            }
            failedSend = true
            if scope == session.accountWorkspaceScope {
                invalidatePendingRead()
                await refresh(session, scope: scope)
            }
        }
    }

    func canStop(_ session: Session, scope: AccountWorkspaceScope) -> Bool {
        guard verified(session, scope), !failedRead, let group, group.busy,
              let own = confirmedOwnTurn, own.groupID == group.id, own.threadID == group.threadId,
              group.busyBotId == own.responder, group.mobileTurnId == own.sendID.uuidString.lowercased(),
              let evidence = ownRowEvidence, evidence.intent == own, evidence.present,
              let state = evidence.state, ["running", "stopping"].contains(state) else { return false }
        return true
    }

    func stop(_ session: Session, scope: AccountWorkspaceScope) async {
        guard canStop(session, scope: scope), !stopping, let group, let pending = confirmedOwnTurn else { return }
        // v1 contract uses the client's canonical sendId as the server turn
        // identifier. Only our own explicitly observed server user-message
        // admission is eligible; the server rejects other/changed turns.
        stopping = true; failedStop = false
        defer { stopping = false }
        do {
            try await session.accountWorkspaceRequest(scope) { try await $0.stopAccountGroupMessage(group: group, sendID: pending.sendID, beforeDispatch: session.workspaceDispatch(scope)) }
            guard scope == session.accountWorkspaceScope else { return }
            invalidatePendingRead()
            await refresh(session, scope: scope)
        } catch { if scope == session.accountWorkspaceScope { failedStop = true } }
    }
}
