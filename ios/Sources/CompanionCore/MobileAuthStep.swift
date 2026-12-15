import Foundation

public struct MobileAuthError: LocalizedError, Sendable {
    public let status: Int
    public let reason: MobileAuthFailure

    public var errorDescription: String? { reason.rawValue }
    public var invalidatesDeviceApproval: Bool { status == 401 || status == 410 }
}

public enum MobileAuthFailure: String, Sendable {
    case rateLimited = "Too many sign-in attempts. Wait before trying again."
    case unavailable = "The sign-in service is unavailable. Try again later."
    case unverifiedCode = "The code could not be verified. Check the code or request a new one."
    case sendUnconfirmed = "We could not confirm that the code was sent. Check your email before requesting another code."
    case signInFailed = "Sign-in failed. Check the code and try again."
}

enum MobileAuthStep {
    case requestCode, verifyCode

    func error(status: Int) -> MobileAuthError {
        let reason: MobileAuthFailure
        switch (self, status) {
        case (_, 429):
            reason = .rateLimited
        case (_, 500...599):
            reason = .unavailable
        case (.verifyCode, 401):
            reason = .unverifiedCode
        case (.requestCode, _):
            reason = .sendUnconfirmed
        default:
            reason = .signInFailed
        }
        return MobileAuthError(status: status, reason: reason)
    }
}
