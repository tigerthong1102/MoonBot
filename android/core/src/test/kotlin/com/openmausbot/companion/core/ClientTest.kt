// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.core

import kotlinx.coroutines.flow.take
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class ClientTest {
    private lateinit var server: MockWebServer
    private lateinit var connection: Connection
    private lateinit var client: CompanionClient

    @BeforeTest
    fun setUp() {
        server = MockWebServer()
        server.start()
        connection = requireNotNull(Connection.parse(server.url("/").toString()))
        client = CompanionClient(connection, "device-token")
    }

    @AfterTest
    fun tearDown() {
        server.shutdown()
    }

    @Test
    fun threadFolderMoveWritesOnlyProjectIdAndExplicitNull() = runBlocking {
        server.enqueue(json("""{"task":{"threadId":"t1","projectId":"folder-1"},"bot":{"id":"b1"},"folderMove":{"botId":"b1","threadId":"t1","projectId":"folder-1"}}"""))
        assertEquals(true, client.moveTaskFolder("b1", "t1", "folder-1"))
        val first = server.takeRequest()
        assertEquals("PATCH", first.method)
        assertEquals("/api/bots/b1/tasks/t1", first.path)
        assertEquals("""{"projectId":"folder-1"}""", first.body.readUtf8())
        server.enqueue(json("""{"task":{"threadId":"t1"},"bot":{"id":"b1"},"folderMove":{"botId":"b1","threadId":"t1","projectId":null}}"""))
        assertEquals(true, client.moveTaskFolder("b1", "t1", null))
        assertEquals("""{"projectId":null}""", server.takeRequest().body.readUtf8())
        server.enqueue(json("""{"task":{"threadId":"wrong","projectId":"folder-1"},"bot":{"id":"b1"}}"""))
        assertEquals(false, client.moveTaskFolder("b1", "t1", "folder-1"))
        server.takeRequest()
        for (body in listOf(
            """{"task":{"threadId":"t1"},"bot":{"id":"b1"}}""",
            """{"task":{"threadId":"t1"},"bot":{"id":"wrong"},"folderMove":{"botId":"b1","threadId":"t1","projectId":null}}""",
            """{"task":{"threadId":"wrong"},"bot":{"id":"b1"},"folderMove":{"botId":"b1","threadId":"t1","projectId":null}}""",
            """{"task":{"threadId":"t1"},"bot":{"id":"b1"},"folderMove":{"botId":"b1","threadId":"wrong","projectId":null}}""",
            """{"task":{"threadId":"t1"},"bot":{"id":"b1"},"folderMove":{"botId":"wrong","threadId":"t1","projectId":null}}""",
            """{"task":{"threadId":"t1"},"bot":{"id":"b1"},"folderMove":{"botId":"b1","threadId":"t1","projectId":"still-filed"}}""",
            """{"task":{"threadId":"t1"},"bot":{"id":"b1"},"folderMove":{"botId":"b1","threadId":"t1"}}""",
        )) {
            server.enqueue(json(body))
            val result = runCatching { client.moveTaskFolder("b1", "t1", null) }.getOrNull()
            assertEquals(false, result == true)
            assertEquals("PATCH", server.takeRequest().method)
        }
        val standalone = CompanionClient(connection.copy(serverEnvironmentId = "startupbot-mobile:${server.url("/")}"), "fixture")
        val before = server.requestCount
        assertEquals(true, runCatching { standalone.moveTaskFolder("b1", "t1", "folder-1") }.isFailure)
        assertEquals(before, server.requestCount)
        val unpaired = CompanionClient(connection, null)
        assertEquals(true, runCatching { unpaired.moveTaskFolder("b1", "t1", "folder-1") }.isFailure)
        assertEquals(before, server.requestCount)
        assertEquals(true, runCatching { client.moveTaskFolder("../other", "t1", "folder-1") }.isFailure)
    }

    @Test
    fun pairedExportRejectsUnprojectedLegacyResponses() = runBlocking {
        for (policy in listOf(null, "unknown")) {
            val response = MockResponse().setBody("/api/published-pages/owner")
            if (policy != null) response.setHeader("X-StartupBot-Transcript", policy)
            server.enqueue(response)
            val result = runCatching { client.export("t1", "json") }
            assertEquals(true, result.exceptionOrNull() is APIError.Transport)
            assertEquals("GET", server.takeRequest().method)
        }
    }

    @Test
    fun draftBlockSaveUsesScopedChatEndpoint() = runBlocking {
        server.enqueue(json("""{"ok":true}"""))
        val oldReceipt = client.saveDraftBlock("t1", "m1", "Bản nháp mới\nسلام")
        assertEquals(true, oldReceipt.ok)
        assertEquals(null, oldReceipt.draftBlock)
        val request = server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/api/draft-block", request.path)
        assertEquals("\"draft-0\"", request.getHeader("If-Match"))
        val body = CompanionJson.decodeFromString<Map<String, String>>(request.body.readUtf8())
        assertEquals(mapOf("threadId" to "t1", "messageId" to "m1", "text" to "Bản nháp mới\nسلام"), body)
    }

    @Test
    fun draftBlockAuthoritativeReceiptAndRevokedSession() = runBlocking {
        server.enqueue(json("""{"ok":true,"draftBlock":{"botId":"b1","text":"Server redacted","editedAt":45}}"""))
        val receipt = client.saveDraftBlock("t", "m", "Original", 43.0)
        assertEquals("\"draft-43\"", server.takeRequest().getHeader("If-Match"))
        assertEquals("Server redacted", receipt.draftBlock?.text)
        server.enqueue(json("""{"error":"Unauthorized"}""", 401))
        val failure = runCatching { client.saveDraftBlock("t", "m", "Original") }.exceptionOrNull()
        assertEquals(true, (failure as? APIError)?.isUnauthorized)
    }

    @Test
    fun draftBlockMalformedReceiptPreservesEdits() = runBlocking {
        for (payload in listOf("null", """{"botId":"b","text":"wrong"}""", """{"botId":"b","text":"wrong","editedAt":0.5}""")) {
            server.enqueue(json("""{"ok":true,"draftBlock":$payload}"""))
            assertFailsWith<kotlinx.serialization.SerializationException> { client.saveDraftBlock("t", "m", "My edit") }
        }
        for (body in listOf("""{"ok":"true"}""", """{"ok":true,"draftBlock":{"botId":"b","text":"wrong","editedAt":"42"}}""")) {
            server.enqueue(json(body))
            assertFailsWith<kotlinx.serialization.SerializationException> { client.saveDraftBlock("t", "m", "My edit") }
        }
        val block = DraftBlockCardData("b", text = "Saved", editedAt = 42.0)
        val result = DraftBlockSaveReceipt(true, block)
        assertFalse(result.matches("other", 41.0))
        assertFalse(result.matches("b", 42.0))
        assertTrue(result.matches("b", 41.0))
        val edit = DraftBlockEditState("Old", "My edit", 40.0)
        assertEquals(edit, edit.confirm("My edit", block.copy(editedAt = null)))
    }

    @Test
    fun brokenDraftCardDoesNotDropHistory() {
        val page = CompanionJson.decodeFromString<ThreadPage>(
            """{"messages":[{"id":"a","role":"user","kind":"text","at":1},{"id":"b","role":"bot","kind":"text","at":2,"text":"Article","draftBlock":{"botId":"b"}},{"id":"c","role":"bot","kind":"text","at":3}]}"""
        )
        assertEquals(listOf("a","b","c"), page.messages.map { it.id })
        assertEquals("Article", page.messages[1].text)
        assertEquals(null, page.messages[1].draftBlock)
        for (revision in listOf("9007199254740992", "0.5", "-1", "\"42\"")) {
            val line = CompanionJson.decodeFromString<Message>(
                """{"id":"m","role":"bot","kind":"text","at":1,"text":"Article","draftBlock":{"botId":"b","text":"draft","editedAt":$revision}}""",
            )
            assertEquals(null, line.draftBlock)
        }
    }

    @Test
    fun draftGrantDistinguishesMissingFromInvalid() {
        val fields = """{"id":"writer","name":"Writer","threadId":"t1","title":"Writer","description":"Test","notifications":false,"color":"purple","unread":true,"busy":false,"modelSelection":{"instanceId":"preview","model":"preview"},"createdAt":1798200000000"""
        fun canEdit(grant: String?, directOwner: Boolean = true): Boolean {
            val suffix = grant?.let { ""","yourAccess":$it""" }.orEmpty()
            return CompanionJson.decodeFromString<Bot>(fields + suffix + "}").permitsDraftEdit(directOwner)
        }
        assertEquals(true, canEdit(null))
        assertEquals(false, canEdit(null, false))
        assertEquals(true, canEdit("\"chat\"", false))
        for (grant in listOf("\"chat\"", "\"edit\"")) assertEquals(true, canEdit(grant))
        for (grant in listOf("\"view\"", "\"unknown\"", "false", "null", "{}", "[]")) {
            assertEquals(false, canEdit(grant), grant)
        }
    }

    @Test
    fun exhaustedDraftRevisionIsReadOnly() {
        val block = DraftBlockCardData("b", null, "Draft", 9_007_199_254_740_990.0)
        assertEquals(true, block.editable("b", true))
        val last = DraftBlockEditState("Saved", editedAt = block.editedAt).copy(text = "Final")
        val final = block.copy(text = "Final", editedAt = 9_007_199_254_740_991.0)
        val eventFirst = last.observe(final.text, final.editedAt)
        val receiptFirst = last.confirm("Final", final)
        assertEquals(false, eventFirst.canAdvanceRevision)
        assertEquals(false, receiptFirst.canAdvanceRevision)
        assertEquals("Final", receiptFirst.saved)
        assertEquals(receiptFirst, eventFirst.confirm("Final", final))
        assertEquals(false, block.copy(editedAt = 9_007_199_254_740_991.0).editable("b", true))
    }

    @Test
    fun draftBlockWireAndUtf16Bounds() {
        val message = CompanionJson.decodeFromString<Message>("""{"id":"m1","role":"bot","kind":"text","at":1,"text":"Article","draftBlock":{"botId":"b1","title":"Article","text":"First draft","editedAt":42}}""")
        assertEquals("First draft", message.draftBlock?.text)
        assertEquals(42.0, message.draftBlock?.editedAt)
        val block = requireNotNull(message.draftBlock)
        assertEquals(true, block.editable("b1", true))
        assertEquals(false, block.editable(null, true))
        assertEquals(false, block.editable("another", true))
        assertEquals(false, block.editable("b1", false))
        val legacy = CompanionJson.decodeFromString<Message>("""{"id":"m1","role":"bot","kind":"text","at":1,"text":"Article"}""")
        assertEquals(null, legacy.draftBlock)
        assertEquals(false, DraftBlockCardData.accepts(" \n"))
        assertEquals(false, DraftBlockCardData.accepts("\uFEFF\u00A0"))
        assertEquals(true, DraftBlockCardData.accepts("\u0085"))
        assertEquals(true, DraftBlockCardData.accepts("😀".repeat(50_000)))
        assertEquals(false, DraftBlockCardData.accepts("😀".repeat(50_001)))
    }

    @Test
    fun draftBlockEditStateFollowsCleanUpdatesAndKeepsDirtyEdits() {
        var edit = DraftBlockEditState("First").observe("Desktop revision")
        assertEquals("Desktop revision", edit.text)
        edit = edit.copy(text = "My unsaved revision").observe("Another desktop revision")
        assertEquals("My unsaved revision", edit.text)
        assertEquals(true, edit.hasConflict)
        edit = edit.cancel()
        assertEquals(false, edit.hasConflict)
        assertEquals("Another desktop revision", edit.text)
        edit = edit.copy(text = "Saved on phone").observe("Saved on phone")
        assertEquals(edit.saved, edit.text)
    }

    @Test
    fun draftBlockReceiptClearsSubmittedRedactedTextButNeverNewerPatch() {
        var edit = DraftBlockEditState("old", "Submitted value", 10.0)
        edit = edit.confirm("Submitted value", DraftBlockCardData("b1", text = "Server redacted", editedAt = 20.0))
        assertEquals("Server redacted", edit.saved)
        assertEquals(edit.saved, edit.text)
        edit = edit.observe("old", 10.0)
        assertEquals("Server redacted", edit.text)
        edit = edit.copy(text = "Another submit").observe("Newer desktop patch", 30.0)
            .confirm("Another submit", DraftBlockCardData("b1", text = "Older redacted response", editedAt = 25.0))
        assertEquals("Newer desktop patch", edit.saved)
        assertEquals(edit.saved, edit.text)
        edit = edit.copy(text = "Different unsaved edit")
            .confirm("Prior submit", DraftBlockCardData("b1", text = "Saved elsewhere", editedAt = 31.0))
        assertEquals("Different unsaved edit", edit.text)
    }

    @Test
    fun draftBlockLegacyAcknowledgementWaitsForPatchAndDoesNotClearNewEdits() {
        var edit = DraftBlockEditState("Old", "Submitted", 10.0)
        edit = edit.confirmLegacy("Submitted")
        assertEquals("Submitted", edit.text)
        edit = edit.observe("Older replay", 9.0)
        assertEquals("Submitted", edit.text)
        edit = edit.observe("Redacted committed", 11.0)
        assertEquals("Redacted committed", edit.saved)
        assertEquals("Submitted", edit.text)
        assertTrue(edit.awaitingConfirmation)
        assertEquals("Redacted committed", edit.cancel().text)
        assertFalse(edit.observe("Submitted", 12.0).awaitingConfirmation)

        edit = edit.copy(text = "Next submitted")
        edit = edit.observe("Redacted before HTTP reply", 12.0).confirmLegacy("Next submitted")
        assertEquals("Redacted before HTTP reply", edit.saved)
        assertEquals("Next submitted", edit.text)
        assertTrue(edit.awaitingConfirmation)
        assertEquals("Redacted before HTTP reply", edit.cancel().text)

        edit = edit.copy(text = "Third submitted")
        edit = edit.confirmLegacy("Third submitted").copy(text = "New unsaved edit")
            .observe("Third redacted", 13.0)
        assertEquals("New unsaved edit", edit.text)
    }

    @Test
    fun draftBlockRequestCannotCrossAccountOrConnectionEpoch() {
        val scope = DraftBlockRequestScope("paired-A", 10)
        assertEquals(true, scope.authorizes(scope))
        assertEquals(false, scope.authorizes(DraftBlockRequestScope("paired-B", 10)))
        assertEquals(false, scope.authorizes(DraftBlockRequestScope("paired-A", 11)))
        val unpaired = DraftBlockRequestScope(null, 10)
        assertEquals(false, unpaired.authorizes(unpaired))
        val editor = DraftBlockEditorIdentity("paired-A", 1)
        assertEquals(editor, DraftBlockEditorIdentity("paired-A", 1))
        assertEquals(false, editor == DraftBlockEditorIdentity("paired-A", 2))
        assertEquals(false, editor == DraftBlockEditorIdentity("paired-B", 1))
    }

    @Test
    fun roomCouncilReusesTheRoomSendRoute() = runBlocking {
        val question = "Should we launch?\nInclude rollback options."
        assertEquals(question, RoomCouncilMode.OFF.message(question))
        assertEquals(question, RoomCouncilMode.question(RoomCouncilMode.BOARD.message(question)))
        assertEquals(question, RoomCouncilMode.question(RoomCouncilMode.TWIN.message(question)))
        assertEquals("Explain /twin here", RoomCouncilMode.question("Explain /twin here"))
        assertEquals("/council $question", RoomCouncilMode.INDEPENDENT.message(question))
        assertEquals("/twin $question", RoomCouncilMode.TWIN.message(question))
        assertEquals("/council --board $question", RoomCouncilMode.BOARD.message(question))
        server.enqueue(json("{}"))
        val sendId = "native_council_fixture"
        client.send(RoomCouncilMode.CRITIQUE.message(question), MessageDestination.Room("g1", "t1"), sendId)
        val request = server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/api/groups/g1/messages", request.path)
        assertEquals(
            mapOf("text" to "/council --critique $question", "threadId" to "t1", "sendId" to sendId),
            stringBody(request.body.readUtf8()),
        )
    }

    @Test
    fun pairingUsesTheRightCredentialFieldAndNoAuthorization() = runBlocking {
        server.enqueue(json(fixtureText("pair-response")))
        val older = CompanionClient.pair(connection, "004209", "Ada's phone")
        assertTrue(older.token.startsWith("omb_"))
        server.takeRequest().let { request ->
            assertEquals("POST", request.method)
            assertEquals("/api/pair", request.path)
            assertEquals(null, request.getHeader("Authorization"))
            assertEquals(
                mapOf("code" to "004209", "deviceName" to "Ada's phone"),
                stringBody(request.body.readUtf8()),
            )
        }

        val token = "omb_pair_" + "a".repeat(43)
        server.enqueue(json(fixtureText("pair-response")))
        CompanionClient.pair(connection, token, "Ada's phone")
        val body = stringBody(server.takeRequest().body.readUtf8())
        assertEquals(token, body["credential"])
        assertFalse("code" in body)
    }

    @Test
    fun readingCallsMatchTheAllowlist() = runBlocking {
        server.enqueue(json("""{"ok":true}"""))
        server.enqueue(json(fixtureText("bots-paged")))
        server.enqueue(json(fixtureText("thread-page")))
        server.enqueue(json(fixtureText("thread-page")))
        server.enqueue(json("""{"hits":[]}"""))
        server.enqueue(MockResponse()
            .setResponseCode(200)
            .setHeader("Content-Disposition", "attachment; filename=chat.md")
            .setHeader("X-StartupBot-Transcript", "published-page-v1")
            .setHeader("Content-Type", "text/markdown")
            .setBody("transcript"))
        server.enqueue(json(fixtureText("instances")))
        server.enqueue(json(fixtureText("config")))
        server.enqueue(MockResponse().setResponseCode(200).setBody("pixels"))

        assertEquals(true, client.health()["ok"]?.jsonPrimitive?.content?.toBoolean())
        assertTrue(client.fleet().bots.isNotEmpty())
        assertEquals(2, client.messages("t1", before = "m0").messages.size)
        assertEquals(2, client.messagesAround("t1", "m4").messages.size)
        assertTrue(client.search("needle").isEmpty())
        val exported = client.export("t1", "md")
        assertEquals("chat.md", exported.filename)
        assertEquals("text/markdown", exported.contentType)
        assertTrue(client.instances().isNotEmpty())
        assertEquals("Ada Lovelace", client.config().profile?.name)
        assertEquals("pixels", client.image("t1", "m1").toString(Charsets.UTF_8))

        val requests = List(9) { server.takeRequest() }
        assertEquals(
            listOf(
                "GET /api/health",
                "GET /api/bots?messages=50",
                "GET /api/threads/t1/messages?limit=50&before=m0",
                "GET /api/threads/t1/messages?limit=50&around=m4",
                "GET /api/search?q=needle&limit=40",
                "GET /api/threads/t1/export?format=md",
                "GET /api/instances",
                "GET /api/config",
                "GET /api/threads/t1/messages/m1/image",
            ),
            requests.map { "${it.method} ${it.path}" },
        )
        requests.forEach { assertEquals("Bearer device-token", it.getHeader("Authorization")) }
    }

    @Test
    fun endpointRefreshUsesAuthenticatedWireRouteAndRequiresUsableMetadata() = runBlocking {
        server.enqueue(json(
            """{"serverName":"Mac","endpoints":[{"url":"https://future.example","kind":"future","priority":1},{"url":"https://mac.example","kind":"hosted","priority":0}]}""",
        ))

        val metadata = client.connectionMetadata()

        assertEquals(listOf("https://mac.example"), metadata.endpoints.map { it.url })
        server.takeRequest().let { request ->
            assertEquals("GET", request.method)
            assertEquals("/api/companion/endpoints", request.path)
            assertEquals("Bearer device-token", request.getHeader("Authorization"))
        }
    }

    @Test
    fun createRoomSendsMembersAndMirrorsIosWhitespaceNameRules() = runBlocking {
        val cases = listOf<Pair<String?, Boolean>>(
            "Launch Team" to true,
            null to false,
            "" to false,
            "   " to false,
            "\t" to false,
            " \t\n" to true,
            "\n" to true,
            "\r" to true,
        )
        repeat(cases.size) { server.enqueue(json("""{"group":${roomJson()}}""")) }

        cases.forEachIndexed { index, (name, includesName) ->
            val memberIds = if (index == 0) listOf("b1", "b2") else listOf("b$index")
            val room = client.createRoom(name, memberIds)
            if (index == 0) {
                assertEquals("g-new", room.id)
                assertEquals("Launch Team", room.name)
                assertEquals(listOf("b1", "b2"), room.memberIds)
            }

            val request = server.takeRequest()
            assertEquals("POST", request.method)
            assertEquals("/api/groups", request.path)
            val body = CompanionJson.parseToJsonElement(request.body.readUtf8()).jsonObject
            assertEquals(
                memberIds,
                body.getValue("memberIds").jsonArray.map { it.jsonPrimitive.content },
            )
            if (includesName) {
                assertEquals(name, body.getValue("name").jsonPrimitive.content)
            } else {
                assertFalse("name" in body)
            }
        }
    }

    @Test
    fun assignSectionUsesTheNarrowAtomicOrganizerRoute() = runBlocking {
        server.enqueue(json("""{"section":"Research","bots":[${botJson()}]}"""))

        val bots = client.assignSection("Research", listOf("b2", "b1"))

        val request = server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/api/sidebar-sections", request.path)
        assertEquals("Bearer device-token", request.getHeader("Authorization"))
        val body = CompanionJson.parseToJsonElement(request.body.readUtf8()).jsonObject
        assertEquals("Research", body.getValue("name").jsonPrimitive.content)
        assertEquals(listOf("b2", "b1"), body.getValue("botIds").jsonArray.map { it.jsonPrimitive.content })
        assertEquals(1, bots.size)
    }

    @Test
    fun actionCallsMatchTheAllowlist() = runBlocking {
        val bot = botJson()
        val room = """{"id":"g1","threadId":"gt1","name":"Room","memberIds":[],"defaultResponder":{"kind":"auto"},"bulletin":"","unread":false,"createdAt":0,"tasks":[{"threadId":"gt1","title":"Room task","createdAt":0}]}"""
        val message = fixtureText("options-card")
        listOf(
            """{"bot":$bot}""",
            "{}",
            "{}",
            "{}",
            "{}",
            """{"message":$message}""",
            "{}",
            """{"activeLeafId":"m2"}""",
            """{"bot":$bot}""",
            """{"bot":$bot}""",
            "{}",
            """{"bot":$bot}""",
            """{"group":$room}""",
            """{"group":$room}""",
            "{}",
            """{"group":$room}""",
            "{}",
            """{"joinUrl":"https://desktop.example/session/fresh"}""",
            "{}",
            "{}",
            "{}",
            "{}",
        ).forEach { server.enqueue(json(it)) }

        client.createBot()
        client.sendToBot("b1", "hello")
        client.sendToRoom("g1", "hello room")
        client.respond("t1", "r1", "answer", "Yes")
        client.alwaysAllow("b1", "Bash:git")
        client.toggleReaction("t1", "m1", "👍")
        client.edit("b1", "m1", "retry")
        assertEquals("m2", client.setActiveBranch("b1", "m2"))
        client.createTask("b1", "Next")
        client.switchTask("b1", "t2")
        client.renameTask("b1", "t2", "Renamed")
        client.deleteTask("b1", "t2")
        client.createRoomTask("g1", "Channel next")
        client.switchRoomTask("g1", "gt2")
        client.renameRoomTask("g1", "gt2", "Channel renamed")
        client.deleteRoomTask("g1", "gt2")
        client.interrupt("b1")
        assertEquals("https://desktop.example/session/fresh", client.cloudDesktop("b1").url.toString())
        client.markBotRead("b1")
        client.markRoomRead("g1")
        client.setTaskArchived("b1", "t2", 123.0)
        client.setTaskArchived("b1", "t2", null)

        val requests = List(22) { server.takeRequest() }
        assertEquals(
            listOf(
                "POST /api/bots",
                "POST /api/bots/b1/messages",
                "POST /api/groups/g1/messages",
                "POST /api/threads/t1/respond",
                "POST /api/bots/b1/always-allow",
                "POST /api/threads/t1/messages/m1/reactions",
                "POST /api/bots/b1/messages/m1/edit",
                "POST /api/bots/b1/active-branch",
                "POST /api/bots/b1/tasks",
                "POST /api/bots/b1/tasks/t2",
                "PATCH /api/bots/b1/tasks/t2",
                "DELETE /api/bots/b1/tasks/t2",
                "POST /api/groups/g1/tasks",
                "POST /api/groups/g1/tasks/gt2",
                "PATCH /api/groups/g1/tasks/gt2",
                "DELETE /api/groups/g1/tasks/gt2",
                "POST /api/bots/b1/interrupt",
                "POST /api/bots/b1/computer/join",
                "POST /api/bots/b1/read",
                "POST /api/groups/g1/read",
                "PATCH /api/bots/b1/tasks/t2",
                "PATCH /api/bots/b1/tasks/t2",
            ),
            requests.map { "${it.method} ${it.path}" },
        )
        assertEquals(mapOf("text" to "hello"), stringBody(requests[1].body.readUtf8()))
        assertEquals(mapOf("text" to "hello room"), stringBody(requests[2].body.readUtf8()))
        assertEquals(
            mapOf("requestId" to "r1", "behavior" to "answer", "message" to "Yes"),
            stringBody(requests[3].body.readUtf8()),
        )
        assertEquals(mapOf("allowKey" to "Bash:git"), stringBody(requests[4].body.readUtf8()))
        assertEquals(mapOf("emoji" to "👍"), stringBody(requests[5].body.readUtf8()))
        assertEquals(mapOf("text" to "retry"), stringBody(requests[6].body.readUtf8()))
        assertEquals(mapOf("messageId" to "m2"), stringBody(requests[7].body.readUtf8()))
        assertEquals(mapOf("title" to "Next"), stringBody(requests[8].body.readUtf8()))
        assertEquals(mapOf("title" to "Renamed"), stringBody(requests[10].body.readUtf8()))
        assertEquals(mapOf("title" to "Channel next"), stringBody(requests[12].body.readUtf8()))
        assertEquals(mapOf("title" to "Channel renamed"), stringBody(requests[14].body.readUtf8()))
        assertEquals("""{"archivedAt":123}""", requests[20].body.readUtf8())
        assertEquals("""{"archivedAt":null}""", requests[21].body.readUtf8())
        requests.forEach { assertEquals("Bearer device-token", it.getHeader("Authorization")) }
    }

    @Test
    fun skillApprovalEchoesTheReviewedHashButDenialDoesNotNeedOne() = runBlocking {
        val hash = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789"
        repeat(2) { server.enqueue(json("{}")) }

        client.respond("thread-1", "request-1", "allow", reviewedSha256 = hash)
        client.respond("thread-1", "request-2", "deny")

        assertEquals(
            mapOf(
                "requestId" to "request-1",
                "behavior" to "allow",
                "reviewedSha256" to hash,
            ),
            stringBody(server.takeRequest().body.readUtf8()),
        )
        assertEquals(
            mapOf("requestId" to "request-2", "behavior" to "deny"),
            stringBody(server.takeRequest().body.readUtf8()),
        )
    }

    @Test
    fun switchingTheVoiceEngineWritesOnlyTheProvider() = runBlocking {
        server.enqueue(json("""{"tts":{"configured":true,"provider":"chatterbox","voice":"ex01"}}"""))

        val status = client.updateVoiceProvider(VoiceProvider.CHATTERBOX)

        assertEquals(VoiceProvider.CHATTERBOX, status.voiceProvider)
        server.takeRequest().let { request ->
            assertEquals("PUT", request.method)
            assertEquals("/api/config", request.path)
            assertEquals("""{"tts":{"provider":"chatterbox"}}""", request.body.readUtf8())
        }
    }

    @Test
    fun sharedUploadsAndSendUseRawBodiesAndStableIds() = runBlocking {
        server.enqueue(json("""{"path":"/Users/test/attachments/image.png","mime":"image/png","bytes":4}""", 201))
        server.enqueue(json("""{"path":"/Users/test/files/id.pdf","name":"Q3 plan.pdf","mime":"application/pdf","bytes":3}""", 201))
        server.enqueue(json("{}"))
        val imageUploadId = "7DB8737D-85B9-4BE5-A3D8-FA8D74EBA52B"
        val fileUploadId = "8E50CD29-DBB2-4D76-971B-112DD962C9FA"

        assertEquals("/Users/test/attachments/image.png", client.uploadImage(byteArrayOf(1, 2, 3, 4), "IMAGE/PNG", imageUploadId))
        assertEquals(
            UploadedFile("/Users/test/files/id.pdf", "Q3 plan.pdf"),
            client.uploadFile(byteArrayOf(1, 2, 3), "../Q3 plan.pdf", "application/pdf", fileUploadId),
        )
        client.send(
            text = "Review this",
            to = MessageDestination.Bot("bot-1", "task_1"),
            sendId = "share_1234567890123456",
        )

        val image = server.takeRequest()
        assertEquals("/api/attachments?uploadId=$imageUploadId", image.path)
        assertEquals("image/png", image.getHeader("Content-Type"))
        assertEquals("\u0001\u0002\u0003\u0004", image.body.readUtf8())
        val file = server.takeRequest()
        assertEquals("/api/files?name=Q3%20plan.pdf&uploadId=$fileUploadId", file.path)
        assertEquals("application/pdf", file.getHeader("Content-Type"))
        assertEquals("\u0001\u0002\u0003", file.body.readUtf8())
        val send = server.takeRequest()
        assertEquals("/api/bots/bot-1/messages", send.path)
        assertEquals(
            mapOf("text" to "Review this", "threadId" to "task_1", "sendId" to "share_1234567890123456"),
            stringBody(send.body.readUtf8()),
        )
    }

    @Test
    fun sharedSendAndUploadIdsRejectUnsafeValuesBeforeNetworking() = runBlocking {
        assertFailsWith<APIError.BadUrl> {
            client.send("No", MessageDestination.Bot("../config", "task"), "share_1234567890123456")
        }
        assertFailsWith<APIError.BadUrl> {
            client.uploadImage(byteArrayOf(1), "image/png", "not-an-upload-id")
        }
        assertFailsWith<APIError.BadUrl> {
            client.uploadFile(byteArrayOf(1), "notes.pdf", "application/pdf", "not-an-upload-id")
        }
        assertEquals(0, server.requestCount)
    }

    @Test
    fun uploadsUseIdleTimeoutsWithoutACallDeadline() = runBlocking {
        data class Seen(
            val path: String?,
            val callTimeoutNanos: Long,
            val connectMs: Int,
            val readMs: Int,
            val writeMs: Int,
        )
        val seen = mutableListOf<Seen>()
        val base = okhttp3.OkHttpClient.Builder()
            .addInterceptor { chain ->
                seen += Seen(
                    path = chain.request().url.encodedPath,
                    callTimeoutNanos = chain.call().timeout().timeoutNanos(),
                    connectMs = chain.connectTimeoutMillis(),
                    readMs = chain.readTimeoutMillis(),
                    writeMs = chain.writeTimeoutMillis(),
                )
                chain.proceed(chain.request())
            }
            .build()
        val wired = CompanionClient(connection, "device-token", base)
        server.enqueue(json("""{"ok":true}"""))
        server.enqueue(json("""{"path":"/Users/test/attachments/image.png","mime":"image/png","bytes":4}""", 201))
        server.enqueue(json("""{"path":"/Users/test/files/id.pdf","name":"doc.pdf","mime":"application/pdf","bytes":3}""", 201))

        wired.health()
        wired.uploadImage(byteArrayOf(1, 2, 3, 4), "image/png")
        wired.uploadFile(byteArrayOf(1, 2, 3), "doc.pdf", "application/pdf")

        assertEquals(listOf("/api/health", "/api/attachments", "/api/files"), seen.map { it.path })
        val actionCallTimeout = java.util.concurrent.TimeUnit.SECONDS.toNanos(20)
        assertEquals(actionCallTimeout, seen[0].callTimeoutNanos)
        assertEquals(0L, seen[1].callTimeoutNanos)
        assertEquals(0L, seen[2].callTimeoutNanos)
        seen.forEach { timeouts ->
            assertEquals(20_000, timeouts.connectMs)
            assertEquals(20_000, timeouts.readMs)
            assertEquals(20_000, timeouts.writeMs)
        }
    }

    @Test
    fun eventRequestCarriesResumeCursorAndScreenChoice() = runBlocking {
        server.enqueue(MockResponse().setResponseCode(200).setBody(
            "data: {\"kind\":\"hello\",\"cursor\":\"stream:7\",\"resumed\":true}\n\n",
        ))
        val frames = client.events("stream:6", screens = true).take(1).toList()
        assertEquals(1, frames.size)
        val request = server.takeRequest()
        assertEquals("GET", request.method)
        assertEquals("on", request.requestUrl?.queryParameter("screens"))
        assertEquals("stream:6", request.requestUrl?.queryParameter("since"))
        assertEquals("text/event-stream", request.getHeader("Accept"))
        assertEquals("Bearer device-token", request.getHeader("Authorization"))
    }

    @Test
    fun statusErrorsCarryTheHarnessMessageAndUnauthorizedMeaning() = runBlocking {
        server.enqueue(json("""{"error":"The bot is occupied."}""", 409))
        val busy = assertFailsWith<APIError.Status> { client.createBot() }
        assertEquals(409, busy.code)
        assertEquals("The bot is occupied.", busy.message)
        assertFalse(busy.isUnauthorized)

        server.enqueue(json(fixtureText("unauthorized"), 401))
        val unauthorized = assertFailsWith<APIError.Status> { client.fleet() }
        assertTrue(unauthorized.isUnauthorized)
    }

    @Test
    fun opaqueIdsCannotReshapeTheRoute() = runBlocking {
        server.enqueue(json("""{"ok":true}"""))
        client.markBotRead("../../evil")
        assertEquals("/api/bots/..%2F..%2Fevil/read", server.takeRequest().path)

        server.enqueue(json("""{"ok":true}"""))
        client.markRoomRead("g/../..")
        assertEquals("/api/groups/g%2F..%2F../read", server.takeRequest().path)

        server.enqueue(json("""{"ok":true}"""))
        client.interrupt("%2e%2e")
        assertEquals("/api/bots/%252e%252e/interrupt", server.takeRequest().path)

        server.enqueue(json("""{"ok":true}"""))
        client.markBotRead("b 1")
        assertEquals("/api/bots/b%201/read", server.takeRequest().path)

        server.enqueue(json("""{"ok":true}"""))
        client.deleteRoutine("r#1")
        assertEquals("/api/routines/r%231", server.takeRequest().path)
    }

    @Test
    fun idsThatAreOnlyPathSyntaxAreRefusedBeforeTheRequest() = runBlocking {
        assertFailsWith<APIError.BadUrl> { client.markBotRead("..") }
        assertFailsWith<APIError.BadUrl> { client.markBotRead(".") }
        assertFailsWith<APIError.BadUrl> { client.markBotRead("") }
        assertFailsWith<APIError.BadUrl> { client.deleteRoutine("..") }
        assertFailsWith<APIError.BadUrl> { client.image("t1", "..") }
        assertEquals(0, server.requestCount)
    }

    @Test
    fun ordinaryIdsReachTheSameRouteAsBefore() = runBlocking {
        server.enqueue(json("""{"ok":true}"""))
        client.markBotRead("b-1.2_x~y")
        assertEquals("/api/bots/b-1.2_x~y/read", server.takeRequest().path)

        server.enqueue(json("""{"ok":true}"""))
        client.markRoomRead("g1")
        assertEquals("/api/groups/g1/read", server.takeRequest().path)
    }

    private fun json(body: String, code: Int = 200) = MockResponse()
        .setResponseCode(code)
        .setHeader("Content-Type", "application/json")
        .setBody(body)

    private fun stringBody(raw: String): Map<String, String> =
        CompanionJson.parseToJsonElement(raw).jsonObject.mapValues { it.value.jsonPrimitive.content }

    private fun botJson(): String {
        val root = CompanionJson.parseToJsonElement(fixtureText("bots-full")).jsonObject
        return root.getValue("bots").toString().removePrefix("[").removeSuffix("]")
    }

    private fun roomJson(): String = """{
        "id":"g-new",
        "threadId":"t-new",
        "name":"Launch Team",
        "memberIds":["b1","b2"],
        "defaultResponder":{"kind":"mentions"},
        "bulletin":"",
        "unread":false,
        "createdAt":3
    }""".trimIndent()
}
