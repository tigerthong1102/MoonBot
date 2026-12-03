import Foundation

public struct MobileAuthError: LocalizedError, Sendable {
    public let status: Int
    public let reason: MobileAuthFailure

    public var errorDescription: String? { reason.rawValue }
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

    private struct Envelope: Decodable {
        struct Detail: Decodable { let code: String }
        let error: Detail
    }

    func error(status: Int, data: Data) -> MobileAuthError {
        let code = try? JSONDecoder().decode(Envelope.self, from: data).error.code
        let reason: MobileAuthFailure
        switch (self, status, code) {
        case (_, 429, _):
            reason = .rateLimited
        case (_, 500...599, _):
            reason = .unavailable
        case (.verifyCode, 401, "signed_out"):
            reason = .unverifiedCode
        case (.requestCode, _, _):
            reason = .sendUnconfirmed
        default:
            reason = .signInFailed
        }
        return MobileAuthError(status: status, reason: reason)
    }
}
