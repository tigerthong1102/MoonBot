package com.openmausbot.companion.core

import java.util.UUID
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
import okio.Buffer
import kotlin.test.*

class AccountGroupConsentTest {
    private val a = "00000000-0000-4000-8000-000000000011"
    private val b = "00000000-0000-4000-8000-000000000012"
    private val room = "00000000-0000-4000-8000-000000000013"
    private val thread = "00000000-0000-4000-8000-000000000014"
    private val v = AccountGroupConsent.VERSION
    private val owner = "fixture-owner"
    private val url = "https://workspace.example.invalid"
    private val connection = requireNotNull(Connection.parse(url)).copy(
        id = "mobile-" + "a".repeat(64), serverEnvironmentId = "startupbot-mobile:$url",
    )
    private val group = AccountGroup(room,"Team",1.0,listOf(a,b),thread,GroupResponder("member",a),
        true,listOf("member"),false,durableGroupTurnState=true,groupConsentVersion=v,groupConsentScope="group")
    private val capability = AccountAgentCapabilities(1,emptyList(),true,true,listOf("member"),false,true,v,"group")
    private val groups = AccountGroups(1,listOf(group),true,listOf("member"),false,true,v,"group")

    @Test fun malformedGrantAndUnsupportedVersionFailClosed() {
        val valid = AccountGroupConsent(owner,v,a,true,room,b)
        assertTrue(valid.matches(owner,room))
        assertEquals(b,valid.grant(owner,room)?.grantId)
        assertNull(valid.grant(owner,b))
        assertFalse(valid.copy(groupId="../bad").matches(owner,"../bad"))
        assertFails {
            CompanionJson.decodeFromString(AccountGroupConsent.serializer(),
                """{"account":"$owner","version":"$v","revision":"$a","accepted":true,"grantId":"$b"}""")
        }
        for (bad in listOf(valid.copy(account="other"),valid.copy(version="group-managed-ai-v1"),
            valid.copy(revision="../r"),valid.copy(grantId=null),valid.copy(grantId="bad"),
            valid.copy(accepted=false))) {
            assertFalse(bad.matches(owner,room))
            assertNull(bad.grant(owner,room))
        }
        val denied = valid.copy(accepted=false,grantId=null)
        assertTrue(denied.matches(owner,room))
        assertNull(denied.grant(owner,room))
        assertFalse(AccountGroupConsentGrant("group-managed-ai-v1",b).valid())
        assertFalse(AccountGroupConsentGrant(v,"bad").valid())
    }

    @Test fun captureCannotCrossLiveScopeLocalChoiceOrBeConsumedTwice() {
        val scope = AccountWorkspaceScope(connection.id,requireNotNull(PhoneTwinOwner.from(connection)),1,1)
        val workspace = AccountAgentWorkspace(scope,owner,1,capability,listOf(group),true)
        val choice = MobileChatSharing.Choice(connection.id,true)
        val capture = AccountGroupConsentCapture(workspace,group,AccountGroupConsent(owner,v,a,true,room,b),choice)
        assertTrue(capture.matches(workspace,group,choice))
        assertFalse(capture.matches(workspace,group.copy(id=b),choice))
        assertFalse(capture.matches(workspace,group.copy(threadId=b),choice))
        assertFalse(capture.matches(workspace,group.copy(groupConsentScope=null),choice))
        assertFalse(capture.matches(workspace.copy(account="other"),group,choice))
        assertFalse(capture.matches(workspace.copy(scope=scope.copy(clientEpoch=2)),group,choice))
        assertFalse(capture.matches(workspace.copy(scope=scope.copy(liveEpoch=2)),group,choice))
        assertFalse(capture.matches(workspace.copy(historyGeneration=2),group,choice))
        assertFalse(capture.matches(workspace,group,MobileChatSharing.Choice(connection.id,true)))
        assertFalse(capture.matches(workspace,group,MobileChatSharing.Choice(connection.id,false)))
        assertFalse(capture.matches(workspace,group,null))
        assertTrue(capture.readyToSend)
        assertTrue(capture.claimDecision())
        assertFalse(capture.claimDecision())
        assertFalse(capture.readyToSend)
    }

