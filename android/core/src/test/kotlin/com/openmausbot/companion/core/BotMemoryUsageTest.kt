package com.openmausbot.companion.core

import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class BotMemoryUsageTest {
    private val counters="""{"index":{"lines":201,"bytes":30000,"maxLines":200,"maxBytes":24000,"loadedLines":198,"loadedBytes":23998,"truncated":true,"hash":"secret"},"workspacePath":"/private/location","text":"private memory"}"""
    @Test fun pairedSummaryRejectsInvalidCountersRedirectAndLegacyFallback()=runBlocking{
        MockWebServer().use{server->server.start();val base=requireNotNull(Connection.parse(server.url("/").toString()));val client=CompanionClient(base.copy(companionDeviceId="fixture-device").forNewPairing(),"paired-token")
            server.enqueue(MockResponse().setBody(counters));val usage=client.botMemoryUsage("fixture-bot");assertEquals(201L,usage.lines);assertTrue(usage.truncated);assertTrue(usage.isValid)
            val request=server.takeRequest();assertEquals("/api/bots/fixture-bot/memory/capacity-summary",request.path);assertEquals("GET",request.method);assertEquals("no-cache, no-store",request.getHeader("Cache-Control"))
            assertFailsWith<APIError.Transport>{client.botMemoryUsage("../private")}
            server.enqueue(MockResponse().setBody("""{"index":{"lines":-1,"bytes":1,"maxLines":200,"maxBytes":24000,"loadedLines":0,"loadedBytes":1,"truncated":false}}"""));assertFailsWith<APIError.Transport>{client.botMemoryUsage("fixture-bot")}
            server.enqueue(MockResponse().setResponseCode(302).setHeader("Location",server.url("/api/bots/fixture-bot/memory")));assertFailsWith<APIError.Status>{client.botMemoryUsage("fixture-bot")}
            server.enqueue(MockResponse().setResponseCode(404));server.enqueue(MockResponse().setBody(counters));assertFailsWith<APIError.Status>{client.botMemoryUsage("fixture-bot")};assertEquals(4,server.requestCount)
        }
    }
    @Test fun directAdminIdentityAndOtherScopesNeverRead()=runBlocking{
        MockWebServer().use{server->server.start();val base=requireNotNull(Connection.parse(server.url("/").toString()));val direct=base.copy(serverEnvironmentId="team:memory-fixture",serverScopes=listOf("admin"));server.enqueue(MockResponse().setBody("""{"environmentId":"team:memory-fixture","label":"Fixture"}"""));server.enqueue(MockResponse().setBody(counters));assertEquals(201L,CompanionClient(direct,"omb_sess_fixture").botMemoryUsage("fixture-bot").lines)
            assertEquals("/.well-known/openmausbot/environment",server.takeRequest().path);assertEquals("/api/bots/fixture-bot/memory/capacity-summary",server.takeRequest().path)
            assertFailsWith<APIError.Transport>{CompanionClient(direct,"wrong-token").botMemoryUsage("fixture-bot")};assertFailsWith<APIError.Transport>{CompanionClient(direct.copy(serverScopes=listOf("client")),"omb_sess_fixture").botMemoryUsage("fixture-bot")};assertFailsWith<APIError.Transport>{CompanionClient(direct.copy(serverEnvironmentId="startupbot-mobile:account"),"sb_mobile_fixture").botMemoryUsage("fixture-bot")};assertFailsWith<APIError.Transport>{CompanionClient(base,"paired-token").botMemoryUsage("fixture-bot")};assertEquals(2,server.requestCount)
        }
    }
}
