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
