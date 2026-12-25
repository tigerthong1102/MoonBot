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
        true,listOf("member"),false,durableGroupTurnState=true,groupConsentVersion=v)
    private val capability = AccountAgentCapabilities(1,emptyList(),true,true,listOf("member"),false,true,v)
    private val groups = AccountGroups(1,listOf(group),true,listOf("member"),false,true,v)

    @Test fun malformedGrantAndUnsupportedVersionFailClosed() {
        val valid = AccountGroupConsent(owner,v,a,true,b)
        assertTrue(valid.matches(owner))
        assertEquals(b,valid.grant(owner)?.grantId)
        for (bad in listOf(valid.copy(account="other"),valid.copy(version="group-managed-ai-v1"),
            valid.copy(revision="../r"),valid.copy(grantId=null),valid.copy(grantId="bad"),
            valid.copy(accepted=false))) {
            assertFalse(bad.matches(owner))
            assertNull(bad.grant(owner))
        }
        val denied = valid.copy(accepted=false,grantId=null)
        assertTrue(denied.matches(owner))
        assertNull(denied.grant(owner))
        assertFalse(AccountGroupConsentGrant("group-managed-ai-v1",b).valid())
        assertFalse(AccountGroupConsentGrant(v,"bad").valid())
    }

    @Test fun captureCannotCrossLiveScopeLocalChoiceOrBeConsumedTwice() {
        val scope = AccountWorkspaceScope(connection.id,requireNotNull(PhoneTwinOwner.from(connection)),1,1)
        val workspace = AccountAgentWorkspace(scope,owner,1,capability,listOf(group),true)
        val choice = MobileChatSharing.Choice(connection.id,true)
        val capture = AccountGroupConsentCapture(workspace,AccountGroupConsent(owner,v,a,true,b),choice)
        assertTrue(capture.matches(workspace,choice))
        assertFalse(capture.matches(workspace.copy(account="other"),choice))
        assertFalse(capture.matches(workspace.copy(scope=scope.copy(clientEpoch=2)),choice))
        assertFalse(capture.matches(workspace.copy(scope=scope.copy(liveEpoch=2)),choice))
        assertFalse(capture.matches(workspace.copy(historyGeneration=2),choice))
        assertFalse(capture.matches(workspace,MobileChatSharing.Choice(connection.id,true)))
        assertFalse(capture.matches(workspace,MobileChatSharing.Choice(connection.id,false)))
        assertFalse(capture.matches(workspace,null))
        assertTrue(capture.readyToSend)
        assertTrue(capture.claimDecision())
        assertFalse(capture.claimDecision())
        assertFalse(capture.readyToSend)
    }

    /** Actual native Session, real OkHttp requests to an isolated in-process interceptor. */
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
        val untouched = requireNotNull(session.captureAccountGroupConsent(workspace))
        assertFalse(untouched.readyToSend)
        assertFalse(session.sendAccountGroup(workspace,group,input,untouched))
        assertEquals(AccountGroupConsentDecision.Unavailable,session.decideAccountGroupConsent(workspace,untouched,true))
        assertEquals(0,fixture.decisions.size, "Group permission cannot silently enable ordinary AI sharing")
        assertFalse(session.mobileSharing.choice.value?.allowed == true)
        val beforeLocalToggle = fixture.consentGets
        val declined = requireNotNull(session.changeGeneralSharingForGroup(workspace,untouched,true))
        assertEquals(untouched.state.revision,declined.state.revision)
        assertEquals(beforeLocalToggle,fixture.consentGets, "No revision refresh when changing the explicit local switch")
        assertFalse(declined.readyToSend)
        assertEquals(0,fixture.sends.size)

        // Another decision rotates the server's revision before the user responds.
        fixture.state = AccountGroupConsent(owner,v,UUID.randomUUID().toString(),false)
        val oldRevision = declined.state.revision
        val previousGets = fixture.consentGets
        val conflict = assertIs<AccountGroupConsentDecision.Changed>(
            session.decideAccountGroupConsent(workspace,declined,true))
        assertEquals(fixture.state.revision,conflict.current?.revision)
        assertEquals(previousGets + 1,fixture.consentGets)
        assertEquals(listOf(oldRevision),fixture.decisions.map { it.first })
        assertTrue(session.mobileSharing.choice.value?.allowed == true, "Only the explicit local switch changed this gate")
        assertEquals(0,fixture.sends.size)
        assertEquals(input,session.retainedAccountGroupChat(workspace,group)?.prepared)
        assertNull(session.retainedAccountGroupChat(workspace,group)?.attempt)
        assertEquals(AccountGroupConsentDecision.Unavailable,session.decideAccountGroupConsent(workspace,declined,true))
        assertEquals(1,fixture.decisions.size)

        // A new explicit user action obtains a new pre-disclosure snapshot.
        val fresh = requireNotNull(session.captureAccountGroupConsent(workspace))
        val accepted = assertIs<AccountGroupConsentDecision.Applied>(
            session.decideAccountGroupConsent(workspace,fresh,true)).capture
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
        val toRevoke = requireNotNull(session.captureAccountGroupConsent(workspace))
        val concurrent = requireNotNull(session.captureAccountGroupConsent(workspace))
        val revoked = assertIs<AccountGroupConsentDecision.Applied>(
            session.decideAccountGroupConsent(workspace,toRevoke,false)).capture
        assertFalse(revoked.readyToSend)
        assertFalse(fixture.state.accepted)
        assertTrue(session.mobileSharing.choice.value?.allowed == true, "Group-only revoke does not change normal chat privacy")
        assertIs<AccountGroupConsentDecision.Changed>(session.decideAccountGroupConsent(workspace,concurrent,true))
        assertFalse(fixture.state.accepted)
        assertEquals(1,fixture.sends.size)
        assertEquals(input,session.retainedAccountGroupChat(workspace,group)?.attempt)
        session.disconnect()
        assertFalse(session.sendAccountGroup(workspace,group,input,revoked))
        assertEquals(AccountGroupConsentDecision.Unavailable,session.decideAccountGroupConsent(workspace,revoked,true))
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
        val displayed = requireNotNull(session.captureAccountGroupConsent(workspace))
        assertFalse(displayed.readyToSend)
        // Dismissing a disclosure needs no network decision and must not lock the draft.
        assertEquals(0,fixture.decisions.size)
        assertEquals(initial,session.beginAccountGroupSend(workspace,group,"Hello",a))
        assertNotNull(session.editAccountGroupDraft(workspace,group,"Hello",a))
        val revoke = assertIs<AccountGroupConsentDecision.Applied>(session.decideAccountGroupConsent(workspace,displayed,false))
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
        fixture.advertised = capability.copy(groupConsentVersion=null)
        val old = requireNotNull(session.discoverAccountWorkspace(scope))
        assertFalse(old.durableGroupTurnState)
        assertTrue(old.agents.agentCreationSupported)
        assertNull(session.captureAccountGroupConsent(old))
        assertEquals(0,fixture.consentGets)
        fixture.advertised = capability
        val workspace = requireNotNull(session.discoverAccountWorkspace(scope))
        val captured = requireNotNull(session.captureAccountGroupConsent(workspace))
        val choice = requireNotNull(session.mobileSharing.choice.value)
        // A local consent choice changed while the disclosure was displayed.
        assertTrue(session.mobileSharing.set(choice,false))
        assertEquals(AccountGroupConsentDecision.Unavailable,session.decideAccountGroupConsent(workspace,captured,true))
        assertEquals(0,fixture.decisions.size)
        val wrongAccount = AccountGroupConsent("wrong",v,a,true,b)
        fixture.state = wrongAccount
        assertNull(session.captureAccountGroupConsent(workspace))
        assertEquals(0,fixture.sends.size)
        session.disconnect()
    }

    private inner class Fixture {
        var advertised = capability
        var state = AccountGroupConsent(owner,v,a,false)
        var consentGets = 0
        val decisions = mutableListOf<Pair<String,Boolean>>()
        val sends = mutableListOf<kotlinx.serialization.json.JsonObject>()
        private val http = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            val method = request.method
            var status = 200
            val body = when (path) {
                "/.well-known/openmausbot/environment" -> """{"environmentId":"startupbot-mobile:$url","label":"Fixture"}"""
                "/api/mobile-history" -> """{"account":"$owner","historyGeneration":1,"draftPrompts":false}"""
                "/api/account-agents" -> CompanionJson.encodeToString(AccountAgentCapabilities.serializer(),advertised)
                "/api/account-groups" -> CompanionJson.encodeToString(AccountGroups.serializer(),groups)
                "/api/account-group-consent" -> {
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
                            state=AccountGroupConsent(owner,v,UUID.randomUUID().toString(),accepted,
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

        fun session(scope: kotlinx.coroutines.CoroutineScope): Session {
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
                    emit(StreamFrame(Frame.Hello(cursor="fixture:1",resumed=false))); awaitCancellation()
                }}, hydrateFn={_,_-> Fleet(emptyList(),emptyList())})
        }
    }
}
