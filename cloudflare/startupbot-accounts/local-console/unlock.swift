import Foundation
import LocalAuthentication

// Do not accept a browser or CLI flag as proof of local presence.
let context = LAContext()
context.touchIDAuthenticationAllowableReuseDuration = 0
guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else { exit(1) }
context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Open the StartupBot referral console") {
    accepted, _ in exit(accepted ? 0 : 1)
}
dispatchMain()
