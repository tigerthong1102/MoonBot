import SwiftUI

struct SheetCloseButton: View {
    let close: () -> Void

    var body: some View {
        SheetNavigationButton(symbol: "xmark", label: "Close", action: close)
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
