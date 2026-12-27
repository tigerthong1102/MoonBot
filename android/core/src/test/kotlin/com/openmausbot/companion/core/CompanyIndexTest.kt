package com.openmausbot.companion.core

import kotlin.test.*
import kotlinx.coroutines.test.runTest
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import kotlinx.serialization.json.Json

class CompanyIndexTest {
    private val id = "a1234567-1234-4abc-9abc-123456789abc"
    private fun json(name:String = "Công ty", version:Long = 2): String =
        """{"version":$version,"companies":[{"id":"$id","revision":1,"name":"$name"}],"reviewOnly":true}"""
    @Test fun actualIndexShapeAndOwnerHint() {
        val p = decodeCompanyIndex(json().toByteArray())
        assertEquals(2L,p.version); assertEquals("Công ty",p.companies.single().name); assertTrue(p.reviewOnly)
        assertEquals("owner", advertisedCompanyAccount("owner","owner"))
        for ((a,b) in listOf(null to "owner","owner" to null,"owner" to "other","" to "","owner\n" to "owner\n")) assertNull(advertisedCompanyAccount(a,b))
        assertEquals("شرکت‌من",decodeCompanyIndex(json("شرکت‌من").toByteArray()).companies.single().name)
        assertFalse(decodeCompanyIndex("""{"version":0,"companies":[]}""".toByteArray()).reviewOnly)
    }
    @Test fun rejectsArbitraryRecordsOrMalformedAndOversizedResponses() {
        val invalid=listOf(
            json().replace("\"revision\":1","\"revision\":0"),
            json(version = -1L),
            json().replace(id,"not-an-id"),
            json().replace("\"reviewOnly\":true","\"reviewOnly\":\"true\""),
            json().replace("\"revision\":1","\"revision\":1,\"goal\":\"private data\""),
            json().replace("\"version\":2","\"version\":2,\"provider\":\"external\""),
            json("x\\u202eother"),json("x\\nother"),json("x".repeat(101)),
            """{"version":2,"companies":[{"id":"$id","revision":1,"name":"One"},{"id":"$id","revision":2,"name":"Two"}]}"""
        )
        invalid.forEach { assertFails { decodeCompanyIndex(it.toByteArray()) } }
        assertFails { decodeCompanyIndex(ByteArray(16_385)) }
        assertFails { decodeCompanyIndex(byteArrayOf(0xc3.toByte(),0x28)) }
    }
    @Test fun realClientSendsOnlyFixedListAndRejectsNonStandaloneBeforeSending() = runTest {
        val origin="https://mobile.example.invalid"
        val env="startupbot-mobile:$origin"
        val token="sb_mobile_"+"A".repeat(43)
        val c=requireNotNull(Connection.parse(origin)).copy(serverEnvironmentId=env)
        val requests=mutableListOf<String>()
        val http=OkHttpClient.Builder().addInterceptor{chain->
            val req=chain.request()
            requests.add(req.url.encodedPath)
            val payload=when(req.url.encodedPath){
                "/.well-known/openmausbot/environment"->{ assertNull(req.header("Authorization")); """{"environmentId":"$env","label":"Fixture"}""" }
                "/api/opc"->{
                    assertEquals("POST",req.method);assertEquals("Bearer $token",req.header("Authorization"))
                    val bytes=okio.Buffer();req.body!!.writeTo(bytes)
                    assertEquals(Json.parseToJsonElement("""{"action":"list","account":"owner"}"""),Json.parseToJsonElement(bytes.readUtf8()))
                    json()
                }
                else->error("Unexpected request")
            }
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(200).message("Fixture").header("Content-Type","application/json").body(payload.toResponseBody("application/json".toMediaType())).build()
        }.build()
        assertEquals("Công ty",CompanionClient(c,token,http).mobileCompanyIndex("owner", { true }).companies.single().name)
        val before=requests.size
        assertFails { CompanionClient(c.copy(serverEnvironmentId=null),token,http).mobileCompanyIndex("owner") { true } }
        assertFails { CompanionClient(c,"paired-token",http).mobileCompanyIndex("owner") { true } }
        assertFails { CompanionClient(c,token,http).mobileCompanyIndex("bad\naccount") { true } }
        assertEquals(before,requests.size)
        assertFails { CompanionClient(c,token,http).mobileCompanyIndex("owner") { false } }
        assertEquals(1,requests.count { it == "/api/opc" })
        val active = CompanionClient(c, token, http)
        val list = CompanionClient.ReminderList("owner", 42, emptyList())
        val beforeGuards = requests.size
        var dispatched = 0
        val deny: suspend () -> Unit = {
            dispatched++
            throw kotlinx.coroutines.CancellationException("Expired before dispatch")
        }
        assertFailsWith<kotlinx.coroutines.CancellationException> { active.mobileToday(0, deny) }
        assertFailsWith<kotlinx.coroutines.CancellationException> { active.mobileReminders(deny) }
        assertFailsWith<kotlinx.coroutines.CancellationException> {
            active.editMobileReminder(list, "old", null, "", "", beforeDispatch = deny)
        }
        assertEquals(3, dispatched)
        assertEquals(List(3) { "/.well-known/openmausbot/environment" }, requests.drop(beforeGuards))
    }
}
