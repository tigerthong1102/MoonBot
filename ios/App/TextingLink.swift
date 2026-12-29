import Foundation

enum TextingAddress {
    static func isPhone(_ address: String) -> Bool {
        address.wholeMatch(of: #/\+[1-9][0-9]{5,14}/#) != nil
    }

    static func normalize(_ raw: String) -> String? {
        let value = raw.trimmingCharacters(in: .whitespaces)
        guard !value.isEmpty, value.utf8.count <= 254 else { return nil }
        if value.wholeMatch(of: #/\+[0-9 ()-]+/#) != nil {
            let number = value.filter { !" ()-".contains($0) }
            return isPhone(number) ? number : nil
        }
        guard !value.contains(".."), !value.contains(".@"),
              value.wholeMatch(of: #/[a-zA-Z0-9_%+'-][a-zA-Z0-9._%+'-]{0,63}@(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}/#) != nil else { return nil }
        return value.lowercased()
    }

    static func botContact(from value: String) -> String? {
        guard value.utf8.count < 512 else { return nil }
        let lines = value.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        guard lines.count == 6, lines.prefix(4) == ["BEGIN:VCARD", "VERSION:3.0", "N:StartupBot;;;;", "FN:StartupBot"],
              lines.last == "END:VCARD" else { return nil }
        let field = lines[4]
        for (prefix, isPhone) in [("TEL;TYPE=CELL:", true), ("EMAIL;TYPE=INTERNET:", false)] where field.hasPrefix(prefix) {
            let raw = String(field.dropFirst(prefix.count))
            guard let address = normalize(raw), address == raw.lowercased(), address.contains("@") != isPhone else { return nil }
            return address
        }
        return nil
    }

    private static func isMailbox(_ address: String) -> Bool {
        guard address.utf8.count <= 320, !address.hasPrefix("."), !address.contains(".."),
              !address.contains(".@") else { return false }
        // A dedicated mailbox may use aliases such as alerts=ops. Exclude recipient and header separators even after decoding.
        return address.wholeMatch(of: #/[a-zA-Z0-9.!$%*+'=^_`{|}~\/-]{1,200}@(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}/#) != nil
    }

    static func mailbox(from value: String) -> String? {
        let prefix = "mailto:"
        guard value.hasPrefix(prefix), value.utf8.count <= prefix.utf8.count + 3 * 320,
              let address = String(value.dropFirst(prefix.count)).removingPercentEncoding,
              isMailbox(address) else { return nil }
        return address
    }

    static func mailboxURL(_ address: String) -> URL? {
        // Re-encode the validated recipient once. A literal percent must never become a Mail header or separator.
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "@._-"))
        guard isMailbox(address),
              let encoded = address.addingPercentEncoding(withAllowedCharacters: allowed) else { return nil }
        return URL(string: "mailto:" + encoded)
    }
}

struct TextingChallenge: Decodable, Equatable {
    let address: String
    let destination: String
    let code: String
    let expires: Int64

    var requiresCarrierConsent: Bool { TextingAddress.isPhone(address) && TextingAddress.isPhone(destination) }

