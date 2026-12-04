import CompanionCore
import SwiftUI

private func reviewText(_ key: LocalizedStringKey) -> Text {
    Text(key, tableName: "StartupBotMobile")
}

struct ReviewEntry: View {
    static let transferWarning = "Copies sent to other devices may remain. Tasks already sent may continue and incur charges. This cannot be undone."

    static var gateway: Connection? {
        guard Bundle.main.object(forInfoDictionaryKey: "StartupBotAccountReview") as? String == "review-v1"
        else { return nil }
        return MobileChatButton.configuredConnection
    }

    let origin: URL
    let revision: UUID
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var phase
    @State private var available = false
    @State private var showing = false

    var body: some View {
        Section {
            if available || showing {
                Button(role: .destructive) { showing = true } label: { reviewText("Request account deletion") }
                    .sheet(isPresented: $showing) { ReviewForm(origin: origin, revision: revision) }
            }
            if let gateway = Self.gateway {
                ReviewLookupLink(gateway: gateway)
                    .task(id: phase) {
                        available = false
                        guard phase == .active else { return }
                        do {
                            _ = try await AccountReview.preflight(session.reviewClient(revision), at: origin)
                            _ = try session.reviewClient(revision)
                            available = true
                        } catch {
                            if !Task.isCancelled { available = false }
                        }
                    }
            }
        }
    }
}

private struct PendingReview: View {
    let id: UUID
    var body: some View {
        Section {
            reviewText("Review pending. Gateway access was revoked and active chats were removed. Account deletion is not complete.")
            reviewText("Reference for support")
            Text(verbatim: id.uuidString).textSelection(.enabled)
            reviewText("Keep your private receipt for status checks. The reference alone cannot retrieve the status.")
        }
    }
}

struct ReviewLookupLink: View {
    let gateway: Connection
    @EnvironmentObject private var session: Session
    @State private var showing = false

    var body: some View {
        Button { showing = true } label: { reviewText("Check a deletion receipt") }
            .sheet(isPresented: $showing) { ReviewLookup(gateway: gateway).id(session.clientRevision) }
    }
}

private struct ReviewLookup: View {
    let gateway: Connection
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @State private var receipt = ""
    @State private var pending: UUID?
    @State private var failed = false
    @State private var lookup: Task<Void, Never>?

    var body: some View {
        NavigationStack {
            Form {
                if let pending { PendingReview(id: pending) }
                else {
                    Text(verbatim: gateway.baseURL?.host ?? "")
                    SecureField(text: $receipt) { reviewText("Private receipt") }
                        .textInputAutocapitalization(.never).autocorrectionDisabled().disabled(lookup != nil)
                    Button {
                        guard lookup == nil else { return }
                        let value = receipt
                        failed = false
                        lookup = Task { @MainActor in
                            let result = try? await AccountReview.lookup(gateway, receipt: value)
                            guard !Task.isCancelled else { return }
                            pending = result
                            failed = result == nil
                            receipt = ""
                            lookup = nil
                        }
                    } label: { reviewText("Check status") }
                    .disabled(lookup != nil || !AccountReview.validReceipt(receipt))
                    if lookup != nil { ProgressView() }
                    if failed { reviewText("Status unknown. Check the receipt and try later. Do not assume the request failed.") }
                }
            }
            .toolbar { Button("Done") { dismiss() } }
            .privacySensitive().opacity(phase == .active ? 1 : 0)
            .onChange(of: phase) { _, next in if next == .background { clear() } }
            .onDisappear { clear() }
        }
    }

    private func clear() {
        lookup?.cancel()
        lookup = nil
        receipt = ""
        pending = nil
        failed = false
    }
}

private struct ReviewForm: View {
    let origin: URL
    let revision: UUID
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @State private var scope: AccountReview.Scope?
    @State private var receipt: String?
    @State private var recorded = false
    @State private var copy = ""
    @State private var code = ""
    @State private var confirming = false
    @State private var submission = AccountReview.Submission.ready
    @State private var failed = false
    @State private var work: Task<Void, Never>?

