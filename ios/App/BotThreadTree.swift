// Modified for StartupBot; original copyright and license retained.
import CompanionCore
import SwiftUI

struct BotThreadTree<Header: View>: View {
    let selectedThread: String
    let botID: String
    @Binding var query: String
    @Binding var expanded: Bool
    @Binding var collapsedFolders: Set<String>
    @Binding var creating: Bool
    let open: (Chat) -> Void
    let manage: (Chat) -> Void
    let header: (Bool) -> Header
    @EnvironmentObject private var session: Session

    private var searching: Bool {
        !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        if let bot = session.state.bot(botID) {
            let isExpanded = searching || expanded
            let groups = bot.localizedThreadGroups(matching: bot.name.localizedCaseInsensitiveContains(query) ? "" : query, mobile: session.isMobileAccount)
            let count = bot.threadGroups().reduce(0) { $0 + $1.tasks.count }
            let inline = !searching && count == 1 && groups.first?.tasks.first?.threadId == selectedThread
            VStack(alignment: .leading, spacing: 0) {
                if inline {
                    HStack(alignment: .top, spacing: 0) {
                        header(true)
                        controls(for: bot, count: count, isExpanded: isExpanded, inline: true)
                            .padding(.trailing, CompanionSpacing.small)
                    }
                } else {
                    header(false)
                    controls(for: bot, count: count, isExpanded: isExpanded, inline: false)
                        .padding(.horizontal, CompanionLayout.listInset)
                }
                if isExpanded && (!inline || bot.tasks != nil) {
                    ForEach(groups) { group in
                        if let folder = group.project {
                            DisclosureGroup(isExpanded: Binding(
                                get: { searching || !collapsedFolders.contains("\(botID):\(folder.id)") },
                                set: { value in
                                    let key = "\(botID):\(folder.id)"
                                    if value { collapsedFolders.remove(key) }
                                    else { collapsedFolders.insert(key) }
                                }
                            )) {
                                threadLinks(group.tasks, bot: bot).padding(.leading, 8)
                            } label: {
                                HStack(spacing: 6) {
                                    if let emoji = folder.emoji, !emoji.isEmpty { Text(emoji) }
                                    else { Image(systemName: "folder") }
                                    Text(folder.name).lineLimit(1)
                                }
                                .font(CompanionType.detail.weight(.medium))
                                .foregroundStyle(Color.primary)
                                .frame(minHeight: 44)
                            }
                            .tint(.primary)
                        } else {
                            threadLinks(group.tasks, bot: bot)
                        }
                    }
                    .padding(.horizontal, CompanionLayout.listInset)
                }
            }
            .padding(.bottom, isExpanded ? CompanionSpacing.small : 0)
        } else {
            header(false)
        }
    }

    private func controls(for bot: Bot, count: Int, isExpanded: Bool, inline: Bool) -> some View {
        HStack(spacing: inline ? 0 : CompanionSpacing.small) {
            Button {
                Haptics.selection()
                expanded.toggle()
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: isExpanded ? "chevron.down" : "chevron.forward")
                        .font(CompanionType.detail.weight(.semibold))
                    if !inline {
                        Text("Threads")
                        Text("\(count)")
                        Spacer(minLength: 0)
                    }
                }
                .font(CompanionType.detail.weight(.medium))
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(bot.name)’s threads")
            .accessibilityValue(threadState(isExpanded, count: count))
            .accessibilityIdentifier("threads-toggle.\(bot.id)")
            .disabled(searching)

            if isExpanded {
                Button { createThread(for: bot) } label: {
                    Image(systemName: "plus").frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .disabled(creating)
                .accessibilityLabel("New thread with \(bot.name)")
                Button { manage(.bot(bot)) } label: {
                    Image(systemName: "ellipsis").frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .accessibilityLabel("Manage \(bot.name)'s threads")
            }
        }
        .buttonStyle(.plain)
        .foregroundStyle(Color.primary.opacity(0.72))
    }

    private func threadState(_ expanded: Bool, count: Int) -> Text {
        if count == 1 {
            return expanded ? Text("Expanded, \(count) thread") : Text("Collapsed, \(count) thread")
        }
        return expanded ? Text("Expanded, \(count) threads") : Text("Collapsed, \(count) threads")
    }

    private func threadLinks(_ tasks: [BotTask], bot: Bot) -> some View {
        ForEach(tasks, id: \.threadId) { task in
            if let projected = bot.projected(forThread: task.threadId) {
                NavigationLink(value: Chat.bot(projected)) {
                    BotThreadRow(task: task, title: bot.threadLabel(task, mobile: session.isMobileAccount))
                        .padding(.vertical, 3)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("thread.\(task.threadId)")
            }
        }
    }

    private func createThread(for bot: Bot) {
        guard !creating else { return }
        creating = true
        Task {
            defer { creating = false }
            if let created = await session.createTask(for: bot, title: nil) {
                open(.bot(created))
            } else if session.actionError == nil {
                session.actionError = AppLanguage.message("Couldn't create a thread. Check the connection and try again.")
            }
        }
    }
}
