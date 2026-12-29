import SwiftUI
import UIKit
import CompanionCore

extension Message {
    var needsComputerHelp: Bool {
        guard role == .bot, kind == .text else { return false }
        if let computerNeeded { return computerNeeded }
        guard let parentId, id == parentId + "-answer" else { return false }
        let notice = String(localized: "This task needs a computer.", table: "StartupBotMobile")
        return text == notice || text == "This task needs a computer."
    }
}

struct ComputerHelp: View {
    private static let blue = UIColor(red: 0.04, green: 0.36, blue: 0.78, alpha: 1)
    static let buttonBlue = Color(uiColor: blue)
    static let actionTint = Color(uiColor: UIColor { [blue] traits in
        traits.userInterfaceStyle == .dark ? UIColor(red: 0.48, green: 0.75, blue: 1, alpha: 1) : blue
    })
    static let download = URL(string: "https://startupbot.ai/en/download/")!
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("You can use a connected computer, including a cloud PC, or download StartupBot Desktop.", tableName: "StartupBotMobile")
                .foregroundStyle(Color.primary.opacity(0.72))
                .fixedSize(horizontal: false, vertical: true)
            VStack(alignment: .leading, spacing: 0) { actions }
                .labelStyle(.titleAndIcon)
        }
        .font(CompanionType.content)
        .tint(Self.actionTint)
        .buttonStyle(.borderless)
        .task(id: copied) {
            guard copied else { return }
            do {
                try await Task.sleep(for: .seconds(2))
                copied = false
            } catch {}
        }
    }

    @ViewBuilder private var actions: some View {
        Link(destination: Self.download) {
            Label { Text(verbatim: String(Self.download.absoluteString.dropFirst("https://".count))).fixedSize(horizontal: false, vertical: true) } icon: {
                Image(systemName: "arrow.up.right")
            }
            .frame(minHeight: 44)
        }
        .accessibilityIdentifier("desktop-download")
        Button {
            UIPasteboard.general.string = Self.download.absoluteString
            copied = true
        } label: {
            Group {
                if copied { Text("Copied") }
                else { Text("Copy link", tableName: "StartupBotMobile") }
            }
            .frame(minHeight: 44)
        }
        .accessibilityIdentifier("desktop-copy-link")
    }
}
