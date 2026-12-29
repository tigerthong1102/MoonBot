import CompanionCore
import Foundation

struct CompanyCreationDraft {
    private var identity: AccountWorkspaceIdentity?
    private var owner: String?
    var setup = CompanySetup()
    var language: AppLanguage = .system
    var resumeEditing = false
    private var initialLanguage: AppLanguage = .system

    var needsDiscardConfirmation: Bool {
        resumeEditing || language != initialLanguage || setup.template != "unknown" ||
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

    mutating func bind(to scope: AccountWorkspaceScope, owner: String, canCreate: Bool) {
        guard canCreate else { self = Self(); return }
        if identity != scope.identity || self.owner != owner {
            self = Self()
            identity = scope.identity
            self.owner = owner
        }
    }
}
