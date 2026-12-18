import CompanionCore
import SwiftUI

struct KenCouncilControls: View {
    @EnvironmentObject private var session: Session
    let room: Room
    @Binding var selection: RoomCouncilMode
    @State private var setup: Room?
    @State private var enabling = false
    @State private var showTwin = false
    @State private var statusThread: String?
    @Environment(\.dynamicTypeSize) private var typeSize

    private var ordinary: Bool { selection == .independent || selection == .critique }
    private var board: Bool { room.kenBoardAvailable == true && room.kenBoardState != nil }

    var body: some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
            : AnyLayout(HStackLayout(spacing: 16))
        VStack(alignment: .leading, spacing: 2) {
            layout {
                Toggle(isOn: Binding(
                    get: { selection.hasBoard || (setup != nil && enabling) || ordinary },
                    set: { on in
                        if !on { selection = selection.hasTwin ? .twin : .off }
                        else if !board { selection = .independent }
                        else if room.kenBoardState == "ready" { selection = selection.hasTwin ? .combined : .board }
                        else { enabling = true; setup = room }
                    }
                )) { Text(verbatim: "AI Council") }
                .accessibilityIdentifier("ken-board")
                .accessibilityHint(board ? Text("Ken’s board · 5–7 AI calls, extra tokens") : Text("AI council"))
                .fixedSize(horizontal: true, vertical: false)
                if board {
                    Toggle(isOn: Binding(
                        get: { selection.hasTwin },
                        set: { selection = selection.hasBoard ? ($0 ? .combined : .board) : ($0 ? .twin : .off) }
                    )) { Text(verbatim: "AI Twin") }
                    .accessibilityIdentifier("ken-twin")
                    .accessibilityHint("AI Twin uses only approved answers for this group. Set them up in AI Twin → Answer in groups.")
                    .fixedSize(horizontal: true, vertical: false)
                    Menu {
                        Button { enabling = false; setup = room } label: { Text(verbatim: "AI Council") }
                        if !session.isMobileAccount {
                            Button { showTwin = true } label: { Text(verbatim: "AI Twin") }
                        }
                        if room.tasks?.contains(where: { $0.threadId == room.threadId && $0.archivedAt == nil }) == true {
                            Button("Shared status") { statusThread = room.threadId }
                                .accessibilityIdentifier("ken-shared-status")
                        }
                    } label: {
                        Image(systemName: "slider.horizontal.3").frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .accessibilityLabel("Settings")
                    .accessibilityIdentifier("ken-quick-settings")
                } else if ordinary {
                    Toggle("Include critique round", isOn: Binding(
                        get: { selection == .critique },
                        set: { selection = $0 ? .critique : .independent }
                    )).toggleStyle(.button)
                }
            }
            .font(.caption)
            .foregroundStyle(.secondary)
            .controlSize(.small)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            if selection == .combined {
                Text("Ask @AITwin here first. Both switches share its latest or quoted answer with the AI Council models.")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
        .sheet(isPresented: Binding(get: { statusThread != nil }, set: { if !$0 { statusThread = nil } })) {
            if let task = room.tasks?.first(where: { $0.threadId == statusThread && $0.archivedAt == nil }) {
                KenStatusSheet(room: room, task: task)
            }
        }
        .onChange(of: room.threadId) { _, _ in statusThread = nil }
        .sheet(item: $setup) { snapshot in
            KenAdvisorSetup(room: snapshot, bots: session.state.bots) {
                if enabling && room.threadId == $0 { selection = selection.hasTwin ? .combined : .board }
            }
        }
        .sheet(isPresented: $showTwin) {
            NavigationStack {
                AiTwinView().id(session.connection?.id)
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { showTwin = false } } }
            }
        }
    }
}

private struct KenStatusSheet: View {
    let room: Room
    let task: BotTask
    @EnvironmentObject private var session: Session
    private var report: Message? {
        let after = task.kenBrief?.at ?? 0
        return session.state.visibleTranscript(forThread: task.threadId).last {
            $0.kenDecision != nil && $0.role == .bot && $0.kind == .text && $0.at > after && $0.text != nil
        }
    }
    @Environment(\.dismiss) private var dismiss

    private func statusRow(_ label: LocalizedStringKey, _ icon: String, _ content: String?) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Label(label, systemImage: icon).font(.subheadline.weight(.semibold))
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
        NavigationStack {
            List {
                Section {
                    Text(verbatim: room.name).font(.subheadline).foregroundStyle(.secondary)
                    Text(verbatim: task.title).font(.headline)
                    if let scope = room.description, !scope.isEmpty { Text(verbatim: scope).font(.subheadline) }
                    Label(phase, systemImage: task.kenBrief?.blocker.isEmpty == false || task.kenPulse == "issue"
                        ? "exclamationmark.circle" : "waveform.path.ecg").font(.subheadline.bold())
                }
                if let report, let body = report.text {
                    Section {
                        let lines = body.split(whereSeparator: \.isNewline).dropFirst(report.kenDecision == "solo" ? 0 : 1).prefix(3)
                        ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                            MarkdownText(source: String(line)) { _ in .discarded }
                        }
                        NavigationLink {
                            ScrollView {
                                MarkdownText(source: body) { _ in .discarded }
                                    .frame(maxWidth: .infinity, alignment: .leading).padding()
                            }
                            .navigationTitle("Source")
                            .textSelection(.enabled)
                        } label: {
                            Label("Source", systemImage: "text.bubble")
                        }
                        .accessibilityIdentifier("ken-status-source")
                    } header: {
                        Text(verbatim: "Ken · " + Date(timeIntervalSince1970: report.at / 1000).formatted())
                    }
                }
                Section("Shared notes") {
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
            .navigationTitle("Shared status")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Close") { dismiss() } } }
        }
    }
    private func value(_ text: String?) -> String { text.flatMap { $0.isEmpty ? nil : $0 } ?? "—" }
}

