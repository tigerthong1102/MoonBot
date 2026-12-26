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
    private val consentGrant = AccountGroupConsentGrant(AccountGroupConsent.VERSION,a)
    private val group = AccountGroup(groupId, "Team", 1.0, listOf(a,b), thread, GroupResponder("member",a),
        true, listOf("member"), true, a, turn, true, AccountGroupConsent.VERSION, groupConsentScope="group")
    private fun user(id: String, text: String = "Hello", state: String? = "running") =
        AccountGroupMessage(id, Message.Role.USER, Message.Kind.TEXT, 1.0, text = text, mobileTurnState = state)

    private fun workspace(epoch: Long = 1, generation: Long = 1, accountId: Char = 'a',
                          issuer: String = "https://account.example.com"): AccountAgentWorkspace {
        val conn = requireNotNull(Connection.parse(issuer)).copy(
            id = "mobile-" + accountId.toString().repeat(64), serverEnvironmentId = "startupbot-mobile:$issuer",
        )
        val owner = requireNotNull(PhoneTwinOwner.from(conn))
        val scope = AccountWorkspaceScope(conn.id,owner,epoch,epoch)
        return AccountAgentWorkspace(scope,"account-$accountId",generation,
            AccountAgentCapabilities(1,emptyList(),true,true,listOf("member"),false,true,AccountGroupConsent.VERSION, groupConsentScope="group"),listOf(group),true)
    }

    @Test fun ambiguousCreateReopensWithExactIdAndClearsAcrossOwners() {
        val store = AccountOperationIntents()
        val first = workspace()
        store.activate(first)
        val agent = requireNotNull(store.beginAgent(first,"Helper"))
        val createdGroup = requireNotNull(store.beginGroup(first,"Team",listOf(a,b),a))
        // A lost HTTP response, sheet dismissal, and a same-account reconnect.
        val reopened = workspace(epoch = 2)
        store.activate(reopened)
        assertEquals(agent,store.agent(reopened))
        assertEquals(createdGroup,store.group(reopened))
        assertEquals(agent,store.beginAgent(reopened,"Helper"))
        assertEquals(createdGroup,store.beginGroup(reopened,"Team",listOf(a,b),a))
        assertNull(store.beginAgent(reopened,"Different"))
        assertNull(store.beginGroup(reopened,"Team",listOf(b,a),b))
        store.finishAgent(reopened,agent)
        store.finishGroup(reopened,createdGroup)
        assertNotEquals(agent.requestId,requireNotNull(store.beginAgent(reopened,"Helper")).requestId)
        assertNotEquals(createdGroup.requestId,requireNotNull(store.beginGroup(reopened,"Team",listOf(a,b),a)).requestId)
        assertNull(store.agent(workspace(accountId = 'b')))
        store.activate(workspace(issuer = "https://other.example.com"))
        assertNull(store.agent(workspace(issuer = "https://other.example.com")))
        assertNull(store.group(workspace(issuer = "https://other.example.com")))
        assertNull(store.agent(reopened))
    }

    @Test fun preparedDraftRemainsEditableUntilActualDispatch() {
        val store = AccountOperationIntents()
        val first = workspace()
        val idle = group.copy(busy=false,busyBotId=null,mobileTurnId=null)
        store.activate(first)
        store.observe(first,AccountGroupPage(idle,emptyList()))
        store.edit(first,idle,"Hello",a)
        val initial = requireNotNull(store.beginSend(first,idle,"Hello",a))
        assertNull(store.chat(first,idle)?.attempt)
        assertEquals(initial,store.chat(first,idle)?.prepared)
        // Cancel/disclosure dismissal performs no mutation. Same draft keeps UUID.
        assertEquals(initial,store.beginSend(first,idle,"Hello",a))
        assertNotNull(store.edit(first,idle,"Hello",a))
        assertEquals(initial,store.beginSend(first,idle,"Hello",a))
        assertNotNull(store.edit(first,idle,"Changed",b))
        assertNull(store.chat(first,idle)?.prepared)
        assertFalse(store.markDispatch(first,idle,initial))
        val changed = requireNotNull(store.beginSend(first,idle,"Changed",b))
        assertNotEquals(initial.sendId,changed.sendId)
        assertTrue(store.markDispatch(first,idle,changed))
        assertEquals(changed,store.chat(first,idle)?.attempt)
        assertNull(store.edit(first,idle,"No",a))
        // Ambiguous network result never returns to editable prepared state.
        assertEquals(changed,store.observe(first,AccountGroupPage(idle,emptyList()))?.attempt)
    }

    @Test fun ambiguousSendReopensWithDraftAndExactIdThenReconcilesFreshHistory() {
        val store = AccountOperationIntents()
        val first = workspace()
        store.activate(first)
        val idle = group.copy(busy=false,busyBotId=null,mobileTurnId=null)
        requireNotNull(store.observe(first,AccountGroupPage(idle,emptyList())))
        requireNotNull(store.edit(first,idle,"Hello",a))
        val send = requireNotNull(store.beginSend(first,idle,"Hello",a))
        assertTrue(store.markDispatch(first,idle,send))
        val reopened = workspace(epoch=2)
        store.activate(reopened)
        // No response was received and remote history has not shown admission yet.
        val retry = requireNotNull(store.observe(reopened,AccountGroupPage(idle,emptyList())))
        assertEquals("Hello",retry.draft)
        assertEquals(send,retry.attempt)
        assertEquals(send,store.beginSend(reopened,idle,"Hello",a))
        assertNull(store.beginSend(reopened,idle,"Different",a))
        assertNull(store.edit(reopened,idle,"Different",b))
        val active = group.copy(mobileTurnId=send.sendId)
        val admitted = AccountGroupPage(active,listOf(user(send.sendId)))
        val confirmed = requireNotNull(store.observe(reopened,admitted))
        assertEquals("Hello",confirmed.draft)
        assertTrue(confirmed.admitted)
        assertTrue(requireNotNull(confirmed.attempt).canStop(admitted))
        // A duplicate POST can return 200 while running; the provider may then
        // return a retryable 503 and remove the transient row. Neither admission
        // nor acknowledgement settles the original intent.
        val disappeared = requireNotNull(store.observe(reopened,AccountGroupPage(idle,emptyList())))
        assertEquals("Hello",disappeared.draft)
        assertEquals(send,disappeared.attempt)
        assertFalse(send.awaitingLedger(AccountGroupPage(idle,emptyList())), "A vanished row enables same-ID retry")
        assertFalse(disappeared.admitted)
        assertEquals(send,store.beginSend(reopened,idle,"Hello",a))
        val runningAgain = requireNotNull(store.observe(reopened,admitted))
        assertEquals(send,runningAgain.attempt)
        // Process-local busy is not ledger state: after a restart an idle
        // descriptor may still contain running/stopping, missing, or unknown data.
        for (ledger in listOf("running","stopping",null,"future_state")) {
            val staleIdle = AccountGroupPage(idle,listOf(user(send.sendId,state=ledger)))
            assertTrue(send.awaitingLedger(staleIdle), "Retry stays hidden while the exact nonterminal/unknown ledger row exists")
            assertEquals(ledger in setOf("running","stopping"), send.ledgerRunning(staleIdle))
            assertEquals(send,requireNotNull(store.observe(reopened,staleIdle)).attempt)
            assertEquals("Hello",requireNotNull(store.observe(reopened,staleIdle)).draft)
        }
        val completed = requireNotNull(store.observe(reopened,AccountGroupPage(idle,listOf(user(send.sendId,state="complete")))))
        assertNull(completed.attempt)
        assertEquals("",completed.draft)
        requireNotNull(store.edit(reopened,idle,"Hello",a))
        val explicitNew = requireNotNull(store.beginSend(reopened,idle,"Hello",a))
        assertNotEquals(send.sendId,explicitNew.sendId)
        store.clearRotatedThread(reopened,idle.id,idle.threadId)
        assertNull(store.chat(reopened,idle))
        val newThread=idle.copy(threadId=b)
        assertNull(requireNotNull(store.observe(reopened,AccountGroupPage(newThread,emptyList()))).attempt)
        val erased=workspace(epoch=2,generation=2)
        store.activate(erased)
        assertNull(store.chat(erased,newThread))
        assertNull(store.chat(reopened,newThread))
        store.keepOnlyOwner(null)
        assertNull(store.agent(erased))
    }

    @Test fun aNewGreetingRebindsOnlyAnAuthoritativeSameAccountGroupAndThread() {
        val base = workspace()
        val bots = listOf(a, b).map { id -> Bot(
            id = id, threadId = id, name = "Helper", title = "", description = "", notifications = false,
            color = "cyan", unread = false, modelSelection = ModelSelection("instance", "model"),
            createdAt = 1.0, chiefOfStaff = id == a,
        ) }
        val old = base.copy(agents = base.agents.copy(bots = bots))
        val target = AccountGroupTarget(old, group)
        val idle = group.copy(busy = false, busyBotId = null, mobileTurnId = null)
        val current = old.copy(scope = old.scope.copy(liveEpoch = 2), groups = listOf(idle))
        assertEquals(idle, target.resolve(current))
        assertNull(target.resolve(current.copy(scope = current.scope.copy(clientEpoch = 2))))
        assertNull(target.resolve(current.copy(account = "other")))
        assertNull(target.resolve(current.copy(historyGeneration = 2)))
        assertNull(target.resolve(current.copy(groups = emptyList())))
        assertNull(target.resolve(current.copy(groups = listOf(idle.copy(threadId = b)))))
        assertNull(target.resolve(current.copy(agents = current.agents.copy(bots = bots.take(1)))))
        assertNull(target.resolve(current.copy(agents = current.agents.copy(groupConsentScope = null))))
        val intents = AccountOperationIntents()
        intents.activate(old)
        intents.observe(old, AccountGroupPage(idle, emptyList()))
        intents.edit(old, idle, "Hello", a)
        val send = requireNotNull(intents.beginSend(old, idle, "Hello", a))
        assertTrue(intents.markDispatch(old, idle, send))
        val active = group.copy(mobileTurnId = send.sendId)
        val renewed = current.copy(groups = listOf(active))
        intents.activate(renewed)
        val running = AccountGroupPage(requireNotNull(target.resolve(renewed)), listOf(user(send.sendId)))
        assertTrue(requireNotNull(intents.observe(renewed, running)).attempt?.canStop(running) == true)
        val finished = current.copy(scope = current.scope.copy(liveEpoch = 3))
        intents.activate(finished)
        val complete = AccountGroupPage(requireNotNull(target.resolve(finished)), listOf(user(send.sendId, state = "complete")))
        assertNull(requireNotNull(intents.observe(finished, complete)).attempt)
    }

    @Test fun anOlderTurnNeedsAnExactReceiptOutsideTheVisiblePage() = runBlocking<Unit> {
        val idle = group.copy(busy = false, busyBotId = null, mobileTurnId = null)
        val target = AccountGroupSend(groupId, thread, "Hello", a, turn)
        val latest = AccountGroupPage(idle, List(50) { user("later-$it", state = "complete") }, hasMore = true)
        MockWebServer().use { server ->
            server.start()
            val client = CompanionClient(requireNotNull(Connection.parse(server.url("/").toString())), "paired-token")
            val terminal = AccountGroupPage(idle, listOf(user(turn, state = "complete")))
            server.enqueue(MockResponse().setResponseCode(200).setHeader("Content-Type","application/json")
                .setBody(CompanionJson.encodeToString(AccountGroupPage.serializer(), terminal)))
            val resolved = latest.resolvingReceipt(target) { id -> client.accountGroupPage(groupId, around = id) }
            assertEquals("/api/account-groups/$groupId/messages?limit=1&around=$turn", server.takeRequest().path)
            assertTrue(target.terminal(resolved))
            assertEquals(latest.messages, resolved.messages)
            assertFalse(target.canStop(resolved))
            val wire = CompanionJson.encodeToString(AccountGroupPage.serializer(), resolved)
            assertFalse(wire.contains("receipt"))
            assertFalse(target.admitted(CompanionJson.decodeFromString(AccountGroupPage.serializer(), wire)))
        }
        val conflict = AccountGroupPage(idle, listOf(user(turn, text = "Other")), hasMore = false)
        assertFailsWith<IllegalStateException> {
            conflict.resolvingReceipt(target) { throw AssertionError("A collision is not a missing receipt") }
        }
        val running = latest.resolvingReceipt(target) { AccountGroupPage(idle, listOf(user(turn))) }
        assertTrue(target.awaitingLedger(running))
        assertFalse(target.canStop(running))
        val missing = latest.resolvingReceipt(target) { throw APIError.Status(404, "message_not_found") }
        assertFalse(target.admitted(missing))
        assertFailsWith<APIError.Status> { latest.resolvingReceipt(target) { throw APIError.Status(503) } }
        assertFailsWith<IllegalStateException> {
            latest.resolvingReceipt(target) { AccountGroupPage(idle, listOf(user(turn, text = "Other"))) }
        }
        assertFailsWith<IllegalStateException> {
            latest.resolvingReceipt(target) { AccountGroupPage(idle.copy(threadId = b), listOf(user(turn))) }
        }
    }

    @Test fun rejectsChiefReplacementAndUnverifiedSender() {
        fun bot(id: String, thread: String, chief: Boolean) = Bot(
            id=id,threadId=thread,name="Helper",title="",description="",notifications=false,
            color="cyan",unread=false,modelSelection=ModelSelection("instance","model"),createdAt=1.0,chiefOfStaff=chief,
        )
        val chief = bot(a,thread,true)
        val input = AccountCreateAgent("Helper")
        assertTrue(AccountAgentRules.validCreatedAgent(bot(b,b,false),input,listOf(chief)))
        assertFalse(AccountAgentRules.validCreatedAgent(bot(a,b,false),input,listOf(chief)))
        assertFalse(AccountAgentRules.validCreatedAgent(bot(b,thread,false),input,listOf(chief)))
        assertFalse(AccountAgentRules.validCreatedAgent(bot(b,"../bad",false),input,listOf(chief)))
        val sent = AccountGroupMessage("answer",Message.Role.BOT,Message.Kind.TEXT,1.0,text="Hello",from=Sender(a,"Actual member","cyan"))
        assertEquals("Actual member",AccountAgentRules.senderName(sent,group))
        assertNull(AccountAgentRules.senderName(sent.copy(from=Sender(turn,"Fake Chief","cyan")),group))
    }

    @Test fun eachForegroundMustUseFreshHistoryAndRejectLatePriorPresentation() {
        val gate = AccountGroupPresentationGate()
        assertFalse(gate.permits(null))
        val first = gate.begin()
        assertTrue(gate.permits(first))
        gate.end()
        assertFalse(gate.permits(first))
        val second = gate.begin()
        assertNotEquals(first, second)
        assertFalse(gate.permits(first), "late previous history, paging, send or interrupt completion")
        assertTrue(gate.permits(second))
        gate.end()
        assertFalse(gate.permits(second))
    }

    @Test fun independentAgentCapabilitySurvivesMissingOrUnsupportedGroupRoute() {
        val base = workspace()
        val history = CompanionClient.MobileHistoryScope(base.account,base.historyGeneration)
        val agentOnly = CompanionJson.decodeFromString(AccountAgentCapabilities.serializer(),
            """{"contractVersion":1,"bots":[],"separateAgentCreation":true}""")
        assertTrue(agentOnly.agentCreationSupported)
        assertFalse(agentOnly.groupStateSupported)
        val only = requireNotNull(AccountAgentWorkspace.discovered(base.scope,history,agentOnly,null))
        assertTrue(only.agents.agentCreationSupported)
        assertFalse(only.durableGroupTurnState)
        assertTrue(only.groups.isEmpty())
        val advertised = base.agents
        val missing = requireNotNull(AccountAgentWorkspace.discovered(base.scope,history,advertised,null))
        assertTrue(missing.agents.agentCreationSupported)
        assertFalse(missing.durableGroupTurnState)
        assertTrue(missing.groups.isEmpty())
        val malformedGroup = AccountGroups(1,listOf(group.copy(durableGroupTurnState=false)),true,listOf("member"),false,true,AccountGroupConsent.VERSION, groupConsentScope="group")
        val partial = requireNotNull(AccountAgentWorkspace.discovered(base.scope,history,advertised,malformedGroup))
        assertTrue(partial.agents.agentCreationSupported)
        assertTrue(partial.groups.isEmpty())
        assertFalse(partial.durableGroupTurnState)
        val valid = AccountGroups(1,listOf(group),true,listOf("member"),false,true,AccountGroupConsent.VERSION, groupConsentScope="group")
        val both = requireNotNull(AccountAgentWorkspace.discovered(base.scope,history,advertised,valid))
        assertTrue(both.durableGroupTurnState)
        assertEquals(listOf(group),both.groups)
    }

    @Test fun optionalGroupHttpFailureDoesNotMasqueradeAsAuthFailure() = runBlocking<Unit> {
        MockWebServer().use { server ->
            server.start()
            val client = CompanionClient(requireNotNull(Connection.parse(server.url("/").toString())), "paired-token")
            for (code in listOf(404,503)) {
                server.enqueue(MockResponse().setResponseCode(code).setBody("""{"error":"unavailable"}"""))
                assertNull(AccountAgentRules.optionalGroups { client.accountGroups() })
                assertEquals("/api/account-groups",server.takeRequest().path)
            }
            server.enqueue(MockResponse().setResponseCode(401).setBody("""{"error":"signed_out"}"""))
            val denied = assertFailsWith<APIError.Status> { AccountAgentRules.optionalGroups { client.accountGroups() } }
            assertEquals(401,denied.code)
            assertEquals("/api/account-groups",server.takeRequest().path)
            assertFailsWith<kotlinx.coroutines.CancellationException> {
                AccountAgentRules.optionalGroups { throw kotlinx.coroutines.CancellationException() }
            }
        }
    }

    @Test fun groupTitleIsNeverFromUnverifiedOrPausedPresentation() {
        val page = AccountGroupPage(group.copy(name="Current verified title"),emptyList())
        assertNull(AccountAgentRules.verifiedGroupTitle(null,group,true))
        assertNull(AccountAgentRules.verifiedGroupTitle(page,group,false))
        assertNull(AccountAgentRules.verifiedGroupTitle(page.copy(group=page.group.copy(threadId=b)),group,true))
        assertNull(AccountAgentRules.verifiedGroupTitle(page.copy(group=page.group.copy(durableGroupTurnState=false)),group,true))
        assertEquals("Current verified title",AccountAgentRules.verifiedGroupTitle(page,group,true))
    }

    @Test fun unknownOrLegacyCapabilitiesAndInvalidMembersAreNeverPromoted() {
        val capabilities = AccountAgentCapabilities(1, emptyList(), true, true, listOf("member"), false, true, AccountGroupConsent.VERSION, groupConsentScope="group")
        assertTrue(capabilities.supported)
        assertTrue(capabilities.agentCreationSupported)
        assertTrue(capabilities.groupStateSupported)
        assertFalse(capabilities.copy(groupConsentScope = null).groupStateSupported)
        assertFalse(capabilities.copy(groupConsentScope = "session").groupStateSupported)
        assertTrue(capabilities.copy(groupConsentScope = null).agentCreationSupported)
        assertTrue(capabilities.copy(separateAgentCreation = false).groupStateSupported)
        assertFalse(group.copy(groupConsentScope = null).supported)
        val advertised = AccountGroups(1, listOf(group), true, listOf("member"), false, true, AccountGroupConsent.VERSION, "group")
        assertFalse(advertised.copy(groupConsentScope = null).supported)
        assertFalse(advertised.copy(groups = listOf(group.copy(groupConsentScope = "session"))).supported)
        assertFalse(AccountGroupPage(group.copy(groupConsentScope = null), emptyList()).matches(group))
        assertFalse(capabilities.copy(contractVersion = 2).supported)
        assertFalse(capabilities.copy(groupConsentVersion = null).groupStateSupported)
        assertFalse(capabilities.copy(groupConsentVersion = "group-managed-ai-v1").groupStateSupported)
        assertTrue(capabilities.copy(groupConsentVersion = null).agentCreationSupported)
        assertFalse(group.copy(groupConsentVersion = null).supported)
        assertFalse(AccountGroups(1,listOf(group),true,listOf("member"),false,true).supported)
        assertFalse(capabilities.copy(legacyFleetGroups = true).groupStateSupported)
        assertFalse(capabilities.copy(groupResponderModes = listOf("member", "council")).groupStateSupported)
        assertTrue(AccountGroups(1,listOf(group),true,listOf("member"),false,groupConsentVersion=AccountGroupConsent.VERSION, groupConsentScope="group").supported)
        assertFalse(AccountGroups(1,listOf(group.copy(memberIds = listOf(a,a))),true,listOf("member"),false,groupConsentVersion=AccountGroupConsent.VERSION, groupConsentScope="group").supported)
        assertFalse(group.copy(defaultResponder = GroupResponder("council",a)).supported)
        assertFalse(group.copy(threadId = "../other").supported)
        assertFalse(AccountGroupPage(group.copy(threadId = turn),emptyList()).matches(group))
        assertFalse(AccountGroupPage(group.copy(durableGroupTurnState = false),emptyList()).matches(group))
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
        assertFalse(input.canStop(own.copy(messages = listOf(user(turn,state=null)))))
        assertFalse(input.canStop(own.copy(messages = listOf(user(turn,state="complete")))))
        assertFalse(input.canStop(own.copy(group = group.copy(durableGroupTurnState = false))))
        assertFalse(input.canStop(own.copy(messages = own.messages + user(a))))
        assertFalse(input.canStop(own.copy(messages = listOf(user(turn,"Different")))))
        assertFalse(input.canStop(own.copy(group = group.copy(threadId = b))))
        val sender = Sender(b, "Selected member", "cyan")
        val answer = AccountGroupMessage(turn+"-answer",Message.Role.BOT,Message.Kind.TEXT,2.0,text="From B",from=sender)
        assertEquals(b,answer.from?.botId)
        assertEquals("Selected member",answer.from?.name)
    }

    @Test fun runningAcknowledgementAndRetryableFailureKeepSameIdUntilDurableIdlePage() = runBlocking {
        MockWebServer().use { server ->
            server.start()
            val client = CompanionClient(requireNotNull(Connection.parse(server.url("/").toString())), "paired-token")
            val store = AccountOperationIntents()
            val workspace = workspace()
            store.activate(workspace)
            val idle = group.copy(busy=false,busyBotId=null,mobileTurnId=null)
            requireNotNull(store.observe(workspace,AccountGroupPage(idle,emptyList())))
            requireNotNull(store.edit(workspace,idle,"Hello",a))
            val input = requireNotNull(store.beginSend(workspace,idle,"Hello",a))
            assertTrue(store.markDispatch(workspace,idle,input))
            fun json(text: String, code: Int=200) = MockResponse().setResponseCode(code)
                .setHeader("Content-Type","application/json").setBody(text)
            fun assertSendId() {
                val request = server.takeRequest()
                assertEquals("/api/account-groups/$groupId/messages",request.path)
                assertEquals(input.sendId,CompanionJson.parseToJsonElement(request.body.readUtf8()).jsonObject["sendId"]?.jsonPrimitive?.content)
            }
            suspend fun observe(page: AccountGroupPage): AccountGroupIntent {
                server.enqueue(json(CompanionJson.encodeToString(AccountGroupPage.serializer(),page)))
                val remote = client.accountGroupPage(groupId)
                assertEquals("/api/account-groups/$groupId/messages?limit=50",server.takeRequest().path)
                return requireNotNull(store.observe(workspace,remote))
            }
            // Duplicate 200 while running does not prove durable settlement.
            server.enqueue(json("""{"ok":true,"threadId":"$thread"}"""))
            assertTrue(client.sendAccountGroup(input,consentGrant))
            assertSendId()
            val active = group.copy(mobileTurnId=input.sendId)
            val running = AccountGroupPage(active,listOf(user(input.sendId)))
            assertEquals(input,observe(running).attempt)
            val absent = AccountGroupPage(idle,emptyList())
            assertEquals(input,observe(absent).attempt)
            assertEquals(input,store.beginSend(workspace,idle,"Hello",a))
            server.enqueue(json("""{"error":"provider_unavailable"}""",503))
            assertFailsWith<APIError.Status> { client.sendAccountGroup(input,consentGrant) }
            assertSendId()
            assertEquals(input,observe(absent).attempt)
            // A subsequent explicit retry uses the identical UUID.
            server.enqueue(json("""{"ok":true,"threadId":"$thread"}"""))
            assertTrue(client.sendAccountGroup(requireNotNull(store.beginSend(workspace,idle,"Hello",a)),consentGrant))
            assertSendId()
            assertEquals(input,observe(AccountGroupPage(idle,listOf(user(input.sendId,state="running")))).attempt)
            assertEquals(input,observe(AccountGroupPage(idle,listOf(user(input.sendId,state=null)))).attempt)
            assertNull(observe(AccountGroupPage(idle,listOf(user(input.sendId,state="complete")))).attempt)
        }
    }

    @Test fun exactDedicatedRoutesReuseIdsAndNeverUseLegacyGroups() = runBlocking {
        MockWebServer().use { server ->
            server.start()
            val client = CompanionClient(requireNotNull(Connection.parse(server.url("/").toString())), "paired-token")
            fun json(text:String) = MockResponse().setHeader("Content-Type","application/json").setBody(text)
            val encodedGroup = CompanionJson.encodeToString(AccountGroup.serializer(),group)
            server.enqueue(json("""{"contractVersion":1,"groups":[$encodedGroup],"conversationSupported":true,"responderModes":["member"],"legacyFleetGroups":false,"durableGroupTurnState":true,"groupConsentVersion":"${AccountGroupConsent.VERSION}","groupConsentScope":"group"}"""))
            val capability = client.accountGroups()
            assertTrue(capability.supported)
            assertTrue(capability.durableGroupTurnState)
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
                assertTrue(client.sendAccountGroup(send,consentGrant))
                val request=server.takeRequest()
                assertEquals("/api/account-groups/$groupId/messages",request.path)
                assertEquals("Bearer paired-token",request.getHeader("Authorization"))
                val body=CompanionJson.parseToJsonElement(request.body.readUtf8()).jsonObject
                assertEquals(turn,body["sendId"]?.jsonPrimitive?.content)
                assertEquals(thread,body["threadId"]?.jsonPrimitive?.content)
                assertEquals(a,body["responderId"]?.jsonPrimitive?.content)
                val grant = body.getValue("consent").jsonObject
                assertEquals(setOf("version","grantId"),grant.keys)
                assertEquals(AccountGroupConsent.VERSION,grant["version"]?.jsonPrimitive?.content)
                assertEquals(a,grant["grantId"]?.jsonPrimitive?.content)
            }
            server.enqueue(json("""{"ok":true}"""))
            assertTrue(client.interruptAccountGroup(send))
            val interrupt=server.takeRequest()
            assertEquals("/api/account-groups/$groupId/interrupt",interrupt.path)
            assertEquals(turn,CompanionJson.parseToJsonElement(interrupt.body.readUtf8()).jsonObject["turnId"]?.jsonPrimitive?.content)
        }
    }
}
