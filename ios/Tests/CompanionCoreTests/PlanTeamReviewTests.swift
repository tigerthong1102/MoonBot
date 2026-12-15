import Foundation
import XCTest
@testable import CompanionCore

final class PlanTeamReviewTests: XCTestCase {
    private func usage(_ period: String = "p", active: Bool = true) throws -> CompanionClient.PlanUsage {
        try JSONDecoder().decode(CompanionClient.PlanUsage.self, from: Data("""
        {"period":"\(period)","name":"Plus","end":1234,"allowance":100,"used":30,"pending":0,
         "remaining":70,"active":\(active),"models":["small"]}
        """.utf8))
    }

    func testPendingNeedsFreshStatusAndStoppedWorkCannotContinue() throws {
        let plan = try usage()
        let start = PlanTeamReview(account: "alice", plan: plan, model: "small", brief: "Question")
        let answer = PlanTeamReview.Response(account: "alice", task: start.task, steps: 1, cost: 0, pending: 8,
                                              commercial: plan, stopped: nil, done: false, role: .chief,
                                              reply: "Result", continuation: "sealed")
        let waiting = try start.applying(answer, operation: .step)
        XCTAssertThrowsError(try waiting.body(.step, account: "alice", plan: plan))
        func status(stopped: Bool) -> PlanTeamReview.Response {
            .init(account: "alice", task: start.task, steps: 1, cost: 7, pending: 0, commercial: plan,
                  stopped: stopped, done: nil, role: nil, reply: nil, continuation: nil)
        }
        let ready = try waiting.applying(status(stopped: false), operation: .status)
        XCTAssertTrue(ready.canAdvance(using: plan))
        XCTAssertFalse(ready.canAdvance(using: try usage(active: false)))
        XCTAssertThrowsError(try ready.applying(status(stopped: false), operation: .stop))
        XCTAssertNoThrow(try ready.body(.stop, account: "alice", plan: usage(active: false)))
        let stopped = try ready.applying(status(stopped: true), operation: .stop)
        XCTAssertFalse(stopped.canAdvance(using: plan))
        XCTAssertEqual(stopped.answers.first?.text, "Result")
        XCTAssertThrowsError(try stopped.applying(status(stopped: false), operation: .status))
    }

    func testRejectsWrongIdentityInvalidTurnAndOverBudget() throws {
        let plan = try usage()
        let team = PlanTeamReview(account: "alice", plan: plan, model: "small", brief: "Question")
        for operation in [PlanTeamReview.Operation.step, .stop, .status] {
            XCTAssertThrowsError(try team.body(operation, account: "bob", plan: plan))
            XCTAssertThrowsError(try team.body(operation, account: "alice", plan: usage("other")))
        }
        func apply(account: String = "alice", task: String? = nil, period: String = "p",
                   role: PlanTeamReview.Role = .chief, steps: Int = 1, seal: String? = "sealed",
                   cost: Int64 = 7, pending: Int64 = 0) throws {
            let answer = PlanTeamReview.Response(account: account, task: task ?? team.task, steps: steps,
                                                  cost: cost, pending: pending, commercial: try usage(period),
                                                  stopped: nil, done: false, role: role, reply: "Result", continuation: seal)
            _ = try team.applying(answer, operation: .step)
        }
        XCTAssertThrowsError(try apply(account: "bob"))
        XCTAssertThrowsError(try apply(task: "other"))
        XCTAssertThrowsError(try apply(period: "other"))
        XCTAssertThrowsError(try apply(steps: 2))
        XCTAssertThrowsError(try apply(role: .coordinator))
        XCTAssertThrowsError(try apply(seal: nil))
        XCTAssertThrowsError(try apply(cost: 49999, pending: 2))
        XCTAssertThrowsError(try apply(cost: Int64.min))
        XCTAssertThrowsError(try apply(pending: -1))
    }
}
