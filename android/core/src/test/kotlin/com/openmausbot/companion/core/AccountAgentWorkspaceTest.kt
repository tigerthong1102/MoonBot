package com.openmausbot.companion.core

import kotlin.test.*
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer

class AccountAgentWorkspaceTest {
    private val a = "00000000-0000-4000-8000-000000000001"
    private val b = "00000000-0000-4000-8000-000000000002"
    private val groupId = "00000000-0000-4000-8000-000000000003"
    private val thread = "00000000-0000-4000-8000-000000000004"
    private val turn = "00000000-0000-4000-8000-000000000005"
    private val group = AccountGroup(groupId, "Team", 1.0, listOf(a,b), thread, GroupResponder("member",a),
        true, listOf("member"), true, a, turn)
    private fun user(id: String, text: String = "Hello") = Message(id, Message.Role.USER, Message.Kind.TEXT, 1.0, text = text)

    @Test fun unknownOrLegacyCapabilitiesAndInvalidMembersAreNeverPromoted() {
        val capabilities = AccountAgentCapabilities(1, emptyList(), true, true, listOf("member"), false)
        assertTrue(capabilities.supported)
        assertFalse(capabilities.copy(contractVersion = 2).supported)
        assertFalse(capabilities.copy(legacyFleetGroups = true).supported)
        assertFalse(capabilities.copy(groupResponderModes = listOf("member", "council")).supported)
        assertTrue(AccountGroups(1,listOf(group),true,listOf("member"),false).supported)
        assertFalse(AccountGroups(1,listOf(group.copy(memberIds = listOf(a,a))),true,listOf("member"),false).supported)
        assertFalse(group.copy(defaultResponder = GroupResponder("council",a)).supported)
        assertFalse(group.copy(threadId = "../other").supported)
        assertFalse(AccountGroupPage(group.copy(threadId = turn),emptyList()).matches(group))
        assertNull(AccountAgentRules.name("bad\u202ename"))
        assertFalse(AccountAgentRules.text("é".repeat(4097)))
    }

    @Test fun stoppingRequiresOwnNewestAdmittedSendAndCurrentResponder() {
        val input = AccountGroupSend(groupId,thread,"Hello",a,turn)
        val own = AccountGroupPage(group, listOf(user(turn)))
        assertTrue(input.admitted(own))
        assertTrue(input.canStop(own))
        assertFalse(input.canStop(own.copy(group = group.copy(busy = false))))
        assertFalse(input.canStop(own.copy(group = group.copy(busyBotId = b))))
        assertFalse(input.canStop(own.copy(group = group.copy(mobileTurnId = null))))
        assertFalse(input.canStop(own.copy(group = group.copy(mobileTurnId = b))))
        assertFalse(input.canStop(own.copy(messages = own.messages + user(a))))
        assertFalse(input.canStop(own.copy(messages = listOf(user(turn,"Different")))))
        assertFalse(input.canStop(own.copy(group = group.copy(threadId = b))))
        val sender = Sender(b, "Selected member", "cyan")
        val answer = Message(turn+"-answer",Message.Role.BOT,Message.Kind.TEXT,2.0,text="From B",from=sender)
        assertEquals(b,answer.from?.botId)
        assertEquals("Selected member",answer.from?.name)
    }

    @Test fun exactDedicatedRoutesReuseIdsAndNeverUseLegacyGroups() = runBlocking {
        MockWebServer().use { server ->
            server.start()
            val client = CompanionClient(requireNotNull(Connection.parse(server.url("/").toString())), "paired-token")
            fun json(text:String) = MockResponse().setHeader("Content-Type","application/json").setBody(text)
            val encodedGroup = CompanionJson.encodeToString(AccountGroup.serializer(),group)
            server.enqueue(json("""{"contractVersion":1,"groups":[$encodedGroup],"conversationSupported":true,"responderModes":["member"],"legacyFleetGroups":false}"""))
            assertTrue(client.accountGroups().supported)
            assertEquals("/api/account-groups",server.takeRequest().path)
            val input = AccountCreateGroup("Team",listOf(a,b),a,turn)
            server.enqueue(json("""{"group":$encodedGroup}"""))
            assertEquals(group, client.createAccountGroup(input))
            val create = server.takeRequest()
            assertEquals("/api/account-groups",create.path)
            assertEquals(turn,CompanionJson.parseToJsonElement(create.body.readUtf8()).jsonObject["requestId"]?.jsonPrimitive?.content)
            val send = AccountGroupSend(groupId,thread,"Hello",a,turn)
            repeat(2) {
                server.enqueue(json("""{"ok":true,"threadId":"$thread"}"""))
                assertTrue(client.sendAccountGroup(send))
                val request=server.takeRequest()
                assertEquals("/api/account-groups/$groupId/messages",request.path)
                assertEquals("Bearer paired-token",request.getHeader("Authorization"))
                val body=CompanionJson.parseToJsonElement(request.body.readUtf8()).jsonObject
                assertEquals(turn,body["sendId"]?.jsonPrimitive?.content)
                assertEquals(thread,body["threadId"]?.jsonPrimitive?.content)
                assertEquals(a,body["responderId"]?.jsonPrimitive?.content)
            }
            server.enqueue(json("""{"ok":true}"""))
            assertTrue(client.interruptAccountGroup(send))
            val interrupt=server.takeRequest()
            assertEquals("/api/account-groups/$groupId/interrupt",interrupt.path)
            assertEquals(turn,CompanionJson.parseToJsonElement(interrupt.body.readUtf8()).jsonObject["turnId"]?.jsonPrimitive?.content)
        }
    }
}
