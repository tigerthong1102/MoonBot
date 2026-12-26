import CompanionCore
import SwiftUI

struct HomeChats: View {
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var scenePhase
    @State private var now = Date.now
    let store: ThreadShortcuts
    let activity: ActivityDetail

    var body: some View {
        let snapshot = store.snapshot(session.state, includeRooms: !session.isMobileAccount,
                                      now: now.timeIntervalSince1970 * 1_000)
        let entries = snapshot.recentChats.filter { entry in
            // The empty canonical mobile Chief thread already has the primary Home composer.
            guard session.isMobileAccount, let chief = session.homeChief,
                  entry.thread == chief.id, chief.threadId == chief.id,
                  case let .bot(bot) = entry.parent, bot.id == chief.id,
                  session.state.messages[entry.thread] != nil else { return true }
            return !session.state.visibleTranscript(forThread: entry.thread).isEmpty
        }
        GeometryReader { geometry in
            ScrollView {
                if entries.isEmpty {
                    HomeChiefWelcome()
                        .frame(minHeight: geometry.size.height)
                } else {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        HomeChiefWelcome(compact: true)
                        if entries.count > 1 {
                            Text("Recent chats", tableName: "ThreadShortcuts")
                                .font(.title3.bold())
                                .accessibilityAddTraits(.isHeader)
                                .padding(.horizontal, CompanionLayout.listInset)
                                .padding(.vertical, CompanionSpacing.small)
                        }
                        ForEach(entries) { entry in
                            HomeChatRow(entry: entry, activity: activity, last: entry.id == entries.last?.id)
                        }
                    }
                    .padding(.bottom, CompanionSpacing.row)
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .refreshable { await session.refresh() }
        }
        .onChange(of: scenePhase) { if scenePhase == .active { now = .now } }
        .task(id: snapshot.nextSnooze) {
            guard let wake = snapshot.nextSnooze else { return }
            let deadline = Date(timeIntervalSince1970: wake / 1_000)
            do {
                while deadline.timeIntervalSinceNow > 0 {
                    try await Task.sleep(for: .seconds(min(86_400, deadline.timeIntervalSinceNow)))
                }
                try Task.checkCancellation()
                now = .now
            } catch { return }
        }
    }
}

private struct HomeChatRow: View {
    @EnvironmentObject private var session: Session
    @Environment(\.dynamicTypeSize) private var textSize
    let entry: ThreadShortcuts.Entry
    let activity: ActivityDetail
    let last: Bool

    var body: some View {
        if let chat = entry.parent.projected(in: session.state, forThread: entry.thread) {
            let date = Date(timeIntervalSince1970: entry.lastActivity / 1_000)
            let displayTitle: String = {
                if case let .bot(bot) = chat {
                    return HomeChatLaunch.displayThreadTitle(entry.title, threadID: entry.thread, bot: bot, mobile: session.isMobileAccount)
                }
                return entry.title
            }()
            let preview = session.state.messages[entry.thread] == nil ? "" :
                rosterPreview(session.state.visibleTranscript(forThread: entry.thread), detail: activity)
            NavigationLink(value: chat) {
                HStack(spacing: CompanionLayout.rowGap) {
                    ChatAvatarView(chat: chat, size: 44).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 5) {
                        HStack(alignment: .firstTextBaseline) {
                            Text(verbatim: displayTitle).font(.body.weight(.semibold))
                                .lineLimit(textSize.isAccessibilitySize ? nil : 2)
                            Spacer(minLength: 6)
                            if entry.lastActivity > 0 && !textSize.isAccessibilitySize {
                                Text(date, style: Calendar.current.isDateInToday(date) ? .time : .date)
                                    .font(.caption).foregroundStyle(.secondary).fixedSize()
                            }
                        }
                        HStack(spacing: 6) {
                            if displayTitle != chat.name {
                                Text(verbatim: chat.name).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                            }
                            if chat.unread {
                                Circle().fill(Color.accentColor).frame(width: 7, height: 7).accessibilityLabel("Unread")
                            }
                        }
                        if !preview.isEmpty {
                            Text(verbatim: preview).font(.subheadline).lineLimit(1).foregroundStyle(.secondary)
                        }
                    }
                    .padding(.vertical, CompanionLayout.rowGap)
                    .overlay(alignment: .bottom) { if !last { Divider().opacity(0.62) } }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("home-thread.\(entry.thread)")
            .padding(.horizontal, CompanionLayout.listInset)
        }
    }
}
