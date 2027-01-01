// Modified for StartupBot; original copyright and license retained.
import CompanionCore
import SwiftUI

extension BotTask {
    var localizedDisplayTitle: String {
        displayTitle(untitled: AppLanguage.message("Untitled thread"))
    }
}

extension Bot {
    func threadLabel(_ task: BotTask, mobile: Bool) -> String {
        HomeChatLaunch.displayThreadTitle(task.localizedDisplayTitle, threadID: task.threadId, bot: self, mobile: mobile)
    }

    func localizedThreadGroups(matching query: String, mobile: Bool = false) -> [BotThreadGroup] {
        threadGroups(matching: query) { self.threadLabel($0, mobile: mobile) }
    }
}

struct BotThreadRow: View {
    let task: BotTask
    let title: String
    @EnvironmentObject private var session: Session
    var selected = false

    private var runtime: (title: LocalizedStringKey, icon: String, color: Color)? {
        switch task.activity {
        case "waiting-on-you": return ("Waiting on you", "hand.raised.fill", .orange)
        case "queued": return ("Queued", "clock", .secondary)
        case "working", "running": return ("Working", "arrow.triangle.2.circlepath", .accentColor)
        default:
            return task.busy == true ? ("Working", "arrow.triangle.2.circlepath", .accentColor) : nil
        }
    }

    private func status(_ title: LocalizedStringKey, icon: String, color: Color) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 4) {
            Image(systemName: icon).foregroundStyle(color).accessibilityHidden(true)
            Text(title)
        }
        .font(CompanionType.detail.weight(.medium))
        .foregroundStyle(Color.primary.opacity(0.78))
    }

    @ViewBuilder private var details: some View {
        if let runtime {
            status(runtime.title, icon: runtime.icon, color: runtime.color)
        }
        if let opener = task.openedBy {
            Text("opened by \(opener.name)")
                .font(CompanionType.detail)
                .foregroundStyle(Color.primary.opacity(0.68))
        }
    }

    var body: some View {
        let line = session.state.messageLine(threadID: task.threadId, task: task, unread: false)
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 5) {
                    if task.archivedAt != nil {
                        Image(systemName: "archivebox").accessibilityLabel(Text("Archived", tableName: "StartupBotMobile"))
                    } else if task.pinned == true {
                        Image(systemName: "pin.fill").accessibilityLabel(Text("Pinned"))
                    }
                    ConversationHeading(title: title, line: line)
                }
                ConversationExcerpt(line: line)

                if runtime != nil || task.openedBy != nil {
                    ViewThatFits(in: .horizontal) {
                        HStack(alignment: .firstTextBaseline, spacing: 12) { details }
                            .fixedSize(horizontal: true, vertical: false)
                        VStack(alignment: .leading, spacing: 4) { details }
                    }
                    .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            if selected {
                Image(systemName: "checkmark.circle.fill")
                    .foregroundStyle(Color.accentColor)
                    .accessibilityHidden(true)
            }
        }
        .padding(.vertical, 3)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

struct UnreadMessageCount: View {
    let notice: MessageNotice

    var body: some View {
        if let count = notice.count {
            Text(count, format: .number)
                .font(.subheadline.weight(.semibold))
                .monospacedDigit()
                .foregroundStyle(Color.primary)
                .padding(.horizontal, 7)
                .frame(minWidth: 24, minHeight: 24)
                .background(Color.primary.opacity(0.09), in: Capsule())
                .fixedSize()
                .accessibilityLabel(Text("Unread") + Text(verbatim: " ") + Text(count, format: .number))
        }
    }
}

struct ConversationHeading: View {
    let title: String
    let line: MessageLine
    var aggregate: MessageNotice?
    var showsDot = false
    var subtitle = ""
    var showsMetadata = true
    @Environment(\.dynamicTypeSize) private var size

    private var notice: MessageNotice { aggregate ?? line.notice }

    private var name: some View {
        Text(verbatim: title)
            .font(CompanionType.content.weight(notice.isUnread ? .semibold : .regular))
            .foregroundStyle(Color.primary.opacity(notice.isUnread ? 1 : 0.82))
            .lineLimit(size.isAccessibilitySize ? nil : 2)
            .multilineTextAlignment(.leading)
            .accessibilityLabel(notice.isUnread && notice.count == nil
                ? Text(verbatim: title + ", ") + Text("Unread") : Text(verbatim: title))
            .fixedSize(horizontal: false, vertical: true)
    }

    private var metadataContent: some View {
        HStack(alignment: .firstTextBaseline, spacing: 7) {
            if showsDot && notice.isUnread {
                Circle()
                    .fill(Color.red)
                    .frame(width: 9, height: 9)
                    .alignmentGuide(.firstTextBaseline) { $0.height }
                    .accessibilityHidden(true)
            }
            UnreadMessageCount(notice: notice)
            if line.at.isFinite, line.at > 0 {
                let date = Date(timeIntervalSince1970: line.at / 1_000)
                Text(verbatim: RelativeStamp.list(line.at))
                    .font(CompanionType.detail)
                    .monospacedDigit()
                    .foregroundStyle(Color.primary.opacity(0.68))
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(Text(verbatim: RelativeStamp.separator(date)))
            }
        }.fixedSize()
    }

