// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.core

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull

class BotModelClientTest {
    private lateinit var server: MockWebServer
    private lateinit var client: CompanionClient

    @BeforeTest
    fun setUp() {
        server = MockWebServer()
        server.start()
        val connection = requireNotNull(Connection.parse(server.url("/").toString()))
        client = CompanionClient(connection, "paired-token")
    }

    @AfterTest
    fun tearDown() {
        server.shutdown()
    }

    @Test
    fun adaptiveReceiptsContinueThroughTheLastReviewAndStayBounded() = runBlocking {
        val task = "00000000-0000-4000-8000-000000000001"
        fun receipt(n: Int) = json("""
            {"account":"alice","task":"$task","cost":$n,"pending":0,"steps":$n,"reply":"Report $n",
             "continuation":"next-$n","done":${n == MAX_KEN_TEAM_STEPS},"stopped":false,
             "commercial":{"period":"p","name":"Plus","end":1234,"allowance":100,"used":30,
                           "pending":0,"remaining":70,"active":true,"models":["small"]}}
        """.trimIndent())
        var token: String? = null
        for (step in 0 until MAX_KEN_TEAM_STEPS) {
            server.enqueue(receipt(step + 1))
            val request = PlanTeamRequest("alice", "p", task, "step", step, adaptive = true,
                text = if (step == 0) "Compare the reports" else null, continuation = token)
            val result = client.planTeam(request, 7L)
            val outgoing = server.takeRequest()
            assertEquals("7", outgoing.getHeader("X-StartupBot-History-Generation"))
            val sent = CompanionJson.parseToJsonElement(outgoing.body.readUtf8()).jsonObject
            assertEquals(token, sent["continuation"]?.jsonPrimitive?.content)
            assertEquals("Report ${step + 1}", result.reply)
            assertEquals(step + 1 == MAX_KEN_TEAM_STEPS, result.done)
            token = result.continuation
        }
        for ((adaptive, limit) in listOf(true to MAX_KEN_TEAM_STEPS, false to 6)) {
            val status = PlanTeamRequest("alice", "p", task, "status", adaptive = adaptive)
            server.enqueue(receipt(limit))
            assertEquals(limit, client.planTeam(status, 7L).steps)
            server.enqueue(receipt(limit + 1))
            assertFailsWith<IllegalArgumentException> { client.planTeam(status, 7L) }
        }
    }

    @Test
    fun planChatRequiresBoundAccountAndTask() = runBlocking {
        val grant = CompanionClient.PlanUsage("p","Plus",1234,100,30,0,70,true,listOf("small"))
        val prior = CompanionClient.PlanTurn("alice","t",1,false,"Hi",grant,"sealed")
        val answer = """{"task":"t","account":"alice","steps":2,"done":false,"continuation":"next","reply":"OK","commercial":{"period":"p","name":"Plus","end":1234,"allowance":100,"used":30,"pending":0,"remaining":70,"active":true,"models":["small"]}}"""
        server.enqueue(json(answer))
        assertEquals("next",client.planChat("alice",grant,"small","Hello",prior, 7L).continuation)
        val request = server.takeRequest()
        assertEquals("/api/commercial-work",request.path)
        assertEquals("7", request.getHeader("X-StartupBot-History-Generation"))
        val sent = CompanionJson.parseToJsonElement(request.body.readUtf8()).jsonObject
        assertEquals("1",sent["step"].toString())
        assertEquals("\"sealed\"",sent["continuation"].toString())
        server.enqueue(json(answer.replace("alice","bob")))
        assertFailsWith<Exception> { client.planChat("alice",grant,"small","Hello",prior, 7L) }
        Unit
    }

    @Test
    fun planWindowsRespectHoldsAndServerLimits() {
        val window = CompanionClient.PlanWindow(5, 50, 0, 1200)
        val plan = CompanionClient.PlanUsage("p", "Plus", 1234, 100, 50, 0, 50, true, listOf("small"), 0, listOf(window))
        assertEquals(0L, plan.availableNow)
        assertFailsWith<IllegalArgumentException> { plan.copy(spendable = 1) }
        assertFailsWith<IllegalArgumentException> { plan.copy(windows = listOf(window, window)) }
        assertFailsWith<IllegalArgumentException> { plan.copy(end = 1200) }
        assertFailsWith<IllegalArgumentException> { window.copy(remaining = 51) }
    }

