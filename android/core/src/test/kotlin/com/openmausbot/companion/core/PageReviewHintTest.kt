package com.openmausbot.companion.core
import kotlinx.serialization.json.*
import kotlin.test.*
class PageReviewHintTest {
    @Test fun currentStaticHintOnlyAndNoCachedGrant(){
        val doc="a".repeat(64);val base=buildJsonObject{put("v",1);put("source","html");put("doc",doc);put("rev",2);put("bytes",40)}
        fun hint(x:JsonElement)=CompanionJson.decodeFromJsonElement(PageReviewHint.serializer(),x)
        val v=hint(base);assertEquals(doc,v.doc);assertNull(hint(CompanionJson.encodeToJsonElement(PageReviewHint.serializer(),v)).doc)
        for((k,x) in mapOf("source" to JsonPrimitive("mcp"),"format" to JsonPrimitive("jsx"),"bytes" to JsonPrimitive(1048577),"live" to JsonPrimitive(true),"doc" to JsonPrimitive("bad")))assertNull(hint(JsonObject(base+mapOf(k to x))).doc)
    }

    @Test fun privateReceiptIsNotAReview(){
        for(s in listOf("published","uncertain","reviewed","executing")){
            val r=MobilePageReviewReceipt(java.util.UUID.randomUUID().toString(),2,"owner",s,System.currentTimeMillis()+60000L)
            assertEquals(s!="reviewed",r.valid(true));assertEquals(s=="reviewed",r.isValid);assertFalse(r.copy(visibility="public").valid(true))
        }
    }
}
