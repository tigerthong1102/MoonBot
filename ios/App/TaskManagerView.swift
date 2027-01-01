// Modified for StartupBot; original copyright and license retained.
import SwiftUI
import CompanionCore

struct TaskManagerView: View {
    let chat: Chat
    var onSelectThread: (String) -> Void = { _ in }
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    @State private var search = ""
    @State private var taskToRename: BotTask?
    @State private var taskToDelete: BotTask?
    @State private var title = ""
    @State private var isMutating = false
    @State private var errorMessage: String?
    @FocusState private var renameFocused: Bool

    private var current: Chat {
        switch chat {
        case let .bot(bot):
            guard let live = session.state.bot(bot.id) else { return chat }
            return .bot(live.projected(forThread: bot.threadId) ?? live)
        case let .room(room):
            guard let live = session.state.rooms.first(where: { $0.id == room.id }) else { return chat }
            return .room(live.projected(forThread: room.threadId) ?? live)
        }
    }

    private var statusRoom: Room? {
        guard case let .room(room) = chat,
              let live = session.state.rooms.first(where: { $0.id == room.id && $0.dm != true }) else { return nil }
        return live.projected(forThread: room.threadId)
    }

    private var tasks: [BotTask] {
        switch current {
        case let .bot(bot): return bot.threadGroups().flatMap(\.tasks)
        case let .room(room): return room.tasks ?? []
        }
    }

    private func threadLabel(_ task: BotTask) -> String {
        guard case let .bot(bot) = current else { return task.localizedDisplayTitle }
        return bot.threadLabel(task, mobile: session.isMobileAccount)
    }

    private var matchingRoomTasks: [BotTask] {
        let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
        return tasks.filter { query.isEmpty || $0.localizedDisplayTitle.localizedCaseInsensitiveContains(query) }
    }

