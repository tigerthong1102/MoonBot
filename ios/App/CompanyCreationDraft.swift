import CompanionCore
import Foundation

struct CompanyOwner: Equatable, Sendable {
    let account: String
    let historyGeneration: Int

    static func requiresVerification(after error: Error) -> Bool {
        switch error {
        case let error as URLError where error.code == .cannotParseResponse:
            return true
        case APIError.status(code: 409, message: "account_changed"),
             APIError.status(code: 409, message: "history_changed"):
            return true
        default:
            return false
        }
    }
}

struct CompanyRegistrationDraft {
    let identity: AccountWorkspaceIdentity
    let owner: CompanyOwner
    let snapshot: CompanyRegistrationSnapshot
    let value: CompanyRegistration

    func belongs(to scope: AccountWorkspaceScope, owner: CompanyOwner, companyID: String) -> Bool {
        identity == scope.identity && self.owner == owner && snapshot.id == companyID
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
