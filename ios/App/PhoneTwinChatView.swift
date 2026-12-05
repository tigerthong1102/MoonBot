import LocalAuthentication
import CompanionCore
import SwiftUI

struct PhoneTwinChatView: View {
    @State private var unlocked = false
    @State private var authContext: LAContext?
    @State private var unlockFailed = false
    @State private var chat: PhoneTwinChat?
    @State private var draft = ""
    @State private var replyTo: UUID?
    @State private var failed = false
    @Environment(\.scenePhase) private var phase

    var body: some View {
        Form {
            Text("This chat stays on your phone. Answer a question in the chat, approve that lesson, then send the same question to recall it.", tableName: "PhoneTwin")
            if !unlocked {
                Button {
                    Task { await unlock() }
                } label: { Text("Unlock chat", tableName: "PhoneTwin") }
                .disabled(authContext != nil)
                if unlockFailed { Text("Unlock with your phone credentials to continue.", tableName: "PhoneTwin") }
            }
            if failed && unlocked {
                Text("Could not read or save this chat.", tableName: "PhoneTwin")
                Button { load() } label: { Text("Retry", tableName: "PhoneTwin") }
            }
            if unlocked, phase == .active, let chat {
                ForEach(chat.entries) { entry in
                    Section {
                        if let id = entry.replyTo, let question = chat.entries.first(where: { $0.id == id }) {
                            Text(verbatim: question.text).font(.headline)
                        }
                        Text(verbatim: entry.text)
                        if PhoneTwinChat.isQuestion(entry) {
                            Button { replyTo = entry.id } label: { Text("Answer this question", tableName: "PhoneTwin") }
                        }
                        if chat.lesson(for: entry) != nil {
                            Button { update { $0.approve(entry.id, enabled: !entry.approved) } } label: {
                                if entry.approved { Text("Withdraw lesson", tableName: "PhoneTwin") }
                                else { Text("Approve lesson", tableName: "PhoneTwin") }
                            }
                        } else if let answer = chat.reply(to: entry) {
                            LabeledContent { Text(verbatim: answer) } label: { Text("AI Twin", tableName: "PhoneTwin") }
                        }
                        Button(role: .destructive) { update { $0.remove(entry.id) } } label: {
                            Text("Delete message", tableName: "PhoneTwin")
                        }
                    }
                }
                if chat.entries.count == 100 { Text("Delete a message to continue.", tableName: "PhoneTwin") }
                if let id = replyTo, let question = chat.entries.first(where: { $0.id == id }) {
                    Text(verbatim: question.text)
                    Button { replyTo = nil } label: { Text("Cancel reply", tableName: "PhoneTwin") }
                }
                TextField(text: $draft, axis: .vertical) { Text("Message", tableName: "PhoneTwin") }
                Button {
                    let target = chat.entries.first(where: { $0.id == replyTo })?.id
                    if update({ _ = $0.send(draft, replyingTo: target) }) { draft = ""; replyTo = nil }
                } label: { Text("Send", tableName: "PhoneTwin") }
                .disabled(chat.entries.count >= 100 || draft.utf16.count > 2000 || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .privacySensitive()
        .navigationTitle(Text("On-device AI Twin", tableName: "PhoneTwin"))
        .onChange(of: phase) { _, next in
            if next == .background { lock() }
        }
        .onDisappear { lock() }
    }

    @MainActor private func unlock() async {
        let context = LAContext()
        authContext = context
        let reason = AppLanguage.message(LocalizedStringResource("Unlock chat", table: "PhoneTwin"))
        do {
            let allowed = try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)
            guard authContext === context else { return }
            unlocked = allowed
            unlockFailed = !allowed
            if allowed { load() }
        } catch { if authContext === context { unlockFailed = true } }
        if authContext === context { authContext = nil }
    }

    private func lock() {
        authContext?.invalidate()
        authContext = nil
        unlocked = false
        chat = nil
        draft = ""
        replyTo = nil
    }

    private func location() throws -> URL {
        var directory = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appendingPathComponent("PhoneTwin", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try directory.setResourceValues(values)
        return directory.appendingPathComponent("chat.json")
    }

    private func load() {
        do {
            let url = try location()
            do { chat = try JSONDecoder().decode(PhoneTwinChat.self, from: Data(contentsOf: url)) }
            catch let error as CocoaError where error.code == .fileReadNoSuchFile { chat = PhoneTwinChat() }
            failed = false
        } catch { chat = nil; failed = true }
    }

    @discardableResult private func update(_ change: (inout PhoneTwinChat) -> Void) -> Bool {
        guard var next = chat else { return false }
        do {
            change(&next)
            try JSONEncoder().encode(next).write(to: location(), options: [.atomic, .completeFileProtection])
            chat = next
            failed = false
            return true
        } catch { failed = true; return false }
    }
}
