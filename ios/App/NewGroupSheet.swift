// Modified for StartupBot; original copyright and license retained.
import SwiftUI
import CompanionCore

struct NewGroupSheet: View {
    let created: (Room) -> Void
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    struct Draft {
        var name = ""
        var members = Set<String>()

        mutating func retainVisibleMembers(_ ids: Set<String>) {
            members.formIntersection(ids)
        }
    }

    @State private var draft = Draft()
    @State private var creating = false

    private var bots: [Bot] { session.state.bots.filter { $0.hidden != true } }

    var body: some View {
        let labels = AgentDirectory.qualifiers(bots: bots)
        let visibleIDs = Set(bots.map(\.id))
        NavigationStack {
            List {
                Section {
                    TextField("Group name (optional)", text: $draft.name)
                        .autocorrectionDisabled()
                } header: {
                    Text("New group")
                        .font(CompanionType.title)
                        .foregroundStyle(.primary)
                        .textCase(nil)
                        .accessibilityAddTraits(.isHeader)
                }
                Section {
                    ForEach(bots) { bot in
                        Button {
                            if draft.members.contains(bot.id) { draft.members.remove(bot.id) } else { draft.members.insert(bot.id) }
                            Haptics.selection()
                        } label: {
                            HStack(spacing: 12) {
                                BotAvatarView(bot: bot, size: 36, state: .idle, animated: false)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(bot.name).font(CompanionType.content.weight(.semibold)).foregroundStyle(Color.primary)
                                    let detail = [labels[bot.id], bot.title].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
                                    if !detail.isEmpty {
                                        Text(verbatim: detail).font(CompanionType.detail).foregroundStyle(Color.secondary)
                                    }
                                }
                                Spacer()
                                Image(systemName: draft.members.contains(bot.id) ? "checkmark.circle.fill" : "circle")
                                    .font(.system(size: 22))
                                    .foregroundStyle(draft.members.contains(bot.id) ? MausPalette.color(bot.color) : Color.secondary.opacity(0.4))
                            }
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(draft.members.contains(bot.id) ? .isSelected : [])
                    }
                }
                header: { Text(verbatim: AgentDirectory.title).textCase(nil) }
            }
            .disabled(creating)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                        .disabled(creating)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Create") {
                        let ordered = bots.map(\.id).filter(draft.members.contains)
                        guard !creating, !ordered.isEmpty, ordered.count == draft.members.count else { return }
                        let revision = session.clientRevision
                        let name = draft.name
                        creating = true
                        Task {
                            if revision == session.clientRevision, draft.members == Set(ordered),
                               draft.members.isSubset(of: bots.map(\.id)),
                               let room = await session.createRoom(name: name, memberIds: ordered),
                               revision == session.clientRevision {
                                Haptics.success()
                                created(room)
                            }
                            creating = false
                        }
                    }
                    .disabled(draft.members.isEmpty || creating || !draft.members.isSubset(of: visibleIDs))
                }
            }
        }
        .onChange(of: visibleIDs) { _, ids in draft.retainVisibleMembers(ids) }
        .presentationDetents([.medium, .large])
        .interactiveDismissDisabled(creating)
        .presentationDragIndicator(.visible)
    }
}
