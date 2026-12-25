import Foundation
import XCTest
@testable import CompanionCore

final class PlanTeamReviewTests: XCTestCase {
    func testFormulaWrapsAtOperatorsWithoutChangingEvidence() throws {
        let raw = "120−20−20%×90%×200−10%×300=34 USD"
        let result = try XCTUnwrap(KenParagraph.read(raw).first)
        XCTAssertEqual(KenParagraph.readableFormula(result.body), "120 − 20 − 20% × 90% × 200 − 10% × 300 = 34 USD")
        XCTAssertEqual(result.body, raw)
        XCTAssertEqual(KenParagraph.readableFormula("  3,75%×1.200=45  ۱۰٪×۳۰۰"), "  3,75% × 1.200 = 45  ۱۰٪ × ۳۰۰")
        let text = "https://a.test/?n=10+20 2026-02-01 ABC=42 -8 1/2 −35 +84"
        XCTAssertEqual(KenParagraph.readableFormula(text), text)
    }

    func testIsolatedFormulaSelectionKeepsSourceAndCurrencySpacing() throws {
        let source = "💰 לפני 120−20 אחרי (300)×(450)=135000\u{a0}EUR"
        let layout = KenFormula(source)
        XCTAssertEqual(layout.display, "💰 לפני \u{2066}\u{202d}120 − 20\u{202c}\u{2069} אחרי \u{2066}\u{202d}(300) × (450) = 135000\u{202c}\u{2069}\u{a0}EUR")
        let text = layout.display as NSString
        XCTAssertEqual(layout.original(in: text.range(of: "20 − 2")), "20−2")
        XCTAssertEqual(layout.original(in: NSRange(location: 0, length: text.length)), source)
        XCTAssertNil(layout.original(in: NSRange(location: NSNotFound, length: 0)))
    }

    func testGroupingSeparatorsStayInsideTheCalculation() {
        for source in ["1\u{202f}200−20", "١\u{a0}٢٠٠−٢٠"] {
            let formula = KenFormula(source + "\u{a0}EUR")
            let spaced = source.replacingOccurrences(of: "−", with: " − ")
            XCTAssertEqual(formula.display, "\u{2066}\u{202d}\(spaced)\u{202c}\u{2069}\u{a0}EUR")
            XCTAssertEqual(formula.original(in: (formula.display as NSString).range(of: spaced)), source)
        }
    }

    func testPunctuationStaysWithTheSurroundingProse() {
        for mark in [",", ".", "?", "،", "؟", "。"] {
            let source = "לפני “120−20”" + mark + " 120−20" + mark
            let isolated = "\u{2066}\u{202d}120 − 20\u{202c}\u{2069}"
            let layout = KenFormula(source)
            XCTAssertEqual(layout.display, "לפני “" + isolated + "”" + mark + " " + isolated + mark)
            XCTAssertEqual(layout.original(in: NSRange(location: 0, length: layout.display.utf16.count)), source)
        }
    }

    func testLocalizedPercentAndExplicitEquations() {
        for (input, expected) in [
            ("20\u{a0}%×300=60", "20\u{a0}% × 300 = 60"),
            ("٢٠\u{202f}٪×٣٠٠=٦٠", "٢٠\u{202f}٪ × ٣٠٠ = ٦٠"),
            ("120−20 = 100", "120 − 20 = 100"),
            ("120 − 20", "120 − 20"),
            ("٢٠٪\u{061c}×٣٠٠=٦٠", "٢٠٪\u{061c} × ٣٠٠ = ٦٠"),
            ("10÷−2", "10 ÷ −2"),
            ("10−20=−10", "10 − 20 = −10"),
            ("10÷-2", "10 ÷ -2"),
            ("7-2=8", "7 - 2 = 8"), ("4*5=7", "4 * 5 = 7"), ("30/3=10", "30 / 3 = 10")
        ] {
            let formula = KenFormula(input)
            XCTAssertEqual(formula.display, "\u{2066}\u{202d}" + expected + "\u{202c}\u{2069}")
            XCTAssertEqual(formula.original(in: NSRange(location: 0, length: formula.display.utf16.count)), input)
        }
    }

