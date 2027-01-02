import CompanionCore
import Foundation

struct CompanyOwner: Equatable, Sendable {
    let account: String
    let historyGeneration: Int

    private struct Changed: Error {}

    func verify(expected: CompanyOwner?) throws {
        guard !account.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, historyGeneration >= 0 else {
            throw URLError(.cannotParseResponse)
        }
        if let expected, self != expected {
            throw URLError(.cannotParseResponse, userInfo: [NSUnderlyingErrorKey: Changed()])
        }
    }

    static func requiresVerification(after error: Error) -> Bool {
        switch error {
        case let error as URLError where error.code == .cannotParseResponse:
            return error.userInfo[NSUnderlyingErrorKey] is Changed
        case APIError.status(code: 409, message: "account_changed"),
             APIError.status(code: 409, message: "history_changed"):
            return true
        default:
            return false
        }
    }
}

struct CompanyRegistrationDraft {
    struct Submission {
        let ticket: UUID
        let scope: AccountWorkspaceScope
        let owner: CompanyOwner
        let prior: CompanyRegistrationSnapshot
        let replacement: CompanyRegistration?

        init?(_ action: CompanyRegistrationRequest, ticket: UUID, scope: AccountWorkspaceScope, owner: CompanyOwner) {
            guard case let .save(prior, replacement) = action, prior.revision < Int.max,
                  replacement != prior.registration, replacement == replacement?.normalized else { return nil }
            self.ticket = ticket
            self.scope = scope
            self.owner = owner
            self.prior = prior
            self.replacement = replacement
        }

        func retained(after error: Error, ticket failedTicket: UUID) -> Self? {
            guard failedTicket == ticket, case let APIError.status(code, _) = error else { return self }
            return (400..<500).contains(code) && code != 408 ? nil : self
        }
    }

    enum Recovery: Equatable { case unchanged, saved, conflict }

    let identity: AccountWorkspaceIdentity
    let owner: CompanyOwner
    let snapshot: CompanyRegistrationSnapshot
    let value: CompanyRegistration
    var submission: Submission? = nil

    func belongs(to scope: AccountWorkspaceScope, owner: CompanyOwner, companyID: String) -> Bool {
        identity == scope.identity && self.owner == owner && snapshot.id == companyID
    }

    func reconcile(_ refreshed: CompanyRegistrationSnapshot, in scope: AccountWorkspaceScope,
                   owner: CompanyOwner, companyID: String, paused: Bool, rejected: Bool) -> Recovery {
        guard !paused, !rejected, belongs(to: scope, owner: owner, companyID: companyID),
              refreshed.id == companyID else { return .conflict }
        if refreshed == snapshot { return .unchanged }
        guard let submission, submission.scope == scope, submission.owner == owner,
              submission.prior == snapshot, refreshed.revision == snapshot.revision + 1,
              refreshed.registration == submission.replacement else { return .conflict }
        if let expected = submission.replacement {
            return value.normalized == expected ? .saved : .conflict
        }
        return value.trimmedForComparison == snapshot.registration ? .saved : .conflict
    }
}

extension CompanyRegistration {
    var trimmedForComparison: Self {
        .init(legalName: legalName.trimmingCharacters(in: .whitespaces), number: number.trimmingCharacters(in: .whitespaces),
              authority: authority.trimmingCharacters(in: .whitespaces), issuedOn: issuedOn.trimmingCharacters(in: .whitespaces))
    }
}

struct CompanyRenameDraft {
    let identity: AccountWorkspaceIdentity
    let owner: CompanyOwner
    let id: String
    let revision: Int
    let originalName: String
    var proposedName: String

    init(scope: AccountWorkspaceScope, owner: CompanyOwner, company: CompanyRecord) {
        identity = scope.identity
        self.owner = owner
        id = company.id
        revision = company.revision
        originalName = company.name
        proposedName = company.name
    }

    var changed: Bool { proposedName != originalName }

    func canReview(in scope: AccountWorkspaceScope, owner: CompanyOwner, company: CompanyRecord) -> Bool {
        identity == scope.identity && self.owner == owner && company.id == id &&
            company.renameAvailable == true && !company.revoked
    }

    func canResume(in scope: AccountWorkspaceScope, owner: CompanyOwner, company: CompanyRecord) -> Bool {
        canReview(in: scope, owner: owner, company: company) &&
            company.revision == revision && company.name == originalName
    }

    func reapplying(in scope: AccountWorkspaceScope, owner: CompanyOwner, company: CompanyRecord) -> Self? {
        guard canReview(in: scope, owner: owner, company: company), changed else { return nil }
        var updated = Self(scope: scope, owner: owner, company: company)
        updated.proposedName = proposedName
        return updated
    }
}

struct CompanyCreationDraft {
    private var identity: AccountWorkspaceIdentity?
    private var owner: CompanyOwner?
    var setup = CompanySetup()
    var language: AppLanguage = .system
    var resumeEditing = false
    private var initialLanguage: AppLanguage = .system
    private var submitted: (name: String, knownIDs: Set<String>)?

    private var normalizedName: String {
        setup.name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    func possibleDuplicate(in index: CompanyIndex) -> Bool {
        guard let submitted, submitted.name == normalizedName else { return false }
        return index.companies.contains {
            !submitted.knownIDs.contains($0.id) &&
                $0.name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == submitted.name
        }
    }

    mutating func prepareCreation(in index: CompanyIndex, confirmedDuplicate: Bool = false) -> Bool {
        // A stale action from the previous preview must not submit a different choice.
        guard index.canManageProfiles, setup.complete,
              confirmedDuplicate == possibleDuplicate(in: index) else { return false }
        submitted = (normalizedName, Set(index.companies.map(\.id)))
        resumeEditing = false
        return true
    }

    var needsDiscardConfirmation: Bool {
        language != initialLanguage || setup.template != "unknown" ||
            [setup.name, setup.stage, setup.businessLabel, setup.goal, setup.product,
             setup.audience, setup.source].contains { !$0.isEmpty }
    }

    mutating func begin(in locale: Locale) {
        if language == .system {
            language = .companyDefault(for: locale)
            initialLanguage = language
        }
        resumeEditing = true
    }

    mutating func bind(to scope: AccountWorkspaceScope, owner: CompanyOwner, canCreate: Bool) {
        guard canCreate else { self = Self(); return }
        if identity != scope.identity || self.owner != owner {
            self = Self()
            identity = scope.identity
            self.owner = owner
        }
    }
}
