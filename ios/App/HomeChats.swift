import CompanionCore
import SwiftUI

struct HomeChats: View {
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var scenePhase
    @State private var now = Date.now
    let store: ThreadShortcuts
    let activity: ActivityDetail
    let showUpdates: () -> Void

    var body: some View {
        let snapshot = store.snapshot(session.state, includeRooms: !session.isMobileAccount,
                                      now: now.timeIntervalSince1970 * 1_000)
        let entries = snapshot.recentChats
        HStack {
            Group {
                if entries.count == 1 {
                    Text("Continue")
                } else {
                    Text("Recent chats", tableName: "ThreadShortcuts")
                }
            }
            .font(.title3.bold())
            .accessibilityAddTraits(.isHeader)
            Spacer()
            Button(action: showUpdates) {
                Image(systemName: session.state.updates.isEmpty ? "bell" : "bell.badge")
                    .symbolRenderingMode(.palette)
                    .foregroundStyle(Color.accentColor, Color.primary)
                    .frame(width: 48, height: 48)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Updates")
            .accessibilityIdentifier("updates-button")
        }
        .padding(.leading, CompanionLayout.listInset)
        .padding(.trailing, 10)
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
        if entries.isEmpty {
            ContentUnavailableView {
                Label { Text("No threads yet", tableName: "ThreadShortcuts") } icon: { Image(systemName: "text.bubble") }
            }
        }
        ForEach(entries) { entry in
            HomeChatRow(entry: entry, activity: activity, last: entry.id == entries.last?.id)
        }
        if entries.count <= 1 {
            VStack(alignment: .leading, spacing: CompanionLayout.rowGap) {
                Text("Shortcuts", tableName: "ThreadShortcuts")
                    .font(.title3.bold())
                    .accessibilityAddTraits(.isHeader)
                VStack(spacing: 0) {
                    NavigationLink { ConnectedComputersView() } label: {
                        shortcut(Text("Computers"), icon: "laptopcomputer")
                    }
                    .accessibilityIdentifier("computers-shortcut")
                    Divider().padding(.leading, 16 + 26 + CompanionLayout.rowGap)
                    NavigationLink { PhoneTwinChatView() } label: {
                        shortcut(Text("On-device AI Twin", tableName: "PhoneTwin"), icon: "iphone")
                    }
                }
                .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 20))
            }
            .buttonStyle(.plain)
            .padding(.horizontal, CompanionLayout.listInset)
            .padding(.top, CompanionLayout.listInset)
        }
    }

    private func shortcut(_ title: Text, icon: String) -> some View {
        HStack(spacing: CompanionLayout.rowGap) {
            Image(systemName: icon).frame(width: 26)
            title
            Spacer()
            Image(systemName: "chevron.forward").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
        }
        .padding(.horizontal, 16)
        .frame(minHeight: 56)
        .contentShape(Rectangle())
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
            let preview = session.state.messages[entry.thread] == nil ? "" :
                rosterPreview(session.state.visibleTranscript(forThread: entry.thread), detail: activity)
            NavigationLink(value: chat) {
                HStack(spacing: CompanionLayout.rowGap) {
                    ChatAvatarView(chat: chat, size: 44).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 5) {
                        HStack(alignment: .firstTextBaseline) {
                            Text(verbatim: entry.title).font(.body.weight(.semibold))
                                .lineLimit(textSize.isAccessibilitySize ? nil : 2)
                            Spacer(minLength: 6)
                            if entry.lastActivity > 0 && !textSize.isAccessibilitySize {
                                Text(date, style: Calendar.current.isDateInToday(date) ? .time : .date)
                                    .font(.caption).foregroundStyle(.secondary).fixedSize()
                            }
                        }
                        HStack(spacing: 6) {
                            if entry.title != chat.name {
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
