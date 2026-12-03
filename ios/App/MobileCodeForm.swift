import CompanionCore

struct MobileCodeForm {
    var code = ""
    var allowDrafts = false
    var saveHistory = false
    private(set) var acceptsCode = false
    private(set) var handoffAvailable = false

    mutating func receivedCodeResponse(desktopHandoff: Bool) {
        self = Self()
        acceptsCode = true
        handoffAvailable = desktopHandoff
    }

    mutating func failedCodeRequest(_ failure: MobileAuthFailure?) {
        self = Self()
        acceptsCode = failure != .rateLimited
    }
}