    @Test fun sessionConflictRefreshesOnlyThenExplicitAcceptSendsSameImmutableDraft() = runTest {
        val fixture = Fixture()
        val session = fixture.session(backgroundScope)
        session.awaitRestored()
        session.connect()
        session.status.first { it == Session.Status.Live }
        val scope = requireNotNull(session.accountWorkspaceScope)
        val workspace = requireNotNull(session.discoverAccountWorkspace(scope))
        val newest = requireNotNull(session.loadAccountGroup(workspace,group))
        requireNotNull(session.observeAccountGroup(workspace,newest))
        requireNotNull(session.editAccountGroupDraft(workspace,group,"Hello",a))
        val input = requireNotNull(session.beginAccountGroupSend(workspace,group,"Hello",a))
        val untouched = requireNotNull(session.captureAccountGroupConsent(workspace,group))
        assertFalse(untouched.readyToSend)
        assertFalse(session.sendAccountGroup(workspace,group,input,untouched))
        assertEquals(AccountGroupConsentDecision.Unavailable,session.decideAccountGroupConsent(workspace,group,untouched,true))
        assertEquals(0,fixture.decisions.size, "Group permission cannot silently enable ordinary AI sharing")
        assertFalse(session.mobileSharing.choice.value?.allowed == true)
        val beforeLocalToggle = fixture.consentGets
        val declined = requireNotNull(session.changeGeneralSharingForGroup(workspace,group,untouched,true))
        assertEquals(untouched.state.revision,declined.state.revision)
        assertEquals(beforeLocalToggle,fixture.consentGets, "No revision refresh when changing the explicit local switch")
        assertFalse(declined.readyToSend)
        assertEquals(0,fixture.sends.size)

        fixture.state = AccountGroupConsent(owner,v,UUID.randomUUID().toString(),false,room)
        val oldRevision = declined.state.revision
        val previousGets = fixture.consentGets
        val conflict = assertIs<AccountGroupConsentDecision.Changed>(
            session.decideAccountGroupConsent(workspace,group,declined,true))
        assertEquals(fixture.state.revision,conflict.current?.revision)
        assertEquals(previousGets + 1,fixture.consentGets)
        assertEquals(listOf(oldRevision),fixture.decisions.map { it.first })
        assertTrue(session.mobileSharing.choice.value?.allowed == true, "Only the explicit local switch changed this gate")
        assertEquals(0,fixture.sends.size)
        assertEquals(input,session.retainedAccountGroupChat(workspace,group)?.prepared)
        assertNull(session.retainedAccountGroupChat(workspace,group)?.attempt)
        assertEquals(AccountGroupConsentDecision.Unavailable,session.decideAccountGroupConsent(workspace,group,declined,true))
        assertEquals(1,fixture.decisions.size)

        val fresh = requireNotNull(session.captureAccountGroupConsent(workspace,group))
        val accepted = assertIs<AccountGroupConsentDecision.Applied>(
            session.decideAccountGroupConsent(workspace,group,fresh,true)).capture
        assertTrue(accepted.readyToSend)
        assertTrue(session.mobileSharing.choice.value?.allowed == true)
        assertEquals(2,fixture.decisions.size)
        assertTrue(session.sendAccountGroup(workspace,group,input,accepted))
        val payload = fixture.sends.single()
        assertEquals(input.sendId,payload.getValue("sendId").jsonPrimitive.content)
        assertEquals("Hello",payload.getValue("text").jsonPrimitive.content)
        assertEquals(a,payload.getValue("responderId").jsonPrimitive.content)
        assertEquals(fixture.state.grantId,payload.getValue("consent").jsonObject.getValue("grantId").jsonPrimitive.content)
        assertFalse(session.sendAccountGroup(workspace,group,input,accepted))
        assertEquals(1,fixture.sends.size)
        // The provider receipt cannot turn a revoke into a new send.
        val toRevoke = requireNotNull(session.captureAccountGroupConsent(workspace,group))
        val concurrent = requireNotNull(session.captureAccountGroupConsent(workspace,group))
        val revoked = assertIs<AccountGroupConsentDecision.Applied>(
            session.decideAccountGroupConsent(workspace,group,toRevoke,false)).capture
        assertFalse(revoked.readyToSend)
        assertFalse(fixture.state.accepted)
        assertTrue(session.mobileSharing.choice.value?.allowed == true, "Group-only revoke does not change normal chat privacy")
        assertIs<AccountGroupConsentDecision.Changed>(session.decideAccountGroupConsent(workspace,group,concurrent,true))
        assertFalse(fixture.state.accepted)
        assertEquals(1,fixture.sends.size)
        assertEquals(input,session.retainedAccountGroupChat(workspace,group)?.attempt)
        session.disconnect()
        assertFalse(session.sendAccountGroup(workspace,group,input,revoked))
        assertEquals(AccountGroupConsentDecision.Unavailable,session.decideAccountGroupConsent(workspace,group,revoked,true))
    }