    @Test
    fun planDraftRequiresMatchingAccount() = runBlocking {
        val plan = """{"period":"p","name":"Plus","end":1234,"allowance":100,"used":30,"pending":5,"remaining":65,"spendable":20,"windows":[{"hours":168,"limit":25,"remaining":20,"nextAt":1200,"code":"weekly_limit"}],"active":true,"models":["small"]}"""
        server.enqueue(json("""{"account":"alice","unit":"microUSD","available":0,"expires":null,"byokTodayUTC":{"settled":0,"pending":0},"commercial":$plan}"""))
        val grant = requireNotNull(client.accountUsage("alice").commercial)
        assertEquals(65L, grant.remaining)
        assertEquals(20L, grant.availableNow)
        assertEquals(1200L, grant.windows.single().nextAt)
        server.takeRequest()
        val reply = """{"id":"r","account":"alice","reply":"OK","commercial":$plan}"""
        server.enqueue(json(reply))
        assertEquals("OK", client.planReply("alice", grant, "small", "Hello", "r", 7L).reply)
        val request = server.takeRequest()
        assertEquals("/api/commercial-draft", request.path)
        assertEquals("7", request.getHeader("X-StartupBot-History-Generation"))
        server.enqueue(json(reply.replace("alice", "bob")))
        assertFailsWith<Exception> { client.planReply("alice", grant, "small", "Hello", "r", 7L) }
        Unit
    }

    @Test
    fun inactivePlanKeepsItsBalanceWithoutOfferingModels() = runBlocking {
        val plan = """{"period":"p","name":"Plus","end":1234,"allowance":100,"used":30,"pending":5,"remaining":65,"active":false,"models":[]}"""
        val body = """{"account":"alice","unit":"microUSD","available":0,"expires":null,"byokTodayUTC":{"settled":0,"pending":0},"commercial":$plan}"""
        server.enqueue(json(body))
        val grant = requireNotNull(client.accountUsage("alice").commercial)
        assertEquals(65L, grant.remaining)
        assertEquals(false, grant.active)
        assertEquals(emptyList(), grant.models)
        assertFailsWith<IllegalArgumentException> { client.planReply("alice", grant, "small", "Hello", "r", 7L) }
        assertEquals(1, server.requestCount)
        server.enqueue(json(body.replace("false", "true")))
        assertFailsWith<Exception> { client.accountUsage("alice") }
        Unit
    }

    @Test
    fun modelUsageBelongsToTheAuthenticatedAccount() = runBlocking {
        val body = """{"account":"alice","unit":"microUSD","available":1200000,"expires":null,"byokTodayUTC":{"settled":0,"pending":0},"openaiPending":[{"model":"gpt-4o-mini","reserved":20122,"input":2,"output":3,"tokens":5}],"breakdown":[{"source":"wallet","cost":526,"input":48,"output":63,"tokens":111,"models":[{"model":"fixture/alpha","cost":511,"input":18,"output":23,"tokens":41},{"model":"fixture/beta","cost":15,"input":30,"output":40,"tokens":70}]}]}"""
        server.enqueue(json(body))
        val usage = client.accountUsage("alice")
        val wallet = requireNotNull(usage.breakdown).single()
        assertEquals(20122L, usage.openaiPending.single().reserved)
        assertEquals(5L, usage.openaiPending.single().tokens)
        assertEquals("gpt-4o-mini", usage.openaiPending.single().model)
        assertEquals("models-v1", server.takeRequest().getHeader("X-StartupBot-Usage"))
        assertEquals("wallet", wallet.source)
        assertEquals(111L, wallet.total.tokens)
        assertEquals(526L, wallet.total.cost)
        assertEquals("fixture/alpha", wallet.models.first().model)
        assertEquals(40L, wallet.models.last().output)
        for (edited in listOf(body.replace("alice","bob"), body.replace("526","-1"), body.replace("wallet","other"), body.replace("20122","-1"))) {
            server.enqueue(json(edited))
            assertFailsWith<Exception> { client.accountUsage("alice") }
        }
    }

