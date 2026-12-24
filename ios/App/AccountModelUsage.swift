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
            if let pending = usage.openaiPending, !pending.isEmpty {
                Section {
                    ForEach(pending.indices, id: \.self) { index in
                        let row = pending[index]
                        Text(verbatim: row.model).font(.subheadline.weight(.semibold)).textSelection(.enabled)
                        LabeledContent {
                            Text(verbatim: usageAmount(row.reserved, locale: locale))
                        } label: { Text("Pending reservation", tableName: "StartupBotMobile") }
                        tokenCounts(row.tokens, row.input, row.output)
                    }
                } header: {
                    HStack {
                        Text(verbatim: "OpenAI")
                        Text("All time", tableName: "StartupBotMobile")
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
            tokenCounts(row.tokens, row.input, row.output)
        }
    }

    private func tokenCounts(_ tokens: UInt64?, _ input: UInt64?, _ output: UInt64?) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            LabeledContent {
                Text(verbatim: number(tokens))
            } label: { Text("Total tokens", tableName: "StartupBotMobile") }
            LabeledContent {
                Text(verbatim: number(input))
            } label: { Text("Input", tableName: "StartupBotMobile") }
            LabeledContent {
                Text(verbatim: number(output))
            } label: { Text("Output", tableName: "StartupBotMobile") }
        }.monospacedDigit()
    }
}
