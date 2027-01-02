import CompanionCore
import SwiftUI
import UIKit

struct CompanyInputPrivacy: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 18, *) {
            content.writingToolsBehavior(.disabled)
        } else {
            content
        }
    }
}

struct CompanyRegistrationConflict {
    struct Field {
        let local: String
        let saved: String
    }

    private let scope: AccountWorkspaceScope
    private let owner: CompanyOwner
    private let companyID: String
    let legalName, number, authority, issuedOn: Field?

    init?(draft: CompanyRegistrationDraft, refreshed: CompanyRegistrationSnapshot,
          in scope: AccountWorkspaceScope, owner: CompanyOwner, companyID: String, paused: Bool) {
        let original = draft.snapshot.registration ?? .init()
        let edited = draft.value.trimmedForComparison
        guard draft.belongs(to: scope, owner: owner, companyID: companyID), refreshed.id == companyID,
              refreshed.revision > draft.snapshot.revision || (paused && refreshed == draft.snapshot),
              edited != original else { return nil }
        self.scope = scope
        self.owner = owner
        self.companyID = companyID
        let latest = refreshed.registration ?? .init()
        // An unchanged field could be private information the owner has since removed.
        func change(_ key: KeyPath<CompanyRegistration, String>) -> Field? {
            guard edited[keyPath: key] != original[keyPath: key] else { return nil }
            return Field(local: draft.value[keyPath: key], saved: latest[keyPath: key])
        }
        legalName = change(\.legalName)
        number = change(\.number)
        authority = change(\.authority)
        issuedOn = change(\.issuedOn)
    }

    func canReview(in scope: AccountWorkspaceScope, owner: CompanyOwner, company: CompanyRecord) -> Bool {
        self.scope == scope && self.owner == owner && companyID == company.id &&
            company.registrationAvailable == true && !company.revoked
    }
}

struct CompanyRegistrationEditor: View {
    @EnvironmentObject private var session: Session
    @EnvironmentObject private var home: ProviderHome
    @Environment(\.scenePhase) private var phase
    @Environment(\.dismiss) private var dismiss
    let company: CompanyRecord
    let title: String
    let owner: CompanyOwner
    let scope: AccountWorkspaceScope
    @Binding var refreshDirectory: Bool
    @Binding var pending: CompanyRegistrationDraft?
    let invalidateOwner: () -> Void

    private enum Failure { case load, changed, uncertain, unavailable }
    @State private var snapshot: CompanyRegistrationSnapshot?
    @State private var submission: CompanyRegistrationDraft.Submission?
    @State private var conflict: CompanyRegistrationConflict?
    @State private var draft = CompanyRegistration()
    @State private var verified = false
    @State private var saved = false
    @State private var paused = false
    @State private var failure: Failure?
    @State private var confirmingClear = false
    @State private var confirmingDiscard = false
    @State private var reloadOnDiscard = false
    @State private var saving = false
    @State private var request: Task<Void, Never>?
    @State private var ticket = UUID()
    @State private var editorID = UUID()
    @FocusState private var focused: String?

    private var current: Bool { session.companyWorkspaceScope == scope && phase == .active }
    private var busy: Bool { request != nil }
    private var readOnly: Bool { company.paused || paused }
    private var original: CompanyRegistration { snapshot?.registration ?? .init() }
    private var dirty: Bool { snapshot != nil && draft.trimmedForComparison != original }
    private var canSave: Bool {
        guard current, verified, !readOnly, !busy, let snapshot, let value = draft.normalized else { return false }
        return value != snapshot.registration
    }

