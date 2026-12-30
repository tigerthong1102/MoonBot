// Modified for StartupBot; original copyright and license retained.
import SwiftUI
import CompanionCore

struct QueuedSendRow: View {
    let send: QueuedSend
    let onCancel: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "arrow.turn.down.right")
                .font(CompanionType.detail.weight(.semibold))
                .foregroundStyle(Color.secondary)

            Group {
                if send.text.isEmpty { Text("Queued item", tableName: "NativeFileReview") }
                else { Text(verbatim: send.text) }
            }
                .font(CompanionType.content)
                .foregroundStyle(Color.primary)
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)

            Button(action: onCancel) {
                Image(systemName: "trash")
                    .font(CompanionType.content)
                    .foregroundStyle(Color.secondary)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Delete this queued message")
        }
        .padding(.leading, 12)
        .padding(.trailing, 6)
        .padding(.vertical, 6)
        .background(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .fill(Color.secondary.opacity(0.14))
        )
    }
}

struct SteerQueueButton: View {
    let count: Int
    let isSteering: Bool
    let onSteer: () -> Void

    var body: some View {
        Button(action: onSteer) {
            HStack(spacing: 6) {
                if isSteering {
                    ProgressView().controlSize(.mini)
                    Text("Steering…")
                } else {
                    Image(systemName: "arrow.turn.down.right").accessibilityHidden(true)
                    Text("Steer")
                }
                if count > 1 { Text(verbatim: "(\(count.formatted()))") }
            }
            .font(CompanionType.content.weight(.medium))
            .foregroundStyle(Color.primary)
            .padding(.horizontal, 12)
            .frame(minHeight: 44)
            .background(Capsule().fill(Color.secondary.opacity(isSteering ? 0.12 : 0.22)))
        }
        .buttonStyle(.plain)
        .disabled(isSteering)
        .accessibilityIdentifier("steer-queue")
    }
}
