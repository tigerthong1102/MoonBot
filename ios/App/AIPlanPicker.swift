import CompanionCore
import SwiftUI

// Match the billing page's accent, muted text and capsule in both appearances.
// The system accent on its own translucent tint can lose contrast at caption sizes.
struct AIPlanPalette {
    let scheme: ColorScheme

    var action: Color { Color(hex: scheme == .dark ? "#9bb9ff" : "#354bae") }
    var caption: Color { Color(hex: scheme == .dark ? "#b8c0d9" : "#465370") }
    var capsule: Color { Color(hex: scheme == .dark ? "#1a203a" : "#edf1fc") }
}

struct AIPlanPicker: View {
    @Environment(\.colorScheme) private var scheme
    private var palette: AIPlanPalette { AIPlanPalette(scheme: scheme) }
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    let plan: AIPlanStatus
    let canPurchase: Bool
    let pending: MobileBillingTarget?
    @Binding var failed: Bool
    let refresh: () -> Void
    let open: (MobileBillingTarget) -> Void

    var body: some View {
        NavigationStack {
            List {
                Section {
                    HStack {
                        VStack(alignment: .leading, spacing: 5) {
                            Text("Current plan", tableName: "StartupBotMobile")
                                .font(.subheadline).foregroundStyle(palette.caption)
                            Group {
                                switch plan {
                                case .loading: ProgressView()
                                case .unavailable, .invoicesOnly(nil): Text("Data unavailable", tableName: "StartupBotMobile")
                                case .available(nil), .resume: Text("No active plan", tableName: "StartupBotMobile")
                                case .available(let name?), .invoicesOnly(let name?), .managed(let name, _, _, _): Text(verbatim: name)
                                }
                            }
                            .font(.headline)
                            .accessibilityIdentifier("account-ai-current")
                        }
                        Spacer()
                        Button(action: refresh) {
                            Label("Refresh", systemImage: "arrow.clockwise")
                                .labelStyle(.iconOnly).frame(minWidth: 44, minHeight: 44)
                        }
                        .buttonStyle(.borderless)
                        .disabled(plan == .loading)
                    }
                    if canPurchase {
                        if plan.permits(.credits) {
                            action(.credits, label: "Buy Startup AI Credit", icon: "plus.circle")
                        }
                        if plan.permits(.billing) {
                            action(.billing, label: "View invoices", icon: "creditcard")
                        }
                    }
                }
                Section {
                    ForEach(StartupBotPlanTier.allCases, id: \.self) { tier in
                        offer(tier)
                            .listRowInsets(EdgeInsets(top: 2, leading: 16, bottom: 2, trailing: 16))
                    }
                } header: {
                    Text("Monthly plans (USD)", tableName: "StartupBotMobile")
                        .foregroundStyle(palette.caption)
                }
            }
            .tint(palette.action)
            .contentMargins(.top, 12, for: .scrollContent)
            .listSectionSpacing(.compact)
            .disabled(pending != nil)
            // The system toolbar can shrink a confirmation button to 36 pt.
            // Keep the full tap target, even at large accessibility sizes.
            .toolbar(.hidden, for: .navigationBar)
            .safeAreaInset(edge: .top, spacing: 0) {
                HStack(spacing: 12) {
                    Text("Plan & billing", tableName: "StartupBotMobile")
                        .font(.headline)
                        .accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 0)
                    Button { dismiss() } label: {
                        Label("Done", systemImage: "checkmark")
                            .labelStyle(.iconOnly)
                            .font(.headline)
                            .frame(width: 44, height: 44)
                            .foregroundStyle(palette.action)
                            .background(palette.capsule, in: Circle())
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("account-ai-done")
                }
                .padding(.horizontal, 20)
                .padding(.vertical, 6)
                .background(.bar)
            }
            .alert(Text("Try again."), isPresented: $failed) { Button("OK") {} }
        }
    }

    private func offer(_ tier: StartupBotPlanTier) -> some View {
        let target = MobileBillingTarget.plan(tier)
        let current = plan.tier == tier
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
            : AnyLayout(HStackLayout(spacing: 12))
        return layout {
            HStack {
                Text(verbatim: tier.rawValue.capitalized).font(.body.weight(.medium))
                if current {
                    Image(systemName: "checkmark.circle.fill").foregroundStyle(palette.action)
                        .accessibilityLabel(Text("Current plan", tableName: "StartupBotMobile"))
                }
                Spacer()
                Text(verbatim: "$\(tier.monthlyUSD)").monospacedDigit().fixedSize()
            }
            if canPurchase && plan.permits(target) {
                Button { open(target) } label: {
                    HStack(spacing: 5) {
                        if pending == target {
                            ProgressView().controlSize(.small)
                        } else {
                            if plan.resumeTier == tier {
                                Text("Continue")
                            } else if current {
                                Text("Manage", tableName: "StartupBotMobile")
                            } else if plan.name == nil || plan.isLower(target) {
                                Text("Choose", tableName: "StartupBotMobile")
                            } else {
                                Text("Upgrade", tableName: "StartupBotMobile")
                            }
                            Image(systemName: "arrow.up.right").font(.caption2).accessibilityHidden(true)
                        }
                    }
                    .font(.subheadline.weight(.semibold))
                    .fixedSize(horizontal: false, vertical: true)
                    .foregroundStyle(palette.action)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 7)
                    .background(palette.capsule, in: Capsule())
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityValue(Text(verbatim: "\(tier.displayName), $\(tier.monthlyUSD)"))
                .accessibilityIdentifier("account-ai-" + target.identifier)
            }
        }
        .frame(minHeight: 44)
    }

    private func action(_ target: MobileBillingTarget, label: LocalizedStringKey, icon: String) -> some View {
        Button { open(target) } label: {
            HStack {
                Label { Text(label, tableName: "StartupBotMobile") } icon: { Image(systemName: icon) }
                Spacer()
                if pending == target { ProgressView() }
                else { Image(systemName: "arrow.up.right").accessibilityHidden(true) }
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .listRowInsets(EdgeInsets(top: 2, leading: 16, bottom: 2, trailing: 16))
        .accessibilityIdentifier("account-ai-" + target.identifier)
    }
}