    @ViewBuilder private var metadata: some View {
        if showsMetadata { metadataContent }
    }

    private var detail: some View {
        Text(verbatim: subtitle)
            .font(CompanionType.detail)
            .foregroundStyle(Color.primary.opacity(0.68))
            .lineLimit(size.isAccessibilitySize ? nil : 2)
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var headline: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            name
            Spacer(minLength: 0)
            metadata
        }
    }

    var body: some View {
        if size.isAccessibilitySize {
            VStack(alignment: .leading, spacing: 3) {
                name
                if !subtitle.isEmpty { detail }
                if notice.isUnread || line.at > 0 { metadata }
            }
        } else if subtitle.isEmpty {
            headline
        } else {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline, spacing: CompanionSpacing.small) {
                    name.fixedSize()
                    detail.fixedSize()
                    Spacer(minLength: 0)
                    metadata
                }
                VStack(alignment: .leading, spacing: 3) {
                    headline
                    detail
                }
            }
        }
    }
}

struct ConversationExcerpt: View {
    let line: MessageLine
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        if !line.text.isEmpty {
            Text(verbatim: line.text)
                .font(.subheadline.weight(.regular))
                .foregroundStyle(Color.primary.opacity(line.notice.isUnread ? 1 : 0.68))
                .lineLimit(size.isAccessibilitySize ? 3 : 2)
                .fixedSize(horizontal: false, vertical: true)
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

extension CompanionState {
    func unreadPairedTail(for chat: Chat) -> String? {
        chat.isBot ? unreadPairedBotTail(for: chat) : unreadRoomTail(for: chat)
    }

    func unreadPairedBotTail(for chat: Chat) -> String? {
        guard case let .bot(bot) = chat, bot.unread, hasLoadedPage(forThread: bot.threadId),
              let selected = self.bot(bot.id)?.projected(forThread: bot.threadId), selected.unread,
              selected.tasks?.first(where: { $0.threadId == bot.threadId })?.heldUnread == nil,
              let tail = visibleTranscript(forThread: bot.threadId).last?.id, !tail.isEmpty,
              (activeLeafIds[bot.threadId] ?? selected.activeLeafId).map({ $0 == tail }) ?? true else { return nil }
        return tail
    }

    func unreadRoomTail(for chat: Chat) -> String? {
        guard case let .room(room) = chat, hasLoadedPage(forThread: room.threadId),
              let selected = rooms.first(where: { $0.id == room.id })?.projected(forThread: room.threadId),
              selected.unread, selected.tasks?.first(where: { $0.threadId == room.threadId })?.heldUnread == nil,
              let tail = visibleTranscript(forThread: room.threadId).last?.id, !tail.isEmpty,
              activeLeafIds[room.threadId].map({ $0 == tail }) ?? true else { return nil }
        return tail
    }

    func messageLine(for chat: Chat) -> MessageLine {
        switch chat {
        case .bot(let bot):
            let task = bot.tasks?.first { $0.threadId == bot.threadId }
            return messageLine(threadID: bot.threadId, task: task, unread: bot.unread)
        case .room(let room):
            let task = room.tasks?.first { $0.threadId == room.threadId }
            return messageLine(threadID: room.threadId, task: task, unread: room.unread, roomCursor: room.lastReadMessageId)
        }
    }
}

struct VisibleReplyReceipt: View {
    let id: String
    let chat: Chat
    var paired: ChatView.PairedReceipt? = nil
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var phase: ScenePhase
    @State private var visible = false

    var body: some View {
        Color.clear
            .onGeometryChange(for: Bool.self) { proxy in
                guard let viewport = proxy.bounds(of: .scrollView) else { return false }
                return viewport.intersection(CGRect(origin: .zero, size: proxy.size)).height >= min(24, proxy.size.height)
                    && proxy.size.height > 0
            } action: { visible = $0 }
            .task(id: visible) {
                guard visible, phase == .active, !Task.isCancelled else { return }
                if let paired {
                    do { try await Task.sleep(for: .milliseconds(350)) } catch { return }
                    guard !Task.isCancelled, visible, phase == .active, session.status == .live,
                          !session.isMobileAccount, paired.revision == session.clientRevision,
                          paired.streamEpoch == session.pairedReadStreamEpoch,
                          paired.conversationID == chat.conversationID, paired.throughID == id else { return }
                } else if !session.isMobileAccount || !chat.isBot { return }
                await session.markRead(chat, throughId: id)
            }
    }
}
