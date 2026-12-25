import CompanionCore
import UIKit
import XCTest
@testable import StartupBot

final class KenFormulaLayoutTests: XCTestCase {
    @MainActor
    func testSubtractionInHebrewReadsFromLeftToRightAndCopiesSourceRanges() {
        for raw in ["120−20", "١٢٠−٢٠", "1\u{202f}200−20", "١\u{a0}٢٠٠−٢٠"] {
            verifyOrder(raw)
        }
    }

    @MainActor
    private func verifyOrder(_ raw: String) {
        let line = KenFormula("לפני ").appending(KenFormula(raw + " אחרי"))
        let view = KenFormulaTextView(frame: CGRect(x: 0, y: 0, width: 350, height: 120))
        view.formula = line
        view.text = line.display
        view.font = .preferredFont(forTextStyle: .callout)
        let manager = view.layoutManager
        manager.ensureLayout(for: view.textContainer)
        let expression = (line.display as NSString).range(of: raw.replacingOccurrences(of: "−", with: " − "))
        guard expression.location != NSNotFound else { return XCTFail("The formula did not wrap") }
        let first = manager.glyphIndexForCharacter(at: expression.location)
        let last = manager.glyphIndexForCharacter(at: NSMaxRange(expression) - 1)
        XCTAssertLessThan(manager.location(forGlyphAt: first).x, manager.location(forGlyphAt: last).x)
        view.selectedRange = expression
        XCTAssertEqual(view.formula?.original(in: view.selectedRange), raw)
        XCTAssertTrue(view.textDragDelegate === view)
        XCTAssertEqual(view.selectedTextRange.flatMap(view.dragText(in:)), raw)
    }
}
