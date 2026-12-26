package com.openmausbot.companion.ui
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import com.openmausbot.companion.R
import com.openmausbot.companion.core.*
import java.util.UUID
import kotlinx.coroutines.launch
@Composable internal fun PageReviewRequestView(session:Session,hint:PageReviewHint,thread:String,message:String,connectionId:String?,epoch:Long,stream:Long,publishing:Boolean=false){
    val scope=rememberCoroutineScope()
    var page by remember{mutableStateOf<PageReviewCandidate?>(null)}
    var receipt by remember{mutableStateOf<MobilePageReviewReceipt?>(null)}
    var probed by remember{mutableStateOf(false)};var choosing by remember{mutableStateOf(false)};var selected by remember{mutableStateOf("owner")}
    var chosen by remember{mutableStateOf<String?>(null)};var failed by remember{mutableStateOf(false)};var busy by remember{mutableStateOf(false)}
    val key=remember{UUID.randomUUID()}
    suspend fun probe(showFailure:Boolean){if(busy)return;busy=true;try{val p=session.withLocalPageReview(hint,thread,message,connectionId,epoch,stream){it.pageReviewCandidate(thread,message,publishing)}
        if(p!=null&&p.rev==hint.rev&&p.doc==hint.doc){page=p;failed=false}else{page=null;failed=showFailure}}finally{busy=false;probed=true}}
    LaunchedEffect(hint,thread,message,connectionId,epoch,stream){probe(false)}
    val p=page
    if(p==null){if(probed)Column{TextButton(enabled=!busy,onClick={scope.launch{probe(true)}}){Text(stringResource(if(publishing)R.string.private_publish_check else R.string.page_review_check))};if(failed)Text(stringResource(R.string.page_review_unavailable))};return}
    fun submit(v:String){if(busy||(chosen!=null&&chosen!=v))return;busy=true;chosen=v;scope.launch{try{val q=session.withLocalPageReview(hint,thread,message,connectionId,epoch,stream){it.requestPageReview(thread,message,key,p.doc,p.rev,v,p.manifest,publishing)}
        if(q!=null&&q.rev==p.rev&&q.visibility==v){receipt=q;failed=false}else failed=true}finally{busy=false}}}
    Column(modifier=Modifier.testTag(if(publishing)"transcript.privatePublish" else "transcript.pageReview")){
        val r=receipt
        if(r!=null){val state=when(r.state){"pending","reviewing","executing"->if(publishing)R.string.private_publish_pending else R.string.page_review_pending;"published"->R.string.private_publish_published;"uncertain"->R.string.private_publish_uncertain;"reviewed"->R.string.page_review_reviewed;else->if(publishing)R.string.private_publish_closed else R.string.page_review_closed};Text(stringResource(state))
            if(r.state in listOf("pending","reviewing","executing"))TextButton(enabled=!busy,onClick={if(!busy){busy=true;scope.launch{try{val q=session.withLocalPageReview(hint,thread,message,connectionId,epoch,stream){it.pageReviewReceipt(UUID.fromString(r.id),publishing)}
                if(q!=null&&q.id==r.id&&q.rev==r.rev&&q.visibility==r.visibility){receipt=q;failed=false}else failed=true}finally{busy=false}}}}){Text(stringResource(if(publishing)R.string.private_publish_check else R.string.page_review_check))}
        }else if(chosen!=null)TextButton(enabled=!busy,onClick={chosen?.let(::submit)}){Text(stringResource(if(publishing)R.string.private_publish_check else R.string.page_review_check))}
        else TextButton(enabled=!busy,onClick={selected="owner";choosing=true}){Text(stringResource(if(publishing)R.string.private_publish_request else R.string.page_review_request))}
        if(failed)Text(stringResource(R.string.page_review_unavailable))
    }
    if(choosing)AlertDialog(onDismissRequest={choosing=false},title={Text(stringResource(if(publishing)R.string.private_publish_request else R.string.page_review_request))},
        text={Column{Text(p.title);Text(stringResource(R.string.page_review_version,p.rev));Text(stringResource(if(publishing)R.string.private_publish_note else R.string.page_review_note));for(v in (if(publishing)listOf("owner") else listOf("owner","public")))TextButton(onClick={selected=v}){Text((if(selected==v)"✓ " else "")+stringResource(if(v=="owner")R.string.page_review_owner else R.string.page_review_public))}}},
        confirmButton={TextButton(onClick={choosing=false;submit(selected)}){Text(stringResource(if(publishing)R.string.private_publish_request else R.string.page_review_request))}},dismissButton={TextButton(onClick={choosing=false}){Text(stringResource(android.R.string.cancel))}})
}
