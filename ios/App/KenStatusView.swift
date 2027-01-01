import CompanionCore
import SwiftUI

struct KenStatusView: View {
    let room: Room
    let task: BotTask
    @EnvironmentObject private var session: Session
    private var report: Message? {
        let after = task.kenBrief?.at ?? 0
        return session.state.visibleTranscript(forThread: task.threadId).last {
            $0.kenDecision != nil && $0.role == .bot && $0.kind == .text && $0.at > after && $0.text != nil
        }
    }

    private func statusRow(_ label: LocalizedStringKey, _ icon: String, _ content: String?) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Label(label, systemImage: icon).font(CompanionType.content.weight(.semibold))
            Text(verbatim: value(content)).fixedSize(horizontal: false, vertical: true)
        }
        .padding(.vertical, 4)
    }

    private var phase: LocalizedStringKey {
        if task.closedAt != nil { return "Closed" }
        if task.activity == "waiting-on-you" { return "Waiting on you" }
        if task.working == true { return "Working" }
        if task.kenBrief?.blocker.isEmpty == false { return "Blocked" }
        if task.kenPulse == "issue" { return "Problem" }
        if task.kenPulse == "reply" { return "Answered" }
        return "Open"
    }

    var body: some View {
        List {
            Section {
                Text(verbatim: room.name).font(CompanionType.content).foregroundStyle(.secondary)
                Text(verbatim: task.title).font(CompanionType.content.weight(.semibold))
                if let scope = room.description, !scope.isEmpty { Text(verbatim: scope).font(CompanionType.content) }
                Label(phase, systemImage: task.kenBrief?.blocker.isEmpty == false || task.kenPulse == "issue"
                    ? "exclamationmark.circle" : "waveform.path.ecg").font(CompanionType.content.bold())
            }
            if let report, let body = report.text {
                Section {
                    let lines = body.split(whereSeparator: \.isNewline).dropFirst(report.kenDecision == "solo" ? 0 : 1).prefix(3)
                    ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                        MarkdownText(source: String(line)) { _ in .discarded }
                    }
                    NavigationLink {
                        ScrollView {
                            MarkdownText(source: body, preserveLineBreaks: true) { _ in .discarded }
                                .frame(maxWidth: .infinity, alignment: .leading).padding()
                        }
                        .navigationTitle("Source")
                        .navigationBarTitleDisplayMode(.inline)
                        .textSelection(.enabled)
                    } label: {
                        Label("Source", systemImage: "text.bubble")
                    }
                    .accessibilityIdentifier("ken-status-source")
                } header: {
                    Text(verbatim: "Ken · " + Date(timeIntervalSince1970: report.at / 1000).formatted())
                }
            }
            Section("Notes") {
                if let stamp = task.kenBrief?.at {
                    LabeledContent("Updated", value: Date(timeIntervalSince1970: stamp / 1000).formatted())
                        .font(.footnote).foregroundStyle(.secondary)
                }
                statusRow("Progress", "list.bullet", task.kenBrief?.progress)
                statusRow("Blocker", "exclamationmark.circle", task.kenBrief?.blocker)
                statusRow("Next step", "arrow.forward", task.kenBrief?.next)
            }
        }
        .textSelection(.enabled)
        .navigationTitle("Status")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func value(_ text: String?) -> String { text.flatMap { $0.isEmpty ? nil : $0 } ?? "—" }
}
