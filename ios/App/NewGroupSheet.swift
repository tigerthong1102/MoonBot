// Modified for StartupBot; original copyright and license retained.
import SwiftUI
import CompanionCore

struct NewGroupSheet: View {
    let created: (Room) -> Void
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var members = Set<String>()
    @State private var creating = false

    private var bots: [Bot] { session.state.bots.filter { $0.hidden != true } }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    TextField("Group name (optional)", text: $name)
                        .autocorrectionDisabled()
                } header: {
                    Text("New group")
                        .font(CompanionType.title)
                        .foregroundStyle(.primary)
                        .textCase(nil)
                        .accessibilityAddTraits(.isHeader)
                }
                Section("Bots") {
                    ForEach(bots) { bot in
                        Button {
                            if members.contains(bot.id) { members.remove(bot.id) } else { members.insert(bot.id) }
                            Haptics.selection()
                        } label: {
                            HStack(spacing: 12) {
                                BotAvatarView(bot: bot, size: 36, state: .idle, animated: false)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(bot.name).font(CompanionType.content.weight(.semibold)).foregroundStyle(Color.primary)
                                    if !bot.title.isEmpty {
                                        Text(bot.title).font(CompanionType.detail).foregroundStyle(Color.secondary)
                                    }
                                }
                                Spacer()
                                Image(systemName: members.contains(bot.id) ? "checkmark.circle.fill" : "circle")
                                    .font(.system(size: 22))
                                    .foregroundStyle(members.contains(bot.id) ? MausPalette.color(bot.color) : Color.secondary.opacity(0.4))
                            }
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Create") {
                        creating = true
                        Task {
                            let ordered = bots.map(\.id).filter(members.contains)
                            if let room = await session.createRoom(name: name, memberIds: ordered) {
                                Haptics.success()
                                created(room)
                            }
                            creating = false
                        }
                    }
                    .disabled(members.isEmpty || creating)
                }
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }
}
