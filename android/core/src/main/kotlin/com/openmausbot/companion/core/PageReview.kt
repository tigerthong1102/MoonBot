package com.openmausbot.companion.core
import java.util.UUID
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.buildClassSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.*
@Serializable(with=PageReviewHintCodec::class)
data class PageReviewHint(val doc:String?=null,val rev:Int=-1)
object PageReviewHintCodec:KSerializer<PageReviewHint>{
    override val descriptor=buildClassSerialDescriptor("PageReviewHint")
    override fun deserialize(decoder:Decoder):PageReviewHint{
        val x=(decoder as JsonDecoder).decodeJsonElement() as? JsonObject?:return PageReviewHint()
        fun text(k:String)=(x[k] as? JsonPrimitive)?.takeIf{it.isString}?.content
        fun num(k:String)=(x[k] as? JsonPrimitive)?.takeUnless{it.isString}?.intOrNull
        val doc=text("doc")?:return PageReviewHint();val rev=num("rev")?:return PageReviewHint();val bytes=num("bytes")?:return PageReviewHint()
        if(text("source")!="html"||num("v")!=1||rev<0||bytes !in 1..1_048_576||!Regex("[a-f0-9]{64}").matches(doc)||listOf("format","live","liveHeld","blocked","report").any{x.containsKey(it)})return PageReviewHint()
        return PageReviewHint(doc,rev)
    }
    override fun serialize(encoder:Encoder,value:PageReviewHint){(encoder as JsonEncoder).encodeJsonElement(buildJsonObject{value.doc?.let{put("doc",it)};put("rev",value.rev)})}
}
@Serializable data class PageReviewCandidate(val rev:Int,val doc:String,val title:String,val manifest:String?=null)
@Serializable data class MobilePageReviewReceipt(val id:String,val rev:Int,val visibility:String,val state:String,val expiresAt:Long)
val PageReviewCandidate.isValid:Boolean get()=rev>=0&&Regex("[a-f0-9]{64}").matches(doc)&&title.isNotBlank()&&title.codePointCount(0,title.length)<=80&&title.none{it.category==CharCategory.CONTROL||it.category==CharCategory.FORMAT}
val PageReviewCandidate.hasPrivateManifest:Boolean get()=manifest?.matches(Regex("[a-f0-9]{64}"))==true
val MobilePageReviewReceipt.isValid:Boolean get()=valid(false)
fun MobilePageReviewReceipt.valid(publishing:Boolean):Boolean=rev>=0&&Regex("[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}").matches(id)&&(if(publishing)visibility=="owner"&&state in setOf("pending","reviewing","executing","published","uncertain","failed","declined","expired","revoked","stale") else visibility in setOf("owner","public")&&state in setOf("pending","reviewing","reviewed","declined","expired","revoked","stale"))&&expiresAt>0&&expiresAt<=System.currentTimeMillis()+86_400_000L

// The same computer and transcript can be reused across authenticated greetings.
data class PageReviewSource(
    val connectionId: String,
    val epoch: Long,
    val stream: Long,
    val botId: String,
    val thread: String,
    val message: String,
    val hint: PageReviewHint,
    val publishing: Boolean,
)

sealed interface PageReviewAction {
    data class Submit(val page: PageReviewCandidate, val visibility: String, val replacingExpired: String? = null) : PageReviewAction
    data class Check(val id: String) : PageReviewAction
}

data class PageReviewRequest internal constructor(
    val requestId: UUID,
    val visibility: String,
    val manifest: String?,
    val receipt: MobilePageReviewReceipt? = null,
    val busy: Boolean = false,
    val failed: Boolean = false,
)

// Session serializes changes with pairedReadLock. Never persist the page or a grant.
internal class PageReviewRequests {
    private val records = MutableStateFlow<Map<PageReviewSource, PageReviewRequest>>(emptyMap())
    val state = records.asStateFlow()

    fun clear() { records.value = emptyMap() }

    // Only an authenticated receipt can release this source. Local time never decides.
    fun canRenew(source: PageReviewSource, expiredId: String): Boolean {
        val request = records.value[source] ?: return false
        val receipt = request.receipt ?: return false
        return !request.busy && !request.failed && receipt.id == expiredId && receipt.state == "expired"
    }

    fun begin(source: PageReviewSource, action: PageReviewAction): PageReviewRequest? {
        val previous = records.value[source]
        if (previous?.busy == true) return null
        val request = when (action) {
            is PageReviewAction.Check -> {
                val current = previous ?: return null
                val receipt = current.receipt ?: return null
                if (receipt.id != action.id || receipt.state !in setOf("pending", "reviewing", "executing")) return null
                current
            }
            is PageReviewAction.Submit -> {
                val page = action.page
                if (!page.isValid || page.rev != source.hint.rev || page.doc != source.hint.doc ||
                    action.visibility !in setOf("owner", "public") ||
                    (source.publishing && (action.visibility != "owner" || !page.hasPrivateManifest))) return null
                if (action.replacingExpired != null) {
                    if (!canRenew(source, action.replacingExpired)) return null
                } else if (previous != null) {
                    // A lost response may mean the host already accepted this exact request.
                    if (previous.receipt != null || previous.visibility != action.visibility ||
                        previous.manifest != page.manifest) return null
                }
                if (action.replacingExpired != null || previous == null)
                    PageReviewRequest(UUID.randomUUID(), action.visibility, page.manifest)
                else previous
            }
        }
        val attempt = request.copy(busy = true, failed = false)
        records.value = records.value + (source to attempt)
        return attempt
    }

    fun finish(source: PageReviewSource, attempt: PageReviewRequest, result: MobilePageReviewReceipt?) {
        if (!attempt.busy || records.value[source] != attempt) return
        val receipt = result?.takeIf {
            it.valid(source.publishing) && it.rev == source.hint.rev && it.visibility == attempt.visibility &&
                (attempt.receipt == null || attempt.receipt.id == it.id)
        }
        records.value = records.value + (source to attempt.copy(
            busy = false, failed = receipt == null, receipt = receipt ?: attempt.receipt,
        ))
    }
}
