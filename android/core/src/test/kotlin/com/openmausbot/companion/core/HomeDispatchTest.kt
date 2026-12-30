package com.openmausbot.companion.core

import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import kotlin.test.*

class HomeDispatchTest {
    private val base = "https://home.example.invalid"
    private val connection = requireNotNull(Connection.parse(base)).copy(
        id = "mobile-" + "a".repeat(64), serverEnvironmentId = "startupbot-mobile:$base",
    )
    private val bot = Bot("chief", "thread", "Ken", "CEO", "", false, "", false,
        ModelSelection("startupbot-text", "fixture"), 0.0, chiefOfStaff = true)
    private val chat = Chat.BotChat(bot)
    private val requests = java.util.concurrent.ConcurrentLinkedQueue<String>()
    private val writes = AtomicInteger()
    private val history = AtomicReference("""{"account":"fixture-account","historyGeneration":7}""")
    private val batches = java.util.concurrent.ConcurrentLinkedQueue<kotlinx.serialization.json.JsonObject>()
    private val batchCount = AtomicInteger(100)
    private val messages = java.util.concurrent.ConcurrentLinkedQueue<kotlinx.serialization.json.JsonObject>()
    private val marked = AtomicReference<String?>(null)
    private val onEnvironment = AtomicReference<(() -> Unit)?>(null)
    private val reply = AtomicReference("""{"ok":true,"threadId":"thread"}""")
    private val transport = OkHttpClient.Builder().addInterceptor { chain ->
        val req = chain.request()
        requests.add(req.method + " " + req.url.encodedPath)
        val body = when (req.url.encodedPath) {
            "/.well-known/openmausbot/environment" -> {
                onEnvironment.getAndSet(null)?.invoke()
                """{"environmentId":"startupbot-mobile:$base","label":"Fixture"}"""
            }
            "/api/bots/chief/messages" -> {
                val payload = okio.Buffer()
                checkNotNull(req.body).writeTo(payload)
                messages.add(CompanionJson.parseToJsonElement(payload.readUtf8()).jsonObject)
                writes.incrementAndGet()
                reply.get()
            }
            "/api/mobile-history" -> history.get()
            "/api/account-agents" -> if (req.method == "GET") {
                """{"contractVersion":1,"separateAgentCreation":true,"bots":[]}"""
            } else {
                val payload = okio.Buffer()
                checkNotNull(req.body).writeTo(payload)
                val batch = CompanionJson.parseToJsonElement(payload.readUtf8()).jsonObject
                batches.add(batch)
                """{"createdCount":${batchCount.get()},"requestId":${batch.getValue("requestId")}}"""
            }
            "/api/bots/chief/read" -> {
                val buffer = okio.Buffer()
                checkNotNull(req.body).writeTo(buffer)
                marked.set(buffer.readUtf8())
                """{"ok":true}"""
            }
            else -> error("Unexpected synthetic request " + req.url.encodedPath)
        }
        Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(200).message("Fixture")
            .body(body.toResponseBody("application/json".toMediaType())).build()
    }.build()

    private suspend fun live(scope: CoroutineScope, drop: CompletableDeferred<Unit>? = null, shown: Bot = bot): Session {
        var first = true
        val store = object : ConnectionStore {
            private var registry = ConnectionRegistry(listOf(connection), connection.id)
            override suspend fun load() = registry.activeConnection
            override suspend fun save(connection: Connection) { registry = registry.upsert(connection) }
            override suspend fun clear() { registry = ConnectionRegistry() }
            override suspend fun loadRegistry() = ConnectionRegistryRestore(registry, migratedLegacyConnection = false)
            override suspend fun saveRegistry(registry: ConnectionRegistry) { this.registry = registry.normalized() }
        }
        val tokens = object : TokenStore {
            override suspend fun save(connectionId: String, token: String) {}
            override suspend fun read(connectionId: String) = TokenStore.ReadResult.Found("sb_mobile_fixture")
            override suspend fun remove(connectionId: String) {}
        }
        val session = Session(scope, store, tokens, InMemoryOnboardingStore(), { "Fixture" },
            httpClient = transport, instancesFn = { emptyList() }, eventsFn = { _, _, _ -> flow {
                emit(StreamFrame(Frame.Hello(cursor = "fixture:1", resumed = false)))
                if (first && drop != null) { first = false; drop.await() } else awaitCancellation()
            } }, hydrateFn = { _, _ -> Fleet(listOf(shown), emptyList()) })
        session.awaitRestored()
        assertNull(session.captureHomeDispatch { true })
        session.connect()
        session.status.first { it == Session.Status.Live }
        val sharing = session.mobileSharing
        assertNull(session.captureHomeDispatch { true })
        assertTrue(sharing.set(requireNotNull(sharing.choice.value), true))
        return session
    }

