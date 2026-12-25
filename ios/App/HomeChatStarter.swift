import CompanionCore
import SwiftUI

/// A launch is bound to the actual account, chief and thread. The navigation
/// identity contains no conversation text, and the payload is handed off only once.
struct HomeChatLaunch: Hashable {
    struct Context: Equatable {
        let connectionID: String
        let revision: UUID
        let botID: String
        let threadID: String
        let clearRevision: Int?

        func matches(connectionID: String?, revision: UUID, botID: String?,
                     threadID: String?, clearRevision: Int?) -> Bool {
            self == Context(connectionID: connectionID ?? "", revision: revision,
                            botID: botID ?? "", threadID: threadID ?? "", clearRevision: clearRevision)
        }
    }

    final class Payload {
        private var pendingText: String?
        private var handedOffText: String?
        private var stagedDraft: String?
        private var onSent: ((String) -> Void)?

        init(text: String, onSent: @escaping (String) -> Void) {
            pendingText = text
            self.onSent = onSent
        }

        func take() -> String? {
            guard let text = pendingText else { return nil }
            pendingText = nil
            handedOffText = text
            return text
        }

        func stage(_ draft: String) {
            guard handedOffText != nil else { return }
            stagedDraft = draft
        }

        func acknowledgeSend(submitted: String, ordinary: Bool) {
            guard ordinary, let text = handedOffText, let staged = stagedDraft,
                  submitted.utf8.elementsEqual(text.utf8) || submitted.utf8.elementsEqual(staged.utf8) else { return }
            handedOffText = nil
            stagedDraft = nil
            let sent = onSent
            onSent = nil
            sent?(text)
        }

        func discard() {
            pendingText = nil
            handedOffText = nil
            stagedDraft = nil
            onSent = nil
        }

        func abandonIfPending() {
            if pendingText != nil { discard() }
        }
    }

    let id = UUID()
    let chat: Chat
    let context: Context
    let reviewOnly: Bool
    let payload: Payload

    static func == (lhs: Self, rhs: Self) -> Bool { lhs.id == rhs.id }
    func hash(into hasher: inout Hasher) { hasher.combine(id) }

    static func legacyRootDisplayTitle(_ title: String, threadID: String, botID: String,
                                       botName: String, botTitle: String, isChief: Bool, mobile: Bool) -> String {
        guard mobile, isChief, threadID == botID, title == "StartupBot", botName == "Ken", botTitle == "CEO" else { return title }
        return botName
    }

    static func displayThreadTitle(_ title: String, threadID: String, bot: Bot, mobile: Bool) -> String {
        legacyRootDisplayTitle(title, threadID: threadID, botID: bot.id, botName: bot.name,
                               botTitle: bot.title, isChief: bot.chiefOfStaff == true, mobile: mobile)
    }

    static func requiresReview(draft: String, bound: Context?, current: Context?) -> Bool {
        !draft.isEmpty && bound != current
    }

    static func combinedDraft(existing: String, incoming: String) -> (text: String, send: Bool) {
        if existing.isEmpty || existing.utf8.elementsEqual(incoming.utf8) { return (incoming, true) }
        return (existing + "\n\n" + incoming, false)
    }
}

extension Session {
    /// The server's visible, unsectioned chief role identifies Ken rather than
    /// display names, which an owner may customize. Do not guess on ambiguity.
    var homeChief: Bot? { state.homeChatChief }

    var homeLaunchContext: HomeChatLaunch.Context? {
        guard let chief = homeChief, let connection else { return nil }
        return .init(connectionID: connection.id, revision: clientRevision,
                     botID: chief.id, threadID: chief.threadId,
                     clearRevision: state.clearRevisions[chief.threadId])
    }

    func owns(_ launch: HomeChatLaunch) -> Bool {
        status != .unauthorized && status != .unpaired &&
        connection?.id == launch.context.connectionID && clientRevision == launch.context.revision
    }

    func matches(_ launch: HomeChatLaunch) -> Bool {
        owns(launch) && launch.context.matches(connectionID: connection?.id, revision: clientRevision,
                                               botID: homeChief?.id, threadID: homeChief?.threadId,
                                               clearRevision: state.clearRevisions[launch.context.threadID])
    }
}

struct HomeChatStarter: View {
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var phase
    @FocusState private var focused: Bool
    @State private var launching = false
    @Binding var draft: String
    @Binding var draftContext: HomeChatLaunch.Context?
    let open: (HomeChatLaunch) -> Void

