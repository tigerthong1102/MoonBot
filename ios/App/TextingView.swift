import MessageUI
import SwiftUI

struct TextingView: View {
    private enum Sheet: Identifiable {
        case link, challengeCode, contactCode, mailboxCode, compose(TextingMessage)

        var id: Int {
            switch self {
            case .link: 0
            case .challengeCode: 1
            case .contactCode: 2
            case .mailboxCode: 3
            case .compose: 4
            }
        }
    }

    @Environment(\.locale) private var locale
    @Environment(\.openURL) private var openURL
    @State private var sheet: Sheet?
    @State private var input = TextingLinkInput(locale: .current)
    @State private var request: TextingChallenge?
    @State private var contact: String?
    @State private var mailbox: String?
    @State private var notice: LocalizedStringKey?

    var body: some View {
        List {
            Section {
                VStack(spacing: 12) {
                    Image(systemName: "bubble.left.and.bubble.right.fill")
                        .font(.largeTitle).foregroundStyle(.green).accessibilityHidden(true)
                    Text("Text your bot in iMessage", tableName: "Texting")
                        .font(.title2.bold()).multilineTextAlignment(.center)
                    Text("Link the number or Apple ID email you use in Messages. Open Settings → Account → Texting on the bot’s Mac to finish.", tableName: "Texting")
                        .font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
                    Button {
                        input = TextingLinkInput(locale: locale, destination: contact ?? "")
                        request = nil
                        notice = nil
                        sheet = .link
                    } label: {
                        Text("Link your phone", tableName: "Texting").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .accessibilityIdentifier("texting.link")
                }
                .frame(maxWidth: .infinity).padding(.vertical, 10)
            }
            if let request {
                Section {
                    LabeledContent { Text(verbatim: request.address).textSelection(.enabled) } label: {
                        Text("Send from", tableName: "Texting")
                    }
                    LabeledContent { Text(verbatim: request.destination).textSelection(.enabled) } label: {
                        Text("Bot address", tableName: "Texting")
                    }
                    Text(verbatim: request.code).font(.title3.monospaced()).textSelection(.enabled)
                    if request.requiresCarrierConsent {
                        Toggle(isOn: $input.carrierApproved) {
                            Text("I agree to SMS or RCS replies and possible charges. Check that the Mac shows this exact phrase.", tableName: "Texting")
                        }
                        .accessibilityIdentifier("texting.scan.carrier")
                    }
                    Button {
                        guard let message = input.reviewedMessage(request) else { notice = "expired"; return }
                        input.carrierApproved = false
                        compose(message)
                    } label: { Text("Review verification message", tableName: "Texting") }
                    .disabled(request.requiresCarrierConsent && !input.carrierApproved)
                } footer: {
                    Text("Check the address and send only as a blue iMessage. Verify on the Mac, then enable replies for this chat.", tableName: "Texting")
                }
            }
            if let notice {
                Section {
                    Text(notice, tableName: "Texting").font(.subheadline)
                        .accessibilityIdentifier("texting.notice")
                }
            }
            Section {
                Button {
                    if let contact { compose(.chat(contact)) } else { sheet = .contactCode }
                } label: {
                    LabeledContent {
                        if let contact { Text(verbatim: contact) }
                    } label: {
                        Label { Text(verbatim: "iMessage") } icon: { Image(systemName: "message.fill") }
                    }
                }
                .accessibilityIdentifier("texting.contact.imessage")
                if contact != nil {
                    Button { sheet = .contactCode } label: { Text("Scan another iMessage contact", tableName: "Texting") }
                }
                Button {
                    if let mailbox, let url = TextingAddress.mailboxURL(mailbox) {
                        openURL(url) { opened in if !opened { notice = "mailUnavailable" } }
                    } else {
                        sheet = .mailboxCode
                    }
                } label: {
                    LabeledContent {
                        if let mailbox { Text(verbatim: mailbox) }
                    } label: {
                        Label { Text("Email", tableName: "Texting") } icon: { Image(systemName: "envelope.fill") }
                    }
                }
                .accessibilityIdentifier("texting.contact.mail")
                if mailbox != nil {
                    Button { sheet = .mailboxCode } label: { Text("Scan another mailbox", tableName: "Texting") }
                }
            } header: {
                Text("Contact", tableName: "Texting")
            } footer: {
                Text("Scan the iMessage contact or mailbox QR code on the bot’s Mac. You can review the address before writing. Only a routine you enable can wake the bot for new mail.", tableName: "Texting")
            }
        }
        .navigationTitle(Text("Texting", tableName: "Texting"))
        .navigationBarTitleDisplayMode(.inline)
        .sheet(item: $sheet) { destination in
            switch destination {
            case .link:
                TextingLinkForm(input: $input, onCancel: { sheet = nil }, onRequest: { message in
                    input.carrierApproved = false
                    compose(message)
                }, onScan: { sheet = .challengeCode })
            case .challengeCode:
                PairingScannerSheet(validationTable: "Texting", scannerUnavailableHelp: Text("Enter the nine digits after SB- shown on the Mac. Send only as a blue iMessage.", tableName: "Texting")) { value in
                    guard let parsed = TextingChallenge.parse(value) else { return "Invalid or expired iMessage code" }
                    guard input.permits(parsed) else { return "Address mismatch" }
                    input.carrierApproved = false
                    request = parsed
                    notice = nil
                    return nil
                }
            case .contactCode:
                PairingScannerSheet(validationTable: "Texting", scannerUnavailableHelp: contactScannerHelp) { value in
                    guard let address = TextingAddress.botContact(from: value) else { return "Invalid iMessage contact" }
                    contact = address
                    notice = nil
                    return nil
                }
            case .mailboxCode:
                PairingScannerSheet(validationTable: "Texting", scannerUnavailableHelp: contactScannerHelp) { value in
                    guard let address = TextingAddress.mailbox(from: value) else { return "Invalid email address" }
                    mailbox = address
                    notice = nil
                    return nil
                }
            case let .compose(message):
                TextingComposer(message: message) { result in
                    sheet = nil
                    if result == .failed { notice = "failed" }
                    guard result == .sent else { return }
                    switch message {
                    case .manual, .verify:
                        input.digits = ""
                        contact = message.recipient
                        request = nil
                        notice = "submitted"
                    case .chat: break
                    }
                }
            }
        }
    }

    private var contactScannerHelp: Text {
        Text("Scan the code with the iPhone Camera app, or copy the address from the bot’s Mac.", tableName: "Texting")
    }

    private func compose(_ message: TextingMessage) {
        guard MFMessageComposeViewController.canSendText() else {
            sheet = nil
            notice = "unavailable"
            return
        }
        notice = nil
        sheet = .compose(message)
    }
}

private struct TextingLinkForm: View {
    @Environment(\.locale) private var locale
    @Binding var input: TextingLinkInput
    let onCancel: () -> Void
    let onRequest: (TextingMessage) -> Void
    let onScan: () -> Void
    @FocusState private var field: Field?
    private enum Field { case country, sender, bot, code }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if input.useEmail {
                        Text("What’s your Apple ID email?", tableName: "Texting").font(.title2.bold())
                    } else {
                        Text("What’s your number?", tableName: "Texting").font(.title2.bold())
                    }
                    HStack {
                        if !input.useEmail {
                            TextField(text: $input.countryCode) { Text("Country code", tableName: "Texting") }
                                .keyboardType(.phonePad).frame(width: 72).focused($field, equals: .country)
                                .accessibilityLabel(Text("Country code", tableName: "Texting"))
                                .accessibilityIdentifier("texting.country")
                            Divider()
                        }
                        TextField(text: $input.sender) { Text("Send from", tableName: "Texting") }
                            .keyboardType(input.useEmail ? .emailAddress : .phonePad)
                            .textContentType(input.useEmail ? .emailAddress : .telephoneNumber)
                            .focused($field, equals: .sender)
                            .accessibilityIdentifier("texting.sender")
                    }
                    TextField(text: $input.destination) { Text("Bot’s iMessage address", tableName: "Texting") }
                        .keyboardType(.phonePad).focused($field, equals: .bot)
                        .accessibilityIdentifier("texting.bot")
                    TextField(text: $input.digits) { Text(verbatim: "SB-•••••••••") }
                        .keyboardType(.numberPad).focused($field, equals: .code)
                        .accessibilityLabel(Text("Pairing code", tableName: "Texting"))
                        .accessibilityIdentifier("texting.code")
                    Button {
                        field = nil
                        input.switchAddressType()
                    } label: {
                        if input.useEmail { Text("Use a phone number instead", tableName: "Texting") }
                        else { Text("Use an Apple ID email instead", tableName: "Texting") }
                    }
                    .accessibilityIdentifier("texting.switch")
                } footer: {
                    Text("Enter the nine digits after SB- shown on the Mac. Send only as a blue iMessage.", tableName: "Texting")
                }
                Section {
                    Link(destination: TextingPolicy.terms.url(locale: locale)) { Text("Terms", tableName: "Texting") }
                        .accessibilityIdentifier("texting.terms")
                    Link(destination: TextingPolicy.privacy.url(locale: locale)) { Text("Privacy Policy", tableName: "Texting") }
                        .accessibilityIdentifier("texting.privacy")
                    Toggle(isOn: $input.accepted) {
                        Text("I agree to the Terms and have read the Privacy Policy.", tableName: "Texting")
                    }
                    .accessibilityIdentifier("texting.consent")
                    if let phrase = input.carrierPhrase {
                        Text(verbatim: phrase).font(.body.monospaced()).accessibilityIdentifier("texting.phrase")
                        Toggle(isOn: $input.carrierApproved) {
                            Text("I agree to SMS or RCS replies and possible charges. Check that the Mac shows this exact phrase.", tableName: "Texting")
                        }
                        .disabled(!input.accepted)
                        .accessibilityIdentifier("texting.carrier")
                    }
                } footer: {
                    Text("Message and data rates may apply. Reply STOP to end automatic replies.", tableName: "Texting")
                }
                Section {
                    Button {
                        if let message = input.manualMessage { onRequest(message) }
                    } label: {
                        Text("Review verification message", tableName: "Texting")
                    }
                    .disabled(input.manualMessage == nil)
                    .accessibilityIdentifier("texting.request")
                    Button(action: onScan) { Text("Scan the Mac’s QR code instead", tableName: "Texting") }
                        .disabled(!input.accepted)
                        .accessibilityIdentifier("texting.scan")
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .navigationTitle(Text("Link your phone", tableName: "Texting"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", action: onCancel) }
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button("Done") { field = nil }
                }
            }
        }
    }
}

private struct TextingComposer: UIViewControllerRepresentable {
    let message: TextingMessage
    let completion: (MessageComposeResult) -> Void

    final class Coordinator: NSObject, MFMessageComposeViewControllerDelegate {
        let completion: (MessageComposeResult) -> Void
        init(completion: @escaping (MessageComposeResult) -> Void) { self.completion = completion }

        func messageComposeViewController(_ controller: MFMessageComposeViewController, didFinishWith result: MessageComposeResult) {
            completion(result)
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(completion: completion) }

    func makeUIViewController(context: Context) -> MFMessageComposeViewController {
        let controller = MFMessageComposeViewController()
        controller.messageComposeDelegate = context.coordinator
        controller.recipients = [message.recipient]
        controller.body = message.body
        return controller
    }

    func updateUIViewController(_ controller: MFMessageComposeViewController, context: Context) {}
}
