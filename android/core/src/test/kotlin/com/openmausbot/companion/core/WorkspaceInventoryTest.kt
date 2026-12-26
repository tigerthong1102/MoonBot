package com.openmausbot.companion.core

import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class WorkspaceInventoryTest {
    @Test fun canonicalPathsAndProjection() {
        assertTrue(WorkspaceInventoryPath.isCanonical("")); assertTrue(WorkspaceInventoryPath.isCanonical("Báo cáo/Hồ sơ.pdf"))
        listOf("/etc","../x","a/../b","a//b","a/","a\\b","%2e%2e","%25252fsecret","a%2Fb","https://private.invalid","omb_page_code=secret","omb%5Fpage%5Fcode=secret","page.mausbot.page","a\u202eb"," a","%20a").forEach { assertFalse(WorkspaceInventoryPath.isCanonical(it),it) }
        val wire = TeamInventoryWire("Reports",listOf(TeamInventoryWire.Entry("April","Reports/April","folder",0),TeamInventoryWire.Entry("Summary.pdf","Reports/Summary.pdf","file",123),TeamInventoryWire.Entry("April","Reports/April","folder",0),TeamInventoryWire.Entry("outside","Other/outside","file",1),TeamInventoryWire.Entry("omb%5Fpage%5Fcode=secret","Reports/omb%5Fpage%5Fcode=secret","folder",0),TeamInventoryWire.Entry("negative","Reports/negative","file",-1)))
        val result = wire.projected("Reports"); assertEquals(listOf("April","Summary.pdf"),result.entries.map { it.name }); assertTrue(result.limited)
        assertFailsWith<APIError.Transport> { wire.projected("Other") }
    }
    @Test fun pairedScopeTeamDirectIdentityAndNoRedirect() = runBlocking {
        MockWebServer().use { server ->
            server.start(); val base = requireNotNull(Connection.parse(server.url("/").toString()))
            val paired = CompanionClient(base.copy(companionDeviceId="fixture-device").forNewPairing(),"paired-token")
            server.enqueue(MockResponse().setBody("""{"files":[{"name":"Report.pdf","sharedAt":1,"path":"/private/Report.pdf"},{"name":"https://private.invalid/secret","sharedAt":2}],"limited":true}"""))
            val shared = paired.workspaceSharedFiles("bot-fixture"); assertEquals("Report.pdf",shared.files.first().name); assertNull(shared.files.last().name)
            assertFailsWith<APIError.Transport> { paired.workspaceTeamFiles("") }; assertFailsWith<APIError.Transport> { paired.workspaceSharedFiles("../secret") }
            val req=server.takeRequest(); assertEquals("/api/bots/bot-fixture/library/inventory",req.path); assertEquals("GET",req.method); assertEquals("no-cache, no-store",req.getHeader("Cache-Control"))
            server.enqueue(MockResponse().setResponseCode(302).setHeader("Location",server.url("/api/team-files")))
            assertFailsWith<APIError.Status> { paired.workspaceSharedFiles("bot-fixture") }; assertEquals(2,server.requestCount); server.takeRequest()
            val direct = base.copy(serverEnvironmentId="cloud:fixture",serverScopes=listOf("client"))
            server.enqueue(MockResponse().setBody("""{"environmentId":"cloud:fixture","label":"Fixture"}""")); server.enqueue(MockResponse().setBody("""{"path":"Báo cáo","entries":[{"name":"March","path":"Báo cáo/March","kind":"folder","size":0}]}"""))
            assertEquals(listOf("Báo cáo/March"), CompanionClient(direct,"omb_sess_fixture").workspaceTeamFiles("Báo cáo").entries.map { it.relativePath })
            assertEquals("/.well-known/openmausbot/environment",server.takeRequest().path); val team=server.takeRequest(); assertEquals("/api/team-files",team.requestUrl?.encodedPath); assertEquals("Báo cáo",team.requestUrl?.queryParameter("path"))
            assertFailsWith<APIError.Transport> { CompanionClient(direct.copy(serverScopes=null),"omb_sess_fixture").workspaceTeamFiles("") }
            assertFailsWith<APIError.Transport> { CompanionClient(direct.copy(serverEnvironmentId="startupbot-mobile:account",serverScopes=listOf("admin")),"sb_mobile_fixture").workspaceSharedFiles("bot-fixture") }
            assertFailsWith<APIError.Transport> { CompanionClient(base,"paired-token").workspaceSharedFiles("bot-fixture") }; assertEquals(4,server.requestCount)
        }
    }
}
