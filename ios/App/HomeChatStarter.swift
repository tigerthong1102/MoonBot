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
        let historyRevision: UUID?

        init(connectionID: String, revision: UUID, botID: String, threadID: String, clearRevision: Int?,
             historyRevision: UUID? = nil) {
            self.connectionID = connectionID
            self.revision = revision
            self.botID = botID
            self.threadID = threadID
            self.clearRevision = clearRevision
            self.historyRevision = historyRevision
        }

        func matches(connectionID: String?, revision: UUID, botID: String?,
                     threadID: String?, clearRevision: Int?, historyRevision: UUID? = nil) -> Bool {
            self == Context(connectionID: connectionID ?? "", revision: revision,
                            botID: botID ?? "", threadID: threadID ?? "", clearRevision: clearRevision,
                            historyRevision: historyRevision)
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
    var homeChief: Bot? { state.homeChatChief }

    var homeLaunchContext: HomeChatLaunch.Context? {
        guard let chief = homeChief, let connection else { return nil }
        return .init(connectionID: connection.id, revision: clientRevision,
                     botID: chief.id, threadID: chief.threadId,
                     clearRevision: state.clearRevisions[chief.threadId], historyRevision: accountWorkspaceHistoryRevision)
    }

    func owns(_ launch: HomeChatLaunch) -> Bool {
        status != .unauthorized && status != .unpaired &&
        connection?.id == launch.context.connectionID && clientRevision == launch.context.revision &&
        accountWorkspaceHistoryRevision == launch.context.historyRevision
    }

    func matches(_ launch: HomeChatLaunch) -> Bool {
        owns(launch) && launch.context.matches(connectionID: connection?.id, revision: clientRevision,
                                               botID: homeChief?.id, threadID: homeChief?.threadId,
                                               clearRevision: state.clearRevisions[launch.context.threadID],
                                               historyRevision: accountWorkspaceHistoryRevision)
    }
}

struct PlanChatLink: View {
    let connectionID: String

    var body: some View {
        NavigationLink {
            AccountUsageView(connectionID: connectionID)
        } label: {
            Label("Chat", systemImage: "bubble.left.and.bubble.right")
                .frame(minHeight: CompanionSpacing.tapTarget)
        }
        .accessibilityHint(Text("Balance and usage", tableName: "StartupBotMobile"))
        .accessibilityIdentifier("plan-chat-link")
    }
}

struct HomeChatStarter: View {
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var phase
    @Environment(\.colorScheme) private var scheme
    let focused: FocusState<Bool>.Binding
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
        if session.isMobileAccount, session.state.planOnly, let id = session.connection?.id {
            PlanChatLink(connectionID: id)
                .buttonStyle(.borderedProminent)
                .padding(.bottom, CompanionSpacing.small)
        } else {
            composer
        }
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: CompanionSpacing.small) {
            if session.homeChief == nil {
                HStack {
                    Group {
                        if session.status == .connecting { Text("Connecting…") }
                        else if session.status == .live { Text("Try again.") }
                        else { Text("Not connected") }
                    }
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("home-chief-status")
                    Spacer()
                    Button {
                        Task { await session.refresh() }
                    } label: {
                        Image(systemName: "arrow.clockwise")
                            .frame(width: CompanionSpacing.tapTarget, height: CompanionSpacing.tapTarget)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(session.status == .connecting || session.status == .unauthorized)
                    .accessibilityLabel("Retry")
                    .accessibilityIdentifier("home-chat-retry")
                }
            } else if session.isMobileAccount && session.homeChief?.currentTaskBusy == true {
                Text("Wait for this turn to finish")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }

            HStack(alignment: .bottom, spacing: CompanionSpacing.tight) {
                if focused.wrappedValue {
                    Button {
                        focused.wrappedValue = false
                        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                    } label: {
                        Image(systemName: "keyboard.chevron.compact.down")
                            .font(.body.weight(.medium))
                            .foregroundStyle(.secondary)
                            .frame(width: CompanionSpacing.tapTarget, height: CompanionSpacing.tapTarget)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Text("Hide keyboard", tableName: "ChiefAvatar"))
                    .accessibilityIdentifier("home-chat-hide-keyboard")
                }
                let hint = session.homeChief.map { AppLanguage.message("Ask \($0.name)") }
                    ?? AppLanguage.message("Message")
                TextField(text: $draft,
                          prompt: Text(verbatim: hint).foregroundColor(scheme == .dark ? Color(white: 0.68) : Color(white: 0.38)),
                          axis: .vertical) {
                    Text(verbatim: hint)
                }
                    .lineLimit(1...5)
                    .font(.body)
                    .padding(.vertical, 9)
                    .frame(minHeight: CompanionSpacing.tapTarget)
                    .focused(focused)
                    .submitLabel(.send)
                    .onSubmit { launch() }
                    .accessibilityIdentifier("home-chat-input")
                Button { launch() } label: {
                    Image(systemName: "arrow.up")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(canLaunch ? Color.white : Color.secondary)
                        .frame(width: 34, height: 34)
                        .background(Circle().fill(canLaunch ? Color.accentColor : Color.secondary.opacity(scheme == .dark ? 0.22 : 0.12)))
                        .frame(width: CompanionSpacing.tapTarget, height: CompanionSpacing.tapTarget)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(!canLaunch)
                .accessibilityLabel("Send")
                .accessibilityIdentifier("home-chat-send")
            }
            .padding(.leading, focused.wrappedValue ? CompanionSpacing.tight : CompanionSpacing.row)
            .padding(.trailing, CompanionSpacing.tight)
            .padding(.vertical, 3)
            .background(Color(uiColor: .systemBackground), in: RoundedRectangle(cornerRadius: 26))
            .overlay {
                RoundedRectangle(cornerRadius: 26).strokeBorder(
                    focused.wrappedValue ? Color.accentColor.opacity(0.55)
                    : Color.secondary.opacity(scheme == .dark ? 0.42 : 0.24),
                    lineWidth: 1
                )
                .allowsHitTesting(false)
            }
            .privacySensitive()
            .disabled(session.status == .unauthorized || session.connection == nil)
            if requiresReview && session.homeLaunchContext != nil {
                Button { launch(reviewOnly: true) } label: {
                    Text("Open chat to review")
                        .frame(minHeight: CompanionSpacing.tapTarget)
                }
                .buttonStyle(.bordered)
                .disabled(!canReview)
                .accessibilityIdentifier("home-chat-review-draft")
            }
        }
        .padding(.horizontal, CompanionLayout.listInset)
        .padding(.vertical, CompanionSpacing.small)
        .frame(maxWidth: CompanionLayout.rosterWidth)
        .frame(maxWidth: .infinity)
        .background(.bar)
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
        focused.wrappedValue = false
        open(HomeChatLaunch(chat: .bot(chief), context: context, reviewOnly: reviewOnly, payload: payload))
    }
}