private struct KenAdvisorSetup: View {
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    let room: Room
    let bots: [Bot]
    let enable: (String) -> Void
    @State private var picked: Set<String> = []
    @State private var saving = false
    @State private var editing: Bot?
    @State private var initialized = false
    @State private var failed = false

    private var options: [Bot] { bots.filter { $0.hidden != true && $0.councilRole != nil } }
    private func selected(_ bot: Bot) -> Bool { picked.contains(bot.id) }
    private var chair: Bot? {
        let leaders = options.filter { $0.councilRole == "Ken" && selected($0) }
        if leaders.count == 1 { return leaders.first }
        guard room.defaultResponder.kind == "member" else { return nil }
        return leaders.first { $0.id == room.defaultResponder.botId }
    }
    private func model(_ bot: Bot) -> String? {
        bot.modelSelection.model.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().split(separator: "/").last.map(String.init)
    }
    private func independent(_ bot: Bot) -> Bool {
        guard bot.councilRole != "Ken", let chair, let key = model(chair) else { return true }
        return model(bot) != key
    }
    private func seat(_ bot: Bot) -> String? {
        bot.councilRole == "Ken" ? "Ken" : model(bot) ?? bot.councilRole
    }
    private var roles: Set<String> {
        Set(options.filter { selected($0) && independent($0) }.compactMap(seat))
    }
    private var enough: Bool { chair != nil && (3...4).contains(roles.count) && roles.count == picked.count }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Text("Choose one CEO and 2–3 advisors with different models. Saving adds the selected bots to this group.")
                    Text("Ken’s board · 5–7 AI calls, extra tokens").font(.footnote).foregroundStyle(.secondary)
                }
                ForEach(options) { bot in
                    HStack {
                        Toggle(isOn: Binding(
                            get: { picked.contains(bot.id) },
                            set: { if $0 { picked.insert(bot.id) } else { picked.remove(bot.id) }; failed = false }
                        )) {
                            Text(verbatim: bot.name)
                            Text(verbatim: [bot.councilRole ?? "", bot.modelSelection.model].filter { !$0.isEmpty }.joined(separator: " · ")).font(.caption)
                        }
                        .disabled(saving || (!picked.contains(bot.id) && (picked.count >= 4 || !independent(bot) || roles.contains(seat(bot) ?? ""))))
                        Button { editing = bot } label: { Image(systemName: "slider.horizontal.3").frame(width: 40, height: 44) }
                            .buttonStyle(.borderless).accessibilityLabel("Bot settings").disabled(saving)
                    }
                }
                if !enough || failed {
                    Text("Add Ken and at least two advisors with distinct active models from Claude, GPT or Grok. No AI calls were made.")
                }
            }
            .navigationTitle("AI council")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        guard !saving else { return }
                        saving = true
                        let ids = options.map(\.id).filter { picked.contains($0) }
                        Task { @MainActor in
                            defer { saving = false }
                            guard let result = await session.addAdvisors(to: room, ids: ids),
                                  result.kenBoardState == "ready" else { failed = true; return }
                            enable(room.threadId)
                            dismiss()
                        }
                    }.disabled(!enough || saving)
                }
            }
        }
        .interactiveDismissDisabled(saving)
        .sheet(item: $editing) { bot in AgentProfileView(bot: bot) }
        .onAppear {
            guard !initialized else { return }
            initialized = true
            if let saved = room.kenBoardIds {
                picked = Set(saved.filter { room.memberIds.contains($0) }).intersection(options.map(\.id))
                return
            }
            let leaders = options.filter { $0.councilRole == "Ken" }
            let current = leaders.filter { room.memberIds.contains($0.id) }
            let chosen = current.count == 1 ? current.first : current.first { room.defaultResponder.kind == "member" && $0.id == room.defaultResponder.botId }
            if let chosen { picked.insert(chosen.id) }
            else if leaders.count == 1, let only = leaders.first { picked.insert(only.id) }
            var used = Set<String>()
            for bot in options.filter({ room.memberIds.contains($0.id) }) + options {
                guard let role = bot.councilRole, role != "Ken", !used.contains(role), independent(bot),
                      room.memberIds.contains(bot.id) || used.count < 2 else { continue }
                used.insert(role)
                picked.insert(bot.id)
            }
        }
    }
}