    @Test fun dismissedOrRevokedBeforeDispatchPreservesEditableDraft() = runTest {
        val fixture = Fixture()
        val session = fixture.session(backgroundScope)
        session.awaitRestored(); session.connect()
        session.status.first { it == Session.Status.Live }
        val workspace = requireNotNull(session.discoverAccountWorkspace(requireNotNull(session.accountWorkspaceScope)))
        requireNotNull(session.observeAccountGroup(workspace,requireNotNull(session.loadAccountGroup(workspace,group))))
        requireNotNull(session.editAccountGroupDraft(workspace,group,"Hello",a))
        val initial = requireNotNull(session.beginAccountGroupSend(workspace,group,"Hello",a))
        val displayed = requireNotNull(session.captureAccountGroupConsent(workspace,group))
        assertFalse(displayed.readyToSend)
        assertEquals(0,fixture.decisions.size)
        assertEquals(initial,session.beginAccountGroupSend(workspace,group,"Hello",a))
        assertNotNull(session.editAccountGroupDraft(workspace,group,"Hello",a))
        val revoke = assertIs<AccountGroupConsentDecision.Applied>(session.decideAccountGroupConsent(workspace,group,displayed,false))
        assertFalse(revoke.capture.readyToSend)
        assertEquals(0,fixture.sends.size)
        assertNull(session.retainedAccountGroupChat(workspace,group)?.attempt)
        assertNotNull(session.editAccountGroupDraft(workspace,group,"Changed",a))
        val changed = requireNotNull(session.beginAccountGroupSend(workspace,group,"Changed",a))
        assertNotEquals(initial.sendId,changed.sendId)
        assertNull(session.retainedAccountGroupChat(workspace,group)?.attempt)
        assertEquals("Changed",session.retainedAccountGroupChat(workspace,group)?.draft)
        session.disconnect()
    }

    @Test fun localPrivacyChangeAndOldBackendCannotAuthorizeGroup() = runTest {
        val fixture = Fixture()
        val session = fixture.session(backgroundScope)
        session.awaitRestored(); session.connect()
        session.status.first { it == Session.Status.Live }
        val scope = requireNotNull(session.accountWorkspaceScope)
        fixture.advertised = capability.copy(groupConsentScope = null)
        val unbound = requireNotNull(session.discoverAccountWorkspace(scope))
        assertFalse(unbound.durableGroupTurnState)
        assertTrue(unbound.agents.agentCreationSupported)
        assertNull(session.captureAccountGroupConsent(unbound,group))
        fixture.advertised = capability.copy(groupConsentVersion=null)
        val old = requireNotNull(session.discoverAccountWorkspace(scope))
        assertFalse(old.durableGroupTurnState)
        assertTrue(old.agents.agentCreationSupported)
        assertNull(session.captureAccountGroupConsent(old,group))
        assertEquals(0,fixture.consentGets)
        fixture.advertised = capability
        val workspace = requireNotNull(session.discoverAccountWorkspace(scope))
        val captured = requireNotNull(session.captureAccountGroupConsent(workspace,group))
        val choice = requireNotNull(session.mobileSharing.choice.value)
        assertTrue(session.mobileSharing.set(choice,false))
        assertEquals(AccountGroupConsentDecision.Unavailable,session.decideAccountGroupConsent(workspace,group,captured,true))
        assertEquals(0,fixture.decisions.size)
        val wrongAccount = AccountGroupConsent("wrong",v,a,true,room,b)
        fixture.state = wrongAccount
        assertNull(session.captureAccountGroupConsent(workspace,group))
        assertEquals(0,fixture.sends.size)
        session.disconnect()
    }

