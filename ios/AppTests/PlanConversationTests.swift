import CompanionCore
import Foundation
import XCTest
@testable import StartupBot

final class PlanConversationTests: XCTestCase {
    @MainActor
    func testPaidBalanceWaitsOnlyUntilExpiryAndDoesNotRepeatAtTheBoundary() async throws {
        let end = Date(timeIntervalSinceReferenceDate: 1_000)
        var clock = end.addingTimeInterval(-3)
        var waits: [Duration] = []
        try await PaidBalanceLookup.waitForExpiry(end, now: { clock }) { delay in
            waits.append(delay)
            clock = waits.count == 1 ? end.addingTimeInterval(-0.25) : end
        }
        XCTAssertEqual(waits, [.seconds(3), .milliseconds(250)])
        try await PaidBalanceLookup.waitForExpiry(end, now: { end }) { _ in
            XCTFail("An expired balance must refresh without sleeping again")
            throw CancellationError()
        }
    }

    #if DEBUG && targetEnvironment(simulator)
    @MainActor
    func testPaidBalanceHidesAnExpiredAllowanceWhileTheNextReadIsPending() async throws {
        AccountWorkspaceFixture.reset()
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [AccountWorkspaceFixture.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel() }
        let origin = "https://account-workspace-fixture.example.invalid"
        var connection = try XCTUnwrap(Connection.parse(origin))
        connection.id = UUID().uuidString
        connection.serverEnvironmentId = "startupbot-mobile:" + origin
        let client = CompanionClient(connection: connection, token: "sb_mobile_fixture_synthetic", session: transport)
        let result = try await client.mobilePlusStatus(beforeDispatch: {})
        let plan = try XCTUnwrap(result)
        let scope = try XCTUnwrap(Session(fixtureClient: client).accountWorkspaceScope)
        let lookup = PaidBalanceLookup(scope: scope, result: .active(.init(scope: scope, plan: plan)))
        XCTAssertFalse(lookup.inactive(in: scope))
        let inactive = PaidBalanceLookup(scope: scope, result: .inactive)
        XCTAssertTrue(inactive.inactive(in: scope))
        XCTAssertFalse(inactive.inactive(in: nil))
        XCTAssertFalse(PaidBalanceLookup(scope: scope, result: .unavailable).inactive(in: scope))
        let end = try XCTUnwrap(lookup.expiration(in: scope))
        XCTAssertEqual(end, plan.ends)
        XCTAssertGreaterThan(plan.remaining, 0)
        XCTAssertEqual(lookup.plan(in: scope, at: end.addingTimeInterval(-0.25)), plan)
        XCTAssertNil(lookup.plan(in: scope, at: end))
        XCTAssertNil(lookup.plan(in: scope, at: end.addingTimeInterval(1)))
        XCTAssertNil(lookup.expiration(in: nil))
    }
    #endif

    @MainActor
    func testNewThreadClearsTeamDetailsAndConsent() {
        let draft = PlanDraftWork()
        draft.message = "Question"
        draft.reply = "Reply"
        draft.business = "Example business"
        draft.custom = "Target"
        draft.area = "Location"
        draft.competitors = "Other businesses"
        draft.remember = true
        draft.suggest = true
        XCTAssertTrue(draft.hasWork)
        draft.startNewThread()
        XCTAssertFalse(draft.remember)
        XCTAssertFalse(draft.suggest)
        XCTAssertFalse(draft.hasWork)
    }

    private func snapshot(account: String = "a", generation: Int = 1, period: String = "dec", available: Int = 10, active: Bool = true) throws
        -> ScopedAccountUsage {
        let data = try JSONSerialization.data(withJSONObject: [
            "account": account, "unit": "microUSD", "available": available, "expires": NSNull(),
            "byokTodayUTC": ["settled": 0, "pending": 0],
            "commercial": [
                "name": "Test", "models": ["test"], "period": period, "end": 100,
                "allowance": 10, "used": 0, "pending": 0, "remaining": 10, "active": active
            ] as [String: Any]
        ] as [String: Any])
        let usage = try JSONDecoder().decode(CompanionClient.AccountUsage.self, from: data)
        return ScopedAccountUsage(usage: usage, historyGeneration: generation)
    }