    static func parse(_ value: String, now: Date = .now) -> Self? {
        let carrier = value.hasPrefix("startupbot-imessage-v2:")
        let prefix = carrier ? "startupbot-imessage-v2:" : "startupbot-imessage-v1:"
        guard value.hasPrefix(prefix), value.utf8.count < 1024,
              let request = try? JSONDecoder().decode(Self.self, from: Data(value.dropFirst(prefix.count).utf8)),
              let source = TextingAddress.normalize(request.address), source == request.address.lowercased(),
              let bot = TextingAddress.normalize(request.destination), bot == request.destination.lowercased(),
              source != bot, carrier == request.requiresCarrierConsent,
              (carrier ? request.code.wholeMatch(of: #/SB-[0-9]{9} ALLOW SMS/#) != nil
                       : request.code.wholeMatch(of: #/SB-[0-9]{9}/#) != nil),
              request.current(at: now) else { return nil }
        return Self(address: source, destination: bot, code: request.code, expires: request.expires)
    }

    func current(at date: Date) -> Bool {
        let remaining = Double(expires) / 1000 - date.timeIntervalSince1970
        return remaining > 0 && remaining <= 330
    }
}

struct TextingLinkInput {
    var useEmail = false { didSet { carrierApproved = false } }
    var countryCode: String { didSet { carrierApproved = false } }
    var sender = "" { didSet { carrierApproved = false } }
    var destination: String { didSet { carrierApproved = false } }
    var accepted = false { didSet { carrierApproved = false } }
    var digits = "" { didSet { carrierApproved = false } }
    var carrierApproved = false

    // Phone pairing requires a separate review of the complete carrier phrase.
    var carrierPhrase: String? {
        guard !useEmail, let source, let bot = TextingAddress.normalize(destination), TextingAddress.isPhone(bot),
              source != bot, digits.wholeMatch(of: #/[0-9]{9}/#) != nil else { return nil }
        return "SB-" + digits + " ALLOW SMS"
    }

    var manualMessage: TextingMessage? {
        guard let recipient, TextingAddress.isPhone(recipient), digits.wholeMatch(of: #/[0-9]{9}/#) != nil else { return nil }
        if useEmail { return .manual(recipient, "SB-" + digits) }
        guard carrierApproved, let carrierPhrase else { return nil }
        return .manual(recipient, carrierPhrase)
    }

    init(locale: Locale, region: String? = Locale.current.region?.identifier, destination: String = "") {
        countryCode = region == "VN" || locale.language.languageCode?.identifier == "vi" ? "+84" : "+1"
        self.destination = destination
    }

    var source: String? {
        let value = sender.trimmingCharacters(in: .whitespaces)
        if useEmail {
            return value.contains("@") ? TextingAddress.normalize(value) : nil
        }
        if value.hasPrefix("+"), !value.contains("@") {
            guard let number = TextingAddress.normalize(value),
                  !number.hasPrefix("+440"), !number.hasPrefix("+840") else { return nil }
            return number
        }
        let prefix = countryCode.trimmingCharacters(in: .whitespaces)
        guard prefix.wholeMatch(of: #/\+[1-9][0-9]{0,2}/#) != nil, value.wholeMatch(of: #/[0-9 ()-]+/#) != nil else { return nil }
        var number = value.filter { !" ()-".contains($0) }
        // A leading zero can be part of the subscriber number or a domestic trunk prefix. Reject ambiguous input.
        guard !number.hasPrefix("00") else { return nil }
        if number.hasPrefix("0"), prefix != "+39" {
            guard ["+20", "+27", "+31", "+32", "+33", "+40", "+41", "+43", "+44", "+46", "+49",
                   "+61", "+62", "+64", "+66", "+81", "+82", "+84", "+90", "+91", "+353", "+358"].contains(prefix) else { return nil }
            number.removeFirst()
        }
        if prefix == "+1", number.count == 11, number.hasPrefix("1") { number.removeFirst() }
        return TextingAddress.normalize(prefix + number)
    }

    var recipient: String? {
        guard accepted, let source, let bot = TextingAddress.normalize(destination), source != bot else { return nil }
        return bot
    }

    func permits(_ challenge: TextingChallenge) -> Bool {
        accepted && (sender.isEmpty || source == challenge.address)
            && (destination.isEmpty || TextingAddress.normalize(destination) == challenge.destination)
    }

    func reviewedMessage(_ challenge: TextingChallenge, now: Date = .now) -> TextingMessage? {
        guard permits(challenge), challenge.current(at: now),
              !challenge.requiresCarrierConsent || carrierApproved else { return nil }
        return .verify(challenge)
    }

    mutating func switchAddressType() {
        useEmail.toggle()
        sender = ""
        digits = ""
        accepted = false
    }
}

enum TextingPolicy: String {
    case terms, privacy

    func url(locale: Locale) -> URL {
        let language = locale.language.languageCode?.identifier == "vi" ? "vi" : "en"
        return URL(string: "https://startupbot.ai/\(language)/\(rawValue)/#texting")!
    }
}

enum TextingMessage: Equatable {
    case manual(String, String)
    case verify(TextingChallenge)
    case chat(String)

    var recipient: String {
        switch self {
        case let .manual(address, _), let .chat(address): address
        case let .verify(challenge): challenge.destination
        }
    }

    var body: String {
        switch self {
        case let .manual(_, code): code
        case let .verify(challenge): challenge.code
        case .chat: ""
        }
    }
}
