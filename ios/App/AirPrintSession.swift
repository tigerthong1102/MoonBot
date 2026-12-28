import SwiftUI
import UIKit

enum AirPrintOutcome: Equatable {
    case submitted, cancelled, failed

    init(completed: Bool, error: Error?) {
        self = error != nil ? .failed : (completed ? .submitted : .cancelled)
    }
}

@MainActor @Observable
final class AirPrintSession {
    private var printer: UIPrinter?
    private var picker: UIPrinterPickerController?
    private var active: UIPrintInteractionController?
    var name: String? { printer?.displayName }

    private var anchor: UIView? {
        guard UIDevice.current.userInterfaceIdiom == .pad else { return nil }
        return UIApplication.shared.connectedScenes
            .filter { $0.activationState == .foregroundActive }
            .compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
    }

    private func rect(_ view: UIView) -> CGRect {
        CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
    }

    func choose(_ done: @escaping @MainActor (Bool) -> Void) {
        guard picker == nil, active == nil, UIPrintInteractionController.isPrintingAvailable else { done(false); return }
        let sheet = UIPrinterPickerController(initiallySelectedPrinter: printer)
        picker = sheet
        let completion: UIPrinterPickerController.CompletionHandler = { [weak self] controller, selected, error in
            guard let self, self.picker === controller else { return }
            self.picker = nil
            if selected { self.printer = controller.selectedPrinter }
            done(error == nil)
        }
        let opened = anchor.map { sheet.present(from: rect($0), in: $0, animated: true, completionHandler: completion) }
            ?? sheet.present(animated: true, completionHandler: completion)
        if !opened {
            picker = nil
            done(false)
        }
    }

    func printSlip(_ text: String, order: String, completed: @escaping @MainActor (AirPrintOutcome) -> Void) {
        guard picker == nil, active == nil, UIPrintInteractionController.isPrintingAvailable else { completed(.failed); return }
        let job = UIPrintInteractionController.shared
        active = job
        let info = UIPrintInfo(dictionary: nil)
        info.jobName = order
        info.outputType = .grayscale
        info.printerID = printer?.url.absoluteString
        job.printInfo = info
        let formatter = UISimpleTextPrintFormatter(text: text)
        formatter.font = .systemFont(ofSize: 12)
        formatter.color = .black
        job.printFormatter = formatter
        let completion: UIPrintInteractionController.CompletionHandler = { [weak self] current, submitted, error in
            guard let self, self.active === current else { return }
            current.printFormatter = nil
            self.active = nil
            completed(AirPrintOutcome(completed: submitted, error: error))
        }
        let opened = anchor.map { job.present(from: rect($0), in: $0, animated: true, completionHandler: completion) }
            ?? job.present(animated: true, completionHandler: completion)
        if !opened {
            job.printFormatter = nil
            active = nil
            completed(.failed)
        }
    }

    func dismiss() {
        picker?.dismiss(animated: false)
        picker = nil
        active?.dismiss(animated: false)
        active?.printFormatter = nil
        active = nil
    }
}
