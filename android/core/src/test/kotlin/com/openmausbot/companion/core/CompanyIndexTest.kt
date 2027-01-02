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
    private val owner = CompanionClient.MobileHistoryScope("owner", 7)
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
    @Test fun profileOnlyDirectoryIsExplicitAndCannotContradictReviewAccess() {
        fun directory(flags: String) = decodeCompanyIndex("""{"version":0,"companies":[],$flags}""".toByteArray())
        assertTrue(directory("\"profilesOnly\":true").profilesOnly)
        assertFalse(directory("\"reviewOnly\":true").profilesOnly)
        assertFails { directory("\"profilesOnly\":true,\"reviewOnly\":true") }
        assertFails { directory("\"profilesOnly\":1") }
        assertFails { directory("\"profilesOnly\":\"true\"") }
        assertFalse(directory("\"reviewOnly\":true").profileAccess)
        assertFalse(directory("\"reviewOnly\":true,\"profileAccess\":false").profileAccess)
        assertTrue(directory("\"reviewOnly\":true,\"profileAccess\":true").profileAccess)
        assertFails { directory("\"reviewOnly\":true,\"profileAccess\":\"true\"") }
        assertFails { directory("\"reviewOnly\":true,\"profileAccess\":1") }
    }
    @Test fun readsEveryCompanyWithinTheResponseBudgetAndValidatesTheLastRow() {
        val entries = (1..100).map { n ->
            val key = id.dropLast(12) + n.toString().padStart(12, '0')
            """{"id":"$key","revision":1,"name":"Công ty $n"}"""
        }
        fun index(last: String) = """{"version":100,"companies":[${entries.dropLast(1).joinToString(",")},$last],"reviewOnly":true}""".toByteArray()
        val rows = decodeCompanyIndex(index(entries.last()))
        assertTrue(rows.reviewOnly)
        assertEquals((1..100).map { "Công ty $it" }, rows.companies.map { it.name })
        assertFails { decodeCompanyIndex(index(entries.first())) }
        assertFails { decodeCompanyIndex(index(entries.last().replace("\"revision\":1", "\"revision\":0"))) }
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
        val atLimit = json("Studio").padEnd(16_384)
        assertEquals("Studio", decodeCompanyIndex(atLimit.toByteArray()).companies.single().name)
        assertFails { decodeCompanyIndex((atLimit + " ").toByteArray()) }
        assertFails { decodeCompanyIndex(ByteArray(16_385)) }
        assertFails { decodeCompanyIndex(byteArrayOf(0xc3.toByte(),0x28)) }
    }
    @Test fun pageCursorMustAdvanceInStrictIdOrderAndMarkTheLastRow() {
        val second = id.replaceFirst("a", "b")
        val firstRow = """{"id":"$id","revision":1,"name":"First"}"""
        val secondRow = """{"id":"$second","revision":1,"name":"Second"}"""
        fun page(rows: String, cursor: String) =
            """{"version":2,"companies":[$rows],"nextAfter":$cursor}""".toByteArray()
        assertEquals(second, decodeCompanyIndex(page("$firstRow,$secondRow", "\"$second\"")).nextAfter)
        for (cursor in listOf("null", "true", "2", "\"bad\"", "\"$id\"")) {
            assertFails { decodeCompanyIndex(page("$firstRow,$secondRow", cursor)) }
        }
        assertFails { decodeCompanyIndex(page("", "\"$id\"")) }
        assertFails { decodeCompanyIndex(page("$secondRow,$firstRow", "\"$id\"")) }
        assertFails { decodeCompanyIndex(json().toByteArray(), after = id) }
        assertFails { decodeCompanyIndex(json().toByteArray(), after = second) }
        assertFails { decodeCompanyIndex("""{"version":2,"companies":[]}""".toByteArray(), after = id) }
    }

    @Test fun clientFetchesAllPagesOrRejectsTheWholeIndexWhenScopeOrSnapshotChanges() = runTest {
        val origin = "https://mobile.example.invalid"
        val env = "startupbot-mobile:$origin"
        val token = "sb_mobile_" + "A".repeat(43)
        val connection = requireNotNull(Connection.parse(origin)).copy(serverEnvironmentId = env)
        fun key(n: Int) = id.dropLast(12) + n.toString().padStart(12, '0')
        val keys = (1..101).map(::key)
        val name = "企".repeat(100)
        val pages = keys.chunked(35).map { chunk ->
            val rows = chunk.joinToString(",") { """{"id":"$it","revision":1,"name":"$name"}""" }
            val last = chunk.last()
            val cursor = if (last == keys.last()) "" else ""","nextAfter":"$last""""
            """{"version":101,"companies":[$rows],"reviewOnly":true$cursor}"""
        }
        val requested = mutableListOf<String>()
        fun client(reply: (Int) -> String): CompanionClient {
            val http = OkHttpClient.Builder().addInterceptor { chain ->
                val request = chain.request()
                val body = when (request.url.encodedPath) {
                    "/.well-known/openmausbot/environment" -> """{"environmentId":"$env","label":"Fixture"}"""
                    "/api/opc" -> {
                        assertEquals("7", request.header("X-StartupBot-History-Generation"))
                        val buffer = okio.Buffer()
                        request.body!!.writeTo(buffer)
                        requested.add(buffer.readUtf8())
                        reply(requested.lastIndex)
                    }
                    else -> error("Unexpected request")
                }
                Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("Fixture")
                    .body(body.toResponseBody("application/json".toMediaType()))
                    .header("Content-Type", "application/json").build()
            }.build()
            return CompanionClient(connection, token, http)
        }
        val value = client { pages[it] }.mobileCompanyIndex(owner) { true }
        assertEquals(keys, value.companies.map { it.id })
        assertTrue(value.reviewOnly)
        assertEquals(101L, value.version)
        assertEquals(3, requested.size)
        for (i in 1..2) {
            val after = key(i * 35)
            val expected = """{"action":"list","account":"owner","paged":true,"after":"$after","version":101}"""
            assertEquals(Json.parseToJsonElement(expected), Json.parseToJsonElement(requested[i]))
        }
        fun combined(text: String) = text.replace("\"reviewOnly\":true", "\"reviewOnly\":true,\"profileAccess\":true")
        requested.clear()
        val both = client { combined(pages[it]) }.mobileCompanyIndex(owner) { true }
        assertTrue(both.canManageProfiles && both.reviewOnly)
        assertEquals(keys, both.companies.map { it.id })
        for (invalid in listOf(pages[0], combined(pages[1]), pages[1].replace("\"version\":101", "\"version\":102"),
            pages[1].replace("\"reviewOnly\":true", "\"reviewOnly\":false"), pages[1].padEnd(16_385))) {
            requested.clear()
            assertFails { client { if (it == 0) pages[0] else invalid }.mobileCompanyIndex(owner) { true } }
            assertEquals(2, requested.size)
        }
        requested.clear()
        assertFails { client { pages[it] }.mobileCompanyIndex(owner) { requested.isEmpty() } }
        assertEquals(1, requested.size)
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
                    assertEquals("7", req.header("X-StartupBot-History-Generation"))
                    assertEquals("POST",req.method);assertEquals("Bearer $token",req.header("Authorization"))
                    val bytes=okio.Buffer();req.body!!.writeTo(bytes)
                    assertEquals(Json.parseToJsonElement("""{"action":"list","account":"owner","paged":true}"""),Json.parseToJsonElement(bytes.readUtf8()))
                    json()
                }
                else->error("Unexpected request")
            }
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(200).message("Fixture").header("Content-Type","application/json").body(payload.toResponseBody("application/json".toMediaType())).build()
        }.build()
        assertEquals("Công ty",CompanionClient(c,token,http).mobileCompanyIndex(owner, { true }).companies.single().name)
        val before=requests.size
        assertFails { CompanionClient(c.copy(serverEnvironmentId=null),token,http).mobileCompanyIndex(owner) { true } }
        assertFails { CompanionClient(c,"paired-token",http).mobileCompanyIndex(owner) { true } }
        assertFails { CompanionClient(c,token,http).mobileCompanyIndex(owner.copy(account = "bad\naccount")) { true } }
        assertFails { CompanionClient(c,token,http).mobileCompanyIndex(owner.copy(historyGeneration = -1)) { true } }
        assertEquals(before,requests.size)
        assertFails { CompanionClient(c,token,http).mobileCompanyIndex(owner) { false } }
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
