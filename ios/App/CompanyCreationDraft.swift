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

    func canResume(in scope: AccountWorkspaceScope, owner: CompanyOwner, company: CompanyRecord) -> Bool {
        identity == scope.identity && self.owner == owner && company.id == id &&
            company.revision == revision && company.name == originalName &&
            company.renameAvailable == true && !company.revoked
    }
}

struct CompanyCreationDraft {
    private var identity: AccountWorkspaceIdentity?
    private var owner: CompanyOwner?
    var setup = CompanySetup()
    var language: AppLanguage = .system
    var resumeEditing = false
    private var initialLanguage: AppLanguage = .system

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