    var body: some View {
        NavigationStack {
            Form {
                if case .pending(let id) = submission {
                    PendingReview(id: id)
                    Button {
                        guard (try? session.reviewClient(revision)) != nil else { return }
                        dismiss()
                        session.signOut()
                    } label: { reviewText("Remove this connection from this phone") }
                } else if submission == .sending {
                    ProgressView { reviewText("Sending the request. If you leave, check your saved receipt before taking any further action.") }
                } else if submission == .unknown {
                    reviewText("Status unknown. The request may have been accepted. Do not submit it again while the outcome is unclear.")
                    reviewText("Unconfirmed charges, including charges on your own provider key, can block submission. Keep the original session and provider connection if available. Contact support if you lost access.")
                    reviewText("Check your saved receipt before another request. Open Check a deletion receipt in Settings or on the email sign-in screen.")
                    if let gateway = ReviewEntry.gateway { ReviewLookupLink(gateway: gateway) }
                } else if let scope {
                    Section {
                        Text(verbatim: origin.host ?? "")
                        reviewText("Email hint from the last check. It may match multiple addresses or change. Stop if you are unsure which account is active.")
                        Text(verbatim: scope.hint)
                        reviewText("Export first and resolve any credit. Confirmation permanently removes active gateway chats and schedules and ends gateway sessions. The account still needs external review.")
                        reviewText(LocalizedStringKey(ReviewEntry.transferWarning))
                        reviewText("Shared messages, files, copies sent to other devices, backups and financial records may remain. Disconnect linked apps and cancel store subscriptions separately.")
                        reviewText("Unconfirmed charges, including charges on your own provider key, can block submission. Keep the original session and provider connection if available. Contact support if you lost access.")
                    }
                    if let receipt {
                        challenge(receipt)
                    } else {
                        reviewText("A code will be sent to the verified email. Keep it private. Starting again replaces the previous challenge.")
                        Button { submit(scope, final: false) } label: { reviewText("Send email code") }
                    }
                    if failed { reviewText("Could not verify this step. Check your connection, account and outstanding charges before trying again.") }
                    if work != nil { ProgressView() }
                } else if failed {
                    reviewText("Could not verify this step. Check your connection, account and outstanding charges before trying again.")
                } else { ProgressView() }
            }
            .disabled(work != nil)
            .navigationTitle(reviewText("Request account deletion"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Done") { dismiss() } }
            .privacySensitive().opacity(phase == .active && session.clientRevision == revision ? 1 : 0)
            .task(id: phase) {
                guard phase == .active, submission == .ready else { return }
                let fresh = try? await AccountReview.preflight(session.reviewClient(revision), at: origin)
                guard !Task.isCancelled, (try? session.reviewClient(revision)) != nil else { return }
                scope = fresh
                failed = fresh == nil
            }
            .onChange(of: session.clientRevision) { _, _ in clear(); dismiss() }
            .onChange(of: phase) { _, next in
                if next == .background {
                    if submission == .ready {
                        work?.cancel()
                        work = nil
                    }
                    scope = nil
                    confirming = false
                    copy = ""
                    code = ""
                }
            }
            .onDisappear { clear() }
        }
    }

    @ViewBuilder private func challenge(_ receipt: String) -> some View {
        Section {
            reviewText("Save this private receipt outside the app before continuing. Anyone with it can check status after sign-out. Closing this form discards the local copy.")
            if !recorded {
                Text(verbatim: receipt).font(.body.monospaced()).textSelection(.enabled)
                Button { recorded = true } label: { reviewText("I saved my receipt") }
            } else {
                SecureField(text: $copy) { reviewText("Re-enter your private receipt") }
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                SecureField(text: $code) { reviewText("Eight-digit email code") }
                    .keyboardType(.numberPad).textContentType(.oneTimeCode)
                    .accessibilityHint(reviewText(LocalizedStringKey(ReviewEntry.transferWarning)))
                reviewText("Confirm within five minutes. If the response is lost, check the saved receipt from the email sign-in screen.")
                Button(role: .destructive) { confirming = true } label: { reviewText("Request account deletion") }
                    .accessibilityIdentifier("account-review-open-confirmation")
                    .disabled(copy != receipt || !AccountReview.validCode(code))
                    .confirmationDialog(reviewText("Permanently erase active gateway data and request external review?"),
                                        isPresented: $confirming, titleVisibility: .visible) {
                        Button(role: .destructive) {
                            guard let scope, copy == receipt, AccountReview.validCode(code) else { return }
                            submit(scope, final: true)
                        } label: { reviewText("Erase and request review") }
                    } message: {
                        reviewText(LocalizedStringKey(ReviewEntry.transferWarning))
                    }
            }
        }
    }

    private func submit(_ expected: AccountReview.Scope, final: Bool) {
        guard work == nil, phase == .active, submission == .ready else { return }
        let saved = copy, otp = code
        failed = false
        work = Task { @MainActor in
            defer { if !Task.isCancelled { work = nil } }
            do {
                let fresh = try await AccountReview.preflight(session.reviewClient(revision), at: origin)
                let client = try session.reviewClient(revision)
                guard fresh == expected, scope == expected, phase == .active else { throw CancellationError() }
                if final {
                    guard submission.begin() else { return }
                    copy = ""
                    code = ""
                    receipt = nil
                    let id = try await AccountReview.confirm(client, at: origin, scope: expected, receipt: saved, code: otp)
                    _ = try session.reviewClient(revision)
                    submission.finish(id)
                } else {
                    let value = try await AccountReview.start(client, at: origin, scope: expected)
                    _ = try session.reviewClient(revision)
                    receipt = value
                }
            } catch {
                if !Task.isCancelled {
                    submission.finish(nil)
                    scope = nil
                    failed = true
                }
            }
        }
    }

    private func clear() {
        work?.cancel()
        work = nil
        scope = nil
        receipt = nil
        copy = ""
        code = ""
        confirming = false
    }
}
