import CompanionCore
import SwiftUI

struct KenCouncilControls: View {
    @EnvironmentObject private var session: Session
    let room: Room
    @Binding var selection: RoomCouncilMode
    @State private var setup: Room?
    @State private var enabling = false
    @State private var showTwin = false
    @State private var showSettings = false
    @State private var requestedEditor: Editor?
    @ScaledMetric(relativeTo: .footnote) private var menuWidth: CGFloat = 140
    private enum Editor { case council, twin }
    @Environment(\.dynamicTypeSize) private var typeSize

    private var ordinary: Bool { selection == .independent || selection == .critique }
    private var board: Bool { room.kenBoardAvailable == true && room.kenBoardState != nil }

    private func advisorSwitch(_ title: String, isOn: Binding<Bool>) -> some View {
        HStack(spacing: 0) {
            Button { isOn.wrappedValue.toggle() } label: {
                Text(verbatim: title)
                    .padding(.trailing, 8)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            Toggle(isOn: isOn) { Text(verbatim: title) }
                .labelsHidden()
                .frame(minHeight: 44)
        }
        .fixedSize(horizontal: true, vertical: false)
        .accessibilityRepresentation {
            Toggle(isOn: isOn) { Text(verbatim: title) }
        }
    }

    private func settingsRow(_ title: String, _ editor: Editor) -> some View {
        Button {
            requestedEditor = editor
            showSettings = false
        } label: {
            Text(verbatim: title)
                .font(.footnote.weight(.medium))
                .foregroundStyle(.primary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 16)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    var body: some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
            : AnyLayout(HStackLayout(spacing: 12))
        VStack(alignment: .leading, spacing: 2) {
            layout {
                advisorSwitch("AI Council", isOn: Binding(
                    get: { selection.hasBoard || (setup != nil && enabling) || ordinary },
                    set: { on in
                        if !on { selection = selection.hasTwin ? .twin : .off }
                        else if !board { selection = .independent }
                        else if room.kenBoardState == "ready" { selection = selection.hasTwin ? .combined : .board }
                        else { enabling = true; setup = room }
                    }
                ))
                .accessibilityIdentifier("ken-board")
                .accessibilityHint(board ? Text("Ken’s board · 5–7 AI calls, extra tokens") : Text("AI council"))
                if board {
                    advisorSwitch("AI Twin", isOn: Binding(
                        get: { selection.hasTwin },
                        set: { selection = selection.hasBoard ? ($0 ? .combined : .board) : ($0 ? .twin : .off) }
                    ))
                    .accessibilityIdentifier("ken-twin")
                    .accessibilityHint("AI Twin uses only approved answers for this group. Set them up in AI Twin → Answer in groups.")
                    Button { showSettings = true } label: {
                        Image(systemName: "slider.horizontal.3")
                            .font(.system(size: typeSize.isAccessibilitySize ? 19 : 16, weight: .medium))
                            .foregroundStyle(Color.primary.opacity(0.76))
                            .frame(width: 32, height: 32)
                            .background(Color.secondary.opacity(0.12), in: Circle())
                            .frame(width: 48, height: 48)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Settings")
                    .accessibilityIdentifier("ken-quick-settings")
                    .popover(isPresented: $showSettings) {
                        VStack(spacing: 0) {
                            settingsRow("AI Council", .council)
                            if !session.isMobileAccount {
                                Divider().padding(.horizontal, 12)
                                settingsRow("AI Twin", .twin)
                            }
                        }
                        .frame(width: min(menuWidth, 240))
                        .padding(.vertical, 4)
                        .presentationCompactAdaptation(.popover)
                        .onDisappear {
                            defer { requestedEditor = nil }
                            switch requestedEditor {
                            case .council: enabling = false; setup = room
                            case .twin: if !session.isMobileAccount { showTwin = true }
                            case nil: break
                            }
                        }
                    }
                } else if ordinary {
                    Toggle("Include critique round", isOn: Binding(
                        get: { selection == .critique },
                        set: { selection = $0 ? .critique : .independent }
                    )).toggleStyle(.button)
                }
            }
            .font(typeSize.isAccessibilitySize ? .caption : .caption2)
            .foregroundStyle(.secondary)
            .controlSize(.small)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        }
        .sheet(item: $setup) { snapshot in
            KenAdvisorSetup(room: snapshot, bots: session.state.bots) {
                if enabling && room.threadId == $0 { selection = selection.hasTwin ? .combined : .board }
            }
        }
        .sheet(isPresented: $showTwin) {
            NavigationStack {
                AiTwinView().id(session.connection?.id)
                    .toolbar { ToolbarItem(placement: .confirmationAction) { SheetDoneButton { showTwin = false } } }
            }
        }
    }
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
                    Text("Choose one CEO and 2–3 advisors with different models. Saving adds the selected bots to this group.").font(CompanionType.content)
                    Text("Ken’s board · 5–7 AI calls, extra tokens").font(.footnote).foregroundStyle(.secondary)
                }
                ForEach(options) { bot in
                    HStack {
                        Toggle(isOn: Binding(
                            get: { picked.contains(bot.id) },
                            set: { if $0 { picked.insert(bot.id) } else { picked.remove(bot.id) }; failed = false }
                        )) {
                            Text(verbatim: bot.name).font(CompanionType.content)
                            Text(verbatim: [bot.councilRole ?? "", bot.modelSelection.model].filter { !$0.isEmpty }.joined(separator: " · ")).font(.caption)
                        }
                        .disabled(saving || (!picked.contains(bot.id) && (picked.count >= 4 || !independent(bot) || roles.contains(seat(bot) ?? ""))))
                        Button { editing = bot } label: {
                            Image(systemName: "slider.horizontal.3")
                                .frame(width: CompanionSpacing.tapTarget, height: CompanionSpacing.tapTarget)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.borderless)
                        .accessibilityLabel("Open \(bot.name) settings")
                        .disabled(saving)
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
        .sheet(item: $editing) { bot in AgentProfileView(bot: bot, editsBotDefault: true) }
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