    var body: some View {
        NavigationStack {
            Form {
                if current {
                    Text(verbatim: title).font(.headline)
                    if readOnly, dirty, let snapshot, snapshot.id == company.id {
                        CompanyDraftBackButton {
                            guard current, !busy, readOnly, dirty, self.snapshot == snapshot else { return }
                            dismissKeyboard()
                            pending = CompanyRegistrationDraft(identity: scope.identity, owner: owner, snapshot: snapshot,
                                                               value: draft, submission: submission)
                            refreshDirectory = true
                            dismiss()
                        }
                        .disabled(busy)
                        .accessibilityIdentifier("registration-keep-draft")
                    }
                    if let failure {
                        errorSection(failure)
                    } else if verified, let snapshot {
                        editor(snapshot)
                    }
                    if busy { ProgressView() }
                }
            }
            .privacySensitive()
            .scrollDismissesKeyboard(.immediately)
            .navigationTitle("Registration and license")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    Text("Registration and license")
                        .font(.subheadline.weight(.semibold))
                        .multilineTextAlignment(.center)
                        .lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: 170)
                }
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { leave(reload: false) }.disabled(saving)
                        .accessibilityIdentifier("registration-done")
                }
                if verified && !readOnly {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Save") {
                            guard canSave, let snapshot, let value = draft.normalized else { return }
                            dismissKeyboard()
                            run(.save(snapshot, value))
                        }
                        .disabled(!canSave)
                        .accessibilityIdentifier("registration-save")
                    }
                }
            }
        }
        .interactiveDismissDisabled(saving || dirty)
        .modifier(PairingLinkConfirmation(editorID: editorID))
        .alert(Text("Discard unsaved changes?", tableName: "StartupBotMobile"), isPresented: $confirmingDiscard) {
            Button(role: .destructive) {
                cancel()
                reset()
                if reloadOnDiscard { run(.read) } else { dismiss() }
            } label: { Text("Discard changes", tableName: "StartupBotMobile") }
            Button("Cancel", role: .cancel) {}
        }
        .alert("Clear the saved registration and license details?", isPresented: $confirmingClear) {
            Button("Clear", role: .destructive) {
                guard current, verified, !readOnly, !dirty, let snapshot, snapshot.registration != nil else { return }
                run(.save(snapshot, nil))
            }
            Button("Cancel", role: .cancel) {}
        } message: { Text(verbatim: title) }
        .onChange(of: dirty || saving, initial: true) { _, changed in
            home.setEditorDirty(changed, editorID: editorID)
        }
        .onAppear {
            if !readOnly, let entry = pending {
                pending = nil
                if entry.belongs(to: scope, owner: owner, companyID: company.id) {
                    snapshot = entry.snapshot
                    draft = entry.value
                    submission = entry.submission
                }
            }
        }
        .onChange(of: phase, initial: true) { _, next in
            if next == .active {
                if failure == nil || failure == .changed { run(.read) }
            } else {
                if saving { failure = .uncertain }
                verified = false
                confirmingClear = false
                confirmingDiscard = false
                cancel()
            }
        }
        .onDisappear {
            cancel()
            if dirty, let snapshot, session.companyWorkspaceIdentity == scope.identity {
                pending = CompanyRegistrationDraft(identity: scope.identity, owner: owner, snapshot: snapshot, value: draft,
                                                   submission: submission)
            }
            reset()
            home.setEditorDirty(false, editorID: editorID)
        }
    }

    @ViewBuilder private func editor(_ prior: CompanyRegistrationSnapshot) -> some View {
        if readOnly { Label("Paused", systemImage: "pause.circle") }
        Section {
            field("Legal name (required)", text: $draft.legalName, limit: 160, id: "registration-name", natural: true)
            field("Registration or license number", text: $draft.number, limit: 80, id: "registration-number")
            field("Issuing authority", text: $draft.authority, limit: 160, id: "registration-authority", natural: true)
            field("Issue date (YYYY-MM-DD)", text: $draft.issuedOn, limit: 10, id: "registration-date")
                .keyboardType(.asciiCapable)
            if !draft.validDate {
                Text("Enter a valid date in YYYY-MM-DD format.").foregroundStyle(.red)
                    .accessibilityIdentifier("registration-invalid-date")
            }
        } footer: {
            Text("These details are saved for this business only. The app does not send them to AI.")
        }
        .modifier(CompanyInputPrivacy())
        .disabled(busy || readOnly)
        if saved && !dirty { Label("Updated", systemImage: "checkmark").accessibilityIdentifier("registration-updated") }
        if prior.registration != nil && !readOnly {
            Button("Clear", role: .destructive) { confirmingClear = true }
                .disabled(busy || dirty)
                .accessibilityIdentifier("registration-clear")
        }
    }

    private func field(_ title: LocalizedStringKey, text: Binding<String>, limit: Int, id: String,
                       natural: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.subheadline.weight(.medium)).accessibilityHidden(true)
            TextField("", text: text)
                .focused($focused, equals: id)
                .submitLabel(.done)
                .onSubmit { dismissKeyboard() }
                .textFieldStyle(.roundedBorder)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
                .accessibilityLabel(Text(title))
                .accessibilityIdentifier(id)
            if !CompanyRegistration.validField(text.wrappedValue, limit: limit, natural: natural) {
                Text(verbatim: "\(text.wrappedValue.utf16.count)/\(limit)").font(.caption).foregroundStyle(.red)
            }
        }
    }

    @ViewBuilder private func errorSection(_ error: Failure) -> some View {
        switch error {
        case .load: Text("Couldn't load")
        case .changed:
            Text("Registration details changed. Refresh to review them.")
            if let conflict, conflict.canReview(in: scope, owner: owner, company: company) {
                if paused { Label("Paused", systemImage: "pause.circle") }
                Section {
                    comparison("Legal name (required)", conflict.legalName, id: "name")
                    comparison("Registration or license number", conflict.number, id: "number")
                    comparison("Issuing authority", conflict.authority, id: "authority")
                    comparison("Issue date (YYYY-MM-DD)", conflict.issuedOn, id: "date")
                }
                .modifier(CompanyInputPrivacy())
            }
        case .uncertain: Text("Could not confirm this action. Refresh and check the source before trying again.")
        case .unavailable: Text("Business profiles aren’t available for this account.")
        }
        Button("Refresh") { leave(reload: true) }.disabled(busy)
            .accessibilityIdentifier("registration-refresh")
    }

    @ViewBuilder private func comparison(_ label: LocalizedStringKey, _ field: CompanyRegistrationConflict.Field?, id: String) -> some View {
        if let field {
            VStack(alignment: .leading, spacing: 5) {
                Text(label).font(.subheadline.weight(.medium))
                Text("Private draft").font(.caption).foregroundStyle(.secondary)
                Text(verbatim: field.local.isEmpty ? "—" : field.local).textSelection(.enabled)
                    .accessibilityIdentifier("registration-draft-\(id)")
                Text("Updated").font(.caption).foregroundStyle(.secondary)
                Text(verbatim: field.saved.isEmpty ? "—" : field.saved).textSelection(.enabled)
                    .accessibilityIdentifier("registration-latest-\(id)")
            }
            .accessibilityElement(children: .contain)
        }
    }

    private func dismissKeyboard() {
        focused = nil
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }

    private func leave(reload: Bool) {
        guard !saving else { return }
        dismissKeyboard()
        if reload && (failure == .load || failure == .uncertain || (failure == .changed && conflict == nil)) {
            run(.read)
        } else if dirty {
            reloadOnDiscard = reload
            confirmingDiscard = true
        } else if reload {
            run(.read)
        } else {
            cancel()
            dismiss()
        }
    }

    private func reset() {
        verified = false
        conflict = nil
        snapshot = nil
        submission = nil
        draft = CompanyRegistration()
        saved = false
    }

    private func cancel() {
        ticket = UUID()
        conflict = nil
        request?.cancel()
        request = nil
        saving = false
    }

    private func run(_ action: CompanyRegistrationRequest) {
        guard current, !busy else { return }
        if case let .save(prior, _) = action {
            guard !readOnly, verified, prior == snapshot else { return }
            submission = nil
            saving = true
        } else {
            verified = false
        }
        let nonce = UUID()
        ticket = nonce
        conflict = nil
        failure = nil
        let presented: @MainActor @Sendable () -> Bool = { ticket == nonce && current }
        request = Task { @MainActor in
            defer {
                if ticket == nonce { request = nil; saving = false }
            }
            do {
                let result: CompanyRegistrationSnapshot
                var rejected = false
                do {
                    result = try await session.performCompanyRegistration(action, company: company, in: scope, owner: owner,
                        beforeSave: {
                            guard presented(), !Task.isCancelled else { throw CancellationError() }
                            submission = CompanyRegistrationDraft.Submission(action, ticket: nonce, scope: scope, owner: owner)
                        }, whilePresented: presented)
                } catch APIError.status(code: 409, message: let reason) where saving && dirty &&
                        (reason == "opc_changed" || reason == "opc_paused") {
                    if submission?.ticket == nonce { submission = nil }
                    guard presented() else { return }
                    // A rejected write does not authorize showing private fields. Verify again by reading only.
                    rejected = true
                    saving = false
                    verified = false
                    paused = reason == "opc_paused"
                    if paused { refreshDirectory = true }
                    result = try await session.performCompanyRegistration(.read, company: company, in: scope,
                                                                          owner: owner, whilePresented: presented)
                }
                guard presented() else { return }
                var confirmed = saving
                if !saving, let snapshot, dirty || submission != nil {
                    let local = CompanyRegistrationDraft(identity: scope.identity, owner: owner, snapshot: snapshot,
                                                         value: draft, submission: submission)
                    submission = nil
                    switch local.reconcile(result, in: scope, owner: owner, companyID: company.id,
                                           paused: readOnly, rejected: rejected) {
                    case .unchanged: break
                    case .saved: confirmed = true
                    case .conflict:
                        conflict = CompanyRegistrationConflict(draft: local, refreshed: result, in: scope,
                                                               owner: owner, companyID: company.id, paused: readOnly)
                        failure = .changed
                        return
                    }
                }
                if confirmed || !dirty {
                    snapshot = result
                    draft = result.registration ?? .init()
                }
                submission = nil
                saved = confirmed
                verified = true
            } catch {
                submission = submission?.retained(after: error, ticket: nonce)
                guard presented() else { return }
                verified = false
                if CompanyOwner.requiresVerification(after: error) {
                    reset()
                    invalidateOwner()
                    return
                }
                switch error {
                case APIError.status(code: 403, message: _), APIError.status(code: 404, message: _):
                    refreshDirectory = true
                    reset()
                    failure = .unavailable
                case APIError.status(code: 409, message: let reason):
                    paused = reason == "opc_paused"
                    if paused { refreshDirectory = true }
                    failure = .changed
                default:
                    failure = saving ? .uncertain : .load
                }
            }
        }
    }
}
