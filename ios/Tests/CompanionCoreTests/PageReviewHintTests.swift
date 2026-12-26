import XCTest
@testable import CompanionCore
final class PageReviewHintTests:XCTestCase{
    func testLiveStaticHintAndCacheDeny() throws{
        let doc=String(repeating:"a",count:64),fields:[String:Any]=["v":1,"source":"html","doc":doc,"rev":2,"bytes":40]
        func hint(_ x:Any)throws->PageReviewHint{try JSONDecoder().decode(PageReviewHint.self,from:JSONSerialization.data(withJSONObject:x,options:.fragmentsAllowed))}
        let v=try hint(fields);XCTAssertEqual(v.doc,doc);XCTAssertNil(try JSONDecoder().decode(PageReviewHint.self,from:JSONEncoder().encode(v)).doc)
        for x in [["source":"mcp"],["format":"jsx"],["bytes":1048577],["live":true],["doc":"bad"]] as [[String:Any]]{XCTAssertNil(try hint(fields.merging(x){_,b in b}).doc)}
    }

    func testSeparatePrivateReceipt()throws{
        for state in ["published","uncertain","reviewed","executing"]{
            let fields:[String:Any]=["id":UUID().uuidString,"rev":2,"visibility":"owner","state":state,"expiresAt":Date().timeIntervalSince1970*1000+60000]
            let r=try JSONDecoder().decode(MobilePageReviewReceipt.self,from:JSONSerialization.data(withJSONObject:fields))
            XCTAssertEqual(r.valid(publishing:true),state != "reviewed");XCTAssertEqual(r.isValid,state=="reviewed")
        }
    }
}