    func testSignedOperandsAndOuterPunctuation() {
        let raw = "المجموع (بعد ٣×\u{061c}-١٢) اليوم"
        let layout = KenFormula(raw)
        XCTAssertEqual(layout.display, "المجموع (بعد \u{2066}\u{202d}٣ × \u{061c}-١٢\u{202c}\u{2069}) اليوم")
        XCTAssertEqual(layout.original(in: NSRange(location: 0, length: layout.display.utf16.count)), raw)
        for amount in ["10÷2=5,000USD", "10÷2=5.000USD"] {
            XCTAssertEqual(KenFormula(amount).display, amount)
        }
    }

    func testBalancedOperandsAfterAnOuterDelimiter() {
        let raw = "Cost (net 3×2) + (4×5) and 20%×30%\u{a0}10%×50%"
        let line = KenFormula(raw)
        func run(_ text: String) -> String { "\u{2066}\u{202d}" + text + "\u{202c}\u{2069}" }
        XCTAssertEqual(line.display, "Cost (net \(run("3 × 2"))) + \(run("(4 × 5)")) and \(run("20% × 30%"))\u{a0}\(run("10% × 50%"))")
        XCTAssertEqual(line.original(in: NSRange(location: 0, length: line.display.utf16.count)), raw)
    }

    func testConnectorsAfterProse() {
        let loss = KenFormula("Net loss (FY 2025) −4×5=−20")
        XCTAssertEqual(loss.display, "Net loss (FY 2025) \u{2066}\u{202d}−4 × 5 = −20\u{202c}\u{2069}")
        for op in ["+", "×", "−", "÷", " + ", "× ", " ×"] {
            let raw = "Cost (net 3×2)" + op + "(4×5)"
            let line = KenFormula(raw)
            XCTAssertEqual(line.display, "Cost (net \u{2066}\u{202d}3 × 2\u{202c}\u{2069})" + op +
                           "\u{2066}\u{202d}(4 × 5)\u{202c}\u{2069}")
            XCTAssertEqual(line.original(in: NSRange(location: 0, length: line.display.utf16.count)), raw)
        }
    }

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

    func testKenTeamSelectsModelsAndVerifiesDepartmentOrder() throws {
        let plan = try usage()
        var team = PlanTeamReview(account: "alice", plan: plan, model: "", brief: "Question", adaptive: true)
        let start = try team.body(.step, account: "alice", plan: plan)
        XCTAssertEqual(start["kind"] as? String, "kenTeam")
        XCTAssertEqual(start["maxTeamSteps"] as? Int, 11)
        XCTAssertEqual(start["budget"] as? Int64, 200_000)
        XCTAssertNil(start["model"])
        let pinned = PlanTeamReview(account: "alice", plan: plan, model: "small", brief: "Plan", adaptive: true)
        XCTAssertFalse(pinned.canAdvance(using: plan))
        XCTAssertNil(team.approveRemaining(account: "alice", using: plan))
        var approval: PlanTeamReview.Approval?
        let roles: [PlanTeamReview.Role] = [.chief] + Array(repeating: .specialist, count: 8) + [.audit, .coordinator]
        for (index, role) in roles.enumerated() {
            let last = index == roles.count - 1
            var result = PlanTeamReview.Response(account: "alice", task: team.task, steps: index + 1,
                cost: Int64(index + 1), pending: 0, commercial: plan, stopped: false, done: last, role: role,
                reply: "Answer", continuation: last ? nil : "sealed", total: roles.count, model: "unknown")
            XCTAssertThrowsError(try team.applying(result, operation: .step))
            result.model = "small"
            if index == 0 {
                result.total = 12
                XCTAssertThrowsError(try team.applying(result, operation: .step))
                result.total = roles.count
            }
            if role == .specialist {
                XCTAssertThrowsError(try team.applying(result, operation: .step))
                result.department = "Dept \(index)"
            }
            result.canCorrect = !last
            let update = index == 1 ? "Capacity changed" : nil
            if let update {
                let body = try team.body(.step, account: "alice", plan: plan, correction: update)
                XCTAssertEqual(body["correction"] as? String, update)
                XCTAssertNil(body["maxTeamSteps"])
                XCTAssertThrowsError(try team.body(.step, account: "alice", plan: plan, correction: String(repeating:"a",count:601)))
            }
            team = try team.applying(result, operation: .step, correction: update)
            if index == 0 {
                approval = try XCTUnwrap(team.approveRemaining(account: "alice", using: plan))
                XCTAssertNil(team.approveRemaining(account: "bob", using: plan))
            }
            let grant = try XCTUnwrap(approval)
            XCTAssertEqual(grant.allows(team, account: "alice", using: plan), !last)
            XCTAssertFalse(grant.allows(team, account: "bob", using: plan))
            var uncertain = team
            uncertain.markUnconfirmed()
            XCTAssertFalse(grant.allows(uncertain, account: "alice", using: plan))
            XCTAssertEqual(team.corrections, index == 0 ? [] : ["Capacity changed"])
            XCTAssertEqual(team.completed, last)
            XCTAssertEqual(team.answers.last?.usedModel, "small")
        }
        XCTAssertFalse(team.canAdvance(using: plan))
    }

