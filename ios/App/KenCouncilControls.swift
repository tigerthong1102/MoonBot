import CompanionCore
import SwiftUI

private func boardUsage(_ count: Int?) -> Text {
    let calls = count.map { String(max(0, 2 * $0 - 1)) } ?? "5–7"
    return Text("Ken’s board · \(calls) AI calls, extra tokens")
}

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
                    .foregroundStyle(CompanionType.detailColor)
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
                .accessibilityHint(board ? boardUsage(room.kenBoardIds?.count) : Text("AI council"))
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
            if selection.hasBoard, let count = room.kenBoardIds?.count, count > 4 {
                boardUsage(count).font(.footnote).foregroundStyle(CompanionType.detailColor)
            }
        }
        .sheet(item: $setup) { snapshot in
            KenAdvisorSetup(room: snapshot) {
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
    private var bots: [Bot] { session.state.bots }
    let enable: (String) -> Void
    @State private var picked: Set<String> = []
    @State private var saving = false
    @State private var editing: Bot?
    @State private var initialized = false
    @State private var failed = false

    @State private var tasks: [String: String] = [:]
    @State private var creating = false
    @State private var newTask = ""
    @State private var creationEpoch: UInt64?
    @State private var newIDs: Set<String> = []
    @State private var revision: UUID?
    private var current: Bool {
        guard revision == session.clientRevision,
              let live = session.state.rooms.first(where: { $0.id == room.id })?.projected(forThread: room.threadId)
        else { return false }
        return live.memberIds == room.memberIds && live.kenBoardIds == room.kenBoardIds && live.kenBoardTasks == room.kenBoardTasks
    }
    private var options: [Bot] {
        bots.filter { $0.hidden != true && ($0.councilRole != nil || newIDs.contains($0.id) || picked.contains($0.id) || room.kenBoardIds?.contains($0.id) == true) }
    }
    private var canCreate: Bool { current && room.kenBoardTasks != nil && session.canAdminister && session.hasActivePairedReadSession }
    private func addBot() {
        guard canCreate, !saving, creationEpoch == session.pairedReadStreamEpoch else { return }
        saving = true
        failed = false
        Task { @MainActor in
            defer { saving = false }
            guard canCreate, creationEpoch == session.pairedReadStreamEpoch, let bot = await session.createBot(councilAdvisor: true), canCreate, creationEpoch == session.pairedReadStreamEpoch else { failed = true; return }
            tasks[bot.id] = newTask
            newTask = ""
            newIDs.insert(bot.id)
            picked.insert(bot.id)
            editing = bot
        }
    }
    private func task(_ id: String) -> Binding<String> {
        Binding(get: { tasks[id] ?? "" }, set: { value in
            tasks[id] = value
            failed = false
        })
    }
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
        Set(options.filter { $0.councilRole != nil && selected($0) && independent($0) }.compactMap(seat))
    }
    private var enough: Bool {
        current && chair != nil && roles.count >= 3 && roles.count == picked.count &&
            tasks.allSatisfy { !picked.contains($0.key) || $0.value.utf16.count <= 500 }
    }
    private func invalid(_ bot: Bot) -> Bool {
        guard selected(bot) else { return false }
        return bot.councilRole == nil || !independent(bot) ||
            options.contains { $0.id != bot.id && selected($0) && seat($0) == seat(bot) }
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Text("Choose one CEO and at least two advisors with different models. Saving adds the selected bots to this group.").font(CompanionType.content)
                    if enough { boardUsage(picked.count).font(.footnote).foregroundStyle(CompanionType.detailColor) }
                }
                let memberNames = AgentDirectory.displayNames(bots)
                ForEach(picked.subtracting(options.map(\.id)).sorted(), id: \.self) { id in
                    Button("Remove") { picked.remove(id) }.disabled(saving)
                }
                ForEach(options) { bot in
                    let memberName = memberNames[bot.id] ?? bot.name
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Toggle(isOn: Binding(
                                get: { picked.contains(bot.id) },
                                set: { if $0 { picked.insert(bot.id) } else { picked.remove(bot.id) }; failed = false }
                            )) {
                                Text(verbatim: memberName).font(CompanionType.content)
                                let modelID = bot.modelSelection.model.trimmingCharacters(in: .whitespacesAndNewlines)
                                (modelID.isEmpty ? Text("Default") : Text(verbatim: modelID))
                                    .font(.caption)
                                    .foregroundStyle(CompanionType.detailColor)
                            }
                            .disabled(saving || (!picked.contains(bot.id) && (bot.councilRole == nil || !independent(bot) || roles.contains(seat(bot) ?? ""))))
                            if session.canAdminister || session.isMobileAccount {
                                Button { editing = bot } label: {
                                    Image(systemName: "slider.horizontal.3")
                                        .frame(width: CompanionSpacing.tapTarget, height: CompanionSpacing.tapTarget)
                                        .contentShape(Rectangle())
                                }
                                .buttonStyle(.borderless)
                                .accessibilityLabel("Open \(memberName) settings")
                                .disabled(saving || !current)
                            }
                        }
                        if invalid(bot) {
                            Label("Model", systemImage: "exclamationmark.triangle").font(.footnote)
                        }
                        if room.kenBoardTasks != nil, selected(bot), bot.councilRole != "Ken" {
                            TextField("What should the agent do?", text: task(bot.id))
                                .font(CompanionType.content)
                                .textFieldStyle(.roundedBorder)
                                .frame(minHeight: 44)
                                .accessibilityLabel("What should the agent do?")
                                .accessibilityValue(Text(verbatim: [memberName, tasks[bot.id]].compactMap { $0 }.joined(separator: " · ")))
                                .accessibilityIdentifier("council-task-" + bot.id)
                                .disabled(saving)
                            if let count = tasks[bot.id]?.utf16.count, count > 500 {
                                Text(verbatim: "\(count) / 500").font(.footnote).foregroundStyle(.red)
                            }
                        }
                    }
                }
                if failed || !current {
                    Label("Failed", systemImage: "exclamationmark.circle")
                }
            }
            .navigationTitle("AI council")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(saving) }
                if session.canAdminister && !session.isMobileAccount {
                    ToolbarItem(placement: .primaryAction) {
                        Button { creationEpoch = session.pairedReadStreamEpoch; creating = true } label: {
                            Image(systemName: "plus").frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                        }
                        .disabled(!canCreate || saving)
                        .accessibilityLabel("New bot")
                        .accessibilityIdentifier("council-add")
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        guard !saving, enough else { return }
                        let duties = tasks.mapValues { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                            .filter { picked.contains($0.key) && $0.key != chair?.id && !$0.value.isEmpty }
                        saving = true
                        let advisors = options.filter { picked.contains($0.id) }
                        let ids = advisors.map(\.id)
                        Task { @MainActor in
                            defer { saving = false }
                            guard current, let result = await session.addAdvisors(to: room, advisors: advisors, tasks: duties),
                                  result.kenBoardState == "ready", result.kenBoardIds == ids, (result.kenBoardTasks ?? [:]) == duties else { failed = true; return }
                            enable(room.threadId)
                            dismiss()
                        }
                    }.disabled(!enough || saving)
                }
            }
        }
        .interactiveDismissDisabled(saving)
        .alert("New bot", isPresented: $creating) {
            TextField("What should the agent do?", text: $newTask)
            Button("Cancel", role: .cancel) { newTask = "" }
            Button("Create") { addBot() }.disabled(newTask.utf16.count > 500)
        }
        .onChange(of: session.pairedReadStreamEpoch) { _, _ in creating = false }
        .onChange(of: session.clientRevision) { _, _ in dismiss() }
        .sheet(item: $editing) { bot in AgentProfileView(bot: bot, editsBotDefault: true) }
        .onAppear {
            guard !initialized else { return }
            initialized = true
            revision = session.clientRevision
            tasks = room.kenBoardTasks ?? [:]
            if let saved = room.kenBoardIds {
                picked = Set(saved).intersection(room.memberIds)
                return
            }
            let leaders = options.filter { $0.councilRole == "Ken" }
            let current = leaders.filter { room.memberIds.contains($0.id) }
            let chosen = current.count == 1 ? current.first : current.first { room.defaultResponder.kind == "member" && $0.id == room.defaultResponder.botId }
            if let chosen { picked.insert(chosen.id) }
            else if leaders.count == 1, let only = leaders.first { picked.insert(only.id) }
            var used = Set<String>()
            for bot in options.filter({ room.memberIds.contains($0.id) }) + options {
                guard let role = bot.councilRole, role != "Ken", role != "Advisor", !used.contains(role), independent(bot),
                      used.count < 2 else { continue }
                used.insert(role)
                picked.insert(bot.id)
            }
        }
    }
}
