// Modified for StartupBot.
package com.openmausbot.companion.core

import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFails
import kotlin.test.assertNull

class InstalledSkillsClientTest {
    @Test fun exactGetAndStrictSelectedBotReceipt() = runBlocking {
        MockWebServer().use { server ->
            server.start()
            val connection = requireNotNull(Connection.parse(server.url("/").toString()))
            val client = CompanionClient(connection, "paired-token")
            fun json(raw: String) = MockResponse().setResponseCode(200).setHeader("Content-Type", "application/json").setBody(raw)
            server.enqueue(json("""{"botId":"bot-a","skills":[{"name":"enabled-report","enabled":true},{"name":"disabled-report","enabled":false}],"truncated":false}"""))
            val result = client.installedSkills("bot-a")
            assertEquals(listOf(InstalledSkillSummary("enabled-report", true), InstalledSkillSummary("disabled-report", false)), result.skills)
            val request = server.takeRequest()
            assertEquals("GET", request.method)
            assertEquals("/api/bots/bot-a/skills-summary", request.path)
            assertEquals("Bearer paired-token", request.getHeader("Authorization"))
            assertEquals(0L, request.bodySize)
            for (raw in listOf(
                """{"botId":"bot-b","skills":[],"truncated":false}""",
                """{"botId":"bot-a","skills":[{"name":"../../secret","enabled":true}],"truncated":false}""",
                """{"botId":"bot-a","skills":[{"name":"same","enabled":true},{"name":"same","enabled":false}],"truncated":false}""",
                """{"botId":"bot-a","skills":[]}""",
                """{"skills":[{"name":"old","enabled":true,"source":"/private/path"}]}""",
            )) {
                server.enqueue(json(raw))
                assertFails { client.installedSkills("bot-a") }
                assertEquals("/api/bots/bot-a/skills-summary", server.takeRequest().path)
            }
            server.enqueue(MockResponse().setResponseCode(404))
            assertFails { client.installedSkills("bot-a") }
            assertEquals("/api/bots/bot-a/skills-summary", server.takeRequest().path)
            val before = server.requestCount
            val account = CompanionClient(connection.copy(serverEnvironmentId = "startupbot-mobile:fixture"), "sb_mobile_fixture")
            assertFails { account.installedSkills("bot-a") }
            assertFails { client.installedSkills("bad\n") }
            assertEquals(before, server.requestCount)
        }
    }

    @Test fun noRedirectAndBoundedResult() = runBlocking {
        MockWebServer().use { server ->
            MockWebServer().use { redirect ->
                server.start(); redirect.start()
                val client = CompanionClient(requireNotNull(Connection.parse(server.url("/").toString())), "paired-token")
                server.enqueue(MockResponse().setResponseCode(302).setHeader("Location", redirect.url("/unsafe")))
                redirect.enqueue(MockResponse().setBody("{}"))
                assertFails { client.installedSkills("bot-a") }
                assertEquals(0, redirect.requestCount)
                assertNull(InstalledSkillsSummary("bot-a", List(501) { InstalledSkillSummary("skill-$it", true) }, false).validated("bot-a"))
            }
        }
    }
}