    @Test
    fun accountUsagePreservesSignedMicrosAndRejectsUnknownValues() = runBlocking {
        val body = """{"account":"alice","unit":"microUSD","available":-1,"expires":null,"byokTodayUTC":{"settled":0,"pending":1234567}}"""
        server.enqueue(json(body))
        assertEquals(CompanionClient.AccountUsage(-1, null, 0, 1234567), client.accountUsage("alice"))
        val request = server.takeRequest()
        assertEquals("GET", request.method)
        assertEquals("/api/account-usage", request.path)
        assertEquals("Bearer paired-token", request.getHeader("Authorization"))
        fun withPrior(value: String) = body.dropLast(1) + ""","byokPendingBeforeTodayUTC":$value}"""
        for (amount in listOf(0L, 1L, Long.MAX_VALUE)) {
            server.enqueue(json(withPrior(amount.toString())))
            assertEquals(amount, client.accountUsage("alice").pendingBeforeToday)
        }
        for (value in listOf("null", "-1", "1.5", "9223372036854775808", "\"1\"")) {
            server.enqueue(json(withPrior(value)))
            assertFailsWith<Exception> { client.accountUsage("alice") }
        }
        for (bad in listOf(body.replace("alice", "bob"), body.replace("microUSD", "USD"),
            body.replace("1234567", "null"), body.replace("expires", "missing"), body.replace("-1", "0.5"))) {
            server.enqueue(json(bad))
            assertFailsWith<Exception> { client.accountUsage("alice") }
        }
    }

    @Test
    fun transferSourceIsSeparateFromPreview() {
        val card = CompanionJson.decodeFromString<OptionCard>(
            """{"title":"Draft","subtitle":"","options":["Choose"],"sourceMessageId":"a","transferSource":"שלום • Việt"}"""
        )
        assertEquals("שלום • Việt", card.transferSource)
        assertEquals("a", card.sourceMessageId)
        assertEquals("", card.subtitle)
    }

    @Test
    fun steerDistinguishesAQueuedResponseFromActualDelivery() = runBlocking {
        for ((body, expected) in listOf(
            """{"ok":true,"queued":true,"blockedBy":"images"}""" to false,
            """{"ok":true,"queued":true}""" to false,
            """{"ok":true,"steered":true,"threadId":"thread-1"}""" to true,
        )) {
            server.enqueue(MockResponse().setBody(body))
            assertEquals(expected, client.steerQueued("item-2", "bot-1", "thread-1"))
            assertEquals("/api/bots/bot-1/queue/item-2/steer", server.takeRequest().path)
        }
    }

    @Test
    fun interruptSendsTheCurrentLanguage() = runBlocking {
        val previous = java.util.Locale.getDefault()
        try {
            java.util.Locale.setDefault(java.util.Locale.forLanguageTag("vi-VN"))
            server.enqueue(MockResponse().setResponseCode(200).setBody("{}"))
            client.interrupt("bot-1", "thread-1", "turn-1")
            val request = server.takeRequest()
            assertEquals("1", request.getHeader("X-StartupBot-Transfer-Source"))
            assertEquals("vi-VN", request.getHeader("Accept-Language"))
        } finally {
            java.util.Locale.setDefault(previous)
        }
    }

    @Test
    fun updatesModelAndReasoningThroughTheNarrowRoute() = runBlocking {
        server.enqueue(json(botResponse(effort = "\"high\"")))

        val updated = client.updateModel(
            "bot-1",
            ModelSelection(instanceId = "codex", model = "gpt-5", effort = "high"),
        )

        val request = server.takeRequest()
        assertEquals("PATCH", request.method)
        assertEquals("/api/bots/bot-1/model", request.path)
        assertEquals("Bearer paired-token", request.getHeader("Authorization"))
        val body = CompanionJson.parseToJsonElement(request.body.readUtf8()).jsonObject
        assertEquals(setOf("instanceId", "model", "effort"), body.keys)
        assertEquals("codex", body.getValue("instanceId").jsonPrimitive.content)
        assertEquals("gpt-5", body.getValue("model").jsonPrimitive.content)
        assertEquals("high", body.getValue("effort").jsonPrimitive.content)
        assertEquals("high", updated.modelSelection.effort)
    }

    @Test
    fun councilChangesOnlyTheBotDefault() = runBlocking {
        server.enqueue(json(botResponse(effort = null)))
        client.updateModel("bot-1", ModelSelection("codex", "gpt-5"), "task-a", botDefault = true)
        val request = server.takeRequest()
        assertEquals("PATCH", request.method)
        assertEquals("/api/bots/bot-1", request.path)
        val body = CompanionJson.parseToJsonElement(request.body.readUtf8()).jsonObject
        assertEquals("task-a", body.getValue("threadId").jsonPrimitive.content)
        assertEquals("true", body.getValue("keepThreadModels").jsonPrimitive.content)
        assertEquals("true", body.getValue("requireAvailableModel").jsonPrimitive.content)
        assertEquals("gpt-5", body.getValue("modelSelection").jsonObject.getValue("model").jsonPrimitive.content)
    }

