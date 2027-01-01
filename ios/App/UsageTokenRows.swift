import SwiftUI

@ViewBuilder func tokenRows(_ input: Int64, _ output: Int64, partial: Bool = false) -> some View {
    if input >= 0, output >= 0, input <= Int64.max - output {
        let prefix = partial ? "≥ " : ""
        DisclosureGroup {
            LabeledContent { Text(verbatim: prefix + input.formatted()) } label: { Text("Input", tableName: "StartupBotMobile") }
            LabeledContent { Text(verbatim: prefix + output.formatted()) } label: { Text("Output", tableName: "StartupBotMobile") }
        } label: {
            LabeledContent { Text(verbatim: prefix + (input + output).formatted()) } label: {
                Text("Total tokens", tableName: "StartupBotMobile")
            }
        }
        .accessibilityIdentifier("usage-token-details")
    }
}