    @Test fun groupConsentCannotBeUsedToSendOrRevokeInAnotherRoom() = runTest {
        val fixture = Fixture()
        val session = fixture.session(backgroundScope)
        session.awaitRestored()
        session.connect()
        session.status.first { it == Session.Status.Live }
        val workspace = requireNotNull(session.discoverAccountWorkspace(requireNotNull(session.accountWorkspaceScope)))
        fixture.state = AccountGroupConsent(owner,v,a,true,b,a)
        assertNull(session.captureAccountGroupConsent(workspace,group))
        fixture.state = fixture.state.copy(groupId = room)
        val choice = requireNotNull(session.mobileSharing.choice.value)
        assertTrue(session.mobileSharing.set(choice,true))
        val captured = requireNotNull(session.captureAccountGroupConsent(workspace,group))
        assertTrue(captured.readyToSend)
        val other = group.copy(id = b, threadId = a)
        val page = AccountGroupPage(other,emptyList())
        requireNotNull(session.observeAccountGroup(workspace,page))
        requireNotNull(session.editAccountGroupDraft(workspace,other,"Other",a))
        val input = requireNotNull(session.beginAccountGroupSend(workspace,other,"Other",a))
        assertFalse(session.sendAccountGroup(workspace,other,input,captured))
        assertEquals(AccountGroupConsentDecision.Unavailable,
            session.decideAccountGroupConsent(workspace,other,captured,false))
        assertNull(session.changeGeneralSharingForGroup(workspace,other,captured,false))
        assertTrue(captured.readyToSend)
        assertTrue(fixture.decisions.isEmpty())
        assertTrue(fixture.sends.isEmpty())
        assertIs<AccountGroupConsentDecision.Applied>(
            session.decideAccountGroupConsent(workspace,group,captured,false))
        assertEquals(1,fixture.decisions.size)
        session.disconnect()
    }

    @Test fun accountReconnectGraceImmediatelyInvalidatesConsentAndPreservesDraft() = runTest {
        val fixture = Fixture()
        val drop = kotlinx.coroutines.CompletableDeferred<Unit>()
        val session = fixture.session(backgroundScope, drop)
        session.awaitRestored()
        session.connect()
        session.status.first { it == Session.Status.Live }
        val first = requireNotNull(session.accountWorkspaceScope)
        val workspace = requireNotNull(session.discoverAccountWorkspace(first))
        val captured = requireNotNull(session.captureAccountGroupConsent(workspace,group))
        requireNotNull(session.observeAccountGroup(workspace,requireNotNull(session.loadAccountGroup(workspace,group))))
        requireNotNull(session.editAccountGroupDraft(workspace,group,"Keep draft",a))
        val input = requireNotNull(session.beginAccountGroupSend(workspace,group,"Keep draft",a))
        drop.complete(Unit)
        val ended = session.workspaceLiveEpoch.first { it > first.liveEpoch }
        assertEquals(Session.Status.Live, session.status.value)
        assertNull(session.accountWorkspaceScope)
        assertFalse(session.permitsAccountWorkspace(workspace))
        session.workspaceLiveEpoch.first { it > ended }
        val next = requireNotNull(session.accountWorkspaceScope)
        assertEquals(first.clientEpoch, next.clientEpoch)
        assertNotEquals(first.liveEpoch, next.liveEpoch)
        val reopened = requireNotNull(session.discoverAccountWorkspace(next))
        assertEquals(input,session.retainedAccountGroupChat(reopened,group)?.prepared)
        assertEquals(AccountGroupConsentDecision.Unavailable,
            session.decideAccountGroupConsent(reopened,group,captured,false))
        assertTrue(fixture.decisions.isEmpty())
        session.disconnect()
    }

    @Test fun mobileAccountNegotiatesEachRosterSnapshot() = runTest {
        val fixture = Fixture()
        val mobile = CompanionClient(connection, "sb_mobile_fixture", fixture.http)
        mobile.fleet()
        mobile.accountAgentCapabilities()
        mobile.accountGroups()
        assertEquals(mapOf("/api/bots" to "2", "/api/account-agents" to "2", "/api/account-groups" to "2"),
            fixture.rosterHeaders)
    }