    func testPlanOnlyKeepsCommercialUsageWithoutPersonalKeyOrPilotPlaceholders() throws {
        let plan = try snapshot(available: 0)
        let sections = plan.sections(planOnly: true)
        XCTAssertFalse(sections.personalKey)
        XCTAssertFalse(sections.pilotBalance)
        XCTAssertFalse(sections.needsPlanStatus)
        XCTAssertNotNil(plan.usage.commercial)
        XCTAssertTrue(plan.sections(planOnly: false).personalKey)
        XCTAssertFalse(plan.sections(planOnly: false).pilotBalance)
        XCTAssertTrue(try snapshot(available: 50).sections(planOnly: false).pilotBalance)

        let empty = Data(#"{"account":"a","unit":"microUSD","available":0,"expires":null,"breakdown":[],"byokTodayUTC":{"settled":0,"pending":0}}"#.utf8)
        let usage = try JSONDecoder().decode(CompanionClient.AccountUsage.self, from: empty)
        let only = ScopedAccountUsage(usage: usage, historyGeneration: 1)
        XCTAssertFalse(only.sections(planOnly: true).pilotBalance)
        XCTAssertTrue(only.sections(planOnly: true).needsPlanStatus)
        XCTAssertFalse(only.sections(planOnly: false).needsPlanStatus)
        XCTAssertTrue(only.sections(planOnly: false).pilotBalance)
    }

    @MainActor
    func testUnavailablePlusOnlyOpensVerifiedNamedPlanForTheCurrentPeriod() throws {
        let check = PlanVerification()
        let first = try snapshot()
        check.accept(first)
        let permit = try XCTUnwrap(check.permit)
        check.choosePlan("Other", for: first.conversationID, permit: permit)
        XCTAssertFalse(check.confirmedPlan)
        check.invalidate()
        check.choosePlan("Test", for: first.conversationID, permit: permit)
        XCTAssertFalse(check.confirmedPlan)
        check.accept(first)
        check.choosePlan("Test", for: first.conversationID, permit: check.permit)
        XCTAssertTrue(check.confirmedPlan)
        check.accept(try snapshot(available: 4))
        XCTAssertTrue(check.confirmedPlan)
        check.accept(try snapshot(active: false))
        XCTAssertFalse(check.confirmedPlan)
        XCTAssertFalse(check.editor.hasWork)
        check.editor.message = "Keep this draft"
        check.accept(try snapshot(active: false))
        XCTAssertTrue(check.editor.hasWork)
        XCTAssertEqual(check.editor.message, "Keep this draft")
        check.editor.failed = true
        check.editor.removed = true
        check.editor.area = "District"
        XCTAssertEqual(check.editor.recoveryText, "Keep this draft\nDistrict")
        check.discardDraft(check.editor, permit: permit)
        XCTAssertTrue(check.editor.hasWork, "An expired dialog must not discard a draft")
        check.editor.archiveBusy = true
        check.discardDraft(check.editor, permit: check.permit)
        XCTAssertTrue(check.editor.hasWork)
        check.editor.archiveBusy = false
        XCTAssertTrue(check.editor.failed)
        XCTAssertTrue(check.editor.removed)
        check.discardDraft(check.editor, permit: check.permit)
        XCTAssertFalse(check.editor.failed)
        XCTAssertFalse(check.editor.removed)
        XCTAssertTrue(check.editor.recoveryText.isEmpty)
        XCTAssertFalse(check.editor.hasWork)
        check.accept(first)
        check.choosePlan("Test", for: first.conversationID, permit: check.permit)
        XCTAssertTrue(check.confirmedPlan)
        check.accept(try snapshot(period: "jan"))
        XCTAssertFalse(check.confirmedPlan)
        check.choosePlan("Test", for: first.conversationID, permit: check.permit)
        XCTAssertFalse(check.confirmedPlan)
        check.editor.selected = "test"
        XCTAssertTrue(check.editor.hasWork)
        check.editor.startNewThread()
        XCTAssertFalse(check.editor.hasWork)
    }

    @MainActor
    func testLateActivationWaitsForLegacyWorkAndResumesWhenIdle() throws {
        let verification = PlanVerification()
        verification.accept(try snapshot())
        let editor = verification.editor
        XCTAssertFalse(editor.hasWork)
        editor.message = " "
        XCTAssertTrue(editor.hasWork)
        let submission = PlanSubmission(message: "Hello", model: "small", chatting: true, retry: nil)
        editor.request = submission
        editor.message = ""
        XCTAssertTrue(editor.hasWork)
        editor.unconfirmed = submission
        editor.request = nil
        verification.invalidate()
        verification.accept(try snapshot(available: 9))
        XCTAssertTrue(verification.editor === editor)
        XCTAssertTrue(editor.hasWork)
        XCTAssertEqual(editor.unconfirmed?.id, submission.id)
        editor.unconfirmed = nil
        editor.reply = "Previous answer"
        XCTAssertTrue(editor.hasWork)
        editor.reply = ""
        editor.area = "Hanoi"
        XCTAssertTrue(editor.hasWork)
        editor.area = ""
        editor.archiveBusy = true
        XCTAssertTrue(editor.hasWork)
        editor.archiveBusy = false
        XCTAssertFalse(editor.hasWork)
    }

    @MainActor
    func testLegacyActivationHoldEndsAtAConversationBoundary() throws {
        let verification = PlanVerification()
        for changed in try [snapshot(account: "b"), snapshot(generation: 2), snapshot(period: "jan")] {
            verification.accept(try snapshot())
            let previous = verification.editor
            previous.message = "Private"
            verification.accept(changed)
            XCTAssertFalse(previous === verification.editor)
            XCTAssertFalse(verification.editor.hasWork)
        }
        verification.editor.message = "Private"
        verification.invalidate(clear: true)
        XCTAssertFalse(verification.editor.hasWork)
    }

    func testUnconfirmedPlanSubmissionKeepsItsIdentityOnlyForTheSameIntent() {
        let first = PlanSubmission(message: "Hello", model: "small", chatting: true, retry: nil)
        func retry(_ text: String = "Hello", _ name: String = "small", _ chat: Bool = true) -> PlanSubmission {
            PlanSubmission(message: text, model: name, chatting: chat, retry: first)
        }
        XCTAssertEqual(retry().id, first.id)
        XCTAssertNotEqual(retry("Hello!").id, first.id)
        XCTAssertNotEqual(retry("Hello", "large").id, first.id)
        XCTAssertNotEqual(retry("Hello", "small", false).id, first.id)
        XCTAssertNotEqual(PlanSubmission(message: "Hello", model: "small", chatting: true, retry: nil).id, first.id)
    }

    func testDraftOnlySurvivesRefreshWithinTheSameHistoryAndPeriod() throws {
        let beforePause = try XCTUnwrap(snapshot().conversationID)
        XCTAssertEqual(beforePause, try snapshot(available: 8).conversationID)
        XCTAssertNotEqual(beforePause, try snapshot(generation: 2).conversationID)
        XCTAssertNotEqual(beforePause, try snapshot(account: "b").conversationID)
        XCTAssertNotEqual(beforePause, try snapshot(period: "jan").conversationID)
    }

    @MainActor
    func testDispatchChecksTheHistoryAgainAndRejectsAnApprovalRevokedDuringTheRead() async throws {
        let verification = PlanVerification()
        let original = try snapshot()
        verification.accept(original)
        let approval = try XCTUnwrap(verification.permit)
        let scope = try JSONDecoder().decode(CompanionClient.MobileHistoryScope.self,
                                             from: Data(#"{"account":"a","historyGeneration":1}"#.utf8))
        let generation = try await verification.check(approval) { scope }
        XCTAssertEqual(generation, 1)
        do {
            _ = try await verification.check(approval) {
                verification.invalidate()
                verification.accept(original)
                return scope
            }
            XCTFail("A recovered poll must not restore a previous approval")
        } catch is CancellationError {}
        let fresh = try XCTUnwrap(verification.permit)
        do {
            _ = try await verification.check(fresh) {
                try JSONDecoder().decode(CompanionClient.MobileHistoryScope.self,
                                         from: Data(#"{"account":"a","historyGeneration":2}"#.utf8))
            }
            XCTFail("Erased history must not be submitted")
        } catch is CancellationError {}
        XCTAssertNil(verification.snapshot)
        XCTAssertNil(verification.permit)
    }

    @MainActor
    func testFailedHistoryReadRevokesAccessAndOnlyClearsTheUnauthorizedSession() async throws {
        let verification = PlanVerification()
        let original = try snapshot()
        verification.accept(original)
        let initial = try XCTUnwrap(verification.permit)
        do {
            _ = try await verification.check(initial) { throw URLError(.timedOut) }
            XCTFail("A timeout must interrupt dispatch")
        } catch let error as URLError { XCTAssertEqual(error.code, .timedOut) }
        XCTAssertNil(verification.permit)
        XCTAssertEqual(verification.snapshot?.conversationID, original.conversationID)

        verification.accept(original)
        let active = try XCTUnwrap(verification.permit)
        let unauthorized = APIError.status(code: 401, message: nil)
        do {
            _ = try await verification.check(active) { throw unauthorized }
            XCTFail("An unauthorized history read must fail")
        } catch let error as APIError { XCTAssertTrue(error.isUnauthorized) }
        XCTAssertNil(verification.permit)
        XCTAssertNil(verification.snapshot)

        verification.accept(original)
        let previous = try XCTUnwrap(verification.permit)
        let replacement = try snapshot(account: "b")
        do {
            _ = try await verification.check(previous) {
                verification.accept(replacement)
                throw unauthorized
            }
            XCTFail("A late unauthorized read must fail")
        } catch let error as APIError { XCTAssertTrue(error.isUnauthorized) }
        verification.rejectUnauthorized(unauthorized, approval: previous)
        XCTAssertEqual(verification.snapshot?.conversationID, replacement.conversationID)
        let current = try XCTUnwrap(verification.permit)
        verification.rejectUnauthorized(unauthorized, approval: current)
        XCTAssertNil(verification.snapshot)
        XCTAssertNil(verification.permit)
    }

    @MainActor
    func testAUsagePollCannotReopenRevokedAccessOrInvalidateANewerPoll() throws {
        let verification = PlanVerification()
        let original = try snapshot()
        let initial = verification.beginPoll()
        XCTAssertTrue(verification.finishPoll(initial, with: .success(original)))
        let approval = try XCTUnwrap(verification.permit)
        let stale = verification.beginPoll()
        let unauthorized = APIError.status(code: 401, message: nil)
        verification.rejectUnauthorized(unauthorized, approval: approval)
        XCTAssertFalse(verification.finishPoll(stale, with: .success(original)))
        XCTAssertNil(verification.snapshot)
        XCTAssertNil(verification.permit)

        let superseded = verification.beginPoll()
        let fresh = verification.beginPoll()
        XCTAssertFalse(verification.finishPoll(superseded, with: .failure(unauthorized)))
        XCTAssertTrue(verification.finishPoll(fresh, with: .success(original)))
        let renewed = try XCTUnwrap(verification.permit)
        XCTAssertNotEqual(renewed, approval)
        XCTAssertFalse(verification.finishPoll(fresh, with: .failure(unauthorized)))
        XCTAssertTrue(verification.permits(renewed))
        let expired = verification.beginPoll()
        XCTAssertFalse(verification.finishPoll(expired, with: .failure(unauthorized)))
        XCTAssertNil(verification.snapshot)
        XCTAssertNil(verification.permit)
    }

    func testUnsentTeamStepIsRetryableUnlessIntentionallyCancelled() {
        let timeout = URLError(.timedOut)
        XCTAssertEqual(PlanTeamFailure.classify(timeout, operation: .step, dispatched: false), .notSent)
        XCTAssertNil(PlanTeamFailure.classify(CancellationError(), operation: .step, dispatched: false))
        XCTAssertEqual(PlanTeamFailure.classify(timeout, operation: .step, dispatched: true), .unconfirmed)
        XCTAssertEqual(PlanTeamFailure.classify(CancellationError(), operation: .step, dispatched: true), .unconfirmed)
        XCTAssertEqual(PlanTeamFailure.classify(CancellationError(), operation: .stop, dispatched: false), .unconfirmed)
    }

    func testInterruptedStatusReadPreservesTheLastDeliveryState() {
        for sent in [false, true] {
            for previous: PlanTeamFailure? in [nil, .notSent, .unconfirmed, .statusUnavailable] {
                let result = PlanTeamFailure.classify(CancellationError(), operation: .status, dispatched: sent, previous: previous)
                XCTAssertEqual(result, previous)
            }
            let timeout = URLError(.timedOut)
            XCTAssertEqual(PlanTeamFailure.classify(timeout, operation: .status, dispatched: sent), .statusUnavailable)
            XCTAssertEqual(PlanTeamFailure.classify(timeout, operation: .status, dispatched: sent, previous: .unconfirmed), .unconfirmed)
        }
    }

    @MainActor
    func testQueuedStopCanOnlyUseTheRenewedPermitOfTheSameConversation() throws {
        let verification = PlanVerification()
        let initial = try snapshot()
        let conversation = try XCTUnwrap(initial.conversationID)
        verification.accept(initial)
        let original = try XCTUnwrap(verification.permit)
        verification.invalidate()
        XCTAssertNil(verification.stopPermit(for: conversation))
        verification.accept(try snapshot(available: 7))
        let renewed = try XCTUnwrap(verification.stopPermit(for: conversation))
        XCTAssertNotEqual(original, renewed)
        XCTAssertFalse(verification.permits(original))
        XCTAssertTrue(verification.permits(renewed))
        XCTAssertNil(verification.stopPermit(for: nil))
        for changed in try [snapshot(generation: 2), snapshot(period: "jan"), snapshot(account: "b")] {
            verification.accept(changed)
            XCTAssertNil(verification.stopPermit(for: conversation))
        }
    }

    @MainActor
    func testFailedPollRevokesAutomaticStepsEvenAfterTheSamePlanRecovers() async throws {
        let verification = PlanVerification()
        XCTAssertFalse(verification.permits(nil))
        verification.accept(try snapshot())
        let approval = try XCTUnwrap(verification.permit)
        verification.accept(try snapshot(available: 8))
        XCTAssertTrue(verification.permits(approval))
        verification.invalidate()
        XCTAssertNotNil(verification.snapshot)
        XCTAssertFalse(verification.permits(approval))
        verification.accept(try snapshot(available: 7))
        XCTAssertFalse(verification.permits(approval))
        let renewed = try XCTUnwrap(verification.permit)
        XCTAssertTrue(verification.permits(renewed))
        verification.accept(try snapshot(generation: 2))
        XCTAssertFalse(verification.permits(renewed))
        verification.invalidate(clear: true)
        XCTAssertNil(verification.snapshot)
        XCTAssertNil(verification.permit)
    }
}
