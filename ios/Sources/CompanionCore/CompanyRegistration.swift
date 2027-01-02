import Foundation

public struct CompanyRegistration: Decodable, Equatable, Sendable {
    public var legalName: String
    public var number: String
    public var authority: String
    public var issuedOn: String

    public init(legalName: String = "", number: String = "", authority: String = "", issuedOn: String = "") {
        self.legalName = legalName
        self.number = number
        self.authority = authority
        self.issuedOn = issuedOn
    }

    public static func validField(_ value: String, limit: Int, natural: Bool = false) -> Bool {
        guard value.utf16.count <= limit else { return false }
        let checked = natural ? CompanySetup.textForControlCheck(value) : value
        return checked.rangeOfCharacter(from: CharacterSet.controlCharacters.union(.newlines)) == nil
    }

    public var validDate: Bool {
        if issuedOn.isEmpty { return true }
        guard issuedOn.utf8.count == 10 else { return false }
        let parts = issuedOn.split(separator: "-", omittingEmptySubsequences: false)
        guard parts.map(\.utf8.count) == [4, 2, 2],
              parts.allSatisfy({ $0.utf8.allSatisfy { (48...57).contains($0) } }),
              let year = Int(parts[0]), year > 0, let month = Int(parts[1]), (1...12).contains(month),
              let day = Int(parts[2]) else { return false }
        let leap = year.isMultiple(of: 4) && (!year.isMultiple(of: 100) || year.isMultiple(of: 400))
        let monthLengths = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
        return (1...monthLengths[month - 1]).contains(day)
    }

    public var normalized: Self? {
        guard Self.validField(legalName, limit: 160, natural: true), Self.validField(number, limit: 80),
              Self.validField(authority, limit: 160, natural: true), validDate else { return nil }
        let name = legalName.trimmingCharacters(in: .whitespaces)
        guard !name.isEmpty else { return nil }
        return .init(legalName: name, number: number.trimmingCharacters(in: .whitespaces),
                     authority: authority.trimmingCharacters(in: .whitespaces), issuedOn: issuedOn)
    }
}

public struct CompanyRegistrationSnapshot: Decodable, Equatable, Sendable {
    public let id: String
    public let revision: Int
    public let registration: CompanyRegistration?

    private enum CodingKeys: CodingKey { case id, revision, registration }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        revision = try values.decode(Int.self, forKey: .revision)
        registration = try values.decode(CompanyRegistration?.self, forKey: .registration)
        guard !id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              revision >= 0, registration == nil || (revision > 0 && registration?.normalized == registration)
        else { throw URLError(.cannotParseResponse) }
    }
}

public enum CompanyRegistrationRequest: Sendable {
    case read
    case save(CompanyRegistrationSnapshot, CompanyRegistration?)

    func body(account: String, company: CompanyRecord) throws -> [String: Any] {
        guard !account.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !company.id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              company.registrationAvailable == true, !company.revoked else {
            throw CocoaError(.coderInvalidValue)
        }
        var data: [String: Any] = ["account": account, "id": company.id]
        switch self {
        case .read:
            data["action"] = "registrationRead"
        case let .save(prior, replacement):
            guard !company.paused, prior.id == company.id, prior.revision < Int.max,
                  replacement == nil || replacement?.normalized == replacement,
                  replacement != prior.registration else { throw CocoaError(.coderInvalidValue) }
            data["action"] = "registrationSave"
            data["revision"] = prior.revision
            if let value = replacement {
                data["registration"] = ["legalName": value.legalName, "number": value.number,
                                        "authority": value.authority, "issuedOn": value.issuedOn]
            } else {
                data["registration"] = NSNull()
            }
        }
        return data
    }

    func verify(_ result: CompanyRegistrationSnapshot, company: CompanyRecord) throws {
        guard result.id == company.id else { throw URLError(.cannotParseResponse) }
        if case let .save(prior, expected) = self {
            guard prior.revision < Int.max, result.revision == prior.revision + 1, result.registration == expected
            else { throw URLError(.cannotParseResponse) }
        }
    }
}
