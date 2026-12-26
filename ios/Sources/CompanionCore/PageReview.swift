import Foundation
public struct PageReviewHint:Codable,Hashable,Sendable{
    public let doc:String?
    public let rev:Int
    private enum Key:String,CodingKey {case v,source,doc,rev,live,liveHeld,blocked,report,format,bytes}
    public init(from decoder:Decoder)throws{
        let c=try? decoder.container(keyedBy:Key.self)
        let id=try? c?.decode(String.self,forKey:.doc)
        let n=(try? c?.decode(Int.self,forKey:.rev)) ?? -1,bytes=(try? c?.decode(Int.self,forKey:.bytes)) ?? 0
        let valid=(try? c?.decode(Int.self,forKey:.v))==1 && (try? c?.decode(String.self,forKey:.source))=="html" && n>=0 && (1...1_048_576).contains(bytes) &&
            c?.contains(.live)==false && c?.contains(.liveHeld)==false && c?.contains(.blocked)==false && c?.contains(.report)==false && c?.contains(.format)==false &&
            id?.utf8.count==64 && id?.utf8.allSatisfy{(48...57).contains($0)||(97...102).contains($0)}==true
        doc=valid ? id:nil;rev=valid ? n:-1
    }
    public func encode(to encoder:Encoder)throws{var c=encoder.container(keyedBy:Key.self);try c.encodeIfPresent(doc,forKey:.doc);try c.encode(rev,forKey:.rev)}
}
public struct PageReviewCandidate:Decodable,Equatable,Sendable{
    public let rev:Int;public let doc:String;public let title:String;public let manifest:String?
    public var hasPrivateManifest:Bool{manifest?.utf8.count==64&&manifest?.utf8.allSatisfy{(48...57).contains($0)||(97...102).contains($0)}==true}
    public var isValid:Bool{rev>=0 && doc.utf8.count==64 && doc.utf8.allSatisfy{(48...57).contains($0)||(97...102).contains($0)} && !title.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty && title.unicodeScalars.count<=80 && title.unicodeScalars.allSatisfy{$0.properties.generalCategory != .control && $0.properties.generalCategory != .format}}
}
public enum PageReviewVisibility:String,Codable,Sendable{case owner,shared="public"}
public struct MobilePageReviewReceipt:Decodable,Equatable,Sendable{
    public let id:UUID;public let rev:Int;public let visibility:PageReviewVisibility;public let state:String;public let expiresAt:Double
    public var isValid:Bool{valid(publishing:false)}
    public func valid(publishing:Bool)->Bool{let u=id.uuid;return (u.6 & 0xf0)==0x40&&(u.8 & 0xc0)==0x80&&rev>=0&&(publishing ? visibility == .owner && ["pending","reviewing","executing","published","uncertain","failed","declined","expired","revoked","stale"].contains(state) : ["pending","reviewing","reviewed","declined","expired","revoked","stale"].contains(state))&&expiresAt.isFinite&&expiresAt>0&&expiresAt<=Date().timeIntervalSince1970*1000+86_400_000}
}

// A phone may reconnect to the same computer and see the same transcript.
// A request key and its readback handle belong to just one authenticated greeting.
public struct PageReviewSource: Hashable, Sendable {
    public let connectionID: String
    public let revision: UUID
    public let stream: UInt64
    public let botID: String
    public let thread: String
    public let message: String
    public let hint: PageReviewHint
    public let publishing: Bool

    public init(connectionID: String, revision: UUID, stream: UInt64, botID: String,
                thread: String, message: String, hint: PageReviewHint, publishing: Bool) {
        self.connectionID = connectionID
        self.revision = revision
        self.stream = stream
        self.botID = botID
        self.thread = thread
        self.message = message
        self.hint = hint
        self.publishing = publishing
    }
}

public enum PageReviewAction: Sendable {
    case submit(PageReviewCandidate, PageReviewVisibility, replacingExpired: UUID? = nil)
    case check(UUID)
}

public struct PageReviewRequest: Equatable, Sendable {
    public let requestID: UUID
    public let visibility: PageReviewVisibility
    public let manifest: String?
    public fileprivate(set) var receipt: MobilePageReviewReceipt?
    public fileprivate(set) var busy = false
    public fileprivate(set) var failed = false
}

// Held in memory by the session on the main actor. Never persist the page or a grant.
public struct PageReviewRequests: Sendable {
    private var records: [PageReviewSource: PageReviewRequest] = [:]
    public init() {}
    public subscript(source: PageReviewSource) -> PageReviewRequest? { records[source] }

    // Only an authenticated receipt can release this source. Local time never decides.
    public func canRenew(_ source: PageReviewSource, expired id: UUID) -> Bool {
        guard let request = records[source], !request.busy, !request.failed,
              let receipt = request.receipt else { return false }
        return receipt.id == id && receipt.state == "expired"
    }

    public mutating func begin(_ action: PageReviewAction, for source: PageReviewSource) -> PageReviewRequest? {
        let previous = records[source]
        guard previous?.busy != true else { return nil }
        var request: PageReviewRequest
        switch action {
        case let .check(id):
            guard let previous, let receipt = previous.receipt, receipt.id == id,
                  ["pending", "reviewing", "executing"].contains(receipt.state) else { return nil }
            request = previous
        case let .submit(page, visibility, replacingExpired):
            guard page.isValid, page.rev == source.hint.rev, page.doc == source.hint.doc,
                  !source.publishing || (visibility == .owner && page.hasPrivateManifest) else { return nil }
            if let id = replacingExpired {
                guard canRenew(source, expired: id) else { return nil }
                request = PageReviewRequest(requestID: UUID(), visibility: visibility, manifest: page.manifest)
            } else if let previous {
                // The first response may have been lost after the Mac enqueued the request.
                guard previous.receipt == nil, previous.visibility == visibility,
                      previous.manifest == page.manifest else { return nil }
                request = previous
            } else {
                request = PageReviewRequest(requestID: UUID(), visibility: visibility, manifest: page.manifest)
            }
        }
        request.busy = true
        request.failed = false
        records[source] = request
        return request
    }

    public mutating func finish(_ attempt: PageReviewRequest, for source: PageReviewSource,
                                receipt: MobilePageReviewReceipt?) {
        guard attempt.busy, records[source] == attempt else { return }
        var request = attempt
        request.busy = false
        if let receipt, receipt.valid(publishing: source.publishing),
           receipt.rev == source.hint.rev, receipt.visibility == request.visibility,
           request.receipt == nil || request.receipt?.id == receipt.id {
            request.receipt = receipt
        } else {
            request.failed = true
        }
        records[source] = request
    }
}