    @Test fun chiefBatchNeverBecomesAnAiTurnAndRequiresAnExactReceiptAndLiveHistory() = runTest {
        val session = live(backgroundScope)
        val command = AgentBatchCommand(100, "animal-dog")
        val id = java.util.UUID.randomUUID()
        assertFalse(session.send("Create 100 bots", chat))
        assertFalse(session.send("Create 100 AI agents with dog icons?", chat))
        val workspace = assertNotNull(session.discoverAccountWorkspace(assertNotNull(session.accountWorkspaceScope)))
        suspend fun create(chief: String = "chief") = session.createAccountAgentBatch(workspace, chief, command, id) { true }
        assertFalse(create("other-bot"))
        assertFalse(session.createAccountAgentBatch(workspace, "chief", command, id) { false })
        assertFalse(session.createAccountAgentBatch(workspace.copy(historyGeneration = 8), "chief", command, id) { true })
        assertFalse(session.createAccountAgentBatch(workspace.copy(account = "another"), "chief", command, id) { true })
        assertTrue(batches.isEmpty())
        batchCount.set(99)
        assertFalse(create())
        batchCount.set(100)
        assertTrue(create())
        assertEquals(2, batches.size)
        assertEquals(batches.first(), batches.last())
        val payload = batches.first()
        assertEquals(setOf("count", "mascotBody", "requestId", "account", "historyGeneration"), payload.keys)
        assertEquals("100", payload.getValue("count").toString())
        assertEquals("animal-dog", payload.getValue("mascotBody").jsonPrimitive.content)
        assertEquals(id.toString(), payload.getValue("requestId").jsonPrimitive.content)
        assertEquals("fixture-account", payload.getValue("account").jsonPrimitive.content)
        assertEquals("7", payload.getValue("historyGeneration").toString())
        val random = AgentBatchCommand(2, null)
        batchCount.set(2)
        assertTrue(session.createAccountAgentBatch(workspace, "chief", random, java.util.UUID.randomUUID()) { true })
        assertFalse("mascotBody" in batches.last())
        history.set("""{"account":"fixture-account","historyGeneration":8}""")
        assertFalse(create())
        assertEquals(3, batches.size)
        assertEquals(0, writes.get())
        session.disconnect()
    }

    @Test fun standaloneHomeNeverUploadsBinaryAttachments() = runTest {
        val session = live(backgroundScope)
        val tap = requireNotNull(session.captureHomeDispatch { true })
        val before = requests.toList()
        for ((name, type) in listOf("voice.mp3" to "audio/mpeg", "plan.pdf" to "application/pdf")) {
            val file = PendingMessageAttachment(data = byteArrayOf(1), name = name, mime = type, kind = PendingMessageAttachment.Kind.FILE)
            assertFalse(session.send("Question", listOf(file), chat, connection.id, tap))
        }
        assertEquals(before, requests.toList())
        session.disconnect()
    }

    @Test fun standaloneReadPinsTheVisibleReplyAndPreservesLegacyPayloads() = runTest {
        val boundary = "9c3c0fd1-749f-4a0b-93d7-5c4bc515d59c-answer"
        val task = BotTask("thread", "Ken", 1.0, unread = true, unreadCount = 1, unreadThroughId = boundary)
        val message = Message(boundary, Message.Role.BOT, Message.Kind.TEXT, 1.0, text = "Visible")
        val shown = bot.copy(unread = true, tasks = listOf(task), messages = listOf(message))
        val session = live(backgroundScope, shown = shown)
        assertFalse(session.markRead(Chat.BotChat(shown.copy(tasks = listOf(task.copy(unreadThroughId = "late-answer"))))))
        assertFalse(session.markRead(chat))
        assertNull(marked.get())
        assertTrue(session.markRead(Chat.BotChat(shown)))
        assertEquals("POST /api/bots/chief/read", requests.last())
        assertEquals("""{"threadId":"thread","throughId":"$boundary"}""", marked.get())
        session.disconnect()
        val legacy = live(backgroundScope)
        assertTrue(legacy.markRead(chat))
        assertEquals("""{"threadId":"thread"}""", marked.get())
        legacy.disconnect()
    }

    private fun withModel(model: ModelSelection?) = Chat.BotChat(bot.copy(
        tasks = listOf(BotTask(bot.threadId, "Question", 1.0, modelSelection = model)),
    ))

    @Test fun failedEnvironmentCheckReleasesTheModelBeforeANewAttempt() = runTest {
        val session = live(backgroundScope)
        onEnvironment.set { throw java.io.IOException("Server unavailable") }
        assertFalse(session.send("Draft", withModel(ModelSelection("startupbot-text", "first"))))
        assertEquals(0, writes.get())
        assertTrue(session.send("Draft", withModel(ModelSelection("startupbot-text", "second"))), session.actionError)
        assertEquals("second", messages.single().getValue("model").jsonPrimitive.content)
        session.disconnect()
    }