    private inner class Fixture {
        var advertised = capability
        var state = AccountGroupConsent(owner,v,a,false,room)
        var consentGets = 0
        val decisions = mutableListOf<Pair<String,Boolean>>()
        val sends = mutableListOf<kotlinx.serialization.json.JsonObject>()
        val rosterHeaders = java.util.concurrent.ConcurrentHashMap<String, String>()
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            val method = request.method
            if (path == "/api/bots" || path == "/api/account-agents" || path == "/api/account-groups") {
                rosterHeaders[path] = request.header("X-StartupBot-Account-Roster").orEmpty()
            }
            var status = 200
            val body = when (path) {
                "/.well-known/openmausbot/environment" -> """{"environmentId":"startupbot-mobile:$url","label":"Fixture"}"""
                "/api/bots" -> """{"bots":[],"groups":[]}"""
                "/api/mobile-history" -> """{"account":"$owner","historyGeneration":1,"draftPrompts":false}"""
                "/api/account-agents" -> CompanionJson.encodeToString(AccountAgentCapabilities.serializer(),advertised)
                "/api/account-groups" -> CompanionJson.encodeToString(AccountGroups.serializer(),groups)
                "/api/account-groups/$room/consent" -> {
                    if (method == "GET") {
                        consentGets++
                        CompanionJson.encodeToString(AccountGroupConsent.serializer(),state)
                    } else {
                        val json = CompanionJson.parseToJsonElement(Buffer().also { request.body!!.writeTo(it) }.readUtf8()).jsonObject
                        assertEquals(setOf("account","version","revision","accepted"),json.keys)
                        assertEquals(owner,json.getValue("account").jsonPrimitive.content)
                        assertEquals(v,json.getValue("version").jsonPrimitive.content)
                        val revision = json.getValue("revision").jsonPrimitive.content
                        val accepted = json.getValue("accepted").jsonPrimitive.content.toBooleanStrict()
                        decisions.add(revision to accepted)
                        if (revision != state.revision) {
                            status=409; """{"error":"group_consent_changed"}"""
                        } else {
                            state=AccountGroupConsent(owner,v,UUID.randomUUID().toString(),accepted,room,
                                if (accepted) UUID.randomUUID().toString() else null)
                            CompanionJson.encodeToString(AccountGroupConsent.serializer(),state)
                        }
                    }
                }
                "/api/account-groups/$room/messages" -> if (method == "GET") {
                    CompanionJson.encodeToString(AccountGroupPage.serializer(),AccountGroupPage(group,emptyList()))
                } else {
                    val json = CompanionJson.parseToJsonElement(Buffer().also { request.body!!.writeTo(it) }.readUtf8()).jsonObject
                    assertTrue(state.accepted)
                    assertEquals(state.grantId,json.getValue("consent").jsonObject.getValue("grantId").jsonPrimitive.content)
                    sends.add(json)
                    """{"ok":true,"threadId":"$thread"}"""
                }
                else -> error("Unexpected synthetic request: $method $path")
            }
            if (path.startsWith("/api/")) assertEquals("Bearer sb_mobile_fixture",request.header("Authorization"))
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(status).message("Fixture")
                .body(body.toResponseBody("application/json".toMediaType())).build()
        }.build()

        fun session(scope: kotlinx.coroutines.CoroutineScope, drop: kotlinx.coroutines.CompletableDeferred<Unit>? = null): Session {
            var first = true
            val store = object : ConnectionStore {
                private var registry = ConnectionRegistry(listOf(connection),connection.id)
                override suspend fun load(): Connection? = registry.activeConnection
                override suspend fun save(connection: Connection) { registry=registry.upsert(connection) }
                override suspend fun clear() { registry=ConnectionRegistry() }
                override suspend fun loadRegistry() = ConnectionRegistryRestore(registry,migratedLegacyConnection=false)
                override suspend fun saveRegistry(registry: ConnectionRegistry) { this.registry=registry.normalized() }
            }
            val tokens = object : TokenStore {
                override suspend fun save(connectionId: String, token: String) {}
                override suspend fun read(connectionId: String) = TokenStore.ReadResult.Found("sb_mobile_fixture")
                override suspend fun remove(connectionId: String) {}
            }
            return Session(scope,store,tokens,InMemoryOnboardingStore(),{"Fixture"},
                httpClient=http, instancesFn={emptyList()}, eventsFn={_,_,_-> flow {
                    emit(StreamFrame(Frame.Hello(cursor="fixture:1",resumed=false)))
                    if (first && drop != null) {
                        first = false
                        drop.await()
                    } else awaitCancellation()
                }}, hydrateFn={_,_-> Fleet(emptyList(),emptyList())})
        }
    }
}
