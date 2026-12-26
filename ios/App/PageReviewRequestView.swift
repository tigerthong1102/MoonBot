import SwiftUI
import CompanionCore
@MainActor
struct PageReviewRequestView:View{
    @EnvironmentObject private var session:Session
    let hint:PageReviewHint;let thread:String;let message:String;let connectionID:String?;let revision:UUID;let stream:UInt64
    var publishing=false
    @State private var page:PageReviewCandidate?
    @State private var probed=false
    @State private var choosing=false
    @State private var busy=false
    @State private var failed=false
    @State private var chosen:PageReviewVisibility?
    @State private var id=UUID()
    @State private var receipt:MobilePageReviewReceipt?
    private func read<T:Sendable>(_ job:(CompanionClient)async throws->T)async->T?{await session.withLocalPageReview(hint,thread:thread,message:message,connectionID:connectionID,revision:revision,stream:stream,job)}
    var body:some View{
        VStack(alignment:.leading,spacing:5){
            if page != nil {
                if let receipt{Text(key(receipt.state),tableName:"PageReview").font(.footnote)
                    if ["pending","reviewing","executing"].contains(receipt.state){Button{Task{await check(receipt.id)}}label:{Text(LocalizedStringKey(publishing ? "private_publish_check":"page_review_check"),tableName:"PageReview")}.disabled(busy)}
                }else if let chosen{Button{Task{await submit(chosen)}}label:{Text(LocalizedStringKey(publishing ? "private_publish_check":"page_review_check"),tableName:"PageReview")}.disabled(busy)}
                else{Button{choosing=true}label:{Text(LocalizedStringKey(publishing ? "private_publish_request":"page_review_request"),tableName:"PageReview")}.disabled(busy)}
                if failed{Text("page_review_unavailable",tableName:"PageReview").font(.footnote)}
            }else if probed{Button{Task{await probe(showFailure:true)}}label:{Text(LocalizedStringKey(publishing ? "private_publish_check":"page_review_check"),tableName:"PageReview")}.disabled(busy);if failed{Text("page_review_unavailable",tableName:"PageReview").font(.footnote)}}
        }.accessibilityIdentifier(publishing ? "transcript.privatePublish":"transcript.pageReview").task{await probe(showFailure:false)}.confirmationDialog(Text(LocalizedStringKey(publishing ? "private_publish_request":"page_review_request"),tableName:"PageReview"),isPresented:$choosing,titleVisibility:.visible){
            Button{Task{await submit(.owner)}}label:{Text("page_review_owner",tableName:"PageReview")}
            if !publishing{Button{Task{await submit(.shared)}}label:{Text("page_review_public",tableName:"PageReview")}}
        }message:{if let page{Text(verbatim:page.title+"\n"+String(format:NSLocalizedString("page_review_version",tableName:"PageReview",comment:""),page.rev)+"\n"+NSLocalizedString(publishing ? "private_publish_note":"page_review_note",tableName:"PageReview",comment:""))}}
    }
    private func key(_ state:String)->LocalizedStringKey{switch state{case "pending","reviewing","executing":return publishing ? "private_publish_pending":"page_review_pending";case "published":return "private_publish_published";case "uncertain":return "private_publish_uncertain";case "reviewed":return "page_review_reviewed";default:return publishing ? "private_publish_closed":"page_review_closed"}}
    private func probe(showFailure:Bool)async{guard !busy else{return};busy=true;defer{busy=false;probed=true}
        let p=await read{try await $0.pageReviewCandidate(thread:thread,message:message,publishing:publishing)};if let p,p.doc==hint.doc,p.rev==hint.rev{page=p;failed=false}else{page=nil;failed=showFailure}}
    private func submit(_ v:PageReviewVisibility)async{guard let p=page,!busy,chosen==nil||chosen==v else{return};chosen=v;busy=true;defer{busy=false}
        let q=await read{try await $0.requestPageReview(thread:thread,message:message,id:id,doc:p.doc,rev:p.rev,visibility:v,manifest:p.manifest,publishing:publishing)}
        guard let q,q.visibility==v,q.rev==p.rev else{failed=true;return};receipt=q;failed=false}
    private func check(_ target:UUID)async{guard !busy else{return};busy=true;defer{busy=false}
        guard let q=await read({try await $0.pageReviewReceipt(target,publishing:publishing)}),q.id==target,q.rev==hint.rev,q.visibility==chosen else{failed=true;return};receipt=q;failed=false}
}
