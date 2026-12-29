import Foundation

public struct ZaloConnection: Decodable, Sendable {
    public struct Shop: Decodable, Sendable {
        public let slot: String
        public let name: String?
        public let phase: String
        public let messages, open, review: Int?
        public let thread: String?
        public let totals: Totals?
        public var canOpenDesk: Bool {
            thread != nil && ["active", "paused", "repair", "disconnecting"].contains(phase)
        }
    }

    public let phase: String
    public let account, binding, slot, name, id, accountId, termsVersion, thread: String?
    public let accounts: [Shop]?
    public let totals: Totals?
    public let desk: Desk?
    public let attention: Attention?
    public let connected: Bool?

    public struct Attention: Decodable, Sendable {
        public let count: Int
        public let kind, thread, id: String
        public let topic: String?
    }
    public let profiles: [Profile]?

    public struct Profile: Decodable, Sendable {
        public let oaId, version, name: String
        public let checked: Int
    }
    public enum OA: Sendable {
        case list
        case connect(id: String, token: String, version: String?)
        case refresh(Profile)
        case disconnect(Profile)
    }

    public struct Totals: Decodable, Sendable {
        public let finished, gross, received, unsettled: Int
        public let net, cod, advances, refund: Int?
    }
    public struct Answers: Decodable, Sendable, Equatable {
        public let text: String
        public let automatic: Bool
        public let draftOnly: Bool?
    }
    public struct Desk: Decodable, Sendable {
        public let phase: String?
        public let canManage: Bool?
        public let answers: Answers?
        public let slot, thread: String
        public let revision, authority, ticketPage, ticketPages: Int
        public let active, automatic: Bool
        public let pricing: Bool?
        public let printing, printBlock: String?
        public let sendLimitReached, answerReview, sendingPaused: Bool?
        public let totals: Totals
        public let unitNames: [String: [String]]?
        public let stock: [Stock]
        public let orders: [Order]
        public let tickets: [Ticket]
        public let messages: [Message]
        public let draftVersions: [String: Int]?
        public func allowsAirPrint(_ snapshot: Order, authority expected: Int) -> Bool {
            active && authority == expected && printing != "auto" && snapshot.unsentToCounter &&
                snapshot.canShareSlip && snapshot.phase != "quote" && orders.first { $0.id == snapshot.id } == snapshot
        }
        public func canRetainAnswerDraft(from previous: Desk?) -> Bool {
            guard let previous, previous.active, active, answers != nil else { return false }
            return previous.slot == slot && previous.thread == thread && previous.authority == authority && previous.answers == answers
        }
        public func retainedReplies(from previous: Desk?, drafts: [String: String]) -> [String: String] {
            guard let previous, active, previous.slot == slot, previous.thread == thread,
                  previous.authority == authority else { return [:] }
            return drafts.filter { id, _ in
                let old = previous.tickets.first { $0.id == id }
                let ticket = tickets.first { $0.id == id }
                if old?.canKeepDraft == false || ticket?.canKeepDraft == false { return false }
                if let old, let ticket {
                    return old.version == ticket.version && old.state == ticket.state && old.delivery == ticket.delivery &&
                        old.messages == ticket.messages && old.check == ticket.check && old.suggestions == ticket.suggestions
                }
                guard let version = old?.version ?? previous.draftVersions?[id] else { return false }
                return version == (ticket?.version ?? draftVersions?[id])
            }
        }
    }
    public struct Stock: Decodable, Sendable {
        public let name: String
        public let unit: String?
        public let available, held: Double
        public let price: Int
        public let low: Bool
    }
    public struct Order: Decodable, Sendable, Identifiable, Equatable {
        public let id, phase, customer: String
        public let at, revision, total, paid, fee: Int
        public let hold, pickup, dispatched, offerQr: Bool
        public let deliveryFailed: Bool?
        public let canRetryDelivery, canWriteOff, writtenOff: Bool?
        public let address, instruction, proposedAddress, holdReason: String?
        public let refunded, paymentReview, canPrint, contactExpired: Bool?
        public let printState: String?
        public let customerDelivery, driverDelivery, customerRef: String?
        public let items: [Item]
        public var unsentToCounter: Bool {
            printState == nil || printState == "skipped" || printState == "missed"
        }
        public var hasPricedItems: Bool {
            total > 0 && !items.isEmpty && items.allSatisfy { $0.count > 0 } &&
                ["quote", "kitchen", "shipping", "done"].contains(phase)
        }
        public var canShareSlip: Bool {
            hasPricedItems && !hold && paymentReview != true && contactExpired != true && paid >= 0 && paid <= total
        }
        public var confirmationCode: String? {
            guard canShareSlip, phase == "quote", revision > 0 else { return nil }
            return "\(id)-\(revision)"
        }
        public var needsAttention: Bool {
            paymentReview == true || (phase == "cancelled" && paid > 0 && refunded != true) ||
                (hold && contactExpired != true)
        }
    }
    public struct Item: Decodable, Sendable, Equatable {
        public let name: String
        public let unit: String?
        public let count: Double
    }
    public struct Ticket: Decodable, Sendable, Identifiable, Equatable {
        public struct Check: Decodable, Sendable, Equatable {
            public let vi, en: String
        }
        public let check: Check?
        public let id, state: String
        public let version: Int
        public let delivery: String?
        public let canReply: Bool
        public let draftOnly: Bool?
        fileprivate var canKeepDraft: Bool { state != "closed" && (canReply || draftOnly == true) }
        public let suggestions: [String]?
        public let messages: [Message]
    }
    public struct Message: Decodable, Sendable, Equatable {
        public let text: String
        public let from, to, order: String?
    }
    public enum Control: String, Sendable {
        case pause, reconnect, disconnect
        public func allowed(in desk: Desk) -> Bool {
            guard desk.canManage == true, let phase = desk.phase, desk.active == (phase == "active") else { return false }
            switch self {
            case .pause: return phase == "active"
            case .reconnect: return phase == "paused" || phase == "repair"
            case .disconnect: return ["active", "paused", "repair", "disconnecting"].contains(phase)
            }
        }
    }
    public enum Change: Sendable {
        case control(Control)
        case answers(String, Bool, Int)
        case step(Order, String, skipQr: Bool = false)
        case receipt(Order)
        case refund(Order)
        case printSlip(Order)
        case printMode(String)
        case reply(Ticket, String)
        case product(name: String, price: Int, limit: Double, unit: String)
    }
    public let providerPlan, allowPlan: Bool?
    public let limit, maxLimit: Int?
    public let terms: [String]?

