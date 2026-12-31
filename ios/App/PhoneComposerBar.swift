import SwiftUI

struct PhoneComposerBar<Leading: View>: View {
    @Environment(\.colorScheme) private var scheme
    @Binding var draft: String
    let focused: FocusState<Bool>.Binding
    let prefix: String
    let sending: Bool
    let capturing: Bool
    let starting: Bool
    let editable: Bool
    let canSend: Bool
    let canDictate: Bool
    let cancel: () -> Void
    let dictate: () -> Void
    let send: () -> Void
    @ViewBuilder let leading: () -> Leading

    var body: some View {
        HStack(alignment: .bottom, spacing: CompanionSpacing.tight) {
            leading()
            if focused.wrappedValue {
                Button { focused.wrappedValue = false } label: {
                    Image(systemName: "keyboard.chevron.compact.down")
                        .frame(width: CompanionSpacing.tapTarget, height: CompanionSpacing.tapTarget)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel(Text("Hide keyboard", tableName: "ChiefAvatar"))
            }
            TextField("Message", text: $draft,
                      prompt: Text("Message").foregroundStyle(Color.primary.opacity(0.72)), axis: .vertical)
                .lineLimit(1...5).font(.body)
                .frame(minHeight: CompanionSpacing.tapTarget)
                .disabled(sending || capturing || !editable)
                .focused(focused)
                .accessibilityIdentifier(prefix == "direct-chat" ? "direct-chat-draft" : "plus-chat-message")
            if sending {
                ProgressView()
                Button("Cancel", action: cancel).frame(minHeight: CompanionSpacing.tapTarget)
            } else {
                Button {
                    focused.wrappedValue = false
                    dictate()
                } label: {
                    Image(systemName: capturing ? "stop.fill" : "mic")
                        .opacity(starting ? 0 : 1)
                        .overlay { if starting { ProgressView().controlSize(.small) } }
                        .frame(width: CompanionSpacing.tapTarget, height: CompanionSpacing.tapTarget)
                        .contentShape(Rectangle())
                }
                .disabled(!canDictate && !capturing)
                .accessibilityLabel(capturing ? "Stop dictation" : "Start dictation")
                .accessibilityIdentifier(prefix + "-mic")
                Button(action: send) {
                    Image(systemName: "arrow.up")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(canSend ? Color.white : Color.secondary)
                        .frame(width: 34, height: 34)
                        .background(Circle().fill(canSend ? Color.accentColor : Color.secondary.opacity(0.16)))
                        .frame(width: CompanionSpacing.tapTarget, height: CompanionSpacing.tapTarget)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text("Send"))
                .disabled(!canSend)
                .accessibilityIdentifier(prefix + "-send")
            }
        }
        .padding(.leading, focused.wrappedValue ? CompanionSpacing.tight : CompanionSpacing.row)
        .padding(.trailing, CompanionSpacing.tight)
        .padding(.vertical, 3)
        .background(Color(uiColor: .systemBackground), in: RoundedRectangle(cornerRadius: 26))
        .overlay {
            RoundedRectangle(cornerRadius: 26).strokeBorder(
                focused.wrappedValue ? Color.accentColor.opacity(0.55) : Color.secondary.opacity(scheme == .dark ? 0.42 : 0.24))
                .allowsHitTesting(false)
        }
    }
}
