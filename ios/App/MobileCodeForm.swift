import CompanionCore
import Foundation

struct MobileCodeRecovery {
    private var emails: [String: Bool] = [:]
    private var order: [String] = []

    private func key(_ address: String) -> String { address.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }

    func handoff(for address: String) -> Bool? { emails[key(address)] }

    mutating func forget(_ address: String) {
        let normalized = key(address)
        emails.removeValue(forKey: normalized)
        order.removeAll { $0 == normalized }
    }

    mutating func remember(_ address: String, handoff: Bool) {
        let normalized = key(address)
        order.removeAll { $0 == normalized }
        order.append(normalized)
        emails[normalized] = handoff
        if order.count > 16 {
            let removed = order.removeFirst()
            emails.removeValue(forKey: removed)
        }
    }
}

struct MobileCodeForm {
    static func validEmail(_ raw: String) -> Bool {
        let address = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return address.count <= 254 && address.range(of: #"^[^\s@]+@[^\s@]+\.[^\s@]+$"#, options: .regularExpression) != nil
    }

    var code = ""
    private(set) var requestingCode = false
    private(set) var acceptsCode = false
    private(set) var handoffAvailable = false
    var usingEmailCode: Bool { requestingCode || acceptsCode }

    func canSignIn(passwordLength: Int, needsFactor: Bool, hasFactor: Bool, hasDeviceApproval: Bool) -> Bool {
        guard !requestingCode else { return false }
        if hasDeviceApproval { return true }
        if needsFactor { return hasFactor }
        return acceptsCode ? canSubmit(hasDeviceApproval: false) : (1...128).contains(passwordLength)
    }

    // Localized number pads may enter non-ASCII decimal digits. Never drop invalid characters.
    var emailCode: String {
        let scalars = code.trimmingCharacters(in: .whitespacesAndNewlines).unicodeScalars
        guard scalars.count == 8 else { return "" }
        var digits = ""
        for scalar in scalars {
            guard scalar.properties.numericType == .decimal, let digit = scalar.properties.numericValue else { return "" }
            digits += String(Int(digit))
        }
        return digits
    }

    func canSubmit(hasDeviceApproval: Bool) -> Bool {
        if requestingCode { return false }
        guard acceptsCode && !hasDeviceApproval else { return true }
        return !emailCode.isEmpty
    }

    mutating func beginCodeRequest() {
        self = Self()
        requestingCode = true
    }

    mutating func receivedCodeResponse(desktopHandoff: Bool) {
        if !requestingCode { code = "" }
        requestingCode = false
        acceptsCode = true
        handoffAvailable = desktopHandoff
    }

    mutating func failedCodeRequest(_ failure: MobileAuthFailure?) {
        if failure == .rateLimited || failure == .browserRequired || failure == .codeDenied {
            self = Self()
        } else {
            receivedCodeResponse(desktopHandoff: false)
        }
    }
}