    func testSavedTeamRestoresCorrectionsAndContinuesWithoutReplaying() throws {
        let plan = try usage()
        let initial = PlanTeamReview(account: "alice", plan: plan, model: "", brief: "Order", adaptive: true, saveProgress: true)
        XCTAssertEqual(try initial.body(.step, account: "alice", plan: plan)["saveProgress"] as? Bool, true)
        let saved = PlanTeamReview.Saved(task: initial.task, kind: "kenTeam", budget: 200000, expires: 1234, cost: 4, steps: 2)
        func snapshot(_ incomplete: Bool = false) -> PlanTeamReview.Archive {
            .init(account: "alice", commercial: plan, task: initial.task, jobs: nil, log: [
                .init(role: .chief, model: "small", reply: "Plan", question: "Order", department: nil, total: 4),
                .init(role: .specialist, model: "small", reply: "76", question: "Use 76", department: "Capacity", total: 4),
            ], steps: 2, cost: 4, pending: 0, done: false, stopped: false, incomplete: incomplete, canCorrect: true, continuation: "sealed")
        }
        let job = try PlanTeamReview.restored(snapshot(), owner: "alice", period: "p", saved: saved)
        XCTAssertEqual(job.brief, "Order")
        XCTAssertEqual(job.corrections, ["Use 76"])
        XCTAssertEqual(job.answers.last?.department, "Capacity")
        let next = try job.body(.step, account: "alice", plan: plan, correction: "Use 75")
        XCTAssertEqual(next["continuation"] as? String, "sealed")
        XCTAssertEqual(next["step"] as? Int, 2)
        XCTAssertNil(next["saveProgress"])
        XCTAssertThrowsError(try PlanTeamReview.restored(snapshot(), owner: "bob", period: "p", saved: saved))
        XCTAssertThrowsError(try PlanTeamReview.restored(snapshot(true), owner: "alice", period: "p", saved: saved))
    }

    func testReadingKeepsFiguresAndSeparatesLongParagraphsWithoutActivatingLinks() {
        let intro = "Chi phí: " + String(repeating: "tính cả phí ", count: 10) + "0,25 USD."
        let body = KenParagraph.read(intro + " Giữ trần 1.25 USD.\n\n**Kết luận** giữ nguyên.\nhttps://example.test")
        XCTAssertEqual(body.map { $0.label + $0.body }, [intro, "Giữ trần 1.25 USD.", "Kết luận giữ nguyên.", "https://example.test"])
        XCTAssertEqual(body.map(\.label), ["Chi phí:", "", "Kết luận", ""])
    }

    func testBudgetReportSeparatesTablesFromListsAndKeepsEmptyValues() {
        let list = "- **Risk:** " + String(repeating: "review the numbers ", count: 7) + ". Compare again."
        XCTAssertEqual(KenParagraph.read(list).map(\.body), [String(list.dropFirst(11))])
        let report = KenParagraph.read("## Budget\n- **Risk:** 10%\n|A|B|C|\n|:---|---|---:|\n|X||−30|\n|Y|8|1.25|\nEnd")
        XCTAssertEqual(report.map(\.label), ["Budget", "• Risk:", "", ""])
        XCTAssertEqual(report[2].rows, [["A","B","C"], ["X","","−30"], ["Y","8","1.25"]])
        XCTAssertEqual(report[3].body, "End")
        XCTAssertEqual(KenParagraph.read("Talk | sales\nweeks | peak | average").first?.body, "Talk | sales")
    }
}
