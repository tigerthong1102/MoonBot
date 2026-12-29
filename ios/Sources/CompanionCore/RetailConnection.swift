import Foundation

public struct RetailRequest: Encodable, Sendable {
    public let action: String
    public var binding, provider, store, key, secret, link, slot, thread, order, token: String?
    public var branch, revision, authority: Int?
    public var consent: Bool?

    public init(_ action: String, binding: String? = nil) {
        self.action = action
        self.binding = binding
    }

    public enum TransferError: Error { case previewRequired }

    func recoverConflict(_ body: APIErrorBody) throws -> RetailConnection? {
        if action == "transfer", body.error == "retail_preview_required" { throw TransferError.previewRequired }
        return nil
    }
}

public struct RetailConnection: Decodable, Sendable {
    public struct Link: Decodable, Sendable, Identifiable {
        public let provider, store, id: String
    }
    public struct Source: Decodable, Sendable {
        public let name, thread, slot: String
        public let inboxOnly: Bool?
    }
    public struct Product: Decodable, Sendable {
        public let code, name, unit: String
        public let price: Int
    }
    public struct Branch: Decodable, Sendable, Identifiable {
        public let name: String
        public let id: Int
    }
    public struct Line: Decodable, Sendable {
        public let productCode, productName: String
        public let quantity, price: Int
    }
    public struct Change: Decodable, Sendable {
        public let name: String
        public let price, value: Int
    }
    public struct Order: Decodable, Sendable, Identifiable {
        public struct Transfer: Decodable, Sendable {
            public struct Destination: Decodable, Sendable {
                public let store: String
                public let name: String?
                public let branch: Int?
            }
            public let destination: Destination?
            public let state, provider: String
            public let remote: String?
            public let shopCode: String?
        }
        public let id, phase: String
        public let total: Int
        public let paid, fee: Int?
        public let hold, pickup, paymentReview, hasInstruction, sample, unsupportedQuantity: Bool?
        public let transfer: Transfer?

        public var transferReference: String {
            guard let transfer, transfer.remote?.isEmpty != false,
                  let code = transfer.shopCode, !code.isEmpty else { return id }
            return id + " " + code
        }

        public var eligible: Bool {
            phase == "kitchen" && pickup == true && total > 0 && fee == 0 && (paid ?? 0) == 0 &&
                unsupportedQuantity != true && hold != true && paymentReview != true && hasInstruction != true && sample != true && transfer == nil
        }
    }
    public let account, binding, id, store, provider, thread, slot, token, branch, result, remote: String?
    public let revision, authority, total: Int?
    public let ok: Bool?
    public let links: [Link]?
    public let sources: [Source]?
    public let orders: [Order]?
    public let products: [Product]?
    public let branches: [Branch]?
    public let changes: [Change]?
    public let lines: [Line]?
}
