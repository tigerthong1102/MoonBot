import CompanionCore
import SwiftUI

struct AIPlanPicker: View {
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
                                .font(.subheadline).foregroundStyle(.secondary)
                            Group {
                                switch plan {
                                case .loading: ProgressView()
                                case .unavailable: Text("Data unavailable", tableName: "StartupBotMobile")
                                case .available(nil), .resume: Text("No active plan", tableName: "StartupBotMobile")
                                case .available(let name?), .managed(let name, _, _): Text(verbatim: name)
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
                        action(.billing, label: "View invoices", icon: "creditcard")
                    }
                }
                Section {
                    ForEach(StartupBotPlanTier.allCases, id: \.self) { tier in
                        offer(tier)
                            .listRowInsets(EdgeInsets(top: 2, leading: 16, bottom: 2, trailing: 16))
                    }
                } header: {
                    Text("Monthly plans (USD)", tableName: "StartupBotMobile")
                }
            }
            .contentMargins(.top, 12, for: .scrollContent)
            .listSectionSpacing(.compact)
            .disabled(pending != nil)
            .navigationTitle(Text("Plan & billing", tableName: "StartupBotMobile"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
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
                    Image(systemName: "checkmark.circle.fill").foregroundStyle(.tint)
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
                }
                .buttonStyle(.bordered)
                .buttonBorderShape(.capsule)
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
