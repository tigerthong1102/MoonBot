package com.openmausbot.companion.storage

import android.content.Context
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import com.openmausbot.companion.core.CompanionClient
import com.openmausbot.companion.core.CompanionJson
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.InMemoryOnboardingStore
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.TokenStore
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class MobileSessionRestartTest {
    @get:Rule
    val temp = TemporaryFolder()

    @Test
    fun restoresTheAuthenticatedConversationWithoutRequestingAnotherCode() = runBlocking {
        withTimeout(10_000) {
            val registryFile = temp.root.resolve("connections.preferences_pb")
            val context: Context = RuntimeEnvironment.getApplication()
            val origin = "https://fixture.invalid"
            val email = "phone@example.invalid"
            val connectionId = "11111111-1111-4111-8111-111111111111"
            val token = "sb_mobile_fixture_phone"
            val threadId = "phone-chat"
            val savedReply = "Reply to the phone-only conversation"
            val environment = """{"environmentId":"startupbot-mobile:$origin","label":"StartupBot fixture"}"""
            val codeRequests = AtomicInteger()
            val loginRequests = AtomicInteger()
            val historyRequests = AtomicInteger()
            val httpClient = OkHttpClient.Builder().addInterceptor { chain ->
                val request = chain.request()
                assertEquals("fixture.invalid", request.url.host)
                val body = when (request.url.encodedPath) {
                    "/mobile/code", "/mobile/login" -> {
                        assertEquals("POST", request.method)
                        assertNull(request.header("Authorization"))
                        assertEquals(origin, request.header("Origin"))
                        val buffer = Buffer()
                        requireNotNull(request.body).writeTo(buffer)
                        val fields = CompanionJson.parseToJsonElement(buffer.readUtf8()).jsonObject
                        assertEquals(email, fields.getValue("email").jsonPrimitive.content)
                        if (request.url.encodedPath == "/mobile/code") {
                            codeRequests.incrementAndGet()
                            """{"desktopHandoff":false}"""
                        } else {
                            assertEquals("123456", fields.getValue("otp").jsonPrimitive.content)
                            loginRequests.incrementAndGet()
                            """{"token":"$token","connectionId":"$connectionId","environment":$environment}"""
                        }
                    }
                    "/.well-known/openmausbot/environment" -> {
                        assertNull(request.header("Authorization"))
                        environment
                    }
                    "/api/threads/$threadId/messages" -> {
                        assertEquals("Bearer $token", request.header("Authorization"))
                        historyRequests.incrementAndGet()
                        """{"messages":[{"id":"saved-reply","role":"bot","kind":"text","at":1,"text":"$savedReply"}]}"""
                    }
                    else -> error("Unexpected fixture request: ${request.method} ${request.url.encodedPath}")
                }
                Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                    .body(body.toResponseBody("application/json".toMediaType())).build()
            }.build()

            suspend fun launchSession(check: suspend (Session, KeystoreTokenStore) -> Unit) {
                val job = SupervisorJob()
                val scope = CoroutineScope(Dispatchers.IO + job)
                try {
                    val connections = DataStoreConnectionStore(
                        PreferenceDataStoreFactory.create(scope = scope, produceFile = { registryFile }),
                    )
                    val tokens = KeystoreTokenStore({
                        context.getSharedPreferences("mobile_restart_${temp.root.name}", Context.MODE_PRIVATE)
                    })
                    val session = Session(
                        scope, connections, tokens, InMemoryOnboardingStore(), { "Fixture phone" },
                        httpClient = httpClient,
                        eventsFn = { _, _, _ -> flow { awaitCancellation() } },
                    )
                    session.awaitRestored()
                    check(session, tokens)
                } finally {
                    job.cancelAndJoin()
                }
            }

            launchSession { session, tokens ->
                assertEquals(Session.RestoreState.Unpaired, session.restoreState.value)
                assertEquals(TokenStore.ReadResult.Missing, tokens.read(connectionId))
                val connection = requireNotNull(Connection.parse(origin))
                CompanionClient(connection, null, httpClient).requestMobileCode(email)
                session.signInToMobile(connection, email, "123456", allowDrafts = false)
                assertEquals(connectionId, session.connection.value?.id)
                assertEquals(TokenStore.ReadResult.Found(token), tokens.read(connectionId))
                session.loadThread(threadId)
                assertEquals(savedReply, session.state.value.transcript(threadId).single().text)
            }

            launchSession { session, _ ->
                assertEquals(Session.RestoreState.Ready, session.restoreState.value)
                assertEquals(connectionId, session.connection.value?.id)
                assertEquals("startupbot-mobile:$origin", session.connection.value?.serverEnvironmentId)
                assertEquals(emptyList(), session.state.value.transcript(threadId))
                session.loadThread(threadId)
                val message = session.state.value.transcript(threadId).single()
                assertEquals("saved-reply", message.id)
                assertEquals(savedReply, message.text)
            }

            assertEquals(1, codeRequests.get())
            assertEquals(1, loginRequests.get())
            assertEquals(2, historyRequests.get())
        }
    }
}
