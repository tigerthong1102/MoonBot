import CompanionCore
import Foundation
import XCTest
@testable import StartupBot

final class PlanConversationTests: XCTestCase {
    private func snapshot(account: String = "a", generation: Int = 1, period: String = "dec", available: Int = 10) throws
        -> ScopedAccountUsage {
        let data = try JSONSerialization.data(withJSONObject: [
            "account": account, "unit": "microUSD", "available": available, "expires": NSNull(),
            "byokTodayUTC": ["settled": 0, "pending": 0],
            "commercial": [
                "name": "Test", "models": ["test"], "period": period, "end": 100,
                "allowance": 10, "used": 0, "pending": 0, "remaining": 10, "active": true
            ] as [String: Any]
        ] as [String: Any])
        let usage = try JSONDecoder().decode(CompanionClient.AccountUsage.self, from: data)
        return ScopedAccountUsage(usage: usage, historyGeneration: generation)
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