    private var canReview: Bool {
        guard !launching, phase == .active, session.status == .live,
              let chief = session.homeChief, session.homeLaunchContext != nil,
              !(session.isMobileAccount && chief.currentTaskBusy == true) else { return false }
        return !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
    private var requiresReview: Bool {
        HomeChatLaunch.requiresReview(draft: draft, bound: draftContext, current: session.homeLaunchContext)
    }
    private var canLaunch: Bool { canReview && !requiresReview }

    var body: some View {
        VStack(alignment: .leading, spacing: CompanionLayout.rowGap) {
            HStack(spacing: 10) {
                if let chief = session.homeChief {
                    let chat = Chat.bot(chief)
                    ChatAvatarView(chat: chat, size: 36).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: chief.name)
                            .font(.headline)
                            .lineLimit(2)
                        if !chief.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                           chief.title != chief.name {
                            Text(verbatim: chief.title)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .lineLimit(2)
                        }
                        if let selected = chief.tasks?.first(where: { $0.threadId == chief.threadId }) {
                            let title = HomeChatLaunch.displayThreadTitle(selected.localizedDisplayTitle, threadID: selected.threadId,
                                                                         bot: chief, mobile: session.isMobileAccount)
                            if title != chief.name {
                                Text(verbatim: title)
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                        }
                    }
                    Spacer(minLength: 4)
                    NavigationLink(value: chat) {
                        Image(systemName: "bubble.left")
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Chat")
                    .disabled(session.status != .live)
                } else {
                    Label("Chief", systemImage: "bubble.left")
                        .font(.headline)
                    Spacer(minLength: 4)
                    Group {
                        if session.status == .connecting { Text("Connecting…") }
                        else if session.status == .live { Text("Try again.") }
                        else { Text("Not connected") }
                    }
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    Button {
                        Task { await session.refresh() }
                    } label: {
                        Image(systemName: "arrow.clockwise")
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(session.status == .connecting || session.status == .unauthorized)
                    .accessibilityLabel("Retry")
                    .accessibilityIdentifier("home-chat-retry")
                }
            }
            HStack(alignment: .bottom, spacing: 8) {
                TextField("Message", text: $draft, axis: .vertical)
                    .lineLimit(1...4)
                    .font(CompanionType.content)
                    .padding(.vertical, 10)
                    .focused($focused)
                    .submitLabel(.send)
                    .onSubmit { launch() }
                    .accessibilityIdentifier("home-chat-input")
                Button { launch() } label: {
                    Image(systemName: "arrow.up")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(canLaunch ? Color.white : Color.secondary)
                        .frame(width: 34, height: 34)
                        .background(Circle().fill(canLaunch ? Color.accentColor : Color.secondary.opacity(0.13)))
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(!canLaunch)
                .accessibilityLabel("Send")
                .accessibilityIdentifier("home-chat-send")
            }
            .padding(.horizontal, 10)
            .background(Color(uiColor: .systemBackground), in: RoundedRectangle(cornerRadius: 16))
            .privacySensitive()
            .disabled(session.status == .unauthorized || session.connection == nil)
            if requiresReview && session.homeLaunchContext != nil {
                Button { launch(reviewOnly: true) } label: {
                    Text("Open chat to review")
                        .frame(minHeight: 44)
                }
                .buttonStyle(.bordered)
                .disabled(!canReview)
                .accessibilityIdentifier("home-chat-review-draft")
            }
        }
        .padding(12)
        .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 20))
        .padding(.horizontal, CompanionLayout.listInset)
        .padding(.vertical, CompanionLayout.rowGap)
        // A semantic container keeps its own identifier off the editable field and buttons.
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("home-chat-starter")
        .onAppear { launching = false }
    }

    private func launch(reviewOnly: Bool = false) {
        guard (reviewOnly ? canReview && requiresReview : canLaunch),
              let chief = session.homeChief, let context = session.homeLaunchContext else { return }
        let submitted = draft
        let binding = $draft
        let bound = $draftContext
        let payload = HomeChatLaunch.Payload(text: submitted) { consumed in
            if bound.wrappedValue == context && binding.wrappedValue.utf8.elementsEqual(consumed.utf8) {
                binding.wrappedValue = ""
                bound.wrappedValue = nil
            }
        }
        draftContext = context
        launching = true
        focused = false
        open(HomeChatLaunch(chat: .bot(chief), context: context, reviewOnly: reviewOnly, payload: payload))
    }
}

struct HomeChatDestination: View {
    @EnvironmentObject private var session: Session
    let launch: HomeChatLaunch

    var body: some View {
        Group {
            if session.owns(launch) {
                ChatView(chat: launch.chat, homeLaunch: launch)
                    .id(session.localDrafts).id(session.localDrafts?.enabled == true ? session.clientRevision : nil)
            } else {
                ContentUnavailableView("Not connected", systemImage: "bubble.left")
            }
        }
        .onChange(of: session.matches(launch), initial: true) { _, matches in
            if !matches { launch.payload.discard() }
        }
        .onDisappear { launch.payload.abandonIfPending() }
    }
}
