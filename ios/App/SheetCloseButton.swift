import SwiftUI

struct SheetCloseButton: View {
    let close: () -> Void

    var body: some View {
        SheetNavigationButton(symbol: "xmark", label: "Close", action: close)
    }
}

struct SheetDoneButton: View {
    let action: () -> Void

    var body: some View {
        SheetNavigationButton(symbol: "checkmark", label: "Done", action: action)
    }
}

struct CopyActionLabel: View {
    @Binding var copied: Bool
    var all = false

    var body: some View {
        let title: LocalizedStringKey = all ? "Copy All" : "Copy"
        Label(title, systemImage: copied ? "checkmark" : "doc.on.doc")
            .labelStyle(.iconOnly)
            .frame(minWidth: CompanionSpacing.tapTarget, minHeight: CompanionSpacing.tapTarget)
            .contentShape(Rectangle())
            .accessibilityLabel(Text(title))
            .accessibilityValue(copied ? Text("Copied") : Text(""))
            .task(id: copied) {
                guard copied else { return }
                try? await Task.sleep(for: .milliseconds(1200))
                if !Task.isCancelled { copied = false }
            }
    }
}

struct SheetBackButton: View {
    let back: () -> Void

    var body: some View {
        SheetNavigationButton(symbol: "chevron.backward", label: "Back", action: back)
    }
}

private struct SheetNavigationButton: View {
    let symbol: String
    let label: LocalizedStringKey
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.body.weight(.semibold))
                .foregroundStyle(.primary)
                .frame(width: CompanionSpacing.tapTarget, height: CompanionSpacing.tapTarget)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(label))
    }
}