    public enum Request: Sendable {
        case list
        case attention(binding: String?)
        case oa(binding: String, OA)
        case desk(owner: ZaloConnection, shop: Shop, page: Int, known: Int?, draftIds: [String] = [], focusTicket: String? = nil)
        case change(owner: ZaloConnection, desk: Desk, change: Change, draftIds: [String] = [])
        case verify(owner: ZaloConnection, token: String, language: String)
        case approve(owner: ZaloConnection, candidate: ZaloConnection, dailyLimit: Int? = nil)

        func body() throws -> [String: Any] {
            switch self {
            case let .attention(binding):
                var b = ["action": "attention"]
                b["binding"] = binding
                return b
            case let .oa(binding, op):
                var body: [String: Any] = ["binding": binding, "consent": true]
                switch op {
                case .list: return ["action": "oaList", "binding": binding]
                case let .connect(id, token, version):
                    guard id.range(of: #"^[0-9]{1,32}\z"#, options: .regularExpression) != nil,
                          !token.contains(":"), token.range(of: #"^[\x21-\x7e]{1,4096}\z"#, options: .regularExpression) != nil
                    else { throw APIError.badURL }
                    body["action"] = "oaConnect"
                    body["oaId"] = id
                    body["accessToken"] = token
                    if let version { body["version"] = version }
                case let .refresh(profile), let .disconnect(profile):
                    if case .refresh = op { body["action"] = "oaRefresh" } else { body["action"] = "oaDisconnect" }
                    body["oaId"] = profile.oaId
                    body["version"] = profile.version
                }
                return body
            case let .desk(owner, shop, page, known, draftIds, focusTicket):
                guard let binding = owner.binding, let thread = shop.thread, shop.canOpenDesk,
                      owner.accounts?.contains(where: { $0.slot == shop.slot && $0.thread == thread }) == true,
                      page >= 0 else { throw APIError.badURL }
                var b: [String: Any] = ["action": "desk", "binding": binding, "thread": thread,
                                      "slot": shop.slot, "ticketPage": page]
                if let known { b["revision"] = known }
                if let focusTicket, focusTicket.hasPrefix("YC-"), !focusTicket.hasPrefix("YC-held-") { b["focusTicket"] = focusTicket }
                if !draftIds.isEmpty { b["draftIds"] = Array(draftIds.prefix(128)) }
                return b
            case let .change(owner, desk, change, draftIds):
                guard let binding = owner.binding, let shop = owner.accounts?.first(where: {
                    $0.slot == desk.slot && $0.thread == desk.thread
                }) else { throw APIError.badURL }
                let phase = desk.phase ?? shop.phase
                guard desk.active == (phase == "active") else { throw APIError.badURL }
                switch change {
                case let .control(control): guard control.allowed(in: desk) else { throw APIError.badURL }
                case .answers("", false, _) where phase == "paused": break
                default: guard desk.active else { throw APIError.badURL }
                }
                var b: [String: Any] = ["binding": binding, "thread": desk.thread, "slot": desk.slot,
                    "ticketPage": desk.ticketPage, "authority": desk.authority, "revision": desk.revision, "consent": true]
                if !draftIds.isEmpty { b["draftIds"] = Array(draftIds.prefix(128)) }
                switch change {
                case let .control(control):
                    b["action"] = control.rawValue
                case let .printMode(mode):
                    guard desk.printing != nil, ["off", "manual", "auto"].contains(mode) else { throw APIError.badURL }
                    b["action"] = "printMode"
                    b["mode"] = mode
                case let .printSlip(order):
                    guard let printing = desk.printing, ["manual", "auto"].contains(printing),
                          desk.orders.contains(where: { $0.id == order.id && $0.at == order.at &&
                              $0.revision == order.revision && $0.canPrint == true })
                    else { throw APIError.badURL }
                    b["action"] = "printSlip"
                    b["id"] = order.id
                    b["orderRevision"] = order.revision
                    b["orderAt"] = order.at
                case let .refund(order):
                    guard order.phase == "cancelled", order.refunded == false, order.paymentReview == false, order.paid > 0,
                          desk.orders.contains(where: { $0.id == order.id && $0.at == order.at &&
                              $0.revision == order.revision && $0.paid == order.paid && $0.phase == "cancelled" &&
                              $0.refunded == false && $0.paymentReview == false })
                    else { throw APIError.badURL }
                    b["action"] = "refund"
                    b["id"] = order.id
                    b["orderRevision"] = order.revision
                    b["orderAt"] = order.at
                    b["amount"] = order.paid
                case let .receipt(order):
                    guard order.phase == "done", !order.hold, order.paymentReview != true,
                          order.total > order.paid, order.paid >= 0,
                          desk.orders.contains(where: { $0.id == order.id && $0.at == order.at &&
                              $0.revision == order.revision && $0.paid == order.paid && $0.total == order.total })
                    else { throw APIError.badURL }
                    b["action"] = "recordReceipt"
                    b["id"] = order.id
                    b["orderRevision"] = order.revision
                    b["orderAt"] = order.at
                    b["amount"] = order.total - order.paid
                case let .step(order, step, skipQr):
                    if step == "cancel" || step == "writeOff" {
                        guard order.phase == "shipping", !order.pickup, !order.dispatched || order.deliveryFailed == true else { throw APIError.badURL }
                        b["stopped"] = true
                        if step == "writeOff" {
                            guard order.canWriteOff == true else { throw APIError.badURL }
                            b["writeOff"] = true
                        } else if order.deliveryFailed == true { b["restocked"] = true }
                    } else if step == "resume" {
                        guard order.canRetryDelivery == true else { throw APIError.badURL }
                        b["retryDelivery"] = true
                    }
                    if step == "delivered" && skipQr { b["skipQr"] = true }
                    b["action"] = "step"
                    b["id"] = order.id
                    b["orderRevision"] = order.revision
                    b["orderAt"] = order.at
                    b["step"] = step == "writeOff" ? "cancel" : step
                case let .product(name, price, limit, unit):
                    guard desk.pricing == true, !name.isEmpty, (1...1_000_000_000).contains(price),
                          limit > 0, limit <= 100_000 else { throw APIError.badURL }
                    b["action"] = "addProduct"
                    b["firstCatalog"] = !desk.automatic
                    b["product"] = ["name": name, "price": price, "limit": limit, "unit": unit] as [String: Any]
                case let .answers(text, automatic, authority):
                    guard desk.answers != nil, desk.authority == authority, text.utf16.count <= 6000 else { throw APIError.badURL }
                    let clearing = text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    b["action"] = "answers"
                    b["text"] = clearing ? "" : text
                    b["automatic"] = !clearing && automatic
                case let .reply(ticket, text):
                    b["action"] = "ticketReply"
                    b["id"] = ticket.id
                    b["ticketVersion"] = ticket.version
                    b["text"] = text
                }
                return b
            case .list:
                return ["action": "list"]
            case let .verify(owner, token, language):
                guard let binding = owner.binding, let slot = owner.slot,
                      token.utf8.count <= 289,
                      token.range(of: #"^[0-9]{1,32}:[a-zA-Z0-9_-]{1,256}\z"#, options: .regularExpression) != nil
                else { throw APIError.badURL }
                return ["action": "begin", "binding": binding, "slot": slot, "language": language, "token": token]
            case let .approve(owner, candidate, dailyLimit):
                guard let binding = owner.binding, let slot = owner.slot, slot == candidate.slot,
                      candidate.phase == "candidate", let id = candidate.id, let bot = candidate.accountId,
                      let version = candidate.termsVersion, candidate.terms?.isEmpty == false,
                      let plan = candidate.providerPlan else { throw APIError.badURL }
                var body: [String: Any] = ["action": "activate", "binding": binding, "slot": slot, "id": id, "accountId": bot,
                                           "termsVersion": version, "providerPlan": plan && dailyLimit == nil, "consent": true]
                if let dailyLimit {
                    guard let maximum = candidate.maxLimit, dailyLimit > 0, dailyLimit <= maximum,
                          !plan || candidate.allowPlan == true else { throw APIError.badURL }
                    body["dailyLimit"] = dailyLimit
                    body["acceptLimit"] = true
                }
                return body
            }
        }
    }
}
