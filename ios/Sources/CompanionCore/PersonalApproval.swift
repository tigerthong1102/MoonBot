import Foundation
import Security

/// The account token cannot enroll a signer. The pilot operator pins this
/// installation's public point separately, outside the account API.
public enum PersonalApproval {
    private static let tag = Data("ai.startupbot.personal-approval.v1".utf8)

    private static func deviceKey(provision: Bool = false) throws -> SecKey {
        let attrs: [CFString: Any] = [
            kSecAttrKeyType: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrTokenID: kSecAttrTokenIDSecureEnclave
        ]
        var query = attrs
        query[kSecClass] = kSecClassKey
        query[kSecAttrKeyClass] = kSecAttrKeyClassPrivate
        query[kSecAttrApplicationTag] = tag
        query[kSecReturnRef] = true
        var item: CFTypeRef?
        let result = SecItemCopyMatching(query as CFDictionary, &item)
        if result == errSecSuccess, let item { return item as! SecKey }
        guard provision, result == errSecItemNotFound,
              let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                                                           .privateKeyUsage, nil) else { throw unavailable }
        var settings = attrs
        settings[kSecAttrKeySizeInBits] = 256
        settings[kSecPrivateKeyAttrs] = [kSecAttrIsPermanent: true, kSecAttrApplicationTag: tag,
                                        kSecAttrAccessControl: access] as [CFString: Any]
        guard let key = SecKeyCreateRandomKey(settings as CFDictionary, nil) else { throw unavailable }
        return key
    }

    private static var unavailable: APIError {
        .transport("This device needs approval to use your personal OpenAI key.")
    }

    #if DEBUG
    public static func provisionPilotDevice() throws -> String {
        guard let point = SecKeyCopyPublicKey(try deviceKey(provision: true)),
              let data = SecKeyCopyExternalRepresentation(point, nil) else { throw unavailable }
        return (data as Data).base64EncodedString()
    }
    #endif

    static func proof(_ confirmation: String) throws -> [String: String] {
        let time = String(Int64(Date().timeIntervalSince1970))
        let message = Data("startupbot-personal-v1:\(time):\(confirmation)".utf8)
        guard let signature = SecKeyCreateSignature(try deviceKey(), .ecdsaSignatureMessageX962SHA256,
                                                    message as CFData, nil) else { throw unavailable }
        return ["time": time, "signature": (signature as Data).base64EncodedString()]
    }
}