struct HomeChiefWelcome: View {
    @EnvironmentObject private var session: Session
    @Environment(\.colorScheme) private var scheme
    @State private var editingAvatar = false
    var compact = false

    var body: some View {
        Group {
            if let chief = session.homeChief {
                let chat = Chat.bot(chief)
                if compact {
                    HStack(spacing: CompanionSpacing.row) {
                        avatar(chief, size: CompanionSpacing.tapTarget)
                        NavigationLink(value: chat) {
                            HStack {
                                identity(chief, centered: false)
                                Spacer()
                                Image(systemName: "chevron.forward")
                                    .font(.footnote.weight(.semibold))
                                    .foregroundStyle(.secondary)
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(session.status != .live)
                        .frame(minHeight: CompanionSpacing.tapTarget)
                    }
                } else {
                    VStack(spacing: CompanionSpacing.row) {
                        avatar(chief, size: 76)
                        Text(verbatim: chief.name)
                            .font(.title2.weight(.semibold))
                            .multilineTextAlignment(.center)
                            .accessibilityAddTraits(.isHeader)
                        Text("Build your team of AI Agents", tableName: "ChiefAvatar")
                            .font(CompanionType.content)
                            .fixedSize(horizontal: false, vertical: true)
                            .foregroundStyle(scheme == .dark ? Color.secondary : Color(white: 0.42))
                            .multilineTextAlignment(.center)
                    }
                    .frame(maxWidth: .infinity)
                }
            } else if !compact {
                VStack(spacing: CompanionSpacing.row) {
                    if session.status == .connecting {
                        ProgressView()
                    } else {
                        Image(systemName: "bubble.left")
                            .font(.system(size: 38))
                            .foregroundStyle(.secondary)
                            .accessibilityHidden(true)
                    }
                    Text("Chief")
                        .font(.title2.weight(.semibold))
                }
                .frame(maxWidth: .infinity)
            }
        }
        .padding(.horizontal, CompanionLayout.listInset)
        .padding(.vertical, compact ? CompanionSpacing.small : CompanionSpacing.section)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("home-chief-welcome")
        .sheet(isPresented: $editingAvatar) {
            NavigationStack {
                Form {
                    if let chief = session.homeChief, session.isMobileAccount {
                        MobileChiefAvatarSection(bot: chief)
                    }
                }
                .navigationTitle("Avatar")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") { editingAvatar = false }
                    }
                }
            }
        }
        .onChange(of: session.clientRevision) { _, _ in editingAvatar = false }
        .onChange(of: session.homeChief?.id) { _, _ in editingAvatar = false }
    }

    @ViewBuilder
    private func avatar(_ chief: Bot, size: CGFloat) -> some View {
        if session.isMobileAccount {
            Button { editingAvatar = true } label: {
                ChatAvatarView(chat: .bot(chief), size: size).accessibilityHidden(true)
            }
            .buttonStyle(.plain)
            .disabled(session.status != .live)
            .accessibilityLabel("Avatar")
            .accessibilityIdentifier("home-chief-avatar-edit")
        } else {
            NavigationLink(value: Chat.bot(chief)) {
                ChatAvatarView(chat: .bot(chief), size: size).accessibilityHidden(true)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Chat")
            .disabled(session.status != .live)
        }
    }

    private func identity(_ chief: Bot, centered: Bool) -> some View {
        VStack(alignment: centered ? .center : .leading, spacing: CompanionSpacing.tight) {
            Text(verbatim: chief.name)
                .font(centered ? .largeTitle.weight(.semibold) : .headline)
                .accessibilityAddTraits(.isHeader)
            if !chief.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
               chief.title != chief.name {
                Text(verbatim: chief.title)
                    .font(centered ? .body : .caption)
                    .foregroundStyle(.secondary)
            }
        }
        .multilineTextAlignment(centered ? .center : .leading)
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