    var body: some View {
        NavigationStack {
            List {
                if let taskToRename {
                    Section("Rename thread") {
                        TextField("Thread title", text: $title)
                            .focused($renameFocused)
                            .submitLabel(.done)
                            .onSubmit { saveRename(taskToRename) }
                            .disabled(isMutating)
                        HStack {
                            Button("Cancel", role: .cancel) {
                                self.taskToRename = nil
                                renameFocused = false
                            }
                            Spacer()
                            Button("Save") { saveRename(taskToRename) }
                                .disabled(title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        }
                        .buttonStyle(.borderless)
                        .disabled(isMutating)
                    }
                }

                if let room = statusRoom, taskToRename == nil, search.isEmpty,
                   let task = room.tasks?.first(where: { $0.threadId == room.threadId && $0.archivedAt == nil }) {
                    Section {
                        NavigationLink(value: task.threadId) {
                            Label("Status", systemImage: "waveform.path.ecg")
                        }
                        .accessibilityIdentifier("ken-task-status")
                        .disabled(isMutating)
                    }
                }
                threadSections
            }
            .navigationDestination(for: String.self) { threadId in
                if let room = statusRoom, room.threadId == threadId,
                   let task = room.tasks?.first(where: { $0.threadId == threadId && $0.archivedAt == nil }) {
                    KenStatusView(room: room, task: task)
                } else {
                    ContentUnavailableView("This thread is no longer available. Choose another thread.", systemImage: "text.bubble")
                }
            }
            .safeAreaInset(edge: .top, spacing: 0) {
                if let errorMessage {
                    Label(errorMessage, systemImage: "exclamationmark.circle")
                        .foregroundStyle(.red)
                        .font(.subheadline)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding()
                        .background(.regularMaterial)
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("thread-action-error")
                }
            }
            .searchable(text: $search, prompt: current.isBot ? AppLanguage.message("Search threads and folders") : AppLanguage.message("Search threads"))
            .navigationTitle(AppLanguage.message("\(current.name)’s threads"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    SheetDoneButton { dismiss() }.disabled(isMutating)
                }
                ToolbarItem(placement: .primaryAction) {
                    Button("New thread", systemImage: "plus") {
                        perform { await create() }
                    }
                    .disabled(isMutating || (!current.isBot && current.busy))
                    .accessibilityIdentifier("new-thread")
                }
            }
            .overlay(alignment: .bottom) {
                if isMutating {
                    ProgressView("Updating threads…")
                        .padding(12)
                        .background(.regularMaterial, in: Capsule())
                        .padding()
                }
            }
        }
        .interactiveDismissDisabled(isMutating)
        .confirmationDialog("Delete thread?", isPresented: Binding(
            get: { taskToDelete != nil },
            set: { if !$0 { taskToDelete = nil } }
        ), titleVisibility: .visible) {
            if let task = taskToDelete {
                Button("Delete thread", role: .destructive) {
                    taskToDelete = nil
                    perform { await delete(task) }
                }
            }
            Button("Cancel", role: .cancel) { taskToDelete = nil }
        } message: {
            if let task = taskToDelete {
                Text("Delete “\(threadLabel(task))” and its conversation? This cannot be undone.")
            }
        }
    }

    @ViewBuilder private var threadSections: some View {
        switch current {
        case let .bot(bot):
            let groups = bot.localizedThreadGroups(matching: search, mobile: session.isMobileAccount)
            if groups.isEmpty {
                emptySearch
            } else {
                ForEach(groups) { group in
                    Section {
                        ForEach(group.tasks, id: \.threadId) { task in
                            threadButton(task)
                        }
                        if group.tasks.isEmpty {
                            Text("No threads in this folder")
                                .foregroundStyle(.secondary)
                        }
                    } header: {
                        if let project = group.project {
                            HStack(spacing: 5) {
                                if let emoji = project.emoji, !emoji.isEmpty {
                                    Text(verbatim: emoji)
                                } else {
                                    Image(systemName: "folder")
                                }
                                Text(verbatim: project.name)
                            }
                        } else {
                            Text(bot.projects?.isEmpty == false ? LocalizedStringKey("Unfiled") : LocalizedStringKey("Threads"))
                        }
                    }
                }
            }
        case .room:
            Section {
                if matchingRoomTasks.isEmpty {
                    emptySearch
                } else {
                    ForEach(matchingRoomTasks, id: \.threadId) { task in
                        threadButton(task)
                    }
                }
            } header: {
                Text("Threads")
            } footer: {
                if current.busy {
                    Text("You can switch or create a group thread when the current reply finishes.")
                }
            }
        }
    }

    private var emptySearch: some View {
        ContentUnavailableView.search(text: search)
    }

    @ViewBuilder private func threadButton(_ task: BotTask) -> some View {
        if task.shopReadOnly == true {
            threadLink(task)
        } else {
            editableThread(task)
        }
    }

    private func threadLink(_ task: BotTask) -> some View {
        Button {
            perform { await switchTo(task) }
        } label: {
            BotThreadRow(task: task, title: threadLabel(task), selected: task.threadId == current.threadId)
        }
        .disabled(isMutating || (!current.isBot && current.busy && task.threadId != current.threadId))
        .accessibilityIdentifier("thread-\(task.threadId)")
    }

    private func editableThread(_ task: BotTask) -> some View {
        threadLink(task)
        .contextMenu {
            if session.isMobileAccount, case let .bot(bot) = current {
                preferenceButtons(task, bot)
            }
            if case let .bot(bot) = current, session.canMoveThreadFolder,
               ThreadFolderMovePolicy.canOffer(bot: bot, task: task) {
                let scope = ThreadFolderMoveScope(connectionId: session.connection?.id,
                    revision: session.clientRevision, streamEpoch: session.pairedReadStreamEpoch)
                Menu {
                    Button {
                        moveToFolder(task, bot: bot, projectId: nil, scope: scope)
                    } label: { Text("thread_folder_none", tableName: "ThreadFolderMove") }
                    .disabled(task.projectId == nil)
                    ForEach(bot.projects ?? []) { project in
                        Button {
                            moveToFolder(task, bot: bot, projectId: project.id, scope: scope)
                        } label: {
                            Label { Text(verbatim: project.name) } icon: { Image(systemName: "folder") }
                        }
                        .disabled(task.projectId == project.id)
                    }
                } label: {
                    Label {
                        Text("thread_folder_move", tableName: "ThreadFolderMove")
                    } icon: { Image(systemName: "folder") }
                }
                .disabled(isMutating)
            }
            Button("Rename", systemImage: "pencil") { beginRename(task) }
                .disabled(isMutating)
            Button("Delete", systemImage: "trash", role: .destructive) { taskToDelete = task }
                .disabled(!canDelete(task))
        }
        .swipeActions(edge: .leading, allowsFullSwipe: false) {
            if session.isMobileAccount, case let .bot(bot) = current {
                preferenceButtons(task, bot)
            }
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            Button(role: .destructive) { taskToDelete = task } label: {
                Label("Delete", systemImage: "trash")
            }
            .disabled(!canDelete(task))
            Button { beginRename(task) } label: {
                Label("Rename", systemImage: "pencil")
            }
            .tint(.accentColor)
            .disabled(isMutating)
        }
    }

    @ViewBuilder private func preferenceButtons(_ task: BotTask, _ bot: Bot) -> some View {
        let pinned = task.pinned == true
        let archived = task.archivedAt != nil
        if !archived {
            Button { update(.pin(!pinned), task, bot) } label: {
                Label {
                    if pinned { Text("Unpin", tableName: "StartupBotMobile") }
                    else { Text("Pin", tableName: "StartupBotMobile") }
                } icon: { Image(systemName: pinned ? "pin.slash" : "pin") }
            }
            .disabled(isMutating)
        }
        Button { update(.archive(!archived), task, bot) } label: {
            Label {
                if archived { Text("Unarchive", tableName: "StartupBotMobile") }
                else { Text("Archive", tableName: "StartupBotMobile") }
            } icon: { Image(systemName: archived ? "tray.and.arrow.up" : "archivebox") }
        }
        .disabled(isMutating || (!archived && task.busy == true))
    }

    private func update(_ preference: ThreadPreference, _ task: BotTask, _ bot: Bot) {
        perform {
            if !(await session.setThreadPreference(preference, for: task, bot: bot)) {
                showError("The workspace changed. Refresh and try again.")
            }
        }
    }

    static func hasWritableSibling(_ task: BotTask, in tasks: [BotTask]) -> Bool {
        task.shopReadOnly != true && tasks.contains { $0.threadId != task.threadId && $0.shopReadOnly != true }
    }

    private func permitsDeletion(_ task: BotTask) -> Bool {
        if current.isBot { return task.busy != true && Self.hasWritableSibling(task, in: tasks) }
        return tasks.count > 1 && !current.busy
    }

    private func canDelete(_ task: BotTask) -> Bool {
        !isMutating && permitsDeletion(task)
    }

    private func moveToFolder(_ task: BotTask, bot: Bot, projectId: String?, scope: ThreadFolderMoveScope) {
        perform {
            if !(await session.moveThreadFolder(task, botId: bot.id, projectId: projectId, scope: scope)) {
                showError("The workspace changed. Refresh and try again.")
            }
        }
    }

    private func beginRename(_ task: BotTask) {
        title = task.title
        taskToRename = task
        errorMessage = nil
        renameFocused = true
    }

    private func saveRename(_ task: BotTask) {
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        perform { await rename(task, title: trimmed) }
    }

    private func perform(_ operation: @escaping @MainActor () async -> Void) {
        guard !isMutating else { return }
        isMutating = true
        errorMessage = nil
        session.actionError = nil
        Task { @MainActor in
            await operation()
            isMutating = false
        }
    }

    private func showError(_ fallback: LocalizedStringResource) {
        errorMessage = session.actionError ?? AppLanguage.message(fallback)
        session.actionError = nil
    }

    private func create() async {
        switch current {
        case let .bot(bot):
            guard let updated = await session.createTask(for: bot, title: nil) else {
                showError("Couldn't create the thread. Try again.")
                return
            }
            onSelectThread(updated.threadId)
        case let .room(room):
            guard room.busyBotId == nil, await session.createTask(for: room, title: nil) else {
                showError("Couldn't create the thread. Try again when the current reply finishes.")
                return
            }
            if let updated = session.state.rooms.first(where: { $0.id == room.id }) { onSelectThread(updated.threadId) }
        }
        dismiss()
    }

    private func switchTo(_ task: BotTask) async {
        switch current {
        case let .bot(bot):
            guard session.state.bot(bot.id)?.projected(forThread: task.threadId) != nil else {
                showError("This thread is no longer available. Choose another thread.")
                return
            }
            onSelectThread(task.threadId)
        case let .room(room):
            if task.threadId != room.threadId {
                guard room.busyBotId == nil, await session.switchTask(task, for: room) else {
                    showError("Couldn't switch threads. Try again when the current reply finishes.")
                    return
                }
            }
            onSelectThread(task.threadId)
        }
        dismiss()
    }

    private func rename(_ task: BotTask, title: String) async {
        let succeeded: Bool
        switch current {
        case let .bot(bot): succeeded = await session.renameTask(task, for: bot, title: title)
        case let .room(room): succeeded = await session.renameTask(task, for: room, title: title)
        }
        guard succeeded else {
            showError("Couldn't rename the thread. Your title is kept above so you can try again.")
            return
        }
        taskToRename = nil
        renameFocused = false
    }

    private func delete(_ task: BotTask) async {
        guard let liveTask = tasks.first(where: { $0.threadId == task.threadId }),
              permitsDeletion(liveTask) else {
            showError("This thread can't be deleted while it's working or if it's the last thread.")
            return
        }
        switch current {
        case let .bot(bot):
            guard await session.deleteTask(liveTask, for: bot) != nil else {
                showError("Couldn't delete the thread. Try again.")
                return
            }
            if task.threadId == bot.threadId { dismiss() }
        case let .room(room):
            guard await session.deleteTask(liveTask, for: room) else {
                showError("Couldn't delete the thread. Try again.")
                return
            }
        }
        if taskToRename?.threadId == task.threadId {
            taskToRename = nil
            renameFocused = false
        }
    }
}
