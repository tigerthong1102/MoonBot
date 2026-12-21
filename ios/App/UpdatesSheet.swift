// Modified for StartupBot; original copyright and license retained.
import SwiftUI
import CompanionCore

struct UpdatesSheet: View {
    let open: (Chat) -> Void
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss

    private var updates: [ChatUpdate] { session.state.updates }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                let title = Text("Updates").font(CompanionType.title)
                let status = Text(updates.isEmpty ? "All quiet" : "\(updates.count) active")
                    .font(CompanionType.detail)
                    .foregroundStyle(Color.secondary)
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline) {
                        title.fixedSize()
                        Spacer()
                        status.fixedSize()
                    }
                    VStack(alignment: .leading, spacing: CompanionSpacing.tight) {
                        title
                        status
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 20)
                .padding(.top, 22)
                .padding(.bottom, 6)

                if updates.isEmpty {
                    ContentUnavailableView(
                        "Nothing needs you",
                        systemImage: "checkmark.circle",
                        description: Text("When a bot stops for an answer, is mid-task, or finishes something, it shows up here.")
                    )
                    .padding(.top, 24)
                } else {
                    section("Needs you", tint: nil, kind: .needsYou)
                    section("Working", tint: nil, kind: .working)
                    section("To review", tint: nil, kind: .toReview)
                }
            }
            .padding(.bottom, 24)
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .presentationBackground(.thinMaterial)
        .presentationCornerRadius(28)
    }

    @ViewBuilder
    private func section(_ title: LocalizedStringKey, tint: Color?, kind: ChatUpdate.Kind) -> some View {
        let items = updates.filter { $0.kind == kind }
        if !items.isEmpty {
            let color = kind == .needsYou ? MausPalette.color(items[0].chat.color) : Color.secondary
            Text(title)
                .textCase(.uppercase)
                .font(CompanionType.detail.weight(.bold))
                .tracking(0.5)
                .foregroundStyle(color)
                .padding(.horizontal, 20)
                .padding(.top, 14)
                .padding(.bottom, 2)

            ForEach(items) { update in
                UpdateRow(update: update) { open(update.chat) }
            }
        }
    }
}

private struct UpdateRow: View {
    let update: ChatUpdate
    let open: () -> Void
    @EnvironmentObject private var session: Session
    @State private var answering = false

    var body: some View {
        Button(action: open) {
            HStack(alignment: .top, spacing: 12) {
                ChatAvatarView(chat: update.chat, size: 40, state: MausState.forChat(update.chat, in: session.state))

                VStack(alignment: .leading, spacing: 3) {
                    Text(update.chat.name)
                        .font(CompanionType.content.weight(.semibold))
                        .foregroundStyle(Color.primary)
                    Text(update.chat.threadTitle)
                        .font(CompanionType.detail.weight(.medium))
                        .foregroundStyle(Color.secondary)
                        .lineLimit(1)
                    Text(update.line.isEmpty ? " " : update.line)
                        .font(CompanionType.content)
                        .foregroundStyle(Color.secondary)
                        .lineLimit(update.kind == .needsYou ? 3 : 1)
                        .multilineTextAlignment(.leading)

                    if update.kind == .needsYou, let card = update.card, card.isPending {
                        if card.transferSource != nil || card.questionRequest != nil || (!card.isPermission && !session.allowsAI) {
                            Label("Open chat to review", systemImage: "doc.text.magnifyingglass")
                        } else if card.skillRequest != nil {
                            Label("Open the chat to review SKILL.md", systemImage: "doc.text.magnifyingglass")
                                .font(CompanionType.detail.weight(.medium))
                                .foregroundStyle(Color.secondary)
                                .padding(.top, 6)
                        } else {
                            HStack(spacing: 8) {
                                ForEach(card.options, id: \.self) { option in
                                    Button {
                                        Haptics.selection()
                                        answering = true
                                        Task {
                                            await session.answer(chat: update.chat, card: card, choice: option)
                                            answering = false
                                        }
                                    } label: {
                                        Text(option)
                                            .font(CompanionType.detail.weight(.semibold))
                                            .foregroundStyle(CardStyle.isRefusal(option) ? Color.primary : .white)
                                            .padding(.horizontal, 14)
                                            .frame(height: 32)
                                            .background(
                                                Capsule().fill(
                                                    CardStyle.isRefusal(option)
                                                        ? Color.secondary.opacity(0.18)
                                                        : MausPalette.color(update.chat.color)
                                                )
                                            )
                                    }
                                    .buttonStyle(.plain)
                                    .disabled(answering)
                                }
                            }
                            .padding(.top, 6)
                        }
                    }
                }

                Spacer(minLength: 0)

                switch update.kind {
                case .needsYou:
                    EmptyView()
                case .working:
                    ProgressView().controlSize(.small).padding(.top, 10)
                case .toReview:
                    HStack(spacing: 6) {
                        Circle().fill(MausPalette.color(update.chat.color)).frame(width: 10, height: 10)
                        Image(systemName: "chevron.right")
                            .font(CompanionType.detail.weight(.semibold))
                            .foregroundStyle(Color.secondary.opacity(0.5))
                    }
                    .padding(.top, 12)
                }
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 10)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("update-\(update.chat.threadId)")
    }
}

enum CardStyle {
    static func isRefusal(_ option: String) -> Bool {
        OptionCard.isRefusal(option)
    }
}
