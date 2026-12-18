// Modified for StartupBot; original copyright and license retained.
import CompanionCore
import SwiftUI

extension BotTask {
    var localizedDisplayTitle: String {
        displayTitle(untitled: AppLanguage.message("Untitled thread"))
    }
}

extension Bot {
    func localizedThreadGroups(matching query: String) -> [BotThreadGroup] {
        threadGroups(matching: query, untitled: AppLanguage.message("Untitled thread"))
    }
}

struct BotThreadRow: View {
    let task: BotTask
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

    @ViewBuilder private var status: some View {
        if let runtime {
            Label(runtime.title, systemImage: runtime.icon)
                .foregroundStyle(runtime.color)
        }
        if task.unread == true {
            Label("Unread", systemImage: "circle.fill")
                .foregroundStyle(Color.accentColor)
        }
    }

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 5) {
                    if task.archivedAt != nil {
                        Image(systemName: "archivebox").accessibilityLabel(Text("Archived", tableName: "StartupBotMobile"))
                    } else if task.pinned == true {
                        Image(systemName: "pin.fill").accessibilityLabel(Text("Pinned"))
                    }
                    Text(verbatim: task.localizedDisplayTitle)
                        .font(.body.weight(task.unread == true ? .semibold : .regular))
                        .foregroundStyle(Color.primary)
                        .lineLimit(2)
                }

                if runtime != nil || task.unread == true {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 10) { status }.fixedSize(horizontal: true, vertical: false)
                        VStack(alignment: .leading, spacing: 4) { status }
                    }
                    .font(.caption.weight(.medium))
                }

                HStack(spacing: 5) {
                    if task.createdAt > 0 {
                        Text(RelativeStamp.list(task.createdAt))
                    }
                    if let opener = task.openedBy {
                        if task.createdAt > 0 { Text("·") }
                        Text("opened by \(opener.name)")
                    }
                }
                .font(.caption)
                .foregroundStyle(Color.secondary)
                .lineLimit(2)
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            if selected {
                Image(systemName: "checkmark.circle.fill")
                    .foregroundStyle(Color.accentColor)
                    .accessibilityHidden(true)
            }
        }
        .padding(.vertical, 3)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}
