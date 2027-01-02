import CompanionCore
import SwiftUI

struct PlanModelPicker: View {
    let models: [String]
    let selected: String
    let enabled: Bool
    let canClear: Bool
    let choose: (String) -> Void
    @Environment(\.scenePhase) private var phase
    @State private var open = false

    var body: some View {
        Button {
            open = true
        } label: {
            LabeledContent("Model") {
                HStack(spacing: CompanionSpacing.tight) {
                    if selected == PlanModelGroup.auto { SmartAutoMark() }
                    VStack(alignment: .trailing, spacing: CompanionSpacing.tight) {
                        Text(verbatim: selected.isEmpty ? "—" : PlanModelGroup.label(selected))
                        if selected == PlanModelGroup.auto {
                            Text(verbatim: PlanModelGroup.attribution).font(CompanionType.detail)
                        }
                    }.multilineTextAlignment(.trailing).fixedSize(horizontal: false, vertical: true)
                    Image(systemName: "chevron.up.chevron.down").font(CompanionType.detail).accessibilityHidden(true)
                }
            }
            .font(CompanionType.content)
            .frame(minHeight: CompanionSpacing.tapTarget)
            .contentShape(Rectangle())
        }
        .accessibilityLabel(Text("Model"))
        .accessibilityValue(selected.isEmpty ? Text("Choose a model for this thread") : Text(verbatim: PlanModelGroup.spokenLabel(selected)))
        .accessibilityIdentifier("managed-account-model")
        .disabled(!enabled)
        .onChange(of: enabled && phase == .active) { _, available in
            if !available { open = false }
        }
        .sheet(isPresented: $open) {
            if enabled && phase == .active {
                PlanModelList(models: models, selected: selected, canClear: canClear) { id in
                    guard id.isEmpty || models.contains(id) else { return }
                    choose(id)
                    open = false
                }
            }
        }
    }
}

private struct PlanModelList: View {
    let models: [String]
    let selected: String
    let canClear: Bool
    let choose: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale
    @State private var query = ""

    private var searchPrompt: Text {
        let title = String(localized: "Find models", table: "StartupBotMobile", locale: locale)
        let count = PlanModelGroup.manualCount(models).formatted(.number.locale(locale))
        return Text(verbatim: "\(title) · \(count)")
    }

    private func row(_ model: String) -> some View {
        Button { choose(model) } label: {
            HStack(spacing: CompanionSpacing.small) {
                if model == PlanModelGroup.auto { SmartAutoMark() }
                VStack(alignment: .leading, spacing: CompanionSpacing.tight) {
                    Text(verbatim: PlanModelGroup.label(model)).font(CompanionType.content)
                    if model == PlanModelGroup.auto {
                        Text(verbatim: PlanModelGroup.attribution).font(CompanionType.detail)
                    }
                    if model != PlanModelGroup.label(model) {
                        Text(verbatim: model).font(CompanionType.detail).foregroundStyle(.secondary)
                    }
                }
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                if selected == model {
                    Image(systemName: "checkmark").foregroundStyle(.tint).accessibilityHidden(true)
                }
            }
            .frame(minHeight: CompanionSpacing.tapTarget)
            .contentShape(Rectangle())
        }
        .accessibilityLabel(Text(verbatim: PlanModelGroup.spokenLabel(model)))
        .accessibilityAddTraits(selected == model ? .isSelected : [])
        .accessibilityIdentifier("managed-account-model-" + model)
    }

    var body: some View {
        let groups = PlanModelGroup.matching(models, query: query)
        NavigationStack {
            List {
                if groups.contains(where: { $0.models.contains(PlanModelGroup.auto) }) {
                    row(PlanModelGroup.auto)
                }
                ForEach(groups) { group in
                    let ids = group.models.filter { $0 != PlanModelGroup.auto }
                    if !ids.isEmpty {
                        Section {
                            ForEach(ids, id: \.self) { model in row(model) }
                        } header: { Text(verbatim: group.id).textCase(nil).accessibilityAddTraits(.isHeader) }
                    }
                }
            }
            .buttonStyle(.plain)
            .overlay { if groups.isEmpty { ContentUnavailableView.search(text: query) } }
            .navigationTitle("Model")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: searchPrompt)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                if canClear && !selected.isEmpty && query.isEmpty {
                    ToolbarItem(placement: .bottomBar) {
                        Button { choose("") } label: {
                            Text("Ken chooses the team and models", tableName: "StartupBotMobile")
                        }
                    }
                }
            }
        }
        .privacySensitive()
    }
}

private struct SmartAutoMark: View {
    var body: some View {
        Canvas { context, _ in
            var branch = Path()
            branch.move(to: CGPoint(x: 3, y: 16))
            branch.addLine(to: CGPoint(x: 3, y: 5))
            branch.move(to: CGPoint(x: 3, y: 12))
            branch.addCurve(to: CGPoint(x: 14, y: 17), control1: CGPoint(x: 7, y: 12), control2: CGPoint(x: 7, y: 17))
            branch.move(to: CGPoint(x: 3, y: 12))
            branch.addLine(to: CGPoint(x: 7, y: 8))
            context.stroke(branch, with: .color(.accentColor), style: StrokeStyle(lineWidth: 1.8, lineCap: .round))
            var star = Path()
            star.move(to: CGPoint(x: 14, y: 0))
            for (x, y) in [(16, 4), (20, 6), (16, 8), (14, 12), (12, 8), (8, 6), (12, 4)] {
                star.addLine(to: CGPoint(x: CGFloat(x), y: CGFloat(y)))
            }
            star.closeSubpath()
            context.fill(star, with: .color(.accentColor))
        }
        .frame(width: 20, height: 20)
        .accessibilityHidden(true)
    }
}
