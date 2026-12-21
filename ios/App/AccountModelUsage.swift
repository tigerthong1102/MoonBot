import CompanionCore
import SwiftUI

struct AccountModelUsage: View {
    let usage: CompanionClient.AccountUsage
    @Environment(\.locale) private var locale

    var body: some View {
        if let sections = usage.breakdown {
            ForEach(sections, id: \.source) { section in
                Section {
                    metrics(section.total)
                    if !section.models.isEmpty {
                        DisclosureGroup {
                            ForEach(section.models.indices, id: \.self) { index in
                                let row = section.models[index]
                                VStack(alignment: .leading, spacing: 8) {
                                    Text(verbatim: row.model ?? "—")
                                        .font(.subheadline.weight(.semibold))
                                        .textSelection(.enabled)
                                    metrics(row)
                                }
                            }
                        } label: { Text("By model", tableName: "StartupBotMobile") }
                    }
                } header: {
                    HStack {
                        switch section.source {
                        case .wallet:
                            Text(verbatim: "StartupBot")
                            Text("All time", tableName: "StartupBotMobile")
                        case .plan:
                            Text(verbatim: usage.commercial?.name ?? "StartupBot")
                            Text("Current period", tableName: "StartupBotMobile")
                        case .openai, .openrouter:
                            Text(verbatim: section.source == .openai ? "OpenAI" : "OpenRouter")
                            Text("Today (UTC)", tableName: "StartupBotMobile")
                        }
                    }.textCase(nil)
                }
            }
        } else {
            LabeledContent {
                Text("Data unavailable", tableName: "StartupBotMobile")
            } label: { Text("By model", tableName: "StartupBotMobile") }
        }
    }

    private func number(_ value: UInt64?) -> String {
        value?.formatted(.number.locale(locale)) ?? "—"
    }

    private func metrics(_ row: UsageSection.Metrics) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            LabeledContent {
                Text(verbatim: usageAmount(row.cost, locale: locale))
            } label: { Text("Settled usage", tableName: "StartupBotMobile") }
            LabeledContent {
                Text(verbatim: number(row.tokens))
            } label: { Text("Total tokens", tableName: "StartupBotMobile") }
            LabeledContent {
                Text(verbatim: number(row.input))
            } label: { Text("Input", tableName: "StartupBotMobile") }
            LabeledContent {
                Text(verbatim: number(row.output))
            } label: { Text("Output", tableName: "StartupBotMobile") }
        }.monospacedDigit()
    }
}