    @Test fun ambiguousRetryCannotSilentlySubstituteThePreviouslyApprovedModel() = runTest {
        val session = live(backgroundScope)
        val first = ModelSelection("startupbot-text", "first")
        val second = ModelSelection("startupbot-text", "second")
        for ((approved, changed) in listOf(first to second, first to null, null to second)) {
            reply.set("""{"ok":false}""")
            assertFalse(session.send("Draft", withModel(approved)))
            val pending = messages.last()
            assertEquals(approved?.model, pending["model"]?.jsonPrimitive?.content)
            val before = requests.size
            assertFalse(session.send("Draft", withModel(changed)))
            assertEquals(Session.UNCONFIRMED_SEND_MODEL_CHANGED, session.actionError)
            assertEquals(before, requests.size)
            reply.set("""{"ok":true,"threadId":"thread"}""")
            assertTrue(session.send("Draft", withModel(approved)), session.actionError)
            assertEquals(pending.getValue("sendId"), messages.last().getValue("sendId"))
            assertEquals(approved?.model, messages.last()["model"]?.jsonPrimitive?.content)
        }
        session.disconnect()
    }

    @Test fun revokeAndRegrantWhileCheckingEnvironmentCannotDispatchTheOldTap() = runTest {
        val session = live(backgroundScope)
        val sharing = session.mobileSharing
        val tap = requireNotNull(session.captureHomeDispatch { true })
        onEnvironment.set {
            sharing.set(requireNotNull(sharing.choice.value), false)
            sharing.set(requireNotNull(sharing.choice.value), true)
        }
        assertFailsWith<CancellationException> { session.send("Question", emptyList(), chat, connection.id, tap) }
        assertEquals(0, writes.get())
        assertFalse(tap.current())
        val renewed = requireNotNull(session.captureHomeDispatch { true })
        assertTrue(session.send("Question", emptyList(), chat, connection.id, renewed))
        assertEquals(1, writes.get())
        session.disconnect()
    }

    @Test fun changedPresentationAndReconnectGraceInvalidateTheOldSend() = runTest {
        val drop = CompletableDeferred<Unit>()
        val session = live(backgroundScope, drop)
        var home = true
        val tap = requireNotNull(session.captureHomeDispatch { home })
        home = false
        assertFalse(session.send("Question", emptyList(), chat, connection.id, tap))
        val next = requireNotNull(session.captureHomeDispatch { true })
        val epoch = session.workspaceLiveEpoch.value
        drop.complete(Unit)
        session.workspaceLiveEpoch.first { it > epoch }
        assertEquals(Session.Status.Live, session.status.value)
        assertNull(session.captureHomeDispatch { true })
        assertFalse(session.send("Question", emptyList(), chat, connection.id, next))
        assertEquals(0, writes.get())
        session.disconnect()
    }

    @Test fun wrongReceiptThreadDoesNotSettleTheHomeDraft() = runTest {
        val session = live(backgroundScope)
        val invalid = listOf("""{"ok":true,"threadId":"another-thread"}""", """{"ok":true}""",
            """{"ok":false,"threadId":"thread"}""", "not-json")
        for (body in invalid) {
            reply.set(body)
            assertFalse(session.send("Question", emptyList(), chat, connection.id,
                requireNotNull(session.captureHomeDispatch { true })))
        }
        assertEquals(invalid.size, writes.get())
        session.disconnect()
    }

    @Test fun staleReportReadsAndWritesStopAfterTheIdentityProbe() = runTest {
        val paired = CompanionClient(connection, "fixture", transport)
        val offer = BusinessReportOffer("business-offer:test", "Gmail", "invoices")
        val draft = BusinessReportDraft(offer, "bot", "Invoices", "Review", 7, 8, 5, "1-5", "Asia/Ho_Chi_Minh", null)
        var checks = 0
        val deny: suspend () -> Unit = { checks++; throw CancellationException("Expired") }
        assertFailsWith<CancellationException> { paired.reportOffers("bot", deny) }
        assertFailsWith<CancellationException> { paired.saveReport(draft, deny) }
        assertEquals(2, checks)
        assertEquals(List(2) { "GET /.well-known/openmausbot/environment" }, requests.toList())
        assertEquals(0, writes.get())
    }

    @Test fun finalGuardRunsForEachUploadBeforeWritingAnyBytes() = runTest {
        val client = CompanionClient(connection, "sb_mobile_fixture", transport)
        var checks = 0
        val deny: suspend () -> Unit = { checks++; throw CancellationException("Expired") }
        assertFailsWith<CancellationException> { client.uploadImage(byteArrayOf(1), "image/png", beforeDispatch = deny) }
        assertFailsWith<CancellationException> { client.uploadFile(byteArrayOf(1), "a.txt", "text/plain", beforeDispatch = deny) }
        assertEquals(2, checks)
        assertEquals(0, writes.get())
    }
}
