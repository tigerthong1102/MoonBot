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
    @Environment(\.dynamicTypeSize) private var typeSize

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
        if task.unread == true {
            status("Unread", icon: "circle.fill", color: .accentColor)
        }
        if task.createdAt > 0 || task.openedBy != nil {
            HStack(alignment: .firstTextBaseline, spacing: 5) {
                if task.createdAt > 0 {
                    Text(RelativeStamp.list(task.createdAt))
                }
                if let opener = task.openedBy {
                    if task.createdAt > 0 { Text("·").accessibilityHidden(true) }
                    Text("opened by \(opener.name)")
                }
            }
            .font(CompanionType.detail)
            .foregroundStyle(Color.primary.opacity(0.68))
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
                        .font(CompanionType.content.weight(task.unread == true ? .semibold : .regular))
                        .foregroundStyle(Color.primary)
                        .lineLimit(typeSize.isAccessibilitySize ? nil : 2)
                }

                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline, spacing: 12) { details }
                        .fixedSize(horizontal: true, vertical: false)
                    VStack(alignment: .leading, spacing: 4) { details }
                }
                .fixedSize(horizontal: false, vertical: true)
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