    @Test
    fun taskModelUpdatesUseThePinnedTaskAndLeaveTheProfileRouteAlone() = runBlocking {
        server.enqueue(json(botResponse(effort = null)))
        client.updateModel("bot-1", ModelSelection("codex", "gpt-5"), "task-a")

        val request = server.takeRequest()
        assertEquals("PATCH", request.method)
        assertEquals("/api/bots/bot-1/tasks/task-a", request.path)
        val body = CompanionJson.parseToJsonElement(request.body.readUtf8()).jsonObject
        assertEquals(setOf("modelSelection", "requireAvailableModel"), body.keys)
        assertEquals("true", body.getValue("requireAvailableModel").jsonPrimitive.content)
        assertEquals("gpt-5", body.getValue("modelSelection").jsonObject.getValue("model").jsonPrimitive.content)
        assertFailsWith<APIError.BadUrl> {
            client.updateModel("bot-1", ModelSelection("codex", "gpt-5"), "..")
        }
        assertEquals(1, server.requestCount)
    }

    @Test
    fun engineDefaultOmitsEffortRatherThanSendingNull() = runBlocking {
        server.enqueue(json(botResponse(effort = null)))

        val updated = client.updateModel("bot-1", ModelSelection(instanceId = "codex", model = "gpt-5"))

        val body = CompanionJson.parseToJsonElement(server.takeRequest().body.readUtf8()).jsonObject
        assertEquals(setOf("instanceId", "model"), body.keys)
        assertNull(updated.modelSelection.effort)
    }

    @Test
    fun rejectsUnsafeBotIdsBeforeNetworking() = runBlocking {
        assertFailsWith<APIError.BadUrl> {
            client.updateModel("..", ModelSelection(instanceId = "codex", model = "gpt-5"))
        }
        assertEquals(0, server.requestCount)
    }

    @Test
    fun decodesOptionalEffortAndInstanceEffortLevels() {
        val instance = CompanionJson.decodeFromString<Instance>(
            """
            {"instanceId":"codex","driverKind":"codex","snapshot":{"state":"available"},
             "models":{"default":"gpt-5","options":[{"id":"gpt-5","label":"GPT-5"}]},
             "capabilities":{"images":true,"effortLevels":["low","medium","high"]}}
            """.trimIndent(),
        )
        assertEquals(listOf("low", "medium", "high"), instance.capabilities?.effortLevels)

        val old = CompanionJson.decodeFromString<ModelSelection>("""{"instanceId":"codex","model":"gpt-5"}""")
        assertNull(old.effort)
        val new = CompanionJson.decodeFromString<ModelSelection>(
            """{"instanceId":"codex","model":"gpt-5","effort":"xhigh"}""",
        )
        assertEquals("xhigh", new.effort)
    }

    @Test
    fun decodesActualBooleanPlanFlagsInInstances() {
        for (flag in listOf<Boolean?>(true, false, null)) {
            val flags = flag?.let { ""","chatgptPlan":$it,"freeFallback":$it""" }.orEmpty()
            val list = CompanionJson.decodeFromString<InstanceList>(
                """{"instances":[{"instanceId":"codex","driverKind":"codex","snapshot":{"state":"available"$flags},"models":{"default":"gpt-5","options":[{"id":"gpt-5","label":"GPT-5"}]}}]}""",
            )
            assertEquals(flag, list.instances.single().snapshot.chatgptPlan)
            assertEquals(flag, list.instances.single().snapshot.freeFallback)
        }
    }

    private fun json(body: String): MockResponse = MockResponse()
        .setResponseCode(200)
        .setHeader("Content-Type", "application/json")
        .setBody(body)

    private fun botResponse(effort: String?): String {
        val effortField = effort?.let { ""","effort":$it""" }.orEmpty()
        return """
            {"bot":{"id":"bot-1","threadId":"thread-1","name":"Scout","title":"","description":"",
             "notifications":true,"color":"#3366ff","unread":false,"createdAt":1.0,
             "modelSelection":{"instanceId":"codex","model":"gpt-5"$effortField}}}
        """.trimIndent()
    }
}
