package com.openmausbot.companion.core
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
