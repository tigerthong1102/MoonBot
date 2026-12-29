import XCTest
@testable import StartupBot

final class TextingTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 10)
    private let code = #"startupbot-imessage-v1:{"address":"+12025550100","destination":"bot@example.test","code":"SB-123456789","expires":310000}"#

    func testPhoneQRNeedsSeparateConsentAndTheExactCarrierPhrase() throws {
        let phone = code.replacingOccurrences(of: "bot@example.test", with: "+12025550101")
        let v2 = phone.replacingOccurrences(of: "v1:", with: "v2:")
        let qr = v2.replacingOccurrences(of: "SB-123456789", with: "SB-123456789 ALLOW SMS")
        let request = try XCTUnwrap(TextingChallenge.parse(qr, now: now))
        var input = TextingLinkInput(locale: Locale(identifier: "en_US"))
        input.accepted = true
        XCTAssertNil(input.reviewedMessage(request, now: now))
        input.carrierApproved = true
        XCTAssertEqual(input.reviewedMessage(request, now: now)?.body, "SB-123456789 ALLOW SMS")
        XCTAssertNil(input.reviewedMessage(request, now: Date(timeIntervalSince1970: 310)))
        input.sender = "+12025550102"
        input.carrierApproved = true
        XCTAssertNil(input.reviewedMessage(request, now: now))
        for invalid in [phone, v2, qr.replacingOccurrences(of: "v2:", with: "v1:"),
                        qr.replacingOccurrences(of: "+12025550101", with: "+12025550100"),
                        qr.replacingOccurrences(of: "+12025550101", with: "bot@example.test"),
                        qr.replacingOccurrences(of: "ALLOW SMS", with: "ALLOW SMS NOW")] {
            XCTAssertNil(TextingChallenge.parse(invalid, now: now))
        }
    }

    func testChallengeBindsTwoDistinctAddressesAnExactCodeAndExpiration() throws {
        let request = try XCTUnwrap(TextingChallenge.parse(code, now: now))
        XCTAssertEqual(request.destination, "bot@example.test")
        XCTAssertEqual(request.address, "+12025550100")
        XCTAssertNil(TextingChallenge.parse(code, now: Date(timeIntervalSince1970: 310)))
        XCTAssertNil(TextingChallenge.parse(code.replacingOccurrences(of: "310000", with: "9999999"), now: now))
        for bad in ["+12025550100", "x@y.example?body=s", "alice@example.test,bob@example.test",
                    "sms:123", "a@b.example\n", "a@b.example;", "a@-b.test", "a@b-.test"] {
            XCTAssertNil(TextingChallenge.parse(code.replacingOccurrences(of: "bot@example.test", with: bad), now: now))
        }
        XCTAssertNil(TextingChallenge.parse(code.replacingOccurrences(of: "SB-123456789", with: "arbitrary text"), now: now))
        XCTAssertNil(TextingChallenge.parse("mailto:bot@example.test", now: now))
        XCTAssertEqual(TextingMessage.verify(request).recipient, request.destination)
        XCTAssertEqual(TextingMessage.verify(request).body, request.code)
    }

    func testManualRequestRequiresTermsSenderAndDistinctBot() {
        var input = TextingLinkInput(locale: Locale(identifier: "vi"), region: "US")
        XCTAssertEqual(input.countryCode, "+84")
        input.sender = " 0912 345-678 "
        input.destination = "Bot@Example.test"
        XCTAssertEqual(input.source, "+84912345678")
        XCTAssertNil(input.recipient)
        input.accepted = true
        XCTAssertEqual(input.recipient, "bot@example.test")
        input.destination = "+84 (912) 345-678"
        XCTAssertNil(input.recipient)
        input.sender = "bot@example.test"
        XCTAssertNil(input.source)
        input.sender = "+user@example.test"
        XCTAssertNil(input.source)

        input.switchAddressType()
        XCTAssertTrue(input.useEmail)
        XCTAssertFalse(input.accepted)
        XCTAssertTrue(input.sender.isEmpty)
        input.sender = "A+Alias@Example.test"
        XCTAssertEqual(input.source, "a+alias@example.test")
        XCTAssertNil(input.recipient)
        input.accepted = true
        XCTAssertEqual(input.recipient, "+84912345678")
        input.destination = "a+alias@example.test"
        XCTAssertNil(input.recipient)
        input.sender = "+84912345678"
        XCTAssertNil(input.source)
    }

    func testManualPhoneDraftRequiresExactCarrierApprovalAndRejectsCustomText() {
        var input = TextingLinkInput(locale: Locale(identifier: "en"), region: "US", destination: "+12025550101")
        input.sender = "2025550100"
        input.digits = "123456789"
        XCTAssertNil(input.manualMessage)
        input.accepted = true
        XCTAssertNil(input.manualMessage)
        XCTAssertEqual(input.carrierPhrase, "SB-123456789 ALLOW SMS")
        input.carrierApproved = true
        XCTAssertEqual(input.manualMessage?.recipient, "+12025550101")
        XCTAssertEqual(input.manualMessage?.body, "SB-123456789 ALLOW SMS")
        input.destination = "+12025550102"
        XCTAssertNil(input.manualMessage)
        input.carrierApproved = true
        input.digits = "987654321"
        XCTAssertNil(input.manualMessage)
        input.carrierApproved = true
        input.sender = "2025550103"
        XCTAssertNil(input.manualMessage)
        input.carrierApproved = true
        input.accepted = false
        input.accepted = true
        XCTAssertNil(input.manualMessage)
        XCTAssertNil(TextingChallenge.parse(code.replacingOccurrences(of: "bot@example.test", with: "+12025550101"), now: now))
        for invalid in ["", "12345678", "123456789 ALLOW SMS", "1234567890", "123456789\n", "START"] {
            input.digits = invalid
            input.carrierApproved = true
            XCTAssertNil(input.manualMessage)
        }
        input.digits = "123456789"
        input.switchAddressType()
        XCTAssertTrue(input.digits.isEmpty)
        XCTAssertNil(input.manualMessage)
    }

    func testAppleEmailPairingNeverAddsCarrierConsent() {
        var input = TextingLinkInput(locale: Locale(identifier: "en"), region: "US", destination: "+12025550101")
        input.switchAddressType()
        input.sender = "owner@example.test"
        input.digits = "123456789"
        input.accepted = true
        XCTAssertNil(input.carrierPhrase)
        XCTAssertEqual(input.manualMessage?.body, "SB-123456789")
    }

    func testLeadingPlusEmailUsesTheSamePhraseInQRAndManualPairing() throws {
        let email = "+tag@example.test"
        let qr = code.replacingOccurrences(of: "+12025550100", with: email)
            .replacingOccurrences(of: "bot@example.test", with: "+12025550101")
        let request = try XCTUnwrap(TextingChallenge.parse(qr, now: now))
        XCTAssertFalse(request.requiresCarrierConsent)
        XCTAssertNil(TextingChallenge.parse(qr.replacingOccurrences(of: "v1:", with: "v2:")
            .replacingOccurrences(of: "SB-123456789", with: "SB-123456789 ALLOW SMS"), now: now))
        var input = TextingLinkInput(locale: Locale(identifier: "en_US"), destination: request.destination)
        input.switchAddressType()
        input.sender = email
        input.digits = "123456789"
        input.accepted = true
        XCTAssertEqual(input.manualMessage?.body, request.code)
        XCTAssertEqual(input.reviewedMessage(request, now: now)?.body, request.code)
        input.destination = "+other@example.test"
        XCTAssertNil(input.manualMessage)
    }

    func testInternationalNumbersAndContactDrafts() {
        var input = TextingLinkInput(locale: Locale(identifier: "en"), region: "VN")
        XCTAssertEqual(input.countryCode, "+84")
        input.countryCode = "+44"
        input.sender = "07700 900123"
        XCTAssertEqual(input.source, "+447700900123")
        input.sender = "0044 7700 900123"
        XCTAssertNil(input.source)
        input.sender = "+44 (0)7700 900123"
        XCTAssertNil(input.source)
        input.countryCode = "+1"
        input.sender = "1 (202) 555-0100"
        XCTAssertEqual(input.source, "+12025550100")
        input.sender = "07700 900123"
        XCTAssertNil(input.source)
        input.countryCode = "+39"
        input.sender = "02 1234 5678"
        XCTAssertEqual(input.source, "+390212345678")
        input.sender = "+1 (202) 555-0100"
        XCTAssertEqual(input.source, "+12025550100")
        input.countryCode = "+1234"
        input.sender = "5550100"
        XCTAssertNil(input.source)
        let address = "bot@example.test"
        XCTAssertEqual(TextingMessage.chat(address).recipient, address)
        XCTAssertEqual(TextingMessage.chat(address).body, "")
        XCTAssertEqual(TextingLinkInput(locale: Locale(identifier: "en"), region: "US").countryCode, "+1")
    }

    func testScanRequiresConsentAndMatchesEnteredAddresses() throws {
        let request = try XCTUnwrap(TextingChallenge.parse(code, now: now))
        var input = TextingLinkInput(locale: Locale(identifier: "en"), region: "US")
        XCTAssertFalse(input.permits(request))
        input.accepted = true
        XCTAssertTrue(input.permits(request))
        input.sender = "+1 (202) 555-0100"
        input.destination = "BOT@EXAMPLE.TEST"
        XCTAssertTrue(input.permits(request))
        input.sender = "+12025550101"
        XCTAssertFalse(input.permits(request))
        input.sender = ""
        input.destination = "another@example.test"
        XCTAssertFalse(input.permits(request))
        input.destination = "?"
        XCTAssertFalse(input.permits(request))
    }

    func testDesktopMailboxQRDecodesOnceAndOpensOnlyTheDisplayedRecipient() throws {
        for (encoded, plain) in [("alerts%3Dops", "alerts=ops"), ("Bot%2Bsales", "Bot+sales"), ("owner%25sales", "owner%sales"),
                                 ("name%252Ctag", "name%2Ctag"), ("a%27b", "a'b")] {
            let recipient = try XCTUnwrap(TextingAddress.mailbox(from: "mailto:" + encoded + "@example.test"))
            XCTAssertEqual(recipient, plain + "@example.test")
            let url = try XCTUnwrap(TextingAddress.mailboxURL(recipient))
            XCTAssertEqual(url.absoluteString, "mailto:" + encoded + "@example.test")
            XCTAssertNil(url.query)
            XCTAssertNil(url.fragment)
        }
        let long = String(repeating: "%2B", count: 64) + "@" + String(repeating: "a", count: 63) + ".test"
        XCTAssertNotNil(TextingAddress.mailbox(from: "mailto:" + long))
        for invalid in ["x%2", "x%GG", "x%00", "x%0D%0Abcc", "x%2Cy", "x%3Fy", "a%40b.test%2Cc",
                        "a%23b", "a%3Bb", "a%20b", "a%26bcc%3Db"] {
            XCTAssertNil(TextingAddress.mailbox(from: "mailto:" + invalid + "@example.test"))
        }
        XCTAssertNil(TextingAddress.normalize("alerts=ops@example.test"))
        for invalid in ["a@example.test?bcc=b@example.test", "alerts=ops@example.test,other@example.test",
                        "alerts=ops\r\nbcc@example.test", "alerts=ops&bcc=b@example.test"] {
            XCTAssertNil(TextingAddress.mailboxURL(invalid))
        }
    }

    func testMailboxAndContactCodesStaySeparateAndOnlyContainOneRecipient() {
        let envelope = ["BEGIN:VCARD", "VERSION:3.0", "N:StartupBot;;;;", "FN:StartupBot", "EMAIL;TYPE=INTERNET:bot@example.test", "END:VCARD"]
        let card = envelope.joined(separator: "\r\n")
        XCTAssertEqual(TextingAddress.botContact(from: card), "bot@example.test")
        XCTAssertNil(TextingAddress.mailbox(from: card))
        XCTAssertEqual(TextingAddress.mailbox(from: "mailto:Mail+Bot@example.test"), "Mail+Bot@example.test")
        XCTAssertNil(TextingAddress.botContact(from: "mailto:Mail+Bot@example.test"))
        XCTAssertEqual(TextingAddress.botContact(from: card.replacingOccurrences(of: "EMAIL;TYPE=INTERNET:bot@example.test", with: "TEL;TYPE=CELL:+12025550100")), "+12025550100")
        XCTAssertNil(TextingAddress.botContact(from: card.replacingOccurrences(of: "EMAIL;TYPE=INTERNET:", with: "TEL;TYPE=CELL:")))
        XCTAssertNil(TextingAddress.botContact(from: card + "\r\nEMAIL:a@example.test"))
        XCTAssertNil(TextingAddress.botContact(from: code))
        XCTAssertNil(TextingAddress.mailbox(from: code))
        for value in ["", "+12025550100", "bot@example.test?body=content", "a@b.test,c@d.test",
                      "bot%0d%0abcc@example.test", "bot@-example.test", " bot@example.test"] {
            XCTAssertNil(TextingAddress.mailbox(from: "mailto:" + value), value)
        }
    }

    func testTextingPoliciesFollowTheSelectedLanguage() {
        XCTAssertEqual(TextingPolicy.terms.url(locale: Locale(identifier: "vi")).absoluteString, "https://startupbot.ai/vi/terms/#texting")
        XCTAssertEqual(TextingPolicy.privacy.url(locale: Locale(identifier: "vi_VN")).absoluteString, "https://startupbot.ai/vi/privacy/#texting")
        XCTAssertEqual(TextingPolicy.terms.url(locale: Locale(identifier: "de")).absoluteString, "https://startupbot.ai/en/terms/#texting")
        XCTAssertEqual(TextingPolicy.privacy.url(locale: Locale(identifier: "en")).absoluteString, "https://startupbot.ai/en/privacy/#texting")
    }
}
